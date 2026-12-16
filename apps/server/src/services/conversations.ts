import { and, asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import type { TicketStateLabel } from "../db/schema.js";
import { publish } from "../lib/realtime.js";
import { excerpt } from "../lib/markdown.js";
import { publicUser } from "../lib/auth.js";
import { contactDisplayName } from "./contacts.js";
import { getSetting } from "../lib/settings.js";
import { emitConversationChanges, emitConversationCreated, emitTicketStateChanged } from "./webhooks/events.js";

/**
 * The shared conversation pipeline. Every channel (messenger, email, portal)
 * and the agent inbox create conversations and messages through here so that
 * conversation state, realtime events and hooks (email delivery, offline
 * follow-up) stay consistent.
 */

export type Conversation = typeof schema.conversations.$inferSelect;
type TicketTypeRow = typeof schema.ticketTypes.$inferSelect;
export type Message = typeof schema.messages.$inferSelect;
export type Attachment = Message["attachments"][number];

export type AuthorInfo = { type: Message["authorType"]; id: string | null; name: string; avatarUrl: string | null; /** The AI agent. */ ai?: boolean };

/** Public JSON shape of a message, with its author resolved. */
export type MessageDTO = {
  id: string;
  conversationId: string;
  body: string;
  isNote: boolean;
  attachments: (Attachment & { url: string })[];
  event: Record<string, unknown> | null;
  createdAt: Date;
  author: AuthorInfo;
  channel?: "email" | null;
  quickReplies: string[] | null;
};

export const TICKET_STATES = ["submitted", "in_progress", "waiting_on_customer", "resolved"] as const;
export type TicketState = (typeof TICKET_STATES)[number];
/**
 * Default wording for the team and for the customer (Intercom shows customers friendlier wording).
 * Each ticket type can rename them and choose which ones email the customer (ticketTypes.states).
 */
export const TICKET_STATE_LABELS: Record<TicketState, TicketStateLabel> = {
  submitted: { label: "Submitted", customerLabel: "Submitted", notify: true },
  in_progress: { label: "In progress", customerLabel: "In progress", notify: true },
  waiting_on_customer: { label: "Waiting on customer", customerLabel: "Waiting on you", notify: true },
  resolved: { label: "Resolved", customerLabel: "Resolved", notify: true },
};

/** A state's wording on a ticket type, falling back to the defaults. */
export function stateLabel(type: Pick<TicketTypeRow, "states"> | null | undefined, state: TicketState): TicketStateLabel {
  const custom = type?.states?.[state];
  const d = TICKET_STATE_LABELS[state];
  return { label: custom?.label?.trim() || d.label, customerLabel: custom?.customerLabel?.trim() || d.customerLabel, notify: custom?.notify ?? d.notify };
}

async function typeOf(conv: Pick<Conversation, "ticketTypeId">) {
  return conv.ticketTypeId ? db.query.ticketTypes.findFirst({ where: eq(schema.ticketTypes.id, conv.ticketTypeId) }) : undefined;
}

/** The event (and its text) for a ticket moving between states, worded for the ticket's type. */
function stateEvent(type: TicketTypeRow | undefined, from: TicketState | null, to: TicketState) {
  const l = stateLabel(type, to);
  return {
    body: `Ticket moved to ${l.customerLabel}`,
    event: { kind: "ticket_state", from, to, label: l.label, customerLabel: l.customerLabel, fromLabel: from ? stateLabel(type, from).label : null },
  };
}

/** Back-office and tracker tickets are internal: everything in them is a note, and no customer ever sees them. */
export const isInternalTicket = (conv: Pick<Conversation, "ticketCategory">) => conv.ticketCategory === "back_office" || conv.ticketCategory === "tracker";
export const isTracker = (conv: Pick<Conversation, "ticketCategory">) => conv.ticketCategory === "tracker";
export const isCustomerTicket = (conv: Pick<Conversation, "ticketTypeId" | "ticketCategory">) => Boolean(conv.ticketTypeId) && conv.ticketCategory === "customer";

/** What the contact is told about a conversation in realtime events (never back-office fields). */
export const contactConversationPatch = (c: Conversation) => ({
  id: c.id,
  status: c.status,
  aiState: c.aiState,
  ...(isCustomerTicket(c) ? { ticketState: c.ticketState, ticketTitle: c.ticketTitle } : {}),
});

type MessageHook = (msg: Message, conv: Conversation) => void | Promise<void>;
const messageHooks: MessageHook[] = [];
/** Run after every message is stored (e.g. email delivery registers here). Hooks must not throw. */
export const onMessageCreated = (fn: MessageHook) => void messageHooks.push(fn);

export type Actor = { userId?: string | null; /** Name of the workflow making the change, shown in the timeline. */ workflow?: string };
type ConversationHook = (conv: Conversation, change: Record<string, unknown>, actor: Actor, before: Conversation) => void | Promise<void>;
const conversationHooks: ConversationHook[] = [];
export const onConversationUpdated = (fn: ConversationHook) => void conversationHooks.push(fn);

export async function resolveAuthors(msgs: (Pick<Message, "authorType" | "authorUserId" | "authorContactId"> & { ai?: boolean })[]) {
  const userIds = [...new Set(msgs.map((m) => m.authorUserId).filter(Boolean))] as string[];
  const contactIds = [...new Set(msgs.map((m) => m.authorContactId).filter(Boolean))] as string[];
  const [users, contacts] = await Promise.all([
    userIds.length ? db.select().from(schema.users).where(inArray(schema.users.id, userIds)) : [],
    contactIds.length ? db.select().from(schema.contacts).where(inArray(schema.contacts.id, contactIds)) : [],
  ]);
  const aiAgent = msgs.some((m) => (m as Partial<Message>).ai) ? (await getSetting("ai")).agent : null;
  // Workflow messages speak as the workspace, as their steps say.
  const ws = msgs.some((m) => m.authorType === "bot" && !m.ai) ? await getSetting("workspace") : null;
  return {
    workspace: ws ? { name: ws.name || "Bot", avatarUrl: ws.logoUrl || null } : null,
    users: new Map(users.map((u) => [u.id, u])),
    contacts: new Map(contacts.map((c) => [c.id, c])),
    aiAgent: aiAgent ? { name: aiAgent.name || "AI agent", avatarUrl: aiAgent.avatarUrl ?? null } : null,
  };
}

export function toMessageDTO(m: Message, authors: Awaited<ReturnType<typeof resolveAuthors>>): MessageDTO {
  let author: AuthorInfo;
  if (m.authorType === "agent" && m.authorUserId && authors.users.get(m.authorUserId)) {
    const u = authors.users.get(m.authorUserId)!;
    author = { type: "agent", ...publicUser(u) };
  } else if (m.authorType === "contact" && m.authorContactId && authors.contacts.get(m.authorContactId)) {
    const c = authors.contacts.get(m.authorContactId)!;
    author = { type: "contact", id: c.id, name: contactDisplayName(c), avatarUrl: c.avatarUrl };
  } else if (m.ai) {
    author = { type: "bot", id: "ai-agent", name: authors.aiAgent?.name ?? "AI agent", avatarUrl: authors.aiAgent?.avatarUrl ?? null, ai: true };
  } else {
    author = {
      type: m.authorType,
      id: null,
      name: m.authorType === "bot" ? (authors.workspace?.name ?? "Bot") : m.authorType === "agent" ? "Team member" : m.authorType === "contact" ? "Customer" : "System",
      avatarUrl: m.authorType === "bot" ? (authors.workspace?.avatarUrl ?? null) : null,
    };
  }
  return {
    id: m.id,
    conversationId: m.conversationId,
    body: m.body,
    isNote: m.isNote,
    attachments: m.attachments.map((a) => ({ ...a, url: `/api/uploads/${a.id}` })),
    event: m.event ?? null,
    createdAt: m.createdAt,
    author,
    channel: m.emailMessageId ? "email" : null,
    quickReplies: m.quickReplies?.length ? m.quickReplies : null,
  };
}

export async function messageDTOs(msgs: Message[]) {
  const authors = await resolveAuthors(msgs);
  return msgs.map((m) => toMessageDTO(m, authors));
}

export async function createConversation(input: {
  /** Null only for tracker tickets. */
  contactId: string | null;
  channel: Conversation["channel"];
  subject?: string | null;
  emailThreadId?: string | null;
  ticket?: Pick<Conversation, "ticketTypeId" | "ticketCategory" | "ticketState" | "ticketTitle" | "ticketAttributes" | "linkedConversationId">;
  assigneeId?: string | null;
  /** Teammate who started it from the inbox. */
  createdByUserId?: string | null;
  teamAssigneeId?: string | null;
  /** Team mailbox an email conversation arrived at. */
  mailboxId?: string | null;
  /** Arrives already marked as spam (e.g. inbound email flagged by the mail server): closed and hidden. */
  spam?: boolean;
}) {
  const [conv] = await db
    .insert(schema.conversations)
    .values({
      contactId: input.contactId,
      channel: input.channel,
      subject: input.subject ?? null,
      emailThreadId: input.emailThreadId ?? null,
      assigneeId: input.assigneeId ?? null,
      createdByUserId: input.createdByUserId ?? null,
      teamAssigneeId: input.teamAssigneeId ?? null,
      mailboxId: input.mailboxId ?? null,
      ...(input.spam ? { spam: true, status: "closed" as const, closedAt: new Date() } : {}),
      ...(input.ticket ? { ...input.ticket, ticketCreatedAt: new Date() } : {}),
    })
    .returning();
  if (!input.ticket) emitConversationCreated(conv.id);
  return conv;
}

/**
 * Store a message and update conversation state:
 *  - contact messages reopen snoozed/closed conversations and start the "waiting" clock
 *  - the first agent reply records first-response time
 *  - notes don't change state and are never sent to the contact
 * Publishes `message.created` to the team, the contact and the conversation topic.
 */
export async function addMessage(input: {
  conversationId: string;
  authorType: Message["authorType"];
  authorUserId?: string | null;
  authorContactId?: string | null;
  body: string;
  isNote?: boolean;
  attachments?: Attachment[];
  emailMessageId?: string | null;
  event?: Record<string, unknown> | null;
  /** Don't reopen/touch state (e.g. system events). */
  silent?: boolean;
  /** Reply buttons offered to the contact (agent replies only). */
  quickReplies?: string[] | null;
  /** An agent reply to a closed conversation reopens it, unless it's "Send and close". */
  keepClosed?: boolean;
  /** Written by the AI agent (authorType "bot"). */
  ai?: boolean;
}) {
  let conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, input.conversationId) });
  if (!conv) throw new Error("Conversation not found");
  // Back-office and tracker tickets are internal: everything in them stays a note, so it never reaches a contact.
  const isNote = isInternalTicket(conv) ? true : (input.isNote ?? false);
  // A teammate writing back to the customer reopens the conversation first, so the timeline reads
  // "reopened" then the reply. A ticket's state is separate and stays as it is, as in Intercom.
  if (input.authorType === "agent" && !isNote && !input.silent && !input.keepClosed && conv.status === "closed" && !conv.spam) {
    conv = await updateConversation(conv.id, { status: "open" }, { userId: input.authorUserId });
  }
  const now = new Date();
  const quickReplies = !isNote && (input.authorType === "agent" || input.authorType === "bot") && input.quickReplies?.length ? input.quickReplies.slice(0, 4) : null;
  const [msg] = await db
    .insert(schema.messages)
    .values({
      conversationId: conv.id,
      authorType: input.authorType,
      authorUserId: input.authorUserId ?? null,
      authorContactId: input.authorContactId ?? null,
      body: input.body,
      isNote,
      attachments: input.attachments ?? [],
      emailMessageId: input.emailMessageId ?? null,
      event: input.event ?? null,
      quickReplies,
      ai: input.ai ?? false,
      createdAt: now,
    })
    .returning();

  const patch: Partial<Conversation> = {};
  if (!input.silent && !msg.isNote && msg.authorType !== "system") {
    patch.lastMessageAt = now;
    patch.lastMessagePreview = excerpt(msg.body || (msg.attachments.length ? `📎 ${msg.attachments[0].filename}` : ""), 160);
    if (msg.authorType === "contact") {
      // Spam stays closed (and hidden) when the sender writes again.
      if (conv.status !== "open" && !conv.spam) {
        patch.status = "open";
        patch.snoozedUntil = null;
        patch.closedAt = null;
      }
      if (!conv.waitingSince) patch.waitingSince = now;
      patch.contactLastReadAt = now;
      // The customer answered: a ticket waiting on them is back with the team. A resolved ticket
      // stays resolved (the conversation reopens); a teammate decides whether to pick it up again.
      if (conv.ticketState === "waiting_on_customer") patch.ticketState = "in_progress";
    } else if (msg.authorType === "agent" || msg.authorType === "bot") {
      patch.waitingSince = null;
      if (msg.authorType === "agent" && !conv.firstResponseAt) patch.firstResponseAt = now;
      if (msg.authorType === "agent") patch.agentLastReadAt = now;
    }
  }
  let updated = conv;
  if (Object.keys(patch).length) {
    [updated] = await db.update(schema.conversations).set(patch).where(eq(schema.conversations.id, conv.id)).returning();
  }

  const [dto] = await messageDTOs([msg]);
  publish("team", { type: "message.created", conversationId: conv.id, message: dto, conversation: updated });
  // The conversation topic can be joined by the contact, so notes stay on the team topic.
  if (!msg.isNote) {
    publish(`conversation:${conv.id}`, { type: "message.created", conversationId: conv.id, message: dto });
    if (conv.contactId) publish(`contact:${conv.contactId}`, { type: "message.created", conversationId: conv.id, message: dto });
  }
  if (patch.ticketState && patch.ticketState !== conv.ticketState) {
    emitTicketStateChanged(conv.id, conv.ticketState);
    const ev = stateEvent(await typeOf(conv), conv.ticketState, patch.ticketState);
    await addMessage({ conversationId: conv.id, authorType: "system", body: ev.body, event: ev.event, silent: true, isNote: !isCustomerTicket(updated) });
    publish("team", { type: "conversation.updated", conversation: updated });
    if (!isInternalTicket(updated) && updated.contactId) publish(`contact:${updated.contactId}`, { type: "conversation.updated", conversation: contactConversationPatch(updated) });
  }

  for (const hook of messageHooks) {
    Promise.resolve(hook(msg, updated)).catch((err) => console.error("message hook failed", err));
  }
  return { message: msg, dto, conversation: updated };
}

