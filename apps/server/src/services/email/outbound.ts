import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { config } from "../../config.js";
import { getSetting } from "../../lib/settings.js";
import { onlineAgentIds } from "../../lib/realtime.js";
import { excerpt } from "../../lib/markdown.js";
import { newMessageId, queueEmail } from "../email.js";
import type { Conversation, Message } from "../conversations.js";
import { cleanSubject } from "./parse.js";
import { mailboxForConversation } from "./mailboxes.js";

const REPLY_FOOTER = "Reply to this email to continue the conversation.";

/** The name customers see: the team mailbox's sender name, else the workspace's. */
export async function brandName(mailbox?: { fromName: string | null } | null) {
  if (mailbox?.fromName) return mailbox.fromName;
  const [email, ws] = await Promise.all([getSetting("email"), getSetting("workspace")]);
  return email.fromName || ws.name;
}

const attachmentLinks = (m: Pick<Message, "attachments">) =>
  m.attachments.map((a) => `[📎 ${a.filename.replace(/[[\]]/g, "")}](${config.appUrl}/api/uploads/${a.id})`).join("\n");

/** Quick reply buttons can't be tapped in email: list them so the customer can answer with one. */
const quickReplyList = (m: Pick<Message, "quickReplies">) =>
  m.quickReplies?.length ? `You can reply with one of these:\n\n${m.quickReplies.map((q) => `- ${q.replace(/\n/g, " ")}`).join("\n")}` : "";

function composeBody(parts: string[], signature: string) {
  const body = parts.filter((p) => p.trim()).join("\n\n");
  return signature.trim() ? `${body}\n\n${signature.trim()}` : body;
}

/** Message-IDs of the thread so far, oldest first, for References. */
export async function threadIds(conv: Conversation, excludeMessageId?: string) {
  const rows = await db
    .select({ id: schema.messages.id, mid: schema.messages.emailMessageId })
    .from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conv.id), isNotNull(schema.messages.emailMessageId)))
    .orderBy(asc(schema.messages.createdAt));
  const ids = [conv.emailThreadId, ...rows.filter((r) => r.id !== excludeMessageId).map((r) => r.mid)].filter(Boolean) as string[];
  const unique = [...new Set(ids)];
  // Keep the root plus the most recent ids so the header stays a sane length.
  return unique.length > 12 ? [unique[0], ...unique.slice(-11)] : unique;
}

export const threadHeaders = (ids: string[]): Record<string, string> =>
  ids.length ? { "In-Reply-To": ids[ids.length - 1], References: ids.join(" ") } : {};

/**
 * Agent replied in an email conversation: send it to the contact, threaded,
 * from "Ann from Acme" <support@…>.
 */
export async function deliverEmailReply(msg: Message, conv: Conversation) {
  if (conv.channel !== "email" || (msg.authorType !== "agent" && msg.authorType !== "bot") || msg.isNote || msg.emailMessageId || !conv.contactId) return;
  const contact = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, conv.contactId) });
  if (!contact?.email || contact.blocked) return;
  const agent = msg.authorUserId ? await db.query.users.findFirst({ where: eq(schema.users.id, msg.authorUserId) }) : null;
  const mailbox = await mailboxForConversation(conv);
  const [settings, brand] = await Promise.all([getSetting("email"), brandName(mailbox)]);

  const messageId = newMessageId(mailbox?.address);
  // Claim the message first so a retry/duplicate hook can't send it twice.
  const claimed = await db
    .update(schema.messages)
    .set({ emailMessageId: messageId, emailedAt: new Date() })
    .where(and(eq(schema.messages.id, msg.id), isNull(schema.messages.emailMessageId)))
    .returning({ id: schema.messages.id });
  if (!claimed.length) return;

  const ids = await threadIds(conv, msg.id);
  // An agent-started conversation: this email starts the thread.
  if (!ids.length && !conv.emailThreadId)
    await db.update(schema.conversations).set({ emailThreadId: messageId }).where(and(eq(schema.conversations.id, conv.id), isNull(schema.conversations.emailThreadId)));
  const subject = `${ids.length ? "Re: " : ""}${cleanSubject(conv.subject) || `Your conversation with ${brand}`} [#${conv.number}]`;
  const markdown = composeBody([msg.body, quickReplyList(msg), attachmentLinks(msg)], settings.signature);
  await queueEmail({
    to: contact.email,
    subject,
    markdown,
    text: `${markdown}\n\n--\n${REPLY_FOOTER}`,
    footer: REPLY_FOOTER,
    headers: threadHeaders(ids),
    messageId,
    fromName: agent ? `${agent.name} from ${brand}` : brand,
    conversationId: conv.id,
    mailbox,
  });
}

/* ───────────── Offline follow-up (messenger replies the contact hasn't seen) ───────────── */

