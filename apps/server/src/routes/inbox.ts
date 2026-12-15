import { Hono } from "hono";
import { z } from "zod";
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, type User, publicUser, requireUser } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { publish } from "../lib/realtime.js";
import { excerpt } from "../lib/markdown.js";
import { TICKET_STATES, addMessage, createConversation, isInternalTicket, isTracker, messageDTOs, markReadByAgent, updateConversation, type Conversation } from "../services/conversations.js";
import {
  attributeDefSchema,
  linkToTracker,
  linkedToTracker,
  normalizeStates,
  replyToLinked,
  setLinkedTicketsState,
  statesSchema,
  trackersFor,
  unlinkFromTracker,
  convertToTicket,
  createTicket,
  getUsableType,
  listTicketTypes,
  normalizeAttributeDefs,
  ticketDTO,
  ticketTypeDTO,
  ticketTypesById,
  validateAttributes,
  type TicketType,
} from "../services/tickets.js";
import { contactDisplayName, findOrCreateContactByEmail } from "../services/contacts.js";

/**
 * Agent-facing inbox (Intercom-style): views, conversation list, thread,
 * replies/notes, assignment, snooze, tags and saved replies.
 */
export const inbox = new Hono<AppEnv>();
inbox.use("*", requireUser);

const C = schema.conversations;
const PAGE = 30;
/** Fully-qualified outer reference for correlated subqueries (drizzle omits the table name on single-table selects). */
const CONV_ID = sql.raw(`"conversations"."id"`);

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** Notes that @mention this teammate (by display name). */
const mentionsUser = (user: Pick<User, "id" | "name">) =>
  sql`exists (select 1 from ${schema.messages} m where m.conversation_id = ${CONV_ID} and m.is_note = true and m.author_type = 'agent' and m.author_user_id is distinct from ${user.id} and m.body ilike ${"%@" + escapeLike(user.name) + "%"})`;

/** Unread for the team: last message is from the contact and nobody on the team has opened it since. */
const unreadExpr = sql<boolean>`(${C.waitingSince} is not null and ${C.lastMessageAt} > coalesce(${C.agentLastReadAt}, 'epoch'::timestamptz))`;

async function tagsFor(conversationIds: string[]) {
  const map = new Map<string, { id: string; name: string; color: string }[]>();
  if (!conversationIds.length) return map;
  const rows = await db
    .select({ conversationId: schema.conversationTags.conversationId, id: schema.tags.id, name: schema.tags.name, color: schema.tags.color })
    .from(schema.conversationTags)
    .innerJoin(schema.tags, eq(schema.tags.id, schema.conversationTags.tagId))
    .where(inArray(schema.conversationTags.conversationId, conversationIds))
    .orderBy(asc(schema.tags.name));
  for (const r of rows) {
    const list = map.get(r.conversationId) ?? [];
    list.push({ id: r.id, name: r.name, color: r.color });
    map.set(r.conversationId, list);
  }
  return map;
}

async function getConversation(id: string) {
  const conv = await db.query.conversations.findFirst({ where: eq(C.id, id) });
  if (!conv) throw notFound("Conversation not found");
  return conv;
}

/* ───────────── List + counts ───────────── */

const listQuery = z.object({
  view: z.enum(["mine", "unassigned", "all", "mentions", "tickets", "my-tickets", "trackers", "created", "spam", "team"]).default("all"),
  /** Team inbox id (view=team). */
  team: z.string().optional(),
  status: z.enum(["open", "snoozed", "closed"]).default("open"),
  /** Ticket views: filter by state (all states when omitted). */
  state: z.enum(TICKET_STATES).optional().or(z.literal("").transform(() => undefined)),
  ticketType: z.string().optional(),
  q: z.string().trim().max(200).optional(),
  tag: z.string().optional(),
  sort: z.enum(["newest", "oldest", "waiting", "priority"]).default("newest"),
  cursor: z.coerce.number().int().min(0).optional(),
  contactId: z.string().optional(),
  /** Conversations from people in this company. */
  company: z.string().optional(),
});

