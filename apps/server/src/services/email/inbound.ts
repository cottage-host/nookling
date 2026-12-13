import { simpleParser, type ParsedMail, type AddressObject } from "mailparser";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { getSetting } from "../../lib/settings.js";
import { fromAddress, queueEmail, newMessageId, CONVERSATION_HEADER, internalHeader } from "../email.js";
import { findOrCreateContactByEmail } from "../contacts.js";
import { addMessage, createConversation, updateConversation, type Attachment, type Conversation } from "../conversations.js";
import { listMailboxes, mailboxForConversation, type Mailbox } from "./mailboxes.js";
import { saveUpload } from "../../routes/uploads.js";
import {
  cleanSubject,
  headerLookup,
  htmlToText,
  ignoreReason,
  normalizeMessageId,
  stripQuotedReply,
  subjectConversationNumber,
  threadingKeys,
} from "./parse.js";

export type InboundResult =
  | { status: "ignored"; reason: string }
  | { status: "created" | "appended"; conversationId: string; messageId: string };

function allAddresses(...fields: (AddressObject | AddressObject[] | undefined)[]) {
  const out: string[] = [];
  for (const a of fields) for (const obj of Array.isArray(a) ? a : a ? [a] : []) for (const v of obj.value) if (v.address) out.push(v.address.toLowerCase());
  return out;
}

/** Which team mailbox an email was sent to (for the inbound webhook, which serves every address). */
function recipientMailbox(parsed: ParsedMail, h: (name: string) => string | undefined, mailboxes: Mailbox[]) {
  const extra = ["delivered-to", "x-original-to", "envelope-to"].flatMap((k) => (h(k) ?? "").split(",")).map((a) => a.replace(/.*</, "").replace(/>.*/, "").trim().toLowerCase());
  const to = new Set([...extra, ...allAddresses(parsed.to, parsed.cc)]);
  return mailboxes.find((m) => to.has(m.address)) ?? null;
}

function firstAddress(a: AddressObject | AddressObject[] | undefined) {
  const list = Array.isArray(a) ? a : a ? [a] : [];
  for (const obj of list) for (const v of obj.value) if (v.address) return { email: v.address.toLowerCase(), name: v.name || null };
  return null;
}

/** Finds the conversation an inbound email replies to, via Message-ID threading. */
async function findThread(keys: string[]): Promise<Conversation | null> {
  if (!keys.length) return null;
  const rank = (id: string | null | undefined) => (id ? keys.indexOf(id) : -1);
  const candidates: { conversationId: string; rank: number }[] = [];

  const msgs = await db
    .select({ conversationId: schema.messages.conversationId, id: schema.messages.emailMessageId })
    .from(schema.messages)
    .where(inArray(schema.messages.emailMessageId, keys));
  for (const m of msgs) candidates.push({ conversationId: m.conversationId, rank: rank(m.id) });

  const convs = await db
    .select({ id: schema.conversations.id, threadId: schema.conversations.emailThreadId })
    .from(schema.conversations)
    .where(inArray(schema.conversations.emailThreadId, keys));
  for (const c of convs) candidates.push({ conversationId: c.id, rank: rank(c.threadId) });

  // Emails we sent (offline follow-ups, auto-replies) remember their conversation.
  const sent = await db
    .select({ messageId: schema.emailOutbox.messageId, headers: schema.emailOutbox.headers })
    .from(schema.emailOutbox)
    .where(inArray(schema.emailOutbox.messageId, keys));
  for (const s of sent) {
    const convId = internalHeader(s.headers, CONVERSATION_HEADER);
    if (convId) candidates.push({ conversationId: convId, rank: rank(s.messageId) });
  }

  candidates.sort((a, b) => a.rank - b.rank);
  for (const c of candidates) {
    const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, c.conversationId) });
    if (conv) return conv;
  }
  return null;
}

/** Mail servers (SpamAssassin, rspamd …) flag spam with `X-Spam-Flag: YES` or `X-Spam-Status: Yes, score=…`. */
export function isFlaggedSpam(h: (name: string) => string | undefined): boolean {
  if (/^\s*yes\b/i.test(h("x-spam-flag") ?? "")) return true;
  return /^\s*yes\b/i.test(h("x-spam-status") ?? "");
}

/** Inline images (signature logos etc.) under this size are dropped. */
const SMALL_INLINE = 10 * 1024;

async function saveAttachments(parsed: ParsedMail): Promise<Attachment[]> {
  const out: Attachment[] = [];
  for (const a of parsed.attachments ?? []) {
    if (a.related && a.contentType?.startsWith("image/") && a.size < SMALL_INLINE) continue;
    if (a.contentType === "message/delivery-status") continue;
    try {
      const saved = await saveUpload(a.filename || (a.contentType?.startsWith("image/") ? "image" : "attachment"), a.contentType, a.content);
      out.push({ id: saved.id, filename: saved.filename, contentType: saved.contentType, size: saved.size });
    } catch (err) {
      console.warn(`email: skipped attachment ${a.filename ?? ""}: ${(err as Error).message}`);
    }
  }
  return out;
}

