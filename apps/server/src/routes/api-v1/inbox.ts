import { Hono } from "hono";
import { z } from "zod";
import { and, asc, eq, gte, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { publish } from "../../lib/realtime.js";
import { TICKET_STATES, addMessage, createConversation, updateConversation } from "../../services/conversations.js";
import { createTicket, getUsableType, listTicketTypes, validateAttributes } from "../../services/tickets.js";
import { findOrCreateContactByEmail } from "../../services/contacts.js";
import { emitContactCreated } from "../../services/webhooks/events.js";
import { contactWithCompaniesJSON, contactsWithCompaniesJSON } from "../../services/companies.js";
import {
  conversationJSON,
  conversationsJSON,
  messageJSON,
  messagesJSON,
  teammateJSON,
  ticketJSON,
  ticketTypeJSON,
  ticketsJSON,
} from "../../services/api/serializers.js";
import { applyPatch } from "../inbox.js";
import { ApiError, actingTeammate, input, invalid, isoDate, notFound, pager, type ApiEnv } from "./helpers.js";

/** Contacts, conversations, tickets, tags and teammates. */
export const inboxApi = new Hono<ApiEnv>();

const CT = schema.contacts;
const C = schema.conversations;
const author = { author_id: z.string().optional(), author_email: z.email().optional() };
const attributes = z.record(z.string(), z.unknown());

/* ───────────── Teammates ───────────── */

inboxApi.get("/teammates", async (c) => {
  const rows = await db.select().from(schema.users).orderBy(asc(schema.users.createdAt));
  return c.json({ data: rows.map(teammateJSON), next_cursor: null });
});

/* ───────────── Contacts ───────────── */

async function getContact(id: string) {
  const ct = await db.query.contacts.findFirst({ where: eq(CT.id, id) });
  if (!ct) throw notFound("Contact");
  return ct;
}

inboxApi.get("/contacts", async (c) => {
  const p = pager(c, CT.createdAt, CT.id);
  const conds: (SQL | undefined)[] = [p.where];
  const email = c.req.query("email");
  if (email) conds.push(eq(CT.email, email.trim().toLowerCase()));
  const externalId = c.req.query("external_id");
  if (externalId) conds.push(eq(CT.externalId, externalId));
  const since = isoDate(c.req.query("updated_since"), "updated_since");
  if (since) conds.push(gte(CT.updatedAt, since));
  const rows = await db.select().from(CT).where(and(...conds)).orderBy(...p.orderBy).limit(p.fetch);
  const page = p.page(rows, (r) => r);
  return c.json({ data: await contactsWithCompaniesJSON(page.data), next_cursor: page.next_cursor });
});

inboxApi.get("/contacts/:id", async (c) => c.json({ data: await contactWithCompaniesJSON(await getContact(c.req.param("id"))) }));

const contactFields = {
  name: z.string().trim().max(200).nullable().optional(),
  avatar_url: z.url().max(2000).nullable().optional(),
  /** Merged into existing attributes; a null value removes the key. */
  attributes: attributes.optional(),
};

const mergeAttrs = (base: Record<string, unknown>, patch: Record<string, unknown> | undefined) => {
  if (!patch) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
};

async function assertExternalIdFree(externalId: string | null | undefined, exceptId?: string) {
  if (!externalId) return;
  const other = await db.query.contacts.findFirst({ where: eq(CT.externalId, externalId), columns: { id: true } });
  if (other && other.id !== exceptId) throw new ApiError(409, "conflict", "Another contact already has that external_id");
}

/** Create, or update the contact with the same external_id (first) or email. */
inboxApi.post("/contacts", async (c) => {
  const body = await input(
    c,
    z
      .object({ email: z.email().optional(), external_id: z.string().trim().min(1).max(200).optional(), ...contactFields })
      .refine((v) => v.email || v.external_id, { message: "Pass email or external_id", path: ["email"] }),
  );
  const email = body.email?.trim().toLowerCase();
  let existing = body.external_id ? await db.query.contacts.findFirst({ where: eq(CT.externalId, body.external_id) }) : undefined;
  if (!existing && email) existing = await db.query.contacts.findFirst({ where: eq(CT.email, email) });
  if (existing) {
    if (body.external_id && existing.externalId && existing.externalId !== body.external_id)
      throw new ApiError(409, "conflict", "A contact with that email already has a different external_id");
    const [row] = await db
      .update(CT)
      .set({
        ...(email ? { email } : {}),
        ...(body.external_id ? { externalId: body.external_id } : {}),
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.avatar_url !== undefined ? { avatarUrl: body.avatar_url } : {}),
        attributes: mergeAttrs(existing.attributes, body.attributes),
        kind: "user",
      })
      .where(eq(CT.id, existing.id))
      .returning();
    return c.json({ data: await contactWithCompaniesJSON(row!) });
  }
  const [row] = await db
    .insert(CT)
    .values({
      email: email ?? null,
      externalId: body.external_id ?? null,
      name: body.name ?? null,
      avatarUrl: body.avatar_url ?? null,
      attributes: mergeAttrs({}, body.attributes),
      kind: "user",
    })
    .returning();
  emitContactCreated(row!.id);
  return c.json({ data: await contactWithCompaniesJSON(row!) }, 201);
});