inbox.get("/conversations", async (c) => {
  const user = c.get("user")!;
  const p = listQuery.parse(c.req.query());
  const ticketView = p.view === "tickets" || p.view === "my-tickets" || p.view === "trackers";
  // Ticket views are organised by ticket state rather than open/snoozed/closed; Spam shows every spam conversation.
  const conds: SQL[] = p.view === "spam" ? [eq(C.spam, true)] : [eq(C.spam, false), ticketView ? isNotNull(C.ticketTypeId) : eq(C.status, p.status)];
  if (p.view === "created") conds.push(eq(C.createdByUserId, user.id));
  if (p.view === "team") {
    if (!p.team) throw badRequest("Choose a team inbox");
    conds.push(eq(C.teamAssigneeId, p.team));
  }
  if (ticketView && p.state) conds.push(eq(C.ticketState, p.state));
  if (p.view === "my-tickets") conds.push(eq(C.assigneeId, user.id));
  if (p.view === "trackers") conds.push(eq(C.ticketCategory, "tracker"));
  if (p.ticketType) conds.push(eq(C.ticketTypeId, p.ticketType));
  if (p.view === "mine") conds.push(eq(C.assigneeId, user.id));
  if (p.view === "unassigned") conds.push(isNull(C.assigneeId));
  if (p.view === "mentions") conds.push(mentionsUser(user));
  if (p.contactId) conds.push(eq(C.contactId, p.contactId));
  if (p.company) conds.push(sql`${C.contactId} in (select cc.contact_id from ${schema.companyContacts} cc where cc.company_id = ${p.company})`);
  if (p.tag) conds.push(sql`exists (select 1 from ${schema.conversationTags} ct where ct.conversation_id = ${CONV_ID} and ct.tag_id = ${p.tag})`);
  if (p.q) {
    const like = `%${escapeLike(p.q)}%`;
    const any: (SQL | undefined)[] = [
      ilike(schema.contacts.name, like),
      ilike(schema.contacts.email, like),
      ilike(C.subject, like),
      ilike(C.lastMessagePreview, like),
      sql`exists (select 1 from ${schema.messages} m where m.conversation_id = ${CONV_ID} and m.body ilike ${like})`,
    ];
    const num = /^#?(\d{1,9})$/.exec(p.q);
    if (num) any.push(eq(C.number, Number(num[1])));
    conds.push(or(...any)!);
  }

  const order =
    p.sort === "oldest"
      ? [asc(C.lastMessageAt)]
      : p.sort === "waiting"
        ? [sql`${C.waitingSince} asc nulls last`, desc(C.lastMessageAt)]
        : p.sort === "priority"
          ? [desc(C.priority), desc(C.lastMessageAt)]
          : [desc(C.lastMessageAt)];
  if (ticketView && p.sort === "newest") order.unshift(sql`case ${C.ticketState} when 'resolved' then 1 else 0 end`);

  const offset = p.cursor ?? 0;
  const rows = await db
    .select({
      conv: C,
      unread: unreadExpr,
      contact: {
        id: schema.contacts.id,
        name: schema.contacts.name,
        email: schema.contacts.email,
        avatarUrl: schema.contacts.avatarUrl,
        kind: schema.contacts.kind,
      },
      assignee: { id: schema.users.id, name: schema.users.name, avatarUrl: schema.users.avatarUrl },
    })
    .from(C)
    // Left join: tracker tickets have no contact.
    .leftJoin(schema.contacts, eq(schema.contacts.id, C.contactId))
    .leftJoin(schema.users, eq(schema.users.id, C.assigneeId))
    .where(and(...conds))
    .orderBy(...order)
    .limit(PAGE + 1)
    .offset(offset);

  const page = rows.slice(0, PAGE);
  const [tags, types] = await Promise.all([tagsFor(page.map((r) => r.conv.id)), ticketTypesById(page.map((r) => r.conv.ticketTypeId))]);
  return c.json({
    conversations: page.map((r) => ({
      ...listItem(r.conv, types),
      unread: Boolean(r.unread),
      contact: r.contact?.id ? { ...r.contact, displayName: contactDisplayName(r.contact) } : null,
      assignee: r.assignee?.id ? r.assignee : null,
      tags: tags.get(r.conv.id) ?? [],
    })),
    nextCursor: rows.length > PAGE ? String(offset + PAGE) : null,
  });
});

const listItem = (conv: Conversation, types?: Map<string, TicketType>) => ({
  id: conv.id,
  number: conv.number,
  subject: conv.subject,
  channel: conv.channel,
  status: conv.status,
  priority: conv.priority,
  assigneeId: conv.assigneeId,
  snoozedUntil: conv.snoozedUntil,
  preview: conv.lastMessagePreview,
  lastMessageAt: conv.lastMessageAt,
  waitingSince: conv.waitingSince,
  createdAt: conv.createdAt,
  closedAt: conv.closedAt,
  ticket: ticketDTO(conv, conv.ticketTypeId ? types?.get(conv.ticketTypeId) : undefined),
  teamAssigneeId: conv.teamAssigneeId,
  createdByUserId: conv.createdByUserId,
  spam: conv.spam,
  /** The AI agent's part: answering, handed to the team, or resolved. */
  aiState: conv.aiState,
});

