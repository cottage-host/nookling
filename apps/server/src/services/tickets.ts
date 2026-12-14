import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { db, schema } from "../db/index.js";
import type { TicketAttributeDef, TicketStateLabel } from "../db/schema.js";
import { badRequest } from "../lib/errors.js";
import { getSetting } from "../lib/settings.js";
import { newMessageId, queueEmail } from "./email.js";
import { brandName, threadHeaders, threadIds } from "./email/outbound.js";
import { mailboxForConversation } from "./email/mailboxes.js";
import { publish } from "../lib/realtime.js";
import { contactDisplayName } from "./contacts.js";
import {
  TICKET_STATES,
  addMessage,
  createConversation,
  isCustomerTicket,
  isInternalTicket,
  isTracker,
  onConversationUpdated,
  stateLabel,
  updateConversation,
  type Conversation,
  type TicketState,
} from "./conversations.js";
import { emitTicketCreated } from "./webhooks/events.js";

/**
 * Tickets, Intercom style. A ticket is a conversation with a ticket type, a
 * state, a title and typed attributes, so the whole inbox (assignment, notes,
 * replies, email) keeps working on it.
 *  - customer tickets are visible to the contact in the messenger and state
 *    changes are announced to them (thread event + email);
 *  - back-office tickets are internal: every message is a note and nothing is
 *    ever published or emailed to the contact. They may link to the customer
 *    conversation they were opened from.
 *  - tracker tickets are internal too, and have no contact: one issue (a bug, an
 *    outage) linked to every conversation and customer ticket it affects. When a
 *    tracker changes state, each linked thread gets a note, and the team can move
 *    the linked customer tickets along or reply to all of those customers at once.
 */

export type TicketType = typeof schema.ticketTypes.$inferSelect;

const stateLabelSchema = z.object({
  label: z.string().trim().max(40).default(""),
  customerLabel: z.string().trim().max(40).default(""),
  notify: z.boolean().default(true),
});
export const statesSchema = z.partialRecord(z.enum(TICKET_STATES), stateLabelSchema);

/** Keep only wording that differs from the defaults' emptiness: blank labels fall back to the defaults. */
export function normalizeStates(states: z.infer<typeof statesSchema> | null | undefined) {
  if (!states) return null;
  const out: Partial<Record<TicketState, TicketStateLabel>> = {};
  for (const k of TICKET_STATES) if (states[k]) out[k] = states[k]!;
  return out;
}

/** Every state's wording on a type, defaults filled in (for the settings page and the inbox). */
export const statesDTO = (t: Pick<TicketType, "states"> | undefined) =>
  Object.fromEntries(TICKET_STATES.map((k) => [k, stateLabel(t, k)])) as Record<TicketState, TicketStateLabel>;

export const attributeDefSchema = z.object({
  id: z.string().min(1).max(40).optional(),
  name: z.string().trim().min(1, "Give the field a name").max(80),
  type: z.enum(["text", "long_text", "number", "list", "boolean", "date"]),
  options: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  required: z.boolean().default(false),
  visibleToCustomer: z.boolean().default(true),
  customerCanEdit: z.boolean().default(false),
});

/** Give new fields stable ids; keep list options only on list fields; "can fill in" implies visible. */
export function normalizeAttributeDefs(defs: z.infer<typeof attributeDefSchema>[]): TicketAttributeDef[] {
  const seen = new Set<string>();
  return defs.map((d) => {
    let id = d.id && !seen.has(d.id) ? d.id : nanoid(8);
    while (seen.has(id)) id = nanoid(8);
    seen.add(id);
    if (d.type === "list" && !d.options?.length) throw badRequest(`Add at least one option to the list field "${d.name}"`);
    return {
      id,
      name: d.name,
      type: d.type,
      ...(d.type === "list" ? { options: [...new Set(d.options)] } : {}),
      required: d.required,
      visibleToCustomer: d.visibleToCustomer || d.customerCanEdit,
      customerCanEdit: d.customerCanEdit,
    };
  });
}

const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === "string" && !v.trim());

/**
 * Coerce and validate attribute values against a type's fields.
 * mode "customer": only fields the customer can fill in are accepted.
 * `requireAll`: enforce required fields (on create/convert); updates may leave them as they are.
 */