inboxApi.patch("/contacts/:id", async (c) => {
  const ct = await getContact(c.req.param("id"));
  const body = await input(c, z.object({ email: z.email().nullable().optional(), external_id: z.string().trim().min(1).max(200).nullable().optional(), ...contactFields }));
  if (body.external_id) await assertExternalIdFree(body.external_id, ct.id);
  const [row] = await db
    .update(CT)
    .set({
      ...(body.email !== undefined ? { email: body.email?.trim().toLowerCase() ?? null } : {}),
      ...(body.external_id !== undefined ? { externalId: body.external_id } : {}),
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.avatar_url !== undefined ? { avatarUrl: body.avatar_url } : {}),
      attributes: mergeAttrs(ct.attributes, body.attributes),
    })
    .where(eq(CT.id, ct.id))
    .returning();
  return c.json({ data: await contactWithCompaniesJSON(row!) });
});

inboxApi.delete("/contacts/:id", async (c) => {
  const ct = await getContact(c.req.param("id"));
  await db.delete(CT).where(eq(CT.id, ct.id));
  return c.json({ data: { object: "contact", id: ct.id, deleted: true } });
});

/* ───────────── Conversations ───────────── */

async function getConversation(id: string, opts: { ticket?: boolean } = {}) {
  const conv = await db.query.conversations.findFirst({ where: eq(C.id, id) });
  if (!conv || (opts.ticket && !conv.ticketTypeId)) throw notFound(opts.ticket ? "Ticket" : "Conversation");
  return conv;
}

const bool = (v: string | undefined) => (v === undefined ? undefined : v === "true" || v === "1");

inboxApi.get("/conversations", async (c) => {
  const p = pager(c, C.createdAt, C.id);
  const q = z
    .object({
      status: z.enum(["open", "snoozed", "closed"]).optional(),
      assignee_id: z.string().optional(),
      team_id: z.string().optional(),
      contact_id: z.string().optional(),
      channel: z.enum(["chat", "email", "portal"]).optional(),
      ticket: z.enum(["true", "false"]).optional(),
      spam: z.enum(["true", "false"]).optional(),
      updated_since: z.string().optional(),
    })
    .parse(c.req.query());
  const conds: (SQL | undefined)[] = [p.where, eq(C.spam, bool(q.spam) ?? false)];
  if (q.status) conds.push(eq(C.status, q.status));
  if (q.assignee_id) conds.push(q.assignee_id === "none" ? isNull(C.assigneeId) : eq(C.assigneeId, q.assignee_id));
  if (q.team_id) conds.push(q.team_id === "none" ? isNull(C.teamAssigneeId) : eq(C.teamAssigneeId, q.team_id));
  if (q.contact_id) conds.push(eq(C.contactId, q.contact_id));
  if (q.channel) conds.push(eq(C.channel, q.channel));
  if (q.ticket) conds.push(q.ticket === "true" ? isNotNull(C.ticketTypeId) : isNull(C.ticketTypeId));
  const since = isoDate(q.updated_since, "updated_since");
  if (since) conds.push(gte(C.updatedAt, since));
  const rows = await db.select().from(C).where(and(...conds)).orderBy(...p.orderBy).limit(p.fetch);
  const page = p.page(rows, (r) => r);
  return c.json({ data: await conversationsJSON(page.data), next_cursor: page.next_cursor });
});