inbox.get("/counts", async (c) => {
  const user = c.get("user")!;
  const [row] = await db
    .select({
      mine: sql<number>`count(*) filter (where ${C.assigneeId} = ${user.id})::int`,
      unassigned: sql<number>`count(*) filter (where ${C.assigneeId} is null)::int`,
      all: sql<number>`count(*)::int`,
      mentions: sql<number>`count(*) filter (where ${mentionsUser(user)})::int`,
      created: sql<number>`count(*) filter (where ${C.createdByUserId} = ${user.id})::int`,
      waiting: sql<number>`count(*) filter (where ${C.waitingSince} is not null and (${C.assigneeId} = ${user.id} or ${C.assigneeId} is null))::int`,
      unread: sql<number>`count(*) filter (where ${unreadExpr} and (${C.assigneeId} = ${user.id} or ${C.assigneeId} is null))::int`,
    })
    .from(C)
    .where(and(eq(C.status, "open"), eq(C.spam, false)));
  const [{ spam }] = await db.select({ spam: sql<number>`count(*)::int` }).from(C).where(eq(C.spam, true));
  const teamRows = await db
    .select({ teamId: C.teamAssigneeId, n: sql<number>`count(*)::int` })
    .from(C)
    .where(and(eq(C.status, "open"), eq(C.spam, false), isNotNull(C.teamAssigneeId)))
    .groupBy(C.teamAssigneeId);
  const ticketRows = await db
    .select({
      state: C.ticketState,
      mine: sql<number>`count(*) filter (where ${C.assigneeId} = ${user.id})::int`,
      trackers: sql<number>`count(*) filter (where ${C.ticketCategory} = 'tracker')::int`,
      n: sql<number>`count(*)::int`,
    })
    .from(C)
    .where(and(isNotNull(C.ticketTypeId), eq(C.spam, false)))
    .groupBy(C.ticketState);
  const unresolved = ticketRows.filter((r) => r.state !== "resolved");
  const tickets = {
    all: unresolved.reduce((a, r) => a + r.n, 0),
    mine: unresolved.reduce((a, r) => a + r.mine, 0),
    trackers: unresolved.reduce((a, r) => a + r.trackers, 0),
    states: Object.fromEntries(ticketRows.map((r) => [r.state ?? "submitted", r.n])),
  };
  const tagRows = await db
    .select({ tagId: schema.conversationTags.tagId, n: sql<number>`count(*)::int` })
    .from(schema.conversationTags)
    .innerJoin(C, eq(C.id, schema.conversationTags.conversationId))
    .where(and(eq(C.status, "open"), eq(C.spam, false)))
    .groupBy(schema.conversationTags.tagId);
  return c.json({
    ...row,
    spam,
    tickets,
    tags: Object.fromEntries(tagRows.map((r) => [r.tagId, r.n])),
    teams: Object.fromEntries(teamRows.map((r) => [r.teamId, r.n])),
  });
});

/* ───────────── One conversation ───────────── */

async function threadMessages(conversationId: string) {
  const msgs = await db.query.messages.findMany({ where: eq(schema.messages.conversationId, conversationId), orderBy: asc(schema.messages.createdAt) });
  const dtos = await messageDTOs(msgs);
  // System events carry the acting teammate; resolve names so the client can render "Ann assigned this to Bob".
  const userIds = new Set<string>();
  for (const m of msgs) {
    if (m.authorType !== "system") continue;
    if (m.authorUserId) userIds.add(m.authorUserId);
    const a = m.event?.assigneeId;
    if (typeof a === "string") userIds.add(a);
  }
  const users = userIds.size ? await db.select().from(schema.users).where(inArray(schema.users.id, [...userIds])) : [];
  const byId = new Map(users.map((u) => [u.id, u]));
  return dtos.map((d, i) => {
    const m = msgs[i];
    if (m.authorType !== "system") return d;
    const actor = m.authorUserId ? byId.get(m.authorUserId) : undefined;
    const assignee = typeof m.event?.assigneeId === "string" ? byId.get(m.event.assigneeId) : undefined;
    return {
      ...d,
      author: actor ? { type: "system" as const, ...publicUser(actor) } : d.author,
      // Changes a workflow made read "Workflow “Triage” assigned this to Ann".
      event: { ...(m.event ?? {}), actorName: actor?.name ?? (typeof m.event?.workflow === "string" ? `Workflow “${m.event.workflow}”` : null), assigneeName: assignee?.name ?? null },
    };
  });
}

inbox.get("/conversations/:id", async (c) => {
  const conv = await getConversation(c.req.param("id"));
  const [contact, messages, tags, others, assignee, trackerLinked, trackers] = await Promise.all([
    conv.contactId ? db.query.contacts.findFirst({ where: eq(schema.contacts.id, conv.contactId) }) : undefined,
    threadMessages(conv.id),
    tagsFor([conv.id]),
    conv.contactId
      ? db
          .select()
          .from(C)
          .where(and(eq(C.contactId, conv.contactId), ne(C.id, conv.id)))
          .orderBy(desc(C.lastMessageAt))
          .limit(10)
      : [],
    conv.assigneeId ? db.query.users.findFirst({ where: eq(schema.users.id, conv.assigneeId) }) : undefined,
    isTracker(conv) ? linkedToTracker(conv.id) : [],
    isTracker(conv) ? [] : trackersFor(conv.id),
  ]);
  const team = conv.teamAssigneeId ? await db.query.teams.findFirst({ where: eq(schema.teams.id, conv.teamAssigneeId) }) : undefined;
  if (conv.contactId && !contact) throw notFound("Contact not found");
  const safeContact = contact ? (({ passwordHash: _pw, ...rest }) => rest)(contact) : null;
  // A tracker lists who it affects, with names.
  const linkedContacts = trackerLinked.length
    ? await db.select().from(schema.contacts).where(inArray(schema.contacts.id, trackerLinked.flatMap((r) => (r.contactId ? [r.contactId] : []))))
    : [];
  const contactById = new Map(linkedContacts.map((x) => [x.id, x]));
  // Back-office tickets link to a customer conversation; show the link both ways.
  const linkedIds = [conv.linkedConversationId].filter(Boolean) as string[];
  const linkedRows = await db
    .select()
    .from(C)
    .where(or(linkedIds.length ? inArray(C.id, linkedIds) : sql`false`, eq(C.linkedConversationId, conv.id)))
    .orderBy(desc(C.createdAt))
    .limit(20);
  const types = await ticketTypesById([conv.ticketTypeId, ...others.map((o) => o.ticketTypeId), ...linkedRows.map((o) => o.ticketTypeId), ...trackerLinked.map((o) => o.ticketTypeId), ...trackers.map((o) => o.ticketTypeId)]);
  const ticketType = conv.ticketTypeId ? types.get(conv.ticketTypeId) : undefined;
  return c.json({
    ticketType: ticketType ? ticketTypeDTO(ticketType) : null,
    linkedConversation: linkedRows.find((r) => r.id === conv.linkedConversationId) ? listItem(linkedRows.find((r) => r.id === conv.linkedConversationId)!, types) : null,
    linkedTickets: linkedRows.filter((r) => r.linkedConversationId === conv.id).map((r) => listItem(r, types)),
    conversation: { ...listItem(conv, types), contactLastReadAt: conv.contactLastReadAt, agentLastReadAt: conv.agentLastReadAt, firstResponseAt: conv.firstResponseAt, rating: conv.rating, ratingRemark: conv.ratingRemark },
    contact: safeContact && contact ? { ...safeContact, displayName: contactDisplayName(contact) } : null,
    /** Tracker tickets: the conversations and customer tickets linked to it. */
    trackerLinks: trackerLinked.map((r) => {
      const ct = r.contactId ? contactById.get(r.contactId) : undefined;
      return { ...listItem(r, types), contact: ct ? { id: ct.id, displayName: contactDisplayName(ct), avatarUrl: ct.avatarUrl, email: ct.email } : null };
    }),
    /** Other conversations: the trackers it's linked to. */
    trackers: trackers.map((r) => listItem(r, types)),
    assignee: assignee ? publicUser(assignee) : null,
    team: team ? { id: team.id, name: team.name, icon: team.icon } : null,
    messages,
    tags: tags.get(conv.id) ?? [],
    otherConversations: others.map((o) => listItem(o, types)),
    contactLastReadAt: conv.contactLastReadAt,
  });
});