export function validateAttributes(type: TicketType, input: Record<string, unknown> | undefined, opts: { mode: "agent" | "customer"; requireAll: boolean; base?: Record<string, unknown> }) {
  const out: Record<string, unknown> = { ...(opts.base ?? {}) };
  const raw = input ?? {};
  for (const f of type.attributes) {
    if (opts.mode === "customer" && !f.customerCanEdit) continue;
    if (!(f.id in raw)) continue;
    const v = raw[f.id];
    if (isEmpty(v)) {
      delete out[f.id];
      continue;
    }
    switch (f.type) {
      case "text":
      case "long_text": {
        const s = String(v).trim();
        if (s.length > (f.type === "text" ? 500 : 20_000)) throw badRequest(`"${f.name}" is too long`);
        out[f.id] = s;
        break;
      }
      case "number": {
        const n = typeof v === "number" ? v : Number(String(v).trim());
        if (!Number.isFinite(n)) throw badRequest(`"${f.name}" must be a number`);
        out[f.id] = n;
        break;
      }
      case "boolean":
        out[f.id] = v === true || v === "true";
        break;
      case "date": {
        const s = String(v);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(new Date(s).getTime())) throw badRequest(`"${f.name}" must be a date like 2026-01-31`);
        out[f.id] = s;
        break;
      }
      case "list": {
        const s = String(v);
        if (!f.options?.includes(s)) throw badRequest(`Choose one of the options for "${f.name}"`);
        out[f.id] = s;
        break;
      }
    }
  }
  if (opts.requireAll) {
    for (const f of type.attributes) {
      if (!f.required || (opts.mode === "customer" && !f.customerCanEdit)) continue;
      if (f.type === "boolean") continue;
      if (isEmpty(out[f.id])) throw badRequest(`Fill in "${f.name}"`);
    }
  }
  return out;
}

/** Title fallback: the first filled-in text field, else the type name. */
export function deriveTitle(type: TicketType, attrs: Record<string, unknown>, title?: string | null) {
  if (title?.trim()) return title.trim().slice(0, 300);
  const f = type.attributes.find((a) => a.type === "text" && typeof attrs[a.id] === "string" && attrs[a.id]);
  return f ? String(attrs[f.id]).slice(0, 300) : type.name;
}

/* ───────────── DTOs ───────────── */

export const ticketTypeDTO = (t: TicketType) => ({
  id: t.id,
  name: t.name,
  icon: t.icon,
  description: t.description,
  category: t.category,
  customerCanCreate: t.customerCanCreate,
  attributes: t.attributes,
  states: statesDTO(t),
  archived: t.archived,
  position: t.position,
});

/** Customer-facing type: only fields the customer can see. */
export const publicTicketTypeDTO = (t: TicketType) => ({
  id: t.id,
  name: t.name,
  icon: t.icon,
  description: t.description,
  customerCanCreate: t.customerCanCreate && !t.archived,
  attributes: t.attributes
    .filter((a) => a.visibleToCustomer || a.customerCanEdit)
    .map((a) => ({ id: a.id, name: a.name, type: a.type, options: a.options, required: a.required, customerCanEdit: a.customerCanEdit })),
});

export async function ticketTypesById(ids: (string | null | undefined)[]) {
  const unique = [...new Set(ids.filter(Boolean))] as string[];
  const rows = unique.length ? await db.select().from(schema.ticketTypes).where(inArray(schema.ticketTypes.id, unique)) : [];
  return new Map(rows.map((r) => [r.id, r]));
}

/** Ticket fields of a conversation for the team. */
export function ticketDTO(conv: Conversation, type: TicketType | undefined) {
  if (!conv.ticketTypeId && !conv.ticketState) return null;
  return {
    typeId: conv.ticketTypeId,
    type: type ? { id: type.id, name: type.name, icon: type.icon, category: type.category } : null,
    category: conv.ticketCategory ?? "customer",
    state: (conv.ticketState ?? "submitted") as TicketState,
    stateLabel: stateLabel(type, (conv.ticketState ?? "submitted") as TicketState).label,
    title: conv.ticketTitle ?? type?.name ?? "Ticket",
    attributes: conv.ticketAttributes ?? {},
    createdAt: conv.ticketCreatedAt ?? conv.createdAt,
    linkedConversationId: conv.linkedConversationId,
  };
}

