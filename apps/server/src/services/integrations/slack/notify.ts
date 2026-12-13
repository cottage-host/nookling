import { AsyncLocalStorage } from "node:async_hooks";
import { and, asc, eq, ne } from "drizzle-orm";
import { db, schema } from "../../../db/index.js";
import { config } from "../../../config.js";
import { excerpt } from "../../../lib/markdown.js";
import { contactDisplayName } from "../../contacts.js";
import { onMessageCreated, type Conversation, type Message } from "../../conversations.js";
import { onEvent, type EventType } from "../../webhooks/events.js";
import { slackCall } from "./api.js";
import { type Block, actionButton, actions, context, esc, linkButton, quote, section, toMrkdwn } from "./format.js";
import { cachedInstall, getInstall, isConnected, recordError, saveInstall, type SlackEventKind, type SlackInstall } from "./store.js";

/**
 * Outgoing side of the Slack integration:
 *  - new conversations (first customer message) are posted to the chosen channel;
 *    later replies, from the customer or from teammates in Nookling, go in its thread
 *  - tickets, feedback posts and comments, incidents and changelog entries are
 *    announced through the webhook event emitter (`onEvent`)
 * Nothing here ever throws into the request that triggered it.
 */

/** Set while a reply that came from Slack is stored, so it isn't echoed back into the thread. */
export const fromSlack = new AsyncLocalStorage<boolean>();

const adminUrl = (path: string) => `${config.appUrl}/admin${path}`;
const absolute = (url: string | null | undefined) => (url ? (url.startsWith("/") ? `${config.appUrl}${url}` : url) : undefined);

type Connected = SlackInstall & { botToken: string };

async function connected(): Promise<Connected | null> {
  const i = await getInstall();
  return isConnected(i) ? i : null;
}

export async function postMessage(install: Connected, args: Record<string, unknown>) {
  const res = await slackCall<{ ts: string; channel: string }>("chat.postMessage", { unfurl_links: false, unfurl_media: false, ...args }, { token: install.botToken });
  // Working again: clear the error shown on the settings page.
  if (cachedInstall()?.lastError) await saveInstall({ lastError: null, lastErrorAt: null });
  return res;
}

/** Run Slack work for one object in order (a reply must not overtake the root message). */
const chains = new Map<string, Promise<unknown>>();
function serial(key: string, fn: () => Promise<unknown>) {
  const prev = chains.get(key) ?? Promise.resolve();
  const next = prev.then(fn).catch(recordError);
  chains.set(key, next);
  void next.finally(() => {
    if (chains.get(key) === next) chains.delete(key);
  });
  return next;
}

const findThread = (kind: "conversation" | "incident", objectId: string) =>
  db.query.slackMessages.findFirst({ where: and(eq(schema.slackMessages.kind, kind), eq(schema.slackMessages.objectId, objectId)) });

/* ───────────── Conversations ───────────── */

const CHANNEL_LABEL: Record<Conversation["channel"], string> = { chat: "Messenger", email: "Email", portal: "Portal" };

/** Root message for a conversation: who wrote, what they said, state and buttons. */
export async function conversationMessage(conv: Conversation, first: Message | null) {
  const [contact, assignee] = await Promise.all([
    conv.contactId ? db.query.contacts.findFirst({ where: eq(schema.contacts.id, conv.contactId) }) : undefined,
    conv.assigneeId ? db.query.users.findFirst({ where: eq(schema.users.id, conv.assigneeId) }) : null,
  ]);
  const who = contact ? contactDisplayName(contact) : "A visitor";
  const email = contact?.email ? ` (${esc(contact.email)})` : "";
  const url = adminUrl(`/inbox/all/${conv.id}`);
  const body = first ? messageText(first) : "";
  const state = conv.status === "closed" ? "Closed" : conv.status === "snoozed" ? "Snoozed" : "Open";
  const blocks: Block[] = [
    section(`*New conversation* from *${esc(who)}*${email}${conv.subject ? `\n*${esc(conv.subject)}*` : ""}`),
    ...(body ? [section(quote(body))] : []),
    context(`#${conv.number}`, CHANNEL_LABEL[conv.channel], state, assignee ? `Assigned to ${esc(assignee.name)}` : "Unassigned"),
    actions(
      linkButton("Open in Nookling", url),
      ...(conv.status === "closed"
        ? [actionButton("Reopen", "conv_reopen", conv.id)]
        : [...(assignee ? [] : [actionButton("Assign to me", "conv_assign_me", conv.id)]), actionButton("Close", "conv_close", conv.id)]),
    ),
  ];
  const text = `New conversation from ${who}${first ? `: ${excerpt(first.body, 120)}` : ""}`;
  return { text, blocks };
}