/* ───────────── Start an outbound conversation ───────────── */

const attachmentSchema = z.object({ id: z.string(), filename: z.string(), contentType: z.string(), size: z.number() });

inbox.post("/conversations", async (c) => {
  const user = c.get("user")!;
  const body = z
    .object({
      /** email: sent by email, replies thread back. chat: appears in the contact's messenger (and is emailed if unread). */
      channel: z.enum(["email", "chat"]).default("email"),
      contactId: z.string().optional(),
      email: z.email().optional(),
      name: z.string().trim().max(200).optional(),
      subject: z.string().trim().max(300).optional(),
      body: z.string().trim().min(1, "Write a message").max(50_000),
      attachments: z.array(attachmentSchema).max(10).default([]),
      /** Defaults to the sender; null leaves it unassigned. */
      assigneeId: z.string().nullable().optional(),
      teamId: z.string().nullable().optional(),
    })
    .parse(await c.req.json());
  let contact;
  if (body.contactId) {
    contact = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, body.contactId) });
    if (!contact) throw notFound("Contact not found");
  } else if (body.email) {
    contact = await findOrCreateContactByEmail(body.email, body.name);
  } else throw badRequest("Choose a contact or enter an email address");
  if (body.channel === "email" && !contact.email) throw badRequest("This contact has no email address yet");

  const assigneeId = body.assigneeId === undefined ? user.id : body.assigneeId;
  if (assigneeId && !(await db.query.users.findFirst({ where: eq(schema.users.id, assigneeId) }))) throw badRequest("That teammate doesn't exist");
  if (body.teamId && !(await db.query.teams.findFirst({ where: eq(schema.teams.id, body.teamId) }))) throw badRequest("That team doesn't exist");

  const conv = await createConversation({
    contactId: contact.id,
    channel: body.channel,
    subject: body.subject || null,
    assigneeId,
    teamAssigneeId: body.teamId ?? null,
    createdByUserId: user.id,
  });
  const { conversation } = await addMessage({ conversationId: conv.id, authorType: "agent", authorUserId: user.id, body: body.body, attachments: body.attachments });
  return c.json({ conversation: listItem(conversation) }, 201);
});

/* ───────────── Messages ───────────── */

inbox.post("/conversations/:id/messages", async (c) => {
  const user = c.get("user")!;
  const conv = await getConversation(c.req.param("id"));
  const body = z
    .object({
      body: z.string().max(50_000).default(""),
      isNote: z.boolean().default(false),
      attachments: z.array(attachmentSchema).max(10).default([]),
      quickReplies: z.array(z.string().trim().min(1).max(60)).max(4, "Add up to 4 reply buttons").optional(),
      /** "Send and close": the client closes it next, so don't reopen a closed conversation first. */
      keepClosed: z.boolean().default(false),
    })
    .parse(await c.req.json());
  if (!body.body.trim() && !body.attachments.length) throw badRequest("Write a message or attach a file");
  if (body.quickReplies?.length && (body.isNote || conv.ticketCategory === "back_office")) throw badRequest("Reply buttons can only be added to replies");
  const { dto } = await addMessage({
    conversationId: conv.id,
    authorType: "agent",
    authorUserId: user.id,
    body: body.body.trim(),
    isNote: body.isNote,
    attachments: body.attachments,
    quickReplies: body.quickReplies ? [...new Set(body.quickReplies)] : null,
    keepClosed: body.keepClosed,
  });

  // @mentions in notes: notify the mentioned teammates.
  if (body.isNote && body.body.includes("@")) {
    const team = await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users);
    const lower = body.body.toLowerCase();
    const mentioned = team.filter((u) => u.id !== user.id && lower.includes(`@${u.name.toLowerCase()}`));
    if (mentioned.length) {
      publish("team", {
        type: "mention",
        conversationId: conv.id,
        userIds: mentioned.map((u) => u.id),
        by: publicUser(user),
        excerpt: excerpt(body.body, 140),
      });
    }
  }
  return c.json({ message: dto }, 201);
});