/** Ticket fields for the contact: customer tickets only, visible attributes only, as name/value pairs. */
export function publicTicketDTO(conv: Conversation, type: TicketType | undefined) {
  if (!isCustomerTicket(conv)) return null;
  const state = (conv.ticketState ?? "submitted") as TicketState;
  const attrs = conv.ticketAttributes ?? {};
  return {
    number: conv.number,
    title: conv.ticketTitle ?? type?.name ?? "Ticket",
    state,
    stateLabel: stateLabel(type, state).customerLabel,
    /** What the customer sees for every state, for the progress steps. */
    stateLabels: Object.fromEntries(TICKET_STATES.map((k) => [k, stateLabel(type, k).customerLabel])) as Record<TicketState, string>,
    type: type ? { id: type.id, name: type.name, icon: type.icon } : null,
    attributes: (type?.attributes ?? [])
      .filter((a) => a.visibleToCustomer && !isEmpty(attrs[a.id]))
      .map((a) => ({ id: a.id, name: a.name, type: a.type, value: attrs[a.id] })),
    createdAt: conv.ticketCreatedAt ?? conv.createdAt,
  };
}

/* ───────────── creation ───────────── */

export async function getUsableType(typeId: string) {
  const type = await db.query.ticketTypes.findFirst({ where: eq(schema.ticketTypes.id, typeId) });
  if (!type || type.archived) throw badRequest("Choose a ticket type");
  return type;
}

const ticketCreatedEvent = (type: TicketType, title: string) => ({
  body: `Ticket created: ${title}`,
  event: { kind: "ticket_created", typeName: type.name, icon: type.icon, title },
});

/** Turn an existing conversation into a customer ticket (or re-type it). */
export async function convertToTicket(
  conv: Conversation,
  type: TicketType,
  input: { title?: string | null; attributes?: Record<string, unknown> },
  actorUserId: string | null,
  /** Workflows can't fill in required attributes; a teammate completes them later. */
  opts: { requireAll?: boolean; workflow?: string } = {},
) {
  if (type.category !== "customer") throw badRequest("Conversations can only become customer tickets. Create a back-office ticket instead.");
  const attributes = validateAttributes(type, input.attributes, { mode: "agent", requireAll: opts.requireAll ?? true });
  const title = deriveTitle(type, attributes, input.title ?? conv.subject);
  const [updated] = await db
    .update(schema.conversations)
    .set({
      ticketTypeId: type.id,
      ticketCategory: "customer",
      ticketState: conv.ticketState ?? "submitted",
      ticketTitle: title,
      ticketAttributes: attributes,
      ticketCreatedAt: conv.ticketCreatedAt ?? new Date(),
      // The teammate who turned it into a ticket "created" the ticket (Created by you view).
      createdByUserId: conv.createdByUserId ?? actorUserId,
    })
    .where(eq(schema.conversations.id, conv.id))
    .returning();
  const ev = ticketCreatedEvent(type, title);
  await addMessage({ conversationId: conv.id, authorType: "system", authorUserId: actorUserId, body: ev.body, event: { ...ev.event, converted: true, ...(opts.workflow ? { workflow: opts.workflow } : {}) }, silent: true, isNote: false });
  if (!conv.ticketTypeId) emitTicketCreated(conv.id);
  return updated;
}

/**
 * New ticket. Customer tickets start a fresh messenger conversation with the contact;
 * back-office tickets are internal and may link to a customer conversation.
 */