function messageText(m: Message) {
  const files = m.attachments.map((a) => `:paperclip: <${config.appUrl}/api/uploads/${a.id}|${esc(a.filename)}>`);
  return [m.body.trim() ? toMrkdwn(m.body) : "", ...files].filter(Boolean).join("\n");
}

const isReply = (m: Message) => m.authorType !== "system" && !m.isNote;

/** Earliest customer-visible message of a conversation. */
const firstReply = (conversationId: string) =>
  db.query.messages.findFirst({
    where: and(eq(schema.messages.conversationId, conversationId), ne(schema.messages.authorType, "system"), eq(schema.messages.isNote, false)),
    orderBy: [asc(schema.messages.createdAt), asc(schema.messages.id)],
  });

async function onConversationMessage(msg: Message, conv: Conversation) {
  const install = await connected();
  if (!install) return;
  const thread = await findThread("conversation", conv.id);
  if (!thread) {
    // A brand-new inbound conversation: its first message is a customer's.
    const channel = install.channels.conversation;
    if (!channel || conv.spam || conv.ticketTypeId || msg.authorType !== "contact") return;
    const first = await firstReply(conv.id);
    if (first?.id !== msg.id) return;
    const { text, blocks } = await conversationMessage(conv, msg);
    const res = await postMessage(install, { channel: channel.id, text, blocks });
    await db
      .insert(schema.slackMessages)
      .values({ kind: "conversation", objectId: conv.id, channelId: res.channel ?? channel.id, ts: res.ts, firstMessageId: msg.id })
      .onConflictDoNothing();
    return;
  }
  if (thread.firstMessageId === msg.id) return;
  // Reply in the thread as the author (needs chat:write.customize for the name/icon).
  let username = "Nookling";
  let icon: string | undefined;
  let label = "";
  if (msg.authorType === "contact" && msg.authorContactId) {
    const c = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, msg.authorContactId) });
    username = c ? contactDisplayName(c) : "Customer";
    icon = absolute(c?.avatarUrl);
    label = "Customer reply";
  } else if (msg.authorType === "agent" && msg.authorUserId) {
    const u = await db.query.users.findFirst({ where: eq(schema.users.id, msg.authorUserId) });
    username = u?.name ?? "Teammate";
    icon = absolute(u?.avatarUrl);
    label = "Replied in Nookling";
  } else if (msg.authorType === "bot") {
    label = "Automated reply";
  }
  const text = messageText(msg) || "_(empty message)_";
  await postMessage(install, {
    channel: thread.channelId,
    thread_ts: thread.ts,
    text: `${username}: ${excerpt(msg.body, 200)}`,
    blocks: [section(text), context(label)],
    username: username.slice(0, 80),
    ...(icon?.startsWith("https://") ? { icon_url: icon } : {}),
  });
}

onMessageCreated((msg, conv) => {
  if (!isReply(msg) || fromSlack.getStore()) return;
  const i = cachedInstall();
  if (i === null || (i && !i.botToken)) return;
  void serial(`conversation:${conv.id}`, () => onConversationMessage(msg, conv));
});