/* ───────────── State changes ───────────── */

const patchSchema = z.object({
  status: z.enum(["open", "snoozed", "closed"]).optional(),
  assigneeId: z.string().nullable().optional(),
  priority: z.boolean().optional(),
  snoozedUntil: z.coerce.date().nullable().optional(),
  subject: z.string().trim().max(300).nullable().optional(),
  teamAssigneeId: z.string().nullable().optional(),
  spam: z.boolean().optional(),
});

/** Validate and apply a status/assignee/snooze/team change (inbox, bulk actions and the REST API). */
export async function applyPatch(conv: Conversation, change: z.infer<typeof patchSchema>, user: User) {
  if (change.assigneeId) {
    const a = await db.query.users.findFirst({ where: eq(schema.users.id, change.assigneeId) });
    if (!a) throw badRequest("That teammate doesn't exist");
  }
  if (change.teamAssigneeId) {
    const t = await db.query.teams.findFirst({ where: eq(schema.teams.id, change.teamAssigneeId) });
    if (!t) throw badRequest("That team doesn't exist");
  }
  if (change.snoozedUntil && change.snoozedUntil.getTime() <= Date.now()) throw badRequest("Pick a snooze time in the future");
  // Re-snoozing an already snoozed conversation only moves the wake-up time.
  if (change.status === "snoozed" && conv.status === "snoozed" && change.snoozedUntil) {
    await db.update(C).set({ snoozedUntil: change.snoozedUntil }).where(eq(C.id, conv.id));
    await addMessage({ conversationId: conv.id, authorType: "system", authorUserId: user.id, body: "", isNote: true, silent: true, event: { kind: "snoozed", until: change.snoozedUntil } });
    publish("team", { type: "conversation.updated", conversation: { ...conv, snoozedUntil: change.snoozedUntil } });
  }
  return updateConversation(
    conv.id,
    {
      status: change.status,
      assigneeId: change.assigneeId,
      priority: change.priority,
      snoozedUntil: change.snoozedUntil ?? undefined,
      subject: change.subject,
      teamAssigneeId: change.teamAssigneeId,
      spam: change.spam,
    },
    { userId: user.id },
  );
}

inbox.patch("/conversations/:id", async (c) => {
  const conv = await getConversation(c.req.param("id"));
  const change = patchSchema.parse(await c.req.json());
  const updated = await applyPatch(conv, change, c.get("user")!);
  return c.json({ conversation: listItem(updated) });
});

inbox.post("/conversations/:id/read", async (c) => {
  const conv = await getConversation(c.req.param("id"));
  await markReadByAgent(conv.id);
  publish("team", { type: "conversation.read", conversationId: conv.id, by: "agent" });
  return c.json({ ok: true });
});

inbox.post("/conversations/bulk", async (c) => {
  const user = c.get("user")!;
  const body = z
    .object({
      ids: z.array(z.string()).min(1).max(200),
      action: z.enum(["close", "open", "assign", "assign_team", "tag", "snooze", "spam", "not_spam"]),
      assigneeId: z.string().nullable().optional(),
      teamId: z.string().nullable().optional(),
      tagId: z.string().optional(),
      snoozedUntil: z.coerce.date().optional(),
    })
    .parse(await c.req.json());
  const convs = await db.select().from(C).where(inArray(C.id, body.ids));
  if (body.action === "tag") {
    if (!body.tagId) throw badRequest("Choose a tag");
    const tag = await db.query.tags.findFirst({ where: eq(schema.tags.id, body.tagId) });
    if (!tag) throw notFound("Tag not found");
    if (convs.length)
      await db
        .insert(schema.conversationTags)
        .values(convs.map((cv) => ({ conversationId: cv.id, tagId: tag.id })))
        .onConflictDoNothing();
    for (const cv of convs) publish("team", { type: "conversation.updated", conversation: cv });
  } else {
    for (const cv of convs) {
      if (body.action === "close") await applyPatch(cv, { status: "closed" }, user);
      if (body.action === "open") await applyPatch(cv, { status: "open" }, user);
      if (body.action === "assign") await applyPatch(cv, { assigneeId: body.assigneeId ?? null }, user);
      if (body.action === "snooze") await applyPatch(cv, { status: "snoozed", snoozedUntil: body.snoozedUntil }, user);
      if (body.action === "assign_team") await applyPatch(cv, { teamAssigneeId: body.teamId ?? null }, user);
      if (body.action === "spam") await applyPatch(cv, { spam: true }, user);
      if (body.action === "not_spam") await applyPatch(cv, { spam: false }, user);
    }
  }
  return c.json({ ok: true, count: convs.length });
});

/* ───────────── Tags ───────────── */