export async function createTicket(input: {
  type: TicketType;
  /** Null for tracker tickets, which aren't about one customer. */
  contactId: string | null;
  title?: string | null;
  attributes?: Record<string, unknown>;
  mode: "agent" | "customer";
  actorUserId?: string | null;
  linkedConversationId?: string | null;
  /** Optional opening message (agent reply for customer tickets, note for back-office). */
  body?: string | null;
  /** Post the opening message as an internal note even on a customer ticket. */
  bodyIsNote?: boolean;
  /** Agent-created tickets: who owns it. Undefined means the creating agent. */
  assigneeId?: string | null;
  teamAssigneeId?: string | null;
}) {
  const { type } = input;
  if (type.category === "tracker" ? input.contactId : !input.contactId) throw badRequest(type.category === "tracker" ? "Tracker tickets aren't for one customer" : "Choose who the ticket is for");
  const internal = type.category !== "customer";
  const attributes = validateAttributes(type, input.attributes, { mode: input.mode, requireAll: true });
  const title = deriveTitle(type, attributes, input.title);
  const conv = await createConversation({
    contactId: input.contactId,
    channel: "chat",
    subject: title,
    assigneeId: input.mode === "agent" ? (input.assigneeId === undefined ? (input.actorUserId ?? null) : input.assigneeId) : null,
    teamAssigneeId: input.teamAssigneeId ?? null,
    createdByUserId: input.mode === "agent" ? (input.actorUserId ?? null) : null,
    ticket: {
      ticketTypeId: type.id,
      ticketCategory: type.category,
      ticketState: "submitted",
      ticketTitle: title,
      ticketAttributes: attributes,
      linkedConversationId: input.linkedConversationId ?? null,
    },
  });
  const ev = ticketCreatedEvent(type, title);
  const now = new Date();
  // Customer-created tickets wait on the team, like a new message would.
  await db
    .update(schema.conversations)
    .set({ lastMessagePreview: title, lastMessageAt: now, ...(input.mode === "customer" ? { waitingSince: now, contactLastReadAt: now } : {}) })
    .where(eq(schema.conversations.id, conv.id));
  await addMessage({
    conversationId: conv.id,
    authorType: "system",
    authorUserId: input.actorUserId ?? null,
    authorContactId: input.mode === "customer" ? input.contactId : null,
    body: ev.body,
    event: ev.event,
    silent: true,
    isNote: internal,
  });
  if (input.body?.trim() && input.actorUserId)
    await addMessage({ conversationId: conv.id, authorType: "agent", authorUserId: input.actorUserId, body: input.body.trim(), isNote: internal || !!input.bodyIsNote });

  if (input.linkedConversationId) {
    await addMessage({
      conversationId: input.linkedConversationId,
      authorType: "system",
      authorUserId: input.actorUserId ?? null,
      body: `Back-office ticket #${conv.number} created: ${title}`,
      event: { kind: "ticket_linked", ticketId: conv.id, number: conv.number, title, icon: type.icon },
      silent: true,
      isNote: true,
    });
  }
  emitTicketCreated(conv.id);
  return (await db.query.conversations.findFirst({ where: eq(schema.conversations.id, conv.id) }))!;
}

/* ───────────── state change email ───────────── */

/** Customer tickets: email the contact when the state changes (threaded with the conversation). */
async function emailStateChange(conv: Conversation, change: Record<string, unknown>) {
  if (!change.ticketState || !isCustomerTicket(conv) || conv.ticketState !== change.ticketState || !conv.contactId) return;
  const state = conv.ticketState as TicketState;
  const type = conv.ticketTypeId ? await db.query.ticketTypes.findFirst({ where: eq(schema.ticketTypes.id, conv.ticketTypeId) }) : undefined;
  // The type can keep a state quiet: it still shows in the messenger, but no email goes out.
  if (!stateLabel(type, state).notify) return;
  const contact = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, conv.contactId) });
  if (!contact?.email || contact.blocked) return;
  const mailbox = await mailboxForConversation(conv);
  const [brand, ws] = await Promise.all([brandName(mailbox), getSetting("workspace")]);
  const label = stateLabel(type, state).customerLabel;
  const lines: Record<TicketState, string> = {
    submitted: "We've received your ticket and will get to it soon.",
    in_progress: "We're working on your ticket.",
    waiting_on_customer: "We need a little more information from you. Reply to this email to answer.",
    resolved: "Your ticket has been resolved. If something still isn't right, reply to this email and we'll pick it up again.",
  };
  const messageId = newMessageId(mailbox?.address);
  let threadId = conv.emailThreadId;
  if (!threadId) {
    threadId = messageId;
    await db.update(schema.conversations).set({ emailThreadId: messageId }).where(and(eq(schema.conversations.id, conv.id), isNull(schema.conversations.emailThreadId)));
  }
  const ids = threadId === messageId ? [] : await threadIds({ ...conv, emailThreadId: threadId });
  const footer = "Reply to this email to add to your ticket.";
  const markdown = [`**${conv.ticketTitle ?? "Your ticket"}** is now **${label}**.`, lines[state], `Ticket #${conv.number} with ${ws.name || brand}`].join("\n\n");
  await queueEmail({
    to: contact.email,
    subject: `${ids.length ? "Re: " : ""}${conv.ticketTitle ?? "Your ticket"}: ${label} [#${conv.number}]`,
    markdown,
    text: `${markdown}\n\n--\n${footer}`,
    footer,
    headers: threadHeaders(ids),
    messageId,
    fromName: brand,
    conversationId: conv.id,
    mailbox,
  });
}
onConversationUpdated(emailStateChange);

