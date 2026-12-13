import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { db, schema } from "../db/index.js";
import type { TicketAttributeDef } from "../db/schema.js";
import { badRequest } from "../lib/errors.js";
import { getSetting } from "../lib/settings.js";
import { newMessageId, queueEmail } from "./email.js";
import { brandName, threadHeaders, threadIds } from "./email/outbound.js";
import { mailboxForConversation } from "./email/mailboxes.js";
import {
  TICKET_STATE_LABELS,
  addMessage,
  createConversation,
  isCustomerTicket,
  onConversationUpdated,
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
 */

export type TicketType = typeof schema.ticketTypes.$inferSelect;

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
    stateLabel: TICKET_STATE_LABELS[state].customerLabel,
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
export async function convertToTicket(conv: Conversation, type: TicketType, input: { title?: string | null; attributes?: Record<string, unknown> }, actorUserId: string) {
  if (type.category !== "customer") throw badRequest("Conversations can only become customer tickets. Create a back-office ticket instead.");
  const attributes = validateAttributes(type, input.attributes, { mode: "agent", requireAll: true });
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
  await addMessage({ conversationId: conv.id, authorType: "system", authorUserId: actorUserId, body: ev.body, event: { ...ev.event, converted: true }, silent: true, isNote: false });
  if (!conv.ticketTypeId) emitTicketCreated(conv.id);
  return updated;
}

/**
 * New ticket. Customer tickets start a fresh messenger conversation with the contact;
 * back-office tickets are internal and may link to a customer conversation.
 */
export async function createTicket(input: {
  type: TicketType;
  contactId: string;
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
    isNote: type.category === "back_office",
  });
  if (input.body?.trim() && input.actorUserId)
    await addMessage({ conversationId: conv.id, authorType: "agent", authorUserId: input.actorUserId, body: input.body.trim(), isNote: type.category === "back_office" || !!input.bodyIsNote });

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
  if (!change.ticketState || !isCustomerTicket(conv) || conv.ticketState !== change.ticketState) return;
  const contact = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, conv.contactId) });
  if (!contact?.email || contact.blocked) return;
  const state = conv.ticketState as TicketState;
  const mailbox = await mailboxForConversation(conv);
  const [brand, ws] = await Promise.all([brandName(mailbox), getSetting("workspace")]);
  const label = TICKET_STATE_LABELS[state].customerLabel;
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

/** One default customer ticket type, like Intercom's starter. Idempotent. */
export async function seedDefaultTicketTypes() {
  const existing = await db.select({ id: schema.ticketTypes.id }).from(schema.ticketTypes).limit(1);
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