async function conversationWithParts(id: string) {
  const conv = await getConversation(id);
  const [contact, msgs] = await Promise.all([
    conv.contactId ? db.query.contacts.findFirst({ where: eq(CT.id, conv.contactId) }) : undefined,
    db.select().from(schema.messages).where(eq(schema.messages.conversationId, conv.id)).orderBy(asc(schema.messages.createdAt)),
  ]);
  return { ...(await conversationJSON(conv)), contact: contact ? await contactWithCompaniesJSON(contact) : null, messages: await messagesJSON(msgs) };
}

inboxApi.get("/conversations/:id", async (c) => c.json({ data: await conversationWithParts(c.req.param("id")) }));

async function contactFor(body: { contact_id?: string; email?: string; name?: string }) {
  if (body.contact_id) return getContact(body.contact_id);
  if (body.email) return findOrCreateContactByEmail(body.email, body.name);
  throw invalid("Pass contact_id or email");
}

/** Start a conversation: a teammate writing to a contact (outbound), or a message from the contact. */
inboxApi.post("/conversations", async (c) => {
  const body = await input(
    c,
    z.object({
      contact_id: z.string().optional(),
      email: z.email().optional(),
      name: z.string().trim().max(200).optional(),
      channel: z.enum(["email", "chat"]).default("email"),
      subject: z.string().trim().max(300).optional(),
      body: z.string().trim().min(1, "Write a message").max(50_000),
      from: z.enum(["teammate", "contact"]).default("teammate"),
      ...author,
    }),
  );
  const contact = await contactFor(body);
  if (body.from === "teammate") {
    const user = await actingTeammate(c, body);
    if (body.channel === "email" && !contact.email) throw invalid("This contact has no email address yet");
    const conv = await createConversation({ contactId: contact.id, channel: body.channel, subject: body.subject || null, assigneeId: user.id, createdByUserId: user.id });
    await addMessage({ conversationId: conv.id, authorType: "agent", authorUserId: user.id, body: body.body });
    return c.json({ data: await conversationWithParts(conv.id) }, 201);
  }
  const conv = await createConversation({ contactId: contact.id, channel: body.channel, subject: body.subject || null });
  await addMessage({ conversationId: conv.id, authorType: "contact", authorContactId: contact.id, body: body.body });
  return c.json({ data: await conversationWithParts(conv.id) }, 201);
});

/** Reply as a teammate (or the contact), or add an internal note. */
inboxApi.post("/conversations/:id/reply", async (c) => {
  const conv = await getConversation(c.req.param("id"));
  const body = await input(
    c,
    z.object({
      body: z.string().trim().min(1, "Write a message").max(50_000),
      message_type: z.enum(["reply", "note"]).default("reply"),
      from: z.enum(["teammate", "contact"]).default("teammate"),
      quick_replies: z.array(z.string().trim().min(1).max(60)).max(4).optional(),
      ...author,
    }),
  );
  if (body.from === "contact") {
    if (body.message_type === "note") throw invalid("Contacts can't add notes");
    const { message } = await addMessage({ conversationId: conv.id, authorType: "contact", authorContactId: conv.contactId, body: body.body });
    return c.json({ data: await messageJSON(message) }, 201);
  }
  const user = await actingTeammate(c, body);
  const isNote = body.message_type === "note";
  if (body.quick_replies?.length && (isNote || conv.ticketCategory === "back_office")) throw invalid("quick_replies can only be added to replies");
  const { message } = await addMessage({
    conversationId: conv.id,
    authorType: "agent",
    authorUserId: user.id,
    body: body.body,
    isNote,
    quickReplies: body.quick_replies ? [...new Set(body.quick_replies)] : null,
  });
  return c.json({ data: await messageJSON(message) }, 201);
});