let followUpRunning = false;
export async function sendOfflineFollowUps(now = new Date()) {
  if (followUpRunning) return 0;
  followUpRunning = true;
  try {
    const { emailUnreadAfterMinutes: minutes } = await getSetting("widget");
    if (!minutes || minutes <= 0) return 0;
    const before = new Date(now.getTime() - minutes * 60_000);
    const notOlderThan = new Date(now.getTime() - 24 * 3600_000);
    const m = schema.messages;
    const c = schema.conversations;
    const rows = await db
      .select({ message: m, conversation: c, email: schema.contacts.email })
      .from(m)
      .innerJoin(c, eq(m.conversationId, c.id))
      .innerJoin(schema.contacts, eq(c.contactId, schema.contacts.id))
      .where(
        and(
          eq(c.channel, "chat"),
          inArray(m.authorType, ["agent", "bot"]),
          eq(m.isNote, false),
          isNull(m.emailedAt),
          isNull(m.emailMessageId),
          lt(m.createdAt, before),
          gt(m.createdAt, notOlderThan),
          or(isNull(c.contactLastReadAt), lt(c.contactLastReadAt, m.createdAt)),
          isNotNull(schema.contacts.email),
          eq(schema.contacts.blocked, false),
        ),
      )
      .orderBy(asc(m.createdAt))
      .limit(500);

    const byConv = new Map<string, { conv: Conversation; email: string; msgs: Message[] }>();
    for (const r of rows) {
      const g = byConv.get(r.conversation.id) ?? { conv: r.conversation, email: r.email!, msgs: [] };
      g.msgs.push(r.message);
      byConv.set(r.conversation.id, g);
    }
    let sent = 0;
    for (const g of byConv.values()) {
      try {
        if (await sendDigest(g.conv, g.email, g.msgs)) sent++;
      } catch (err) {
        console.error("email follow-up", err);
      }
    }
    return sent;
  } finally {
    followUpRunning = false;
  }
}

async function sendDigest(conv: Conversation, to: string, msgs: Message[]) {
  // Claim the messages atomically; anything already claimed is skipped.
  const claimed = await db
    .update(schema.messages)
    .set({ emailedAt: new Date() })
    .where(and(inArray(schema.messages.id, msgs.map((m) => m.id)), isNull(schema.messages.emailedAt)))
    .returning();
  if (!claimed.length) return false;
  claimed.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  const userIds = [...new Set(claimed.map((m) => m.authorUserId).filter(Boolean))] as string[];
  const users = userIds.length ? await db.select().from(schema.users).where(inArray(schema.users.id, userIds)) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  // A chat in a team's inbox is followed up from that team's address, so replies reach the team.
  const mailbox = await mailboxForConversation(conv);
  const [settings, brand] = await Promise.all([getSetting("email"), brandName(mailbox)]);

  const single = userIds.length === 1;
  const parts = claimed.map((m) => {
    const who = names.get(m.authorUserId ?? "") ?? "Our team";
    const content = [m.body, quickReplyList(m), attachmentLinks(m)].filter((p) => p.trim()).join("\n\n");
    return single ? content : `**${who}:**\n\n${content}`;
  });
  const markdown = composeBody(parts, settings.signature);

  const messageId = newMessageId(mailbox?.address);
  let threadId = conv.emailThreadId;
  if (!threadId) {
    // The first follow-up starts the email thread for this chat conversation.
    threadId = messageId;
    await db.update(schema.conversations).set({ emailThreadId: messageId }).where(and(eq(schema.conversations.id, conv.id), isNull(schema.conversations.emailThreadId)));
  }
  const ids = threadId === messageId ? [] : await threadIds({ ...conv, emailThreadId: threadId });

  await queueEmail({
    to,
    subject: `New message from ${brand} [#${conv.number}]`,
    markdown,
    text: `${markdown}\n\n--\n${REPLY_FOOTER}`,
    footer: REPLY_FOOTER,
    headers: threadHeaders(ids),
    messageId,
    fromName: single ? `${names.get(userIds[0]) ?? "Our team"} from ${brand}` : brand,
    conversationId: conv.id,
    mailbox,
  });
  return true;
}

/* ───────────── Assignment notifications ───────────── */

export async function notifyAssignment(conv: Conversation, change: Record<string, unknown>, actor: { userId?: string | null }) {
  const assigneeId = change.assigneeId;
  if (typeof assigneeId !== "string" || !assigneeId || assigneeId === actor.userId || conv.spam) return;
  if (onlineAgentIds().includes(assigneeId)) return;
  const assignee = await db.query.users.findFirst({ where: eq(schema.users.id, assigneeId) });
  if (!assignee) return;
  const actorUser = actor.userId ? await db.query.users.findFirst({ where: eq(schema.users.id, actor.userId) }) : null;
  const contact = conv.contactId ? await db.query.contacts.findFirst({ where: eq(schema.contacts.id, conv.contactId) }) : undefined;
  const who = contact?.name || contact?.email || "a customer";
  const url = `${config.appUrl}/admin/inbox/all/${conv.id}`;
  const title = cleanSubject(conv.subject) || `Conversation with ${contact?.name || contact?.email || "a customer"}`;
  const md = [
    `${actorUser ? `**${actorUser.name}** assigned` : "You were assigned"} a conversation with **${who}**${actorUser ? " to you" : ""}.`,
    conv.lastMessagePreview ? `> ${excerpt(conv.lastMessagePreview, 300)}` : "",
    `[Open conversation #${conv.number}](${url})`,
  ]
    .filter(Boolean)
    .join("\n\n");
  await queueEmail({
    to: assignee.email,
    subject: `Assigned to you: ${title} [#${conv.number}]`,
    markdown: md,
    headers: { "Auto-Submitted": "auto-generated" },
  });
}