/** Re-render a conversation's root message after it was closed, reopened or assigned. */
export async function refreshConversationRoot(conversationId: string) {
  const install = await connected();
  const thread = install && (await findThread("conversation", conversationId));
  if (!install || !thread) return;
  const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, conversationId) });
  if (!conv) return;
  const first = thread.firstMessageId ? await db.query.messages.findFirst({ where: eq(schema.messages.id, thread.firstMessageId) }) : null;
  const { text, blocks } = await conversationMessage(conv, first ?? null);
  await slackCall("chat.update", { channel: thread.channelId, ts: thread.ts, text, blocks }, { token: install.botToken });
}

/* ───────────── Other events (via the webhook event emitter) ───────────── */

type Data = Record<string, any>; // webhook payload `data` (shapes from services/api/serializers.ts)

const KIND_FOR: Partial<Record<EventType, SlackEventKind>> = {
  "ticket.created": "ticket",
  "feedback.post_created": "post",
  "feedback.comment_created": "comment",
  "status.incident_created": "incident",
  "status.incident_updated": "incident",
  "status.incident_resolved": "incident",
  "changelog.entry_published": "changelog",
};
const ROOT_REFRESH = new Set<EventType>(["conversation.closed", "conversation.reopened", "conversation.assigned"]);

const name = (a: { name?: string | null; email?: string | null } | null | undefined) => a?.name || a?.email?.split("@")[0] || "Someone";

async function ticketMessage(d: Data) {
  const t = d.ticket;
  const contact = t.contact_id ? await db.query.contacts.findFirst({ where: eq(schema.contacts.id, t.contact_id) }) : null;
  const type = t.ticket_type?.name ?? "Ticket";
  return {
    text: `New ticket #${t.number}: ${t.title}`,
    blocks: [
      section(`*New ${t.category === "back_office" ? "back-office " : ""}ticket* #${t.number}: *${esc(t.title)}*`),
      context(esc(type), contact ? `For ${esc(contactDisplayName(contact))}` : "", "Submitted"),
      actions(linkButton("Open ticket", adminUrl(`/inbox/all/${t.id}`))),
    ],
  };
}

async function postMessageFor(d: Data) {
  const p = d.post;
  const board = p.board_id ? await db.query.boards.findFirst({ where: eq(schema.boards.id, p.board_id) }) : null;
  const body = p.body ? toMrkdwn(p.body, 600) : "";
  return {
    text: `New feedback: ${p.title}`,
    blocks: [
      section(`*New feedback* in ${esc(board?.name ?? "a board")}: *<${p.url}|${esc(p.title)}>*`),
      ...(body ? [section(quote(body))] : []),
      context(`By ${esc(name(p.author))}`, p.approved === false ? "Waiting for approval" : ""),
      actions(linkButton("View post", p.url)),
    ],
  };
}

function commentMessage(d: Data) {
  const { post: p, comment: m } = d;
  return {
    text: `New comment on ${p.title}`,
    blocks: [
      section(`*${esc(name(m.author))}* ${m.is_internal ? "left an internal comment" : "commented"} on *<${p.url}|${esc(p.title)}>*`),
      section(quote(toMrkdwn(m.body || "", 1200))),
      actions(linkButton("View comment", p.url)),
    ],
  };
}

const IMPACT: Record<string, string> = { none: "No impact", minor: "Minor", major: "Major", critical: "Critical", maintenance: "Maintenance" };
const STATUS = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");

function incidentRoot(i: Data) {
  const latest = i.updates?.at(-1);
  return {
    text: `${i.is_maintenance ? "Maintenance" : "Incident"}: ${i.title} (${STATUS(i.status)})`,
    blocks: [
      section(`*${i.is_maintenance ? "Scheduled maintenance" : "Incident"}:* *<${i.url}|${esc(i.title)}>*`),
      ...(latest?.body ? [section(quote(toMrkdwn(latest.body, 1200)))] : []),
      context(STATUS(i.status), IMPACT[i.impact] ?? i.impact, i.components?.length ? `Affects ${i.components.map((c: Data) => esc(c.name)).join(", ")}` : ""),
      actions(linkButton("Status page", i.url), linkButton("Manage incident", adminUrl(`/status/incidents/${i.id}`), "open_admin")),
    ],
  };
}