inboxApi.patch("/conversations/:id", async (c) => {
  const conv = await getConversation(c.req.param("id"));
  const body = await input(
    c,
    z.object({
      status: z.enum(["open", "snoozed", "closed"]).optional(),
      assignee_id: z.string().nullable().optional(),
      team_id: z.string().nullable().optional(),
      priority: z.boolean().optional(),
      snoozed_until: z.coerce.date().nullable().optional(),
      subject: z.string().trim().max(300).nullable().optional(),
      ...author,
    }),
  );
  const user = await actingTeammate(c, body);
  const updated = await applyPatch(
    conv,
    { status: body.status, assigneeId: body.assignee_id, teamAssigneeId: body.team_id, priority: body.priority, snoozedUntil: body.snoozed_until, subject: body.subject },
    user,
  );
  return c.json({ data: await conversationJSON(updated) });
});

/* ───────────── Tags ───────────── */

inboxApi.get("/tags", async (c) => {
  const rows = await db.select().from(schema.tags).orderBy(asc(schema.tags.name));
  return c.json({ data: rows.map((t) => ({ object: "tag", id: t.id, name: t.name, color: t.color, created_at: t.createdAt })), next_cursor: null });
});

/** Tag ids for names or ids; unknown names are created. */
async function resolveTags(refs: string[]) {
  const out: string[] = [];
  for (const ref of [...new Set(refs.map((r) => r.trim()).filter(Boolean))]) {
    const found = await db.query.tags.findFirst({ where: or(eq(schema.tags.id, ref), sql`lower(${schema.tags.name}) = ${ref.toLowerCase()}`) });
    if (found) out.push(found.id);
    else if (ref.length <= 60) out.push((await db.insert(schema.tags).values({ name: ref }).returning())[0]!.id);
    else throw invalid("Tag names can be up to 60 characters");
  }
  return out;
}

async function tagsResponse(convId: string) {
  const conv = await getConversation(convId);
  const json = await conversationJSON(conv);
  publish("team", { type: "conversation.updated", conversation: conv, tags: json.tags });
  return { data: json.tags.map((t) => ({ object: "tag", ...t })), next_cursor: null };
}

/** Replace a conversation's tags (names or ids). */
inboxApi.put("/conversations/:id/tags", async (c) => {
  const conv = await getConversation(c.req.param("id"));
  const { tags } = await input(c, z.object({ tags: z.array(z.string()).max(50) }));
  const ids = await resolveTags(tags);
  await db.transaction(async (tx) => {
    await tx.delete(schema.conversationTags).where(eq(schema.conversationTags.conversationId, conv.id));
    if (ids.length) await tx.insert(schema.conversationTags).values(ids.map((tagId) => ({ conversationId: conv.id, tagId })));
  });
  return c.json(await tagsResponse(conv.id));
});

inboxApi.post("/conversations/:id/tags", async (c) => {
  const conv = await getConversation(c.req.param("id"));
  const { tag } = await input(c, z.object({ tag: z.string().trim().min(1) }));
  const [id] = await resolveTags([tag]);
  await db.insert(schema.conversationTags).values({ conversationId: conv.id, tagId: id! }).onConflictDoNothing();
  return c.json(await tagsResponse(conv.id), 201);
});

inboxApi.delete("/conversations/:id/tags/:tag", async (c) => {
  const conv = await getConversation(c.req.param("id"));
  const ref = c.req.param("tag");
  const tag = await db.query.tags.findFirst({ where: or(eq(schema.tags.id, ref), sql`lower(${schema.tags.name}) = ${ref.toLowerCase()}`) });
  if (tag) await db.delete(schema.conversationTags).where(and(eq(schema.conversationTags.conversationId, conv.id), eq(schema.conversationTags.tagId, tag.id)));
  return c.json(await tagsResponse(conv.id));
});

/* ───────────── Tickets ───────────── */

inboxApi.get("/ticket_types", async (c) => {
  const rows = await listTicketTypes(c.req.query("include_archived") === "true");
  return c.json({ data: rows.map(ticketTypeJSON), next_cursor: null });
});