const tagSchema = z.object({
  name: z.string().trim().min(1, "Give the tag a name").max(60),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Use a hex color like #64748b")
    .optional(),
});

inbox.get("/tags", async (c) => {
  const rows = await db
    .select({
      id: schema.tags.id,
      name: schema.tags.name,
      color: schema.tags.color,
      createdAt: schema.tags.createdAt,
      count: sql<number>`(select count(*)::int from ${schema.conversationTags} ct where ct.tag_id = "tags"."id")`,
    })
    .from(schema.tags)
    .orderBy(asc(schema.tags.name));
  return c.json({ tags: rows });
});

async function assertTagNameFree(name: string, exceptId?: string) {
  const existing = await db.query.tags.findFirst({ where: sql`lower(${schema.tags.name}) = ${name.toLowerCase()}` });
  if (existing && existing.id !== exceptId) throw badRequest(`A tag called "${existing.name}" already exists`);
}

inbox.post("/tags", async (c) => {
  const body = tagSchema.parse(await c.req.json());
  await assertTagNameFree(body.name);
  const [tag] = await db.insert(schema.tags).values({ name: body.name, color: body.color }).returning();
  return c.json({ tag }, 201);
});

inbox.patch("/tags/:id", async (c) => {
  const body = tagSchema.partial().parse(await c.req.json());
  if (body.name) await assertTagNameFree(body.name, c.req.param("id"));
  const [tag] = await db.update(schema.tags).set(body).where(eq(schema.tags.id, c.req.param("id"))).returning();
  if (!tag) throw notFound("Tag not found");
  return c.json({ tag });
});

inbox.delete("/tags/:id", async (c) => {
  await db.delete(schema.tags).where(eq(schema.tags.id, c.req.param("id")));
  return c.json({ ok: true });
});

inbox.put("/conversations/:id/tags", async (c) => {
  const conv = await getConversation(c.req.param("id"));
  const { tagIds } = z.object({ tagIds: z.array(z.string()).max(50) }).parse(await c.req.json());
  await db.transaction(async (tx) => {
    await tx.delete(schema.conversationTags).where(eq(schema.conversationTags.conversationId, conv.id));
    if (tagIds.length) {
      const valid = await tx.select({ id: schema.tags.id }).from(schema.tags).where(inArray(schema.tags.id, tagIds));
      if (valid.length) await tx.insert(schema.conversationTags).values(valid.map((t) => ({ conversationId: conv.id, tagId: t.id })));
    }
  });
  const tags = (await tagsFor([conv.id])).get(conv.id) ?? [];
  publish("team", { type: "conversation.updated", conversation: conv, tags });
  return c.json({ tags });
});

/* ───────────── Saved replies ───────────── */

const replySchema = z.object({
  title: z.string().trim().min(1, "Give the reply a title").max(120),
  body: z.string().trim().min(1, "Write the reply").max(20_000),
});

inbox.get("/saved-replies", async (c) => {
  const q = c.req.query("q")?.trim();
  const like = q ? `%${escapeLike(q)}%` : null;
  const rows = await db
    .select()
    .from(schema.savedReplies)
    .where(like ? or(ilike(schema.savedReplies.title, like), ilike(schema.savedReplies.body, like)) : undefined)
    .orderBy(asc(schema.savedReplies.title));
  return c.json({ savedReplies: rows });
});

inbox.post("/saved-replies", async (c) => {
  const body = replySchema.parse(await c.req.json());
  const [row] = await db.insert(schema.savedReplies).values(body).returning();
  return c.json({ savedReply: row }, 201);
});

inbox.patch("/saved-replies/:id", async (c) => {
  const body = replySchema.partial().parse(await c.req.json());
  const [row] = await db.update(schema.savedReplies).set(body).where(eq(schema.savedReplies.id, c.req.param("id"))).returning();
  if (!row) throw notFound("Saved reply not found");
  return c.json({ savedReply: row });
});

inbox.delete("/saved-replies/:id", async (c) => {
  await db.delete(schema.savedReplies).where(eq(schema.savedReplies.id, c.req.param("id")));
  return c.json({ ok: true });
});

/* ───────────── Tickets ───────────── */

const attrsInput = z.record(z.string(), z.unknown()).optional();

/** Convert a conversation into a customer ticket. */
inbox.post("/conversations/:id/convert", async (c) => {
  const conv = await getConversation(c.req.param("id"));
  if (conv.ticketTypeId) throw badRequest("This conversation is already a ticket");
  const body = z.object({ typeId: z.string(), title: z.string().trim().max(300).optional(), attributes: attrsInput }).parse(await c.req.json());
  const type = await getUsableType(body.typeId);
  const updated = await convertToTicket(conv, type, body, c.get("user")!.id);
  publish("team", { type: "conversation.updated", conversation: updated });
  publish(`contact:${updated.contactId}`, { type: "conversation.updated", conversation: { id: updated.id, status: updated.status, ticketState: updated.ticketState, ticketTitle: updated.ticketTitle } });
  return c.json({ conversation: listItem(updated, new Map([[type.id, type]])) });
});