function incidentUpdate(i: Data) {
  const latest = i.updates?.at(-1);
  return {
    text: `${STATUS(i.status)}: ${latest?.body ? excerpt(latest.body, 200) : i.title}`,
    blocks: [section(`*${STATUS(i.status)}*${latest?.body ? `\n${toMrkdwn(latest.body, 2000)}` : ""}`)],
  };
}

function entryMessage(d: Data) {
  const e = d.entry;
  return {
    text: `Changelog: ${e.title}`,
    blocks: [
      section(`*New in the changelog:* *<${e.url}|${esc(e.title)}>*`),
      ...(e.body ? [section(toMrkdwn(excerpt(e.body, 400), 600))] : []),
      ...(e.categories?.length ? [context(e.categories.map(esc).join(" · "))] : []),
      actions(linkButton("Read the update", e.url)),
    ],
  };
}

async function handleIncident(install: Connected, channel: { id: string }, type: EventType, i: Data) {
  const thread = await findThread("incident", i.id);
  if (type === "status.incident_created" || !thread) {
    const root = incidentRoot(i);
    const res = await postMessage(install, { channel: channel.id, ...root });
    await db
      .insert(schema.slackMessages)
      .values({ kind: "incident", objectId: i.id, channelId: res.channel ?? channel.id, ts: res.ts })
      .onConflictDoUpdate({ target: [schema.slackMessages.kind, schema.slackMessages.objectId], set: { channelId: res.channel ?? channel.id, ts: res.ts } });
    return;
  }
  await postMessage(install, { channel: thread.channelId, thread_ts: thread.ts, ...incidentUpdate(i), reply_broadcast: type === "status.incident_resolved" });
  await slackCall("chat.update", { channel: thread.channelId, ts: thread.ts, ...incidentRoot(i) }, { token: install.botToken }).catch(recordError);
}

async function handleEvent(type: EventType, data: Data) {
  if (ROOT_REFRESH.has(type)) {
    if (data.conversation?.id) await serial(`conversation:${data.conversation.id}`, () => refreshConversationRoot(data.conversation.id));
    return;
  }
  const kind = KIND_FOR[type];
  const install = await connected();
  const channel = kind && install?.channels[kind];
  if (!install || !kind || !channel) return;
  switch (kind) {
    case "ticket":
      return void (await postMessage(install, { channel: channel.id, ...(await ticketMessage(data)) }));
    case "post":
      return void (await postMessage(install, { channel: channel.id, ...(await postMessageFor(data)) }));
    case "comment":
      return void (await postMessage(install, { channel: channel.id, ...commentMessage(data) }));
    case "changelog":
      return void (await postMessage(install, { channel: channel.id, ...entryMessage(data) }));
    case "incident":
      return void (await serial(`incident:${data.incident.id}`, () => handleIncident(install, channel, type, data.incident)));
  }
}

onEvent({
  wants: (type) => {
    const i = cachedInstall();
    if (i === undefined) return Boolean(KIND_FOR[type] || ROOT_REFRESH.has(type)); // not loaded yet: let handle() decide
    if (!i?.botToken) return false;
    if (ROOT_REFRESH.has(type)) return Boolean(i.channels.conversation);
    const kind = KIND_FOR[type];
    return Boolean(kind && i.channels[kind]);
  },
  handle: (type, data) => handleEvent(type, data).catch(recordError),
});

/** "Send test message" on the settings page. */
export async function sendTestMessage(channelId: string) {
  const install = await connected();
  if (!install) throw new Error("Slack isn't connected");
  return postMessage(install, {
    channel: channelId,
    text: "Nookling is connected to this channel.",
    blocks: [
      section(":wave: *Nookling is connected.* Notifications you route to this channel will appear here."),
      context(`Sent from <${adminUrl("/settings/integrations/slack")}|Settings → Integrations → Slack>`),
    ],
  });
}