inboxApi.get("/tickets", async (c) => {
  const p = pager(c, C.createdAt, C.id);
  const q = z
    .object({
      state: z.enum(TICKET_STATES).optional(),
      ticket_type_id: z.string().optional(),
      contact_id: z.string().optional(),
      assignee_id: z.string().optional(),
      category: z.enum(["customer", "back_office"]).optional(),
    })
    .parse(c.req.query());
  const conds: (SQL | undefined)[] = [p.where, isNotNull(C.ticketTypeId), eq(C.spam, false)];
  if (q.state) conds.push(eq(C.ticketState, q.state));
  if (q.ticket_type_id) conds.push(eq(C.ticketTypeId, q.ticket_type_id));
  if (q.contact_id) conds.push(eq(C.contactId, q.contact_id));
  if (q.assignee_id) conds.push(q.assignee_id === "none" ? isNull(C.assigneeId) : eq(C.assigneeId, q.assignee_id));
  if (q.category) conds.push(eq(C.ticketCategory, q.category));
  const rows = await db.select().from(C).where(and(...conds)).orderBy(...p.orderBy).limit(p.fetch);
  const page = p.page(rows, (r) => r);
  return c.json({ data: await ticketsJSON(page.data), next_cursor: page.next_cursor });
});

inboxApi.get("/tickets/:id", async (c) => c.json({ data: await ticketJSON(await getConversation(c.req.param("id"), { ticket: true })) }));

inboxApi.post("/tickets", async (c) => {
  const body = await input(
    c,
    z.object({
      ticket_type_id: z.string(),
      contact_id: z.string().optional(),
      email: z.email().optional(),
      name: z.string().trim().max(200).optional(),
      linked_conversation_id: z.string().optional(),
      title: z.string().trim().max(300).optional(),
      attributes: attributes.optional(),
      body: z.string().max(50_000).optional(),
      ...author,
    }),
  );
  const user = await actingTeammate(c, body);
  const type = await getUsableType(body.ticket_type_id);
  let contactId: string | null;
  let linkedId: string | null = null;
  if (type.category === "tracker") {
    // Trackers aren't about one customer; link conversations to them afterwards.
    if (body.linked_conversation_id || body.contact_id || body.email) throw invalid("Tracker tickets have no contact. Link conversations to the tracker instead.");
    contactId = null;
  } else if (body.linked_conversation_id) {
    const linked = await getConversation(body.linked_conversation_id);
    if (type.category !== "back_office") throw invalid("Only back-office tickets can be linked to a conversation");
    if (linked.ticketCategory === "back_office" || linked.ticketCategory === "tracker" || !linked.contactId) throw invalid("Link back-office tickets to a customer conversation");
    contactId = linked.contactId;
    linkedId = linked.id;
  } else {
    contactId = (await contactFor(body)).id;
  }
  const conv = await createTicket({
    type,
    contactId,
    title: body.title,
    attributes: body.attributes,
    mode: "agent",
    actorUserId: user.id,
    linkedConversationId: linkedId,
    body: body.body,
  });
  publish("team", { type: "conversation.updated", conversation: conv });
  return c.json({ data: await ticketJSON(conv) }, 201);
});

inboxApi.patch("/tickets/:id", async (c) => {
  const conv = await getConversation(c.req.param("id"), { ticket: true });
  const body = await input(
    c,
    z.object({ state: z.enum(TICKET_STATES).optional(), title: z.string().trim().min(1).max(300).optional(), attributes: attributes.optional(), ...author }),
  );
  const user = await actingTeammate(c, body);
  const type = await db.query.ticketTypes.findFirst({ where: eq(schema.ticketTypes.id, conv.ticketTypeId!) });
  const attrs = body.attributes && type ? validateAttributes(type, body.attributes, { mode: "agent", requireAll: false, base: conv.ticketAttributes ?? {} }) : undefined;
  if (attrs && type) {
    for (const f of type.attributes)
      if (f.required && f.type !== "boolean" && f.id in (body.attributes ?? {}) && attrs[f.id] === undefined) throw invalid(`"${f.name}" is required`);
  }
  const updated = await updateConversation(conv.id, { ticketState: body.state, ticketTitle: body.title, ticketAttributes: attrs }, { userId: user.id });
  if (!body.state) publish("team", { type: "conversation.updated", conversation: updated });
  return c.json({ data: await ticketJSON(updated) });
});