/* ───────────── seed ───────────── */

/** One default customer ticket type, like Intercom's starter. Idempotent. (The default tracker type comes from migration 0007.) */
export async function seedDefaultTicketTypes() {
  const existing = await db.select({ id: schema.ticketTypes.id }).from(schema.ticketTypes).where(eq(schema.ticketTypes.category, "customer")).limit(1);
  if (existing.length) return;
  await db.insert(schema.ticketTypes).values({
    name: "Support request",
    icon: "🎫",
    description: "Something we need to look into and get back to you about.",
    category: "customer",
    customerCanCreate: true,
    attributes: [
      { id: "summary", name: "Summary", type: "text", required: true, visibleToCustomer: true, customerCanEdit: true },
      { id: "details", name: "Details", type: "long_text", required: false, visibleToCustomer: true, customerCanEdit: true },
    ],
  });
}

export async function listTicketTypes(includeArchived = true) {
  return db
    .select()
    .from(schema.ticketTypes)
    .where(includeArchived ? undefined : eq(schema.ticketTypes.archived, false))
    .orderBy(asc(schema.ticketTypes.position), asc(schema.ticketTypes.createdAt));
}


/* ───────────── trackers ───────────── */

async function getConv(id: string) {
  return db.query.conversations.findFirst({ where: eq(schema.conversations.id, id) });
}

const contactName = async (contactId: string | null) => {
  if (!contactId) return null;
  const ct = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, contactId) });
  return ct ? contactDisplayName(ct) : null;
};

const touch = (...convs: Conversation[]) => {
  for (const c of convs) publish("team", { type: "conversation.updated", conversation: c });
};

/** Link a conversation or customer ticket to a tracker. Both threads get a note. No-op if already linked. */
export async function linkToTracker(trackerId: string, conversationId: string, actorUserId: string | null) {
  const [tracker, conv] = await Promise.all([getConv(trackerId), getConv(conversationId)]);
  if (!tracker || !isTracker(tracker)) throw badRequest("Choose a tracker ticket");
  if (!conv) throw badRequest("Conversation not found");
  if (isInternalTicket(conv)) throw badRequest("Link a customer conversation or ticket to the tracker");
  const inserted = await db
    .insert(schema.trackerLinks)
    .values({ trackerId, conversationId, createdByUserId: actorUserId })
    .onConflictDoNothing()
    .returning();
  if (!inserted.length) return;
  const type = tracker.ticketTypeId ? await db.query.ticketTypes.findFirst({ where: eq(schema.ticketTypes.id, tracker.ticketTypeId) }) : undefined;
  const title = tracker.ticketTitle ?? "Tracker";
  await addMessage({
    conversationId: conv.id,
    authorType: "system",
    authorUserId: actorUserId,
    body: `Linked to tracker #${tracker.number}: ${title}`,
    event: { kind: "tracker_linked", trackerId, number: tracker.number, title, icon: type?.icon ?? "🐞" },
    silent: true,
    isNote: true,
  });
  const who = await contactName(conv.contactId);
  await addMessage({
    conversationId: tracker.id,
    authorType: "system",
    authorUserId: actorUserId,
    body: `Linked #${conv.number}${who ? ` from ${who}` : ""}`,
    event: { kind: "tracker_link_added", conversationId: conv.id, number: conv.number, title: conv.ticketTitle ?? conv.subject ?? null, contactName: who },
    silent: true,
    isNote: true,
  });
  touch(tracker, conv);
}