/** The reply text with quotes/signatures removed. */
export function extractBody(parsed: Pick<ParsedMail, "text" | "html">): string {
  const text = parsed.text?.trim();
  if (text) return stripQuotedReply(text);
  if (parsed.html) {
    const withoutQuotes = htmlToText(parsed.html, { dropQuotes: true });
    const stripped = stripQuotedReply(withoutQuotes);
    return stripped || htmlToText(parsed.html);
  }
  return "";
}

/**
 * Turns one raw RFC 822 email into a conversation message: threads replies
 * into their existing conversation, otherwise starts a new email conversation.
 */
export async function processInboundEmail(raw: Buffer | string, opts: { mailbox?: Mailbox } = {}): Promise<InboundResult> {
  const parsed = await simpleParser(raw, { skipTextToHtml: true, skipImageLinks: true, skipHtmlToText: true });
  const h = headerLookup(parsed.headers as Map<string, unknown>);
  const sender = firstAddress(parsed.replyTo) ?? firstAddress(parsed.from);
  const fromEmail = firstAddress(parsed.from)?.email;
  const mailboxes = await listMailboxes();
  // Polled mailboxes know where the mail came in; the webhook goes by the recipient.
  const mailbox = opts.mailbox ?? recipientMailbox(parsed, h, mailboxes);

  const reason = ignoreReason(h, fromEmail, [fromAddress(), ...mailboxes.map((m) => m.address)]);
  if (reason) return { status: "ignored", reason };
  if (!sender) return { status: "ignored", reason: "no sender" };

  const messageId = normalizeMessageId(parsed.messageId) ?? newMessageId();
  if (parsed.messageId) {
    const dup = await db.query.messages.findFirst({ where: eq(schema.messages.emailMessageId, messageId), columns: { id: true } });
    if (dup) return { status: "ignored", reason: "duplicate" };
    const ours = await db.query.emailOutbox.findFirst({ where: eq(schema.emailOutbox.messageId, messageId), columns: { id: true } });
    if (ours) return { status: "ignored", reason: "sent by us" };
  }

  const contact = await findOrCreateContactByEmail(sender.email, sender.name);
  if (contact.blocked) return { status: "ignored", reason: "blocked contact" };

  let conv = await findThread(threadingKeys(parsed.inReplyTo, parsed.references));
  if (!conv) {
    const n = subjectConversationNumber(parsed.subject);
    if (n != null) {
      conv =
        (await db.query.conversations.findFirst({
          where: and(eq(schema.conversations.number, n), eq(schema.conversations.contactId, contact.id)),
        })) ?? null;
    }
  }

  const attachments = await saveAttachments(parsed);
  const body = extractBody(parsed);
  if (!body && !attachments.length) return { status: "ignored", reason: "empty" };

  let created = false;
  const spam = isFlaggedSpam(h);
  if (!conv) {
    conv = await createConversation({
      contactId: contact.id,
      channel: "email",
      subject: cleanSubject(parsed.subject) || null,
      emailThreadId: messageId,
      mailboxId: mailbox?.id ?? null,
      spam,
    });
    created = true;
    // Into the mailbox's team inbox, through the usual path so round-robin applies.
    if (mailbox) conv = (await updateConversation(conv.id, { teamAssigneeId: mailbox.teamId })) ?? conv;
  }

  const { message } = await addMessage({
    conversationId: conv.id,
    authorType: "contact",
    authorContactId: contact.id,
    body,
    attachments,
    emailMessageId: messageId,
  });

  // Never auto-reply to spam (it would confirm the address to spammers).
  if (created && !conv.spam) await sendAutoReply(conv, sender.email, messageId, parsed.subject).catch((e) => console.error("email auto-reply", e));
  return { status: created ? "created" : "appended", conversationId: conv.id, messageId: message.id };
}

async function sendAutoReply(conv: Conversation, to: string, inReplyTo: string, subject: string | undefined) {
  const settings = await getSetting("email");
  if (!settings.autoReply || !settings.autoReplyBody.trim()) return;
  const mailbox = await mailboxForConversation(conv);
  const base = cleanSubject(subject) || "Your message";
  await queueEmail({
    to,
    subject: `Re: ${base} [#${conv.number}]`,
    markdown: settings.autoReplyBody,
    text: settings.autoReplyBody,
    headers: { "In-Reply-To": inReplyTo, References: inReplyTo, "Auto-Submitted": "auto-replied", "X-Auto-Response-Suppress": "All" },
    conversationId: conv.id,
    mailbox,
  });
}