/** New ticket for a contact, or a back-office ticket linked to a conversation. */
inbox.post("/tickets", async (c) => {
  const user = c.get("user")!;
  const body = z
    .object({
      typeId: z.string(),
      contactId: z.string().optional(),
      email: z.email().optional(),
      name: z.string().trim().max(200).optional(),
      linkedConversationId: z.string().optional(),
      title: z.string().trim().max(300).optional(),
      attributes: attrsInput,
      body: z.string().max(50_000).optional(),
      note: z.boolean().optional(),
      assigneeId: z.string().nullable().optional(),
      teamId: z.string().nullable().optional(),
      /** New tracker: link this conversation to it straight away. */
      linkTo: z.string().optional(),
    })
    .parse(await c.req.json());
  const type = await getUsableType(body.typeId);
  if (body.assigneeId && !(await db.query.users.findFirst({ where: eq(schema.users.id, body.assigneeId) }))) throw badRequest("That teammate doesn't exist");
  if (body.teamId && !(await db.query.teams.findFirst({ where: eq(schema.teams.id, body.teamId) }))) throw badRequest("That team doesn't exist");
  let contactId: string | null;
  let linked: Conversation | undefined;
  if (type.category === "tracker") {
    contactId = null;
  } else if (body.linkedConversationId) {
    linked = await getConversation(body.linkedConversationId);
    if (type.category !== "back_office") throw badRequest("Only back-office tickets can be linked to a conversation");
    if (isInternalTicket(linked) || !linked.contactId) throw badRequest("Link back-office tickets to a customer conversation");
    contactId = linked.contactId;
  } else if (body.contactId) {
    const ct = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, body.contactId) });
    if (!ct) throw notFound("Contact not found");
    contactId = ct.id;
  } else if (body.email) {
    contactId = (await findOrCreateContactByEmail(body.email, body.name)).id;
  } else throw badRequest("Choose who the ticket is for");
  if (body.linkTo && type.category !== "tracker") throw badRequest("Only tracker tickets can be linked like that");
  const conv = await createTicket({
    type,
    contactId,
    title: body.title,
    attributes: body.attributes,
    mode: "agent",
    actorUserId: user.id,
    linkedConversationId: linked?.id ?? null,
    body: body.body,
    bodyIsNote: body.note,
    assigneeId: body.assigneeId,
    teamAssigneeId: body.teamId ?? null,
  });
  if (body.linkTo) await linkToTracker(conv.id, body.linkTo, user.id);
  publish("team", { type: "conversation.updated", conversation: conv });
  return c.json({ conversation: listItem(conv, new Map([[type.id, type]])) }, 201);
});

/* ───────────── Trackers ───────────── */

/** Open trackers to link to, newest first, optionally matching a search. */
inbox.get("/trackers", async (c) => {
  const q = c.req.query("q")?.trim();
  const conds: SQL[] = [eq(C.ticketCategory, "tracker"), eq(C.spam, false)];
  if (q) {
    const num = /^#?(\d{1,9})$/.exec(q);
    conds.push(or(ilike(C.ticketTitle, `%${escapeLike(q)}%`), num ? eq(C.number, Number(num[1])) : sql`false`)!);
  }
  const rows = await db
    .select({ conv: C, linked: sql<number>`(select count(*)::int from ${schema.trackerLinks} tl where tl.tracker_id = ${CONV_ID})` })
    .from(C)
    .where(and(...conds))
    .orderBy(sql`case ${C.ticketState} when 'resolved' then 1 else 0 end`, desc(C.createdAt))
    .limit(30);
  const types = await ticketTypesById(rows.map((r) => r.conv.ticketTypeId));
  return c.json({ trackers: rows.map((r) => ({ ...listItem(r.conv, types), linkedCount: r.linked })) });
});

/** Link this conversation to a tracker. */
inbox.post("/conversations/:id/trackers", async (c) => {
  const conv = await getConversation(c.req.param("id"));
  const body = z.object({ trackerId: z.string() }).parse(await c.req.json());
  await linkToTracker(body.trackerId, conv.id, c.get("user")!.id);
  return c.json({ ok: true });
});

inbox.delete("/conversations/:id/trackers/:trackerId", async (c) => {
  await unlinkFromTracker(c.req.param("trackerId"), c.req.param("id"), c.get("user")!.id);
  return c.json({ ok: true });
});

async function getTracker(id: string) {
  const conv = await getConversation(id);
  if (!isTracker(conv)) throw badRequest("This isn't a tracker ticket");
  return conv;
}

/** Move every linked customer ticket to a state, e.g. Resolved once the bug is fixed. */
inbox.post("/trackers/:id/linked/state", async (c) => {
  const tracker = await getTracker(c.req.param("id"));
  const body = z.object({ state: z.enum(TICKET_STATES) }).parse(await c.req.json());
  const moved = await setLinkedTicketsState(tracker.id, body.state, c.get("user")!.id);
  return c.json({ moved });
});

/** Reply to every customer linked to the tracker, each in their own conversation. */
inbox.post("/trackers/:id/linked/reply", async (c) => {
  const tracker = await getTracker(c.req.param("id"));
  const body = z.object({ body: z.string().trim().min(1, "Write a reply").max(50_000), close: z.boolean().default(false) }).parse(await c.req.json());
  const sent = await replyToLinked(tracker.id, body.body, c.get("user")!.id, { close: body.close });
  return c.json({ sent });
});