/**
 * Change status/assignee/priority/snooze and log a system event message,
 * like Intercom's "Ann assigned this to Bob" / "Ann closed this conversation".
 */
export async function updateConversation(
  id: string,
  change: {
    status?: Conversation["status"];
    assigneeId?: string | null;
    priority?: boolean;
    snoozedUntil?: Date | null;
    subject?: string | null;
    ticketState?: TicketState;
    ticketTitle?: string;
    ticketAttributes?: Record<string, unknown>;
    /** Team inbox (null = no team). */
    teamAssigneeId?: string | null;
    /** Mark as spam (closes silently) or not spam (back to the inbox). */
    spam?: boolean;
  },
  actor: Actor = {},
) {
  const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, id) });
  if (!conv) throw new Error("Conversation not found");
  const patch: Partial<Conversation> = {};
  const events: Record<string, unknown>[] = [];
  /** Events the contact sees too (ticket state changes on customer tickets). */
  const publicEvents = new Set<Record<string, unknown>>();

  // The ticket's state is separate from whether its conversation is open or closed, as in Intercom:
  // resolving doesn't close it, and closing doesn't resolve it.
  if (conv.ticketTypeId && change.ticketState && change.ticketState !== conv.ticketState) {
    patch.ticketState = change.ticketState;
    const ev = stateEvent(await typeOf(conv), conv.ticketState, change.ticketState);
    events.push(ev.event);
    if (isCustomerTicket(conv)) publicEvents.add(ev.event);
  }
  if (conv.ticketTypeId && change.ticketTitle !== undefined && change.ticketTitle !== conv.ticketTitle) patch.ticketTitle = change.ticketTitle;
  if (conv.ticketTypeId && change.ticketAttributes !== undefined) patch.ticketAttributes = change.ticketAttributes;

  if (change.status && change.status !== conv.status) {
    patch.status = change.status;
    if (change.status === "closed") patch.closedAt = new Date();
    if (change.status !== "snoozed") patch.snoozedUntil = null;
    if (change.status === "snoozed") patch.snoozedUntil = change.snoozedUntil ?? new Date(Date.now() + 86400_000);
    events.push({ kind: change.status === "open" ? "reopened" : change.status, until: patch.snoozedUntil ?? null });
  }
  if (change.assigneeId !== undefined && change.assigneeId !== conv.assigneeId) {
    patch.assigneeId = change.assigneeId;
    events.push({ kind: change.assigneeId ? "assigned" : "unassigned", assigneeId: change.assigneeId });
  }
  if (change.priority !== undefined && change.priority !== conv.priority) {
    patch.priority = change.priority;
    events.push({ kind: change.priority ? "prioritized" : "deprioritized" });
  }
  if (change.teamAssigneeId !== undefined && change.teamAssigneeId !== conv.teamAssigneeId) {
    patch.teamAssigneeId = change.teamAssigneeId;
    const team = change.teamAssigneeId ? await db.query.teams.findFirst({ where: eq(schema.teams.id, change.teamAssigneeId) }) : null;
    const prev = !change.teamAssigneeId && conv.teamAssigneeId ? await db.query.teams.findFirst({ where: eq(schema.teams.id, conv.teamAssigneeId) }) : null;
    events.push(
      team
        ? { kind: "team_assigned", teamId: team.id, teamName: team.name, teamIcon: team.icon }
        : { kind: "team_unassigned", teamId: conv.teamAssigneeId, teamName: prev?.name ?? null },
    );
    // Round-robin: a new arrival in the team inbox goes to the next available member.
    const assigneeAfter = change.assigneeId !== undefined ? change.assigneeId : conv.assigneeId;
    if (team?.roundRobin && !assigneeAfter && !(change.spam ?? conv.spam)) {
      const next = await nextRoundRobinMember(team);
      if (next) {
        patch.assigneeId = next;
        events.push({ kind: "assigned", assigneeId: next, roundRobin: true, teamName: team.name });
      }
    }
  }
  if (change.spam !== undefined && change.spam !== conv.spam) {
    patch.spam = change.spam;
    // Spam closes silently (no "closed" event, no notifications); "Not spam" puts it back in the inbox.
    if (change.spam && conv.status !== "closed") {
      patch.status = "closed";
      patch.closedAt = new Date();
      patch.snoozedUntil = null;
    }
    if (!change.spam && (patch.status ?? conv.status) === "closed") {
      patch.status = "open";
      patch.closedAt = null;
    }
    events.push({ kind: change.spam ? "marked_spam" : "unmarked_spam" });
  }
  if (change.subject !== undefined) patch.subject = change.subject;
  if (!Object.keys(patch).length) return conv;

  const [updated] = await db.update(schema.conversations).set(patch).where(eq(schema.conversations.id, id)).returning();
  for (const event of events) {
    const body = event.kind === "ticket_state" ? `Ticket moved to ${String(event.customerLabel)}` : "";
    await addMessage({ conversationId: id, authorType: "system", authorUserId: actor.userId ?? null, body, event: actor.workflow ? { ...event, workflow: actor.workflow } : event, silent: true, isNote: !publicEvents.has(event) });
  }
  publish("team", { type: "conversation.updated", conversation: updated });
  if (!isInternalTicket(updated) && updated.contactId) publish(`contact:${updated.contactId}`, { type: "conversation.updated", conversation: contactConversationPatch(updated) });
  // Round-robin picks show up to hooks as an assignment (so the assignee gets notified).
  emitConversationChanges(conv, updated, patch);
  const hookChange = change.assigneeId === undefined && patch.assigneeId ? { ...change, assigneeId: patch.assigneeId } : change;
  for (const hook of conversationHooks) {
    Promise.resolve(hook(updated, hookChange, actor, conv)).catch((err) => console.error("conversation hook failed", err));
  }
  return updated;
}