export async function unlinkFromTracker(trackerId: string, conversationId: string, actorUserId: string | null) {
  const removed = await db
    .delete(schema.trackerLinks)
    .where(and(eq(schema.trackerLinks.trackerId, trackerId), eq(schema.trackerLinks.conversationId, conversationId)))
    .returning();
  if (!removed.length) return;
  const [tracker, conv] = await Promise.all([getConv(trackerId), getConv(conversationId)]);
  if (!tracker || !conv) return;
  await addMessage({
    conversationId: conv.id,
    authorType: "system",
    authorUserId: actorUserId,
    body: `Unlinked from tracker #${tracker.number}`,
    event: { kind: "tracker_unlinked", trackerId, number: tracker.number, title: tracker.ticketTitle },
    silent: true,
    isNote: true,
  });
  await addMessage({
    conversationId: tracker.id,
    authorType: "system",
    authorUserId: actorUserId,
    body: `Unlinked #${conv.number}`,
    event: { kind: "tracker_link_removed", conversationId: conv.id, number: conv.number },
    silent: true,
    isNote: true,
  });
  touch(tracker, conv);
}

/** Conversations and customer tickets linked to a tracker, newest link first. */
export async function linkedToTracker(trackerId: string) {
  const rows = await db
    .select({ conv: schema.conversations })
    .from(schema.trackerLinks)
    .innerJoin(schema.conversations, eq(schema.conversations.id, schema.trackerLinks.conversationId))
    .where(eq(schema.trackerLinks.trackerId, trackerId))
    .orderBy(desc(schema.trackerLinks.createdAt));
  return rows.map((r) => r.conv);
}

/** Trackers a conversation is linked to. */
export async function trackersFor(conversationId: string) {
  const rows = await db
    .select({ conv: schema.conversations })
    .from(schema.trackerLinks)
    .innerJoin(schema.conversations, eq(schema.conversations.id, schema.trackerLinks.trackerId))
    .where(eq(schema.trackerLinks.conversationId, conversationId))
    .orderBy(desc(schema.trackerLinks.createdAt));
  return rows.map((r) => r.conv);
}

/** Move every linked customer ticket to a state (Intercom prompts for this after a tracker changes). Returns how many moved. */
export async function setLinkedTicketsState(trackerId: string, state: TicketState, actorUserId: string) {
  let n = 0;
  for (const conv of await linkedToTracker(trackerId)) {
    if (!isCustomerTicket(conv) || conv.ticketState === state) continue;
    await updateConversation(conv.id, { ticketState: state }, { userId: actorUserId });
    n++;
  }
  return n;
}

/** Reply to every customer linked to a tracker, in each of their own threads. Returns how many got it. */
export async function replyToLinked(trackerId: string, body: string, actorUserId: string, opts: { close?: boolean } = {}) {
  let n = 0;
  for (const conv of await linkedToTracker(trackerId)) {
    if (isInternalTicket(conv) || conv.spam) continue;
    await addMessage({ conversationId: conv.id, authorType: "agent", authorUserId: actorUserId, body, keepClosed: opts.close });
    if (opts.close && conv.status !== "closed") await updateConversation(conv.id, { status: "closed" }, { userId: actorUserId });
    n++;
  }
  return n;
}

/** A tracker changed state: say so in every linked thread, as a note for the team. */
onConversationUpdated(async (conv, change, actor) => {
  if (!isTracker(conv) || !change.ticketState || conv.ticketState !== change.ticketState) return;
  const type = conv.ticketTypeId ? await db.query.ticketTypes.findFirst({ where: eq(schema.ticketTypes.id, conv.ticketTypeId) }) : undefined;
  const label = stateLabel(type, conv.ticketState as TicketState).label;
  for (const linked of await linkedToTracker(conv.id)) {
    await addMessage({
      conversationId: linked.id,
      authorType: "system",
      authorUserId: actor.userId ?? null,
      body: `Tracker #${conv.number} moved to ${label}`,
      event: { kind: "tracker_state", trackerId: conv.id, number: conv.number, title: conv.ticketTitle, to: conv.ticketState, label },
      silent: true,
      isNote: true,
    });
    touch(linked);
  }
});
