import { asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { config } from "../../config.js";
import { publicUrl } from "../../lib/domains.js";

/**
 * Public REST API (v1) + webhook object shapes: snake_case, ISO timestamps
 * (Dates serialize as ISO strings), every object carries an `object` name.
 * Webhook payloads use the same shapes, so a webhook `data.conversation`
 * is exactly what `GET /api/v1/conversations/:id` returns.
 */

type Contact = typeof schema.contacts.$inferSelect;
type User = typeof schema.users.$inferSelect;
type Conversation = typeof schema.conversations.$inferSelect;
type Message = typeof schema.messages.$inferSelect;
type TicketType = typeof schema.ticketTypes.$inferSelect;
type Post = typeof schema.posts.$inferSelect;
type PostStatus = typeof schema.postStatuses.$inferSelect;
type Comment = typeof schema.postComments.$inferSelect;
type Board = typeof schema.boards.$inferSelect;
type Entry = typeof schema.changelogEntries.$inferSelect;
type Collection = typeof schema.helpCollections.$inferSelect;
type Article = typeof schema.helpArticles.$inferSelect;
type Component = typeof schema.statusComponents.$inferSelect;
type Incident = typeof schema.incidents.$inferSelect;

const uniq = (ids: (string | null | undefined)[]) => [...new Set(ids.filter(Boolean))] as string[];

export const contactJSON = (c: Contact) => ({
  object: "contact" as const,
  id: c.id,
  external_id: c.externalId,
  email: c.email,
  name: c.name,
  avatar_url: c.avatarUrl,
  role: c.kind,
  email_verified: c.emailVerified,
  attributes: c.attributes,
  last_seen_at: c.lastSeenAt,
  blocked: c.blocked,
  created_at: c.createdAt,
  updated_at: c.updatedAt,
});

export const teammateJSON = (u: User) => ({
  object: "teammate" as const,
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.role,
  avatar_url: u.avatarUrl,
  away: u.away,
  created_at: u.createdAt,
});

/* ───────────── Conversations + tickets ───────────── */

async function tagsByConversation(ids: string[]) {
  const map = new Map<string, { id: string; name: string; color: string }[]>();
  if (!ids.length) return map;
  const rows = await db
    .select({ conversationId: schema.conversationTags.conversationId, id: schema.tags.id, name: schema.tags.name, color: schema.tags.color })
    .from(schema.conversationTags)
    .innerJoin(schema.tags, eq(schema.tags.id, schema.conversationTags.tagId))
    .where(inArray(schema.conversationTags.conversationId, ids))
    .orderBy(asc(schema.tags.name));
  for (const r of rows) {
    const list = map.get(r.conversationId) ?? [];
    list.push({ id: r.id, name: r.name, color: r.color });
    map.set(r.conversationId, list);
  }
  return map;
}

async function typesById(ids: string[]) {
  const rows = ids.length ? await db.select().from(schema.ticketTypes).where(inArray(schema.ticketTypes.id, ids)) : [];
  return new Map(rows.map((r) => [r.id, r]));
}

function ticketPart(c: Conversation, type: TicketType | undefined) {
  if (!c.ticketTypeId) return null;
  return {
    ticket_type_id: c.ticketTypeId,
    ticket_type: type ? { id: type.id, name: type.name, icon: type.icon, category: type.category } : null,
    category: c.ticketCategory ?? "customer",
    state: c.ticketState ?? "submitted",
    title: c.ticketTitle ?? type?.name ?? "Ticket",
    attributes: c.ticketAttributes ?? {},
    linked_conversation_id: c.linkedConversationId,
    created_at: c.ticketCreatedAt ?? c.createdAt,
  };
}

function conversationBase(c: Conversation, tags: { id: string; name: string; color: string }[], type: TicketType | undefined) {
  return {
    object: "conversation" as const,
    id: c.id,
    number: c.number,
    contact_id: c.contactId,
    subject: c.subject,
    channel: c.channel,
    status: c.status,
    priority: c.priority,
    assignee_id: c.assigneeId,
    team_id: c.teamAssigneeId,
    snoozed_until: c.snoozedUntil,
    spam: c.spam,
    last_message_at: c.lastMessageAt,
    last_message_preview: c.lastMessagePreview,
    waiting_since: c.waitingSince,
    first_response_at: c.firstResponseAt,
    closed_at: c.closedAt,
    rating: c.rating,
    rating_remark: c.ratingRemark,
    created_by_id: c.createdByUserId,
    tags,
    ticket: ticketPart(c, type),
    created_at: c.createdAt,
    updated_at: c.updatedAt,
  };
}

export async function conversationsJSON(list: Conversation[]) {
  const [tags, types] = await Promise.all([tagsByConversation(list.map((c) => c.id)), typesById(uniq(list.map((c) => c.ticketTypeId)))]);
  return list.map((c) => conversationBase(c, tags.get(c.id) ?? [], c.ticketTypeId ? types.get(c.ticketTypeId) : undefined));
}
export const conversationJSON = async (c: Conversation) => (await conversationsJSON([c]))[0]!;

export async function ticketsJSON(list: Conversation[]) {
  const types = await typesById(uniq(list.map((c) => c.ticketTypeId)));
  return list.map((c) => {
    const type = c.ticketTypeId ? types.get(c.ticketTypeId) : undefined;
    return {
      object: "ticket" as const,
      id: c.id,
      number: c.number,
      ticket_type_id: c.ticketTypeId,
      ticket_type: type ? { id: type.id, name: type.name, icon: type.icon, category: type.category } : null,
      category: c.ticketCategory ?? "customer",
      state: c.ticketState ?? "submitted",
      title: c.ticketTitle ?? type?.name ?? "Ticket",
      attributes: c.ticketAttributes ?? {},
      contact_id: c.contactId,
      assignee_id: c.assigneeId,
      team_id: c.teamAssigneeId,
      status: c.status,
      linked_conversation_id: c.linkedConversationId,
      created_at: c.ticketCreatedAt ?? c.createdAt,
      updated_at: c.updatedAt,
    };
  });
}
export const ticketJSON = async (c: Conversation) => (await ticketsJSON([c]))[0]!;

export const ticketTypeJSON = (t: TicketType) => ({
  object: "ticket_type" as const,
  id: t.id,
  name: t.name,
  icon: t.icon,
  description: t.description,
  category: t.category,
  customer_can_create: t.customerCanCreate,
  archived: t.archived,
  attributes: t.attributes.map((a) => ({
    id: a.id,
    name: a.name,
    type: a.type,
    options: a.options ?? null,
    required: a.required,
    visible_to_customer: a.visibleToCustomer,
    customer_can_edit: a.customerCanEdit,
  })),
});

export async function messagesJSON(list: Message[]) {
  const [users, contacts] = await Promise.all([
    (async () => {
      const ids = uniq(list.map((m) => m.authorUserId));
      return ids.length ? db.select().from(schema.users).where(inArray(schema.users.id, ids)) : [];
    })(),
    (async () => {
      const ids = uniq(list.map((m) => m.authorContactId));
      return ids.length ? db.select().from(schema.contacts).where(inArray(schema.contacts.id, ids)) : [];
    })(),
  ]);
  const u = new Map(users.map((x) => [x.id, x]));
  const ct = new Map(contacts.map((x) => [x.id, x]));
  return list.map((m) => {
    const user = m.authorUserId ? u.get(m.authorUserId) : undefined;
    const contact = m.authorContactId ? ct.get(m.authorContactId) : undefined;
    const author =
      m.authorType === "agent" || (m.authorType === "system" && user)
        ? { type: m.authorType === "agent" ? ("teammate" as const) : ("system" as const), id: user?.id ?? null, name: user?.name ?? null, email: user?.email ?? null }
        : m.authorType === "contact"
          ? { type: "contact" as const, id: contact?.id ?? null, name: contact?.name ?? null, email: contact?.email ?? null }
          : { type: m.authorType, id: null, name: null, email: null };
    return {
      object: "message" as const,
      id: m.id,
      conversation_id: m.conversationId,
      part_type: m.authorType === "system" ? ("event" as const) : m.isNote ? ("note" as const) : ("reply" as const),
      author,
      body: m.body,
      attachments: m.attachments.map((a) => ({ id: a.id, filename: a.filename, content_type: a.contentType, size: a.size, url: `${config.appUrl}/api/uploads/${a.id}` })),
      quick_replies: m.quickReplies?.length ? m.quickReplies : null,
      event: m.event ?? null,
      via_email: Boolean(m.emailMessageId),
      created_at: m.createdAt,
    };
  });
}
export const messageJSON = async (m: Message) => (await messagesJSON([m]))[0]!;

/* ───────────── Feedback ───────────── */

export const boardJSON = (b: Board) => ({
  object: "board" as const,
  id: b.id,
  slug: b.slug,
  name: b.name,
  description: b.description,
  is_private: b.isPrivate,
  allow_anonymous: b.allowAnonymous,
  position: b.position,
  created_at: b.createdAt,
});

export const postStatusJSON = (s: PostStatus) => ({
  object: "post_status" as const,
  id: s.id,
  name: s.name,
  color: s.color,
  category: s.category,
  show_on_roadmap: s.showOnRoadmap,
  is_default: s.isDefault,
  position: s.position,
});

async function peopleFor(userIds: (string | null)[], contactIds: (string | null)[]) {
  const [users, contacts] = await Promise.all([
    uniq(userIds).length ? db.select().from(schema.users).where(inArray(schema.users.id, uniq(userIds))) : [],
    uniq(contactIds).length ? db.select().from(schema.contacts).where(inArray(schema.contacts.id, uniq(contactIds))) : [],
  ]);
  return { users: new Map(users.map((x) => [x.id, x])), contacts: new Map(contacts.map((x) => [x.id, x])) };
}
type People = Awaited<ReturnType<typeof peopleFor>>;

function authorOf(people: People, userId: string | null, contactId: string | null) {
  const u = userId ? people.users.get(userId) : undefined;
  if (u) return { type: "teammate" as const, id: u.id, name: u.name, email: u.email };
  const c = contactId ? people.contacts.get(contactId) : undefined;
  if (c) return { type: "contact" as const, id: c.id, name: c.name, email: c.email };
  return null;
}

export async function postsJSON(list: Post[]) {
  const [people, statuses] = await Promise.all([
    peopleFor(list.map((p) => p.authorUserId), list.map((p) => p.authorContactId)),
    db.select().from(schema.postStatuses),
  ]);
  const st = new Map(statuses.map((s) => [s.id, s]));
  return list.map((p) => {
    const s = p.statusId ? st.get(p.statusId) : undefined;
    return {
      object: "post" as const,
      id: p.id,
      number: p.number,
      slug: p.slug,
      url: publicUrl("portal", `/p/${p.slug}`),
      title: p.title,
      body: p.body,
      board_id: p.boardId,
      status: s ? { id: s.id, name: s.name, color: s.color, category: s.category } : null,
      author: authorOf(people, p.authorUserId, p.authorContactId),
      owner_id: p.ownerId,
      vote_count: p.voteCount,
      comment_count: p.commentCount,
      eta: p.eta,
      tags: p.tags,
      pinned: p.pinned,
      approved: p.approved,
      merged_into_id: p.mergedIntoId,
      source_conversation_id: p.sourceConversationId,
      created_at: p.createdAt,
      updated_at: p.updatedAt,
    };
  });
}
export const postJSON = async (p: Post) => (await postsJSON([p]))[0]!;

export async function commentsJSON(list: Comment[]) {
  const people = await peopleFor(list.map((m) => m.authorUserId), list.map((m) => m.authorContactId));
  return list.map((m) => ({
    object: "comment" as const,
    id: m.id,
    post_id: m.postId,
    parent_id: m.parentId,
    body: m.body,
    is_internal: m.isInternal,
    status_change_id: m.statusChangeId,
    pinned: m.pinned,
    author: authorOf(people, m.authorUserId, m.authorContactId),
    created_at: m.createdAt,
    updated_at: m.updatedAt,
  }));
}
export const commentJSON = async (m: Comment) => (await commentsJSON([m]))[0]!;

/* ───────────── Changelog + help ───────────── */

export const entryState = (e: Entry) =>
  e.status !== "published" ? "draft" : e.publishedAt && e.publishedAt.getTime() > Date.now() ? "scheduled" : "published";

export const entryJSON = (e: Entry) => ({
  object: "changelog_entry" as const,
  id: e.id,
  slug: e.slug,
  url: publicUrl("changelog", `/changelog/${e.slug}`),
  title: e.title,
  body: e.body,
  categories: e.categories,
  cover_image_url: e.coverImageUrl,
  status: e.status,
  state: entryState(e),
  published_at: e.publishedAt,
  notify: e.notify,
  notified_at: e.notifiedAt,
  linked_post_ids: e.linkedPostIds,
  author_id: e.authorId,
  created_at: e.createdAt,
  updated_at: e.updatedAt,
});

export const collectionJSON = (c: Collection) => ({
  object: "help_collection" as const,
  id: c.id,
  slug: c.slug,
  name: c.name,
  description: c.description,
  icon: c.icon,
  parent_id: c.parentId,
  position: c.position,
  created_at: c.createdAt,
  updated_at: c.updatedAt,
});

export const articleJSON = (a: Article) => ({
  object: "help_article" as const,
  id: a.id,
  slug: a.slug,
  url: publicUrl("help", `/help/a/${a.slug}`),
  title: a.title,
  description: a.description,
  body: a.body,
  status: a.status,
  collection_id: a.collectionId,
  author_id: a.authorId,
  position: a.position,
  views: a.views,
  reactions: { sad: a.reactionsSad, neutral: a.reactionsNeutral, happy: a.reactionsHappy },
  published_at: a.publishedAt,
  created_at: a.createdAt,
  updated_at: a.updatedAt,
});

/* ───────────── Status ───────────── */

export const componentJSON = (c: Component) => ({
  object: "status_component" as const,
  id: c.id,
  name: c.name,
  description: c.description,
  group: c.groupName,
  status: c.status,
  position: c.position,
  created_at: c.createdAt,
});

export async function incidentsJSON(list: Incident[]) {
  if (!list.length) return [];
  const ids = list.map((i) => i.id);
  const [comps, updates] = await Promise.all([
    db
      .select({ incidentId: schema.incidentComponents.incidentId, id: schema.statusComponents.id, name: schema.statusComponents.name, status: schema.incidentComponents.status })
      .from(schema.incidentComponents)
      .innerJoin(schema.statusComponents, eq(schema.statusComponents.id, schema.incidentComponents.componentId))
      .where(inArray(schema.incidentComponents.incidentId, ids))
      .orderBy(asc(schema.statusComponents.position)),
    db.select().from(schema.incidentUpdates).where(inArray(schema.incidentUpdates.incidentId, ids)).orderBy(asc(schema.incidentUpdates.createdAt)),
  ]);
  return list.map((i) => ({
    object: "incident" as const,
    id: i.id,
    title: i.title,
    status: i.status,
    impact: i.impact,
    is_maintenance: i.isMaintenance,
    scheduled_for: i.scheduledFor,
    scheduled_until: i.scheduledUntil,
    automated: i.automated,
    resolved_at: i.resolvedAt,
    url: publicUrl("status", `/status/incidents/${i.id}`),
    components: comps.filter((c) => c.incidentId === i.id).map(({ id, name, status }) => ({ id, name, status })),
    updates: updates
      .filter((u) => u.incidentId === i.id)
      .map((u) => ({ id: u.id, status: u.status, body: u.body, author_id: u.authorId, created_at: u.createdAt })),
    created_at: i.createdAt,
    updated_at: i.updatedAt,
  }));
}
export const incidentJSON = async (i: Incident) => (await incidentsJSON([i]))[0]!;