/** Next available (not away) team member after the last one picked, in a stable order. */
async function nextRoundRobinMember(team: typeof schema.teams.$inferSelect) {
  const members = await db
    .select({ id: schema.users.id })
    .from(schema.teamMembers)
    .innerJoin(schema.users, eq(schema.users.id, schema.teamMembers.userId))
    .where(and(eq(schema.teamMembers.teamId, team.id), eq(schema.users.away, false)))
    .orderBy(asc(schema.users.createdAt), asc(schema.users.id));
  if (!members.length) return null;
  const last = members.findIndex((m) => m.id === team.lastAssignedUserId);
  const pick = members[(last + 1) % members.length].id;
  await db.update(schema.teams).set({ lastAssignedUserId: pick }).where(eq(schema.teams.id, team.id));
  return pick;
}

/** Contact opened the conversation: read receipt ("Seen") for agents. */
export async function markReadByContact(conversationId: string) {
  const now = new Date();
  const [conv] = await db.update(schema.conversations).set({ contactLastReadAt: now }).where(eq(schema.conversations.id, conversationId)).returning();
  if (conv) {
    publish("team", { type: "conversation.read", conversationId, by: "contact", at: now });
    publish(`conversation:${conversationId}`, { type: "conversation.read", conversationId, by: "contact", at: now });
  }
  return conv;
}

/** An agent opened the conversation. */
export async function markReadByAgent(conversationId: string) {
  const now = new Date();
  const [conv] = await db.update(schema.conversations).set({ agentLastReadAt: now }).where(eq(schema.conversations.id, conversationId)).returning();
  if (conv) publish(`contact:${conv.contactId}`, { type: "conversation.read", conversationId, by: "agent", at: now });
  return conv;
}