/** Change ticket state / title / attributes. State changes post an event (and notify customers on customer tickets). */
inbox.patch("/conversations/:id/ticket", async (c) => {
  const conv = await getConversation(c.req.param("id"));
  if (!conv.ticketTypeId) throw badRequest("This conversation isn't a ticket");
  const body = z
    .object({ state: z.enum(TICKET_STATES).optional(), title: z.string().trim().min(1, "Give the ticket a title").max(300).optional(), attributes: attrsInput })
    .parse(await c.req.json());
  const type = await db.query.ticketTypes.findFirst({ where: eq(schema.ticketTypes.id, conv.ticketTypeId) });
  const attributes =
    body.attributes && type ? validateAttributes(type, body.attributes, { mode: "agent", requireAll: false, base: conv.ticketAttributes ?? {} }) : undefined;
  if (attributes && type) {
    for (const f of type.attributes) if (f.required && f.type !== "boolean" && f.id in (body.attributes ?? {}) && attributes[f.id] === undefined) throw badRequest(`"${f.name}" is required`);
  }
  const updated = await updateConversation(conv.id, { ticketState: body.state, ticketTitle: body.title, ticketAttributes: attributes }, { userId: c.get("user")!.id });
  if (!body.state) {
    // Title/attribute edits don't go through the event path; tell the team (and customer, for customer tickets).
    publish("team", { type: "conversation.updated", conversation: updated });
  }
  return c.json({ conversation: listItem(updated, type ? new Map([[type.id, type]]) : undefined) });
});

/* ───────────── Ticket types ───────────── */

const ticketTypeSchema = z.object({
  name: z.string().trim().min(1, "Give the ticket type a name").max(80),
  icon: z.string().trim().min(1).max(16).default("🎫"),
  description: z.string().trim().max(500).nullish(),
  category: z.enum(["customer", "back_office", "tracker"]).default("customer"),
  customerCanCreate: z.boolean().default(false),
  attributes: z.array(attributeDefSchema).max(40).default([]),
  states: statesSchema.nullish(),
  archived: z.boolean().optional(),
});

inbox.get("/ticket-types", async (c) => {
  const rows = await listTicketTypes(true);
  const counts = await db
    .select({ id: C.ticketTypeId, n: sql<number>`count(*)::int` })
    .from(C)
    .where(isNotNull(C.ticketTypeId))
    .groupBy(C.ticketTypeId);
  const byId = new Map(counts.map((r) => [r.id, r.n]));
  return c.json({ ticketTypes: rows.map((t) => ({ ...ticketTypeDTO(t), ticketCount: byId.get(t.id) ?? 0 })) });
});

inbox.post("/ticket-types", async (c) => {
  const body = ticketTypeSchema.parse(await c.req.json());
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.ticketTypes);
  const [row] = await db
    .insert(schema.ticketTypes)
    .values({
      ...body,
      description: body.description ?? null,
      customerCanCreate: body.category === "customer" && body.customerCanCreate,
      attributes: normalizeAttributeDefs(body.attributes),
      states: normalizeStates(body.states),
      position: n,
    })
    .returning();
  return c.json({ ticketType: ticketTypeDTO(row) }, 201);
});

inbox.patch("/ticket-types/:id", async (c) => {
  const current = await db.query.ticketTypes.findFirst({ where: eq(schema.ticketTypes.id, c.req.param("id")) });
  if (!current) throw notFound("Ticket type not found");
  // No defaults here: a partial update must leave unspecified fields alone.
  const body = z
    .object({
      name: z.string().trim().min(1, "Give the ticket type a name").max(80),
      icon: z.string().trim().min(1).max(16),
      description: z.string().trim().max(500).nullable(),
      category: z.enum(["customer", "back_office", "tracker"]),
      customerCanCreate: z.boolean(),
      attributes: z.array(attributeDefSchema).max(40),
      states: statesSchema.nullable(),
      archived: z.boolean(),
    })
    .partial()
    .parse(await c.req.json());
  const { attributes, states, ...rest } = body;
  const category = body.category ?? current.category;
  if (body.category && body.category !== current.category) {
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(C).where(eq(C.ticketTypeId, current.id));
    if (n > 0) throw badRequest("This type already has tickets, so its category can't change. Create a new type instead.");
  }
  const [row] = await db
    .update(schema.ticketTypes)
    .set({
      ...rest,
      ...(attributes ? { attributes: normalizeAttributeDefs(attributes) } : {}),
      ...(states !== undefined ? { states: normalizeStates(states) } : {}),
      customerCanCreate: category === "customer" && (body.customerCanCreate ?? current.customerCanCreate),
    })
    .where(eq(schema.ticketTypes.id, current.id))
    .returning();
  return c.json({ ticketType: ticketTypeDTO(row) });
});

/** Delete an unused type; types with tickets are archived instead so those tickets keep their fields. */
inbox.delete("/ticket-types/:id", async (c) => {
  const id = c.req.param("id");
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(C).where(eq(C.ticketTypeId, id));
  if (n > 0) {
    await db.update(schema.ticketTypes).set({ archived: true }).where(eq(schema.ticketTypes.id, id));
    return c.json({ ok: true, archived: true });
  }
  await db.delete(schema.ticketTypes).where(eq(schema.ticketTypes.id, id));
  return c.json({ ok: true, archived: false });
});
