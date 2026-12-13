import { Hono, type Context } from "hono";
import { z } from "zod";
import { and, asc, desc, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, type Contact, type User, contactToken, createSession, publicUser, requireAdmin, requireContact, requireUser } from "../lib/auth.js";
import { badRequest, forbidden, notFound, unauthorized } from "../lib/errors.js";
import { excerpt } from "../lib/markdown.js";
import { notifyPostFollowers, postFollowerIds } from "../services/feedback/notifications.js";
import { getSetting } from "../lib/settings.js";
import { slugify, uniqueSlug } from "../lib/slug.js";
import { contactDisplayName, findOrCreateContactByEmail } from "../services/contacts.js";
import { notifySubscribers, postUrl, readUnsubscribeToken, subscribe, unsubscribe } from "../services/feedback/notify.js";
import { emitCommentCreated, emitContactCreated, emitPostCreated, emitPostStatusChanged, emitPostVoted } from "../services/webhooks/events.js";
import { postCompanies, postSpendSql, revenueForPosts } from "../services/companies.js";

/**
 * Feedback boards, posts, votes, comments and the public roadmap
 * (Featurebase / Quackback style).
 */
export const feedback = new Hono<AppEnv>();

const P = schema.posts;
const B = schema.boards;
const S = schema.postStatuses;
const C = schema.postComments;
type Ctx = Context<AppEnv>;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Authors may edit or delete their own post for this long. */
const EDIT_WINDOW_MS = 60 * 60_000;

const isTeam = (c: Ctx) => Boolean(c.get("user"));

/** The contact the current viewer acts as. Team members map to a contact with their email. */
async function viewerContact(c: Ctx, opts: { create?: boolean } = {}): Promise<Contact | null> {
  const contact = c.get("contact");
  if (contact) return contact;
  const user = c.get("user");
  if (!user) return null;
  if (opts.create) return findOrCreateContactByEmail(user.email, user.name);
  return (await db.query.contacts.findFirst({ where: eq(schema.contacts.email, user.email.toLowerCase()) })) ?? null;
}

/** Anonymous visitors become a lead contact with a portal session. */
async function createAnonymousContact(c: Ctx) {
  const [lead] = await db.insert(schema.contacts).values({ kind: "lead" }).returning();
  emitContactCreated(lead.id);
  await createSession(c, { contactId: lead.id });
  return lead;
}

export async function recount(tx: Tx | typeof db, postIds: string[]) {
  for (const id of postIds) {
    await tx
      .update(P)
      .set({
        // Imported vote totals (CSV import without voter identities) stay part of the count.
        voteCount: sql`(select count(*)::int from post_votes where post_id = ${id}) + ${P.importedVoteCount}`,
        commentCount: sql`(select count(*)::int from post_comments where post_id = ${id} and is_internal = false and status_change_id is null)`,
      })
      .where(eq(P.id, id));
  }
}

async function statusMap() {
  const rows = await db.select().from(S).orderBy(asc(S.position));
  return new Map(rows.map((s) => [s.id, s]));
}
const statusDTO = (s: typeof S.$inferSelect | undefined | null) =>
  s ? { id: s.id, name: s.name, color: s.color, category: s.category } : null;

async function defaultStatusId() {
  const d = (await db.query.postStatuses.findFirst({ where: eq(S.isDefault, true) })) ??
    (await db.query.postStatuses.findFirst({ orderBy: asc(S.position) }));
  return d?.id ?? null;
}

/* ───────────── Post rows ───────────── */

function postFields(contactId: string | null) {
  return {
    post: P,
    boardSlug: B.slug,
    boardName: B.name,
    boardPrivate: B.isPrivate,
    contactName: schema.contacts.name,
    contactEmail: schema.contacts.email,
    contactAvatar: schema.contacts.avatarUrl,
    userName: schema.users.name,
    userAvatar: schema.users.avatarUrl,
    voted: contactId
      ? sql<boolean>`exists(select 1 from post_votes v where v.post_id = ${P.id} and v.contact_id = ${contactId})`
      : sql<boolean>`false`,
  };
}

function postQuery(contactId: string | null) {
  return db
    .select(postFields(contactId))
    .from(P)
    .innerJoin(B, eq(B.id, P.boardId))
    .leftJoin(schema.contacts, eq(schema.contacts.id, P.authorContactId))
    .leftJoin(schema.users, eq(schema.users.id, P.authorUserId));
}

type PostRow = Awaited<ReturnType<ReturnType<typeof postQuery>["execute"]>>[number];

function authorDTO(r: Pick<PostRow, "contactName" | "contactEmail" | "contactAvatar" | "userName" | "userAvatar">) {
  if (r.userName) return { name: r.userName, avatarUrl: r.userAvatar, isTeam: true };
  if (r.contactName || r.contactEmail) return { name: contactDisplayName({ name: r.contactName, email: r.contactEmail }), avatarUrl: r.contactAvatar, isTeam: false };
  return { name: "Anonymous", avatarUrl: null, isTeam: false };
}

function postDTO(r: PostRow, statuses: Map<string, typeof S.$inferSelect>) {
  const p = r.post;
  return {
    id: p.id,
    number: p.number,
    slug: p.slug,
    title: p.title,
    excerpt: excerpt(p.body, 180),
    board: { id: p.boardId, slug: r.boardSlug, name: r.boardName, isPrivate: r.boardPrivate },
    status: statusDTO(p.statusId ? statuses.get(p.statusId) : null),
    author: authorDTO(r),
    voteCount: p.voteCount,
    commentCount: p.commentCount,
    voted: Boolean(r.voted),
    pinned: p.pinned,
    approved: p.approved,
    eta: p.eta,
    tags: p.tags,
    mergedIntoId: p.mergedIntoId,
    createdAt: p.createdAt,
  };
}

/** Conditions that hide posts the viewer shouldn't see. */
function visibility(c: Ctx, contactId: string | null): SQL[] {
  if (isTeam(c)) return [];
  return [
    eq(B.isPrivate, false),
    contactId ? or(eq(P.approved, true), eq(P.authorContactId, contactId))! : eq(P.approved, true),
  ];
}

function canEditPost(c: Ctx, p: typeof P.$inferSelect, contactId: string | null) {
  if (isTeam(c)) return true;
  return Boolean(contactId && p.authorContactId === contactId && Date.now() - p.createdAt.getTime() < EDIT_WINDOW_MS);
}

function assertCanEdit(c: Ctx, p: typeof P.$inferSelect, contactId: string | null, verb: "edit" | "delete") {
  if (canEditPost(c, p, contactId)) return;
  if (!contactId || p.authorContactId !== contactId) throw forbidden(`You can only ${verb} your own posts.`);
  throw forbidden(`Posts can only be ${verb === "edit" ? "edited" : "deleted"} within an hour of posting.`);
}

async function loadPost(id: string) {
  const p = await db.query.posts.findFirst({ where: eq(P.id, id) });
  if (!p) throw notFound("Post not found");
  return p;
}

/** Throws 404 if the viewer can't see the post's board. */
async function assertVisible(c: Ctx, p: typeof P.$inferSelect, contactId: string | null) {
  if (isTeam(c)) return;
  const board = await db.query.boards.findFirst({ where: eq(B.id, p.boardId) });
  if (!board || board.isPrivate) throw notFound("Post not found");
  if (!p.approved && p.authorContactId !== contactId) throw notFound("Post not found");
}

/* ───────────── Boards ───────────── */

const boardInput = z.object({
  name: z.string().trim().min(1).max(80),
  slug: z.string().trim().max(60).optional(),
  description: z.string().trim().max(500).nullish(),
  isPrivate: z.boolean().optional(),
  allowAnonymous: z.boolean().optional(),
});

async function boardList(team: boolean) {
  const postCount = sql<number>`(select count(*)::int from posts p where p.board_id = boards.id and p.merged_into_id is null and p.approved = true)`;
  const rows = await db
    .select({ board: B, postCount })
    .from(B)
    .where(team ? undefined : eq(B.isPrivate, false))
    .orderBy(asc(B.position), asc(B.createdAt));
  return rows.map(({ board: b, postCount }) => ({
    id: b.id,
    slug: b.slug,
    name: b.name,
    description: b.description,
    isPrivate: b.isPrivate,
    allowAnonymous: b.allowAnonymous,
    position: b.position,
    postCount: Number(postCount),
  }));
}

feedback.get("/boards", async (c) => c.json(await boardList(isTeam(c))));

feedback.get("/boards/:slug", async (c) => {
  const b = (await boardList(isTeam(c))).find((x) => x.slug === c.req.param("slug"));
  if (!b) throw notFound("Board not found");
  return c.json(b);
});

async function boardSlug(input: string, exceptId?: string) {
  return uniqueSlug(input, async (s) => {
    const hit = await db.query.boards.findFirst({ where: eq(B.slug, s) });
    return Boolean(hit && hit.id !== exceptId);
  });
}

feedback.post("/boards", requireAdmin, async (c) => {
  const body = boardInput.parse(await c.req.json());
  const [{ max }] = await db.select({ max: sql<number>`coalesce(max(${B.position}), -1)::int` }).from(B);
  const [b] = await db
    .insert(B)
    .values({
      name: body.name,
      slug: await boardSlug(body.slug || body.name),
      description: body.description ?? null,
      isPrivate: body.isPrivate ?? false,
      allowAnonymous: body.allowAnonymous ?? false,
      position: Number(max) + 1,
    })
    .returning();
  return c.json(b, 201);
});

feedback.post("/boards/reorder", requireAdmin, async (c) => {
  const { ids } = z.object({ ids: z.array(z.string()) }).parse(await c.req.json());
  await db.transaction(async (tx) => {
    for (const [i, id] of ids.entries()) await tx.update(B).set({ position: i }).where(eq(B.id, id));
  });
  return c.json({ ok: true });
});

feedback.patch("/boards/:id", requireAdmin, async (c) => {
  const body = boardInput.partial().parse(await c.req.json());
  const id = c.req.param("id");
  const patch: Partial<typeof B.$inferInsert> = { ...body, slug: undefined };
  if (body.slug !== undefined) patch.slug = await boardSlug(slugify(body.slug || body.name || "board"), id);
  const [b] = await db.update(B).set(patch).where(eq(B.id, id)).returning();
  if (!b) throw notFound("Board not found");
  return c.json(b);
});

feedback.delete("/boards/:id", requireAdmin, async (c) => {
  const [b] = await db.delete(B).where(eq(B.id, c.req.param("id"))).returning();
  if (!b) throw notFound("Board not found");
  return c.json({ ok: true });
});

/* ───────────── Statuses ───────────── */

const statusInput = z.object({
  name: z.string().trim().min(1).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a hex color like #3b82f6"),
  category: z.enum(["open", "active", "done", "closed"]),
  showOnRoadmap: z.boolean().optional(),
  isDefault: z.boolean().optional(),
});

feedback.get("/statuses", async (c) => {
  const rows = await db.select().from(S).orderBy(asc(S.position));
  return c.json(rows);
});

feedback.post("/statuses", requireAdmin, async (c) => {
  const body = statusInput.parse(await c.req.json());
  const row = await db.transaction(async (tx) => {
    if (body.isDefault) await tx.update(S).set({ isDefault: false });
    const [{ max }] = await tx.select({ max: sql<number>`coalesce(max(${S.position}), -1)::int` }).from(S);
    const [s] = await tx.insert(S).values({ ...body, position: Number(max) + 1 }).returning();
    return s;
  });
  return c.json(row, 201);
});

feedback.post("/statuses/reorder", requireAdmin, async (c) => {
  const { ids } = z.object({ ids: z.array(z.string()) }).parse(await c.req.json());
  await db.transaction(async (tx) => {
    for (const [i, id] of ids.entries()) await tx.update(S).set({ position: i }).where(eq(S.id, id));
  });
  return c.json({ ok: true });
});

feedback.patch("/statuses/:id", requireAdmin, async (c) => {
  const body = statusInput.partial().parse(await c.req.json());
  const id = c.req.param("id");
  if (body.isDefault === false) {
    const cur = await db.query.postStatuses.findFirst({ where: eq(S.id, id) });
    if (cur?.isDefault) throw badRequest("Pick another status as the default instead.");
  }
  const row = await db.transaction(async (tx) => {
    if (body.isDefault) await tx.update(S).set({ isDefault: false }).where(ne(S.id, id));
    const [s] = await tx.update(S).set(body).where(eq(S.id, id)).returning();
    return s;
  });
  if (!row) throw notFound("Status not found");
  return c.json(row);
});

feedback.delete("/statuses/:id", requireAdmin, async (c) => {
  const id = c.req.param("id");
  const s = await db.query.postStatuses.findFirst({ where: eq(S.id, id) });
  if (!s) throw notFound("Status not found");
  if (s.isDefault) throw badRequest("You can't delete the default status. Make another status the default first.");
  const fallback = await defaultStatusId();
  await db.transaction(async (tx) => {
    await tx.update(P).set({ statusId: fallback }).where(eq(P.statusId, id));
    await tx.delete(S).where(eq(S.id, id));
  });
  return c.json({ ok: true });
});

/* ───────────── Posts: listing ───────────── */

const listQuery = z.object({
  board: z.string().optional(),
  status: z.string().optional(),
  /** `revenue` (team only): total monthly spend of the companies that voted. */
  sort: z.enum(["trending", "top", "new", "revenue"]).optional(),
  q: z.string().trim().max(200).optional(),
  approved: z.enum(["true", "false"]).optional(),
  /** Portal "Show" filter for the signed-in contact. */
  mine: z.enum(["1", "true"]).optional(),
  voted: z.enum(["1", "true"]).optional(),
  following: z.enum(["1", "true"]).optional(),
  tag: z.string().trim().max(40).optional(),
  cursor: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

function searchCond(q: string) {
  return or(
    sql`${P.title} ilike ${"%" + q.replace(/[%_\\]/g, "\\$&") + "%"}`,
    sql`to_tsvector('english', ${P.title} || ' ' || ${P.body}) @@ websearch_to_tsquery('english', ${q})`,
  )!;
}

feedback.get("/posts", async (c) => {
  const qp = listQuery.parse(c.req.query());
  const contact = await viewerContact(c);
  const cid = contact?.id ?? null;
  const team = isTeam(c);
  const sort = qp.sort ?? (await getSetting("feedback")).defaultSort;
  const limit = qp.limit ?? 20;
  const offset = qp.cursor ?? 0;

  const conds: SQL[] = [isNull(P.mergedIntoId), ...visibility(c, cid)];
  if (qp.board) conds.push(eq(B.slug, qp.board));
  if (qp.status) conds.push(eq(P.statusId, qp.status));
  if (qp.q) conds.push(searchCond(qp.q));
  if (team && qp.approved) conds.push(eq(P.approved, qp.approved === "true"));
  if (qp.tag) conds.push(sql`${P.tags} @> ${JSON.stringify([qp.tag])}::jsonb`);
  if (qp.mine || qp.voted || qp.following) {
    // Personal filters need a contact; without one there's nothing to show.
    if (!cid) return c.json({ posts: [], nextCursor: null });
    if (qp.mine) conds.push(eq(P.authorContactId, cid));
    if (qp.voted) conds.push(sql`exists(select 1 from post_votes v where v.post_id = ${P.id} and v.contact_id = ${cid})`);
    if (qp.following) conds.push(sql`exists(select 1 from post_subscriptions s where s.post_id = ${P.id} and s.contact_id = ${cid})`);
  }

  const order: SQL[] = [desc(P.pinned)];
  if (sort === "trending")
    order.push(sql`(${P.voteCount} + 1) / power(extract(epoch from (now() - ${P.createdAt})) / 3600 + 2, 1.5) desc`);
  if (sort === "top") order.push(desc(P.voteCount));
  if (sort === "revenue" && team) order.push(sql`${postSpendSql(P.id)} desc`, desc(P.voteCount));
  order.push(desc(P.createdAt));

  const rows = await postQuery(cid)
    .where(and(...conds))
    .orderBy(...order)
    .limit(limit + 1)
    .offset(offset);
  const statuses = await statusMap();
  const hasMore = rows.length > limit;
  // Team only: companies behind the votes and their monthly spend (cents).
  const revenue = team ? await revenueForPosts(rows.slice(0, limit).map((r) => r.post.id)) : null;
  return c.json({
    posts: rows.slice(0, limit).map((r) => ({ ...postDTO(r, statuses), ...(revenue ? { revenue: revenue.get(r.post.id) ?? { companyCount: 0, monthlySpend: 0 } } : {}) })),
    nextCursor: hasMore ? offset + limit : null,
  });
});

/** Duplicate suggestions while typing a new post. */
feedback.get("/posts/similar", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  const words = q.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter((w) => w.length > 1).slice(0, 12) ?? [];
  if (!words.length) return c.json({ posts: [] });
  const tsq = words.map((w) => `${w}:*`).join(" | ");
  const contact = await viewerContact(c);
  const cid = contact?.id ?? null;
  const match = sql`to_tsvector('english', ${P.title}) @@ to_tsquery('english', ${tsq})`;
  const rows = await postQuery(cid)
    .where(and(isNull(P.mergedIntoId), ...visibility(c, cid), match))
    .orderBy(sql`ts_rank(to_tsvector('english', ${P.title}), to_tsquery('english', ${tsq})) desc`, desc(P.voteCount))
    .limit(5);
  const statuses = await statusMap();
  return c.json({ posts: rows.map((r) => postDTO(r, statuses)) });
});

/** Filter counts for the admin sidebar. */
feedback.get("/posts/counts", requireUser, async (c) => {
  const rows = await db
    .select({ boardId: P.boardId, statusId: P.statusId, approved: P.approved, n: sql<number>`count(*)::int` })
    .from(P)
    .where(isNull(P.mergedIntoId))
    .groupBy(P.boardId, P.statusId, P.approved);
  const byStatus: Record<string, number> = {};
  const byBoard: Record<string, number> = {};
  let total = 0;
  let pending = 0;
  for (const r of rows) {
    const n = Number(r.n);
    total += n;
    if (!r.approved) pending += n;
    if (r.statusId) byStatus[r.statusId] = (byStatus[r.statusId] ?? 0) + n;
    byBoard[r.boardId] = (byBoard[r.boardId] ?? 0) + n;
  }
  return c.json({ total, pending, byStatus, byBoard });
});

/** Tags in use. Visitors only see tags of public, approved posts. */
feedback.get("/tags", async (c) => {
  const rows = isTeam(c)
    ? await db.execute<{ tag: string }>(sql`select distinct jsonb_array_elements_text(tags) as tag from posts order by 1`)
    : await db.execute<{ tag: string }>(
        sql`select distinct jsonb_array_elements_text(p.tags) as tag from posts p join boards b on b.id = p.board_id
            where b.is_private = false and p.approved = true and p.merged_into_id is null order by 1`,
      );
  return c.json([...rows].map((r) => r.tag));
});

/** Manual order from the admin roadmap board first, then votes. */
const roadmapOrder = [asc(P.roadmapPosition), desc(P.voteCount), desc(P.createdAt)];

feedback.get("/roadmap", async (c) => {
  const board = c.req.query("board");
  const contact = await viewerContact(c);
  const cid = contact?.id ?? null;
  const statuses = await db.select().from(S).where(eq(S.showOnRoadmap, true)).orderBy(asc(S.position));
  if (!statuses.length) return c.json({ columns: [] });
  const conds: SQL[] = [
    isNull(P.mergedIntoId),
    inArray(P.statusId, statuses.map((s) => s.id)),
    eq(B.isPrivate, false),
    eq(P.approved, true),
  ];
  if (board) conds.push(eq(B.slug, board));
  const rows = await postQuery(cid).where(and(...conds)).orderBy(...roadmapOrder).limit(1000);
  const map = new Map(statuses.map((s) => [s.id, s]));
  return c.json({
    columns: statuses.map((s) => ({
      status: statusDTO(s)!,
      posts: rows.filter((r) => r.post.statusId === s.id).slice(0, 100).map((r) => postDTO(r, map)),
    })),
  });
});

/* ───────────── Admin roadmap board ───────────── */

/**
 * Kanban data for /admin/feedback/roadmap: one column per roadmap status (or every
 * status with all=1), private boards included, with owner for the cards.
 */
feedback.get("/roadmap/board", requireUser, async (c) => {
  const q = z.object({ board: z.string().optional(), all: z.enum(["1", "true"]).optional() }).parse(c.req.query());
  const statuses = await db
    .select()
    .from(S)
    .where(q.all ? undefined : eq(S.showOnRoadmap, true))
    .orderBy(asc(S.position));
  if (!statuses.length) return c.json({ columns: [] });
  const conds: SQL[] = [isNull(P.mergedIntoId), inArray(P.statusId, statuses.map((s) => s.id))];
  if (q.board) conds.push(eq(B.slug, q.board));
  const user = c.get("user")!;
  const me = await db.query.contacts.findFirst({ where: eq(schema.contacts.email, user.email.toLowerCase()) });
  const rows = await postQuery(me?.id ?? null).where(and(...conds)).orderBy(...roadmapOrder).limit(2000);
  const ownerIds = [...new Set(rows.map((r) => r.post.ownerId).filter((x): x is string => Boolean(x)))];
  const owners = ownerIds.length ? await db.select().from(schema.users).where(inArray(schema.users.id, ownerIds)) : [];
  const ownerMap = new Map(owners.map((u) => [u.id, publicUser(u)]));
  const map = new Map(statuses.map((s) => [s.id, s]));
  return c.json({
    columns: statuses.map((s) => ({
      status: { ...statusDTO(s)!, showOnRoadmap: s.showOnRoadmap },
      posts: rows
        .filter((r) => r.post.statusId === s.id)
        .map((r) => ({ ...postDTO(r, map), owner: r.post.ownerId ? (ownerMap.get(r.post.ownerId) ?? null) : null, roadmapPosition: r.post.roadmapPosition })),
    })),
  });
});

/**
 * Move a card: optionally into another status (through the normal status-change path,
 * so followers are emailed and notified), placed before `beforeId` (or at the end).
 */
feedback.post("/roadmap/move", requireUser, async (c) => {
  const body = z
    .object({ postId: z.string(), statusId: z.string(), beforeId: z.string().nullish(), notify: z.boolean().optional().default(true) })
    .parse(await c.req.json());
  const p = await loadPost(body.postId);
  const status = await db.query.postStatuses.findFirst({ where: eq(S.id, body.statusId) });
  if (!status) throw badRequest("Status not found");
  const changed = p.statusId !== status.id ? await changeStatus(p, status, c.get("user")!, { notify: body.notify }) : false;
  await db.transaction(async (tx) => {
    const column = await tx
      .select({ id: P.id })
      .from(P)
      .where(and(eq(P.statusId, status.id), isNull(P.mergedIntoId), ne(P.id, p.id)))
      .orderBy(...roadmapOrder);
    const ids = column.map((r) => r.id);
    const at = body.beforeId ? ids.indexOf(body.beforeId) : -1;
    ids.splice(at === -1 ? ids.length : at, 0, p.id);
    for (const [i, id] of ids.entries()) await tx.update(P).set({ roadmapPosition: i + 1 }).where(eq(P.id, id));
  });
  return c.json({ ok: true, changed });
});

/* ───────────── Embeddable widget identity ───────────── */

/**
 * First-party handoff for the embeddable feedback widget: the signed-in portal tab
 * fetches a contact token and posts it to the iframe, which then sends it as
 * `Authorization: Contact <token>` (third-party cookies are often blocked).
 */
feedback.get("/embed-token", requireContact, async (c) => {
  const contact = c.get("contact")!;
  return c.json({ token: contactToken(contact.id), contact: { id: contact.id, name: contact.name, email: contact.email } });
});

/* ───────────── Posts: detail + CRUD ───────────── */

feedback.get("/posts/:slug", async (c) => {
  const key = c.req.param("slug");
  const contact = await viewerContact(c);
  const cid = contact?.id ?? null;
  const [row] = await postQuery(cid).where(or(eq(P.slug, key), eq(P.id, key))).limit(1);
  if (!row) throw notFound("Post not found");
  const p = row.post;
  await assertVisible(c, p, cid);
  const statuses = await statusMap();
  const team = isTeam(c);

  const [owner, mergedInto, mergedPosts, sub] = await Promise.all([
    p.ownerId ? db.query.users.findFirst({ where: eq(schema.users.id, p.ownerId) }) : null,
    p.mergedIntoId ? db.query.posts.findFirst({ where: eq(P.id, p.mergedIntoId), columns: { id: true, slug: true, title: true } }) : null,
    db.select({ id: P.id, slug: P.slug, title: P.title, createdAt: P.createdAt }).from(P).where(eq(P.mergedIntoId, p.id)).orderBy(desc(P.createdAt)),
    cid ? db.query.postSubscriptions.findFirst({ where: and(eq(schema.postSubscriptions.postId, p.id), eq(schema.postSubscriptions.contactId, cid)) }) : null,
  ]);

  return c.json({
    ...postDTO(row, statuses),
    body: p.body,
    updatedAt: p.updatedAt,
    owner: owner ? publicUser(owner) : null,
    mergedInto: mergedInto ?? null,
    mergedPosts,
    subscribed: Boolean(sub),
    canEdit: canEditPost(c, p, cid),
    canDelete: canEditPost(c, p, cid),
    isAuthor: Boolean(cid && p.authorContactId === cid),
    sourceConversationId: team ? p.sourceConversationId : undefined,
    authorContactId: team ? p.authorContactId : undefined,
    companies: team ? await postCompanies(p.id) : undefined,
    revenue: team ? ((await revenueForPosts([p.id])).get(p.id) ?? { companyCount: 0, monthlySpend: 0 }) : undefined,
  });
});

/** Store a new post; a contact author automatically votes for and follows it. */
export async function insertPost(input: {
  boardId: string;
  statusId?: string | null;
  title: string;
  body: string;
  authorContactId: string | null;
  authorUserId: string | null;
  approved: boolean;
  sourceConversationId?: string | null;
}) {
  const statusId = input.statusId || (await defaultStatusId());
  const slug = await uniqueSlug(input.title, async (s) => Boolean(await db.query.posts.findFirst({ where: eq(P.slug, s), columns: { id: true } })));
  const { authorContactId } = input;
  const post = await db.transaction(async (tx) => {
    const [p] = await tx
      .insert(P)
      .values({
        slug,
        boardId: input.boardId,
        statusId,
        title: input.title,
        body: input.body,
        authorContactId,
        authorUserId: input.authorUserId,
        approved: input.approved,
        sourceConversationId: input.sourceConversationId ?? null,
        voteCount: authorContactId ? 1 : 0,
      })
      .returning();
    if (authorContactId) {
      await tx.insert(schema.postVotes).values({ postId: p.id, contactId: authorContactId }).onConflictDoNothing();
      await tx.insert(schema.postSubscriptions).values({ postId: p.id, contactId: authorContactId }).onConflictDoNothing();
    }
    return p;
  });
  emitPostCreated(post.id);
  return post;
}

const createPost = z.object({
  boardId: z.string().min(1),
  title: z.string().trim().min(3, "Give your post a title of at least 3 characters").max(200),
  body: z.string().max(20_000).optional().default(""),
  authorContactId: z.string().optional(),
  sourceConversationId: z.string().optional(),
  statusId: z.string().optional(),
});

feedback.post("/posts", async (c) => {
  const body = createPost.parse(await c.req.json());
  const user = c.get("user");
  const board = await db.query.boards.findFirst({ where: eq(B.id, body.boardId) });
  if (!board || (board.isPrivate && !user)) throw badRequest("Board not found");

  let authorContactId: string | null = null;
  let authorUserId: string | null = null;
  /** Returned when an anonymous contact was created, for the embed widget. */
  let newToken: string | undefined;
  if (user) {
    if (body.authorContactId) {
      const ct = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, body.authorContactId) });
      if (!ct) throw badRequest("Contact not found");
      authorContactId = ct.id;
    } else authorUserId = user.id;
  } else {
    let contact = c.get("contact");
    if (!contact) {
      if (!board.allowAnonymous) throw unauthorized("Sign in to post feedback");
      contact = await createAnonymousContact(c);
      newToken = contactToken(contact.id);
    }
    authorContactId = contact.id;
  }

  const { requireApproval } = await getSetting("feedback");
  const post = await insertPost({
    boardId: board.id,
    statusId: user ? body.statusId : undefined,
    title: body.title,
    body: body.body,
    authorContactId,
    authorUserId,
    approved: Boolean(user) || !requireApproval,
    sourceConversationId: user ? (body.sourceConversationId ?? null) : null,
  });

  const [row] = await postQuery(authorContactId).where(eq(P.id, post.id));
  return c.json({ ...postDTO(row, await statusMap()), url: postUrl(post.slug), contactToken: newToken }, 201);
});

const patchPost = z.object({
  title: z.string().trim().min(3).max(200).optional(),
  body: z.string().max(20_000).optional(),
  boardId: z.string().optional(),
  ownerId: z.string().nullable().optional(),
  eta: z.coerce.date().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  pinned: z.boolean().optional(),
  approved: z.boolean().optional(),
});

feedback.patch("/posts/:id", async (c) => {
  const p = await loadPost(c.req.param("id"));
  const body = patchPost.parse(await c.req.json());
  const contact = await viewerContact(c);
  assertCanEdit(c, p, contact?.id ?? null, "edit");
  const team = isTeam(c);
  const teamOnly = ["boardId", "ownerId", "eta", "tags", "pinned", "approved"] as const;
  if (!team && teamOnly.some((k) => body[k] !== undefined)) throw forbidden();
  if (body.boardId && !(await db.query.boards.findFirst({ where: eq(B.id, body.boardId) }))) throw badRequest("Board not found");
  if (body.ownerId && !(await db.query.users.findFirst({ where: eq(schema.users.id, body.ownerId) }))) throw badRequest("Team member not found");
  const patch = { ...body, tags: body.tags ? [...new Set(body.tags)] : undefined };
  await db.update(P).set(patch).where(eq(P.id, p.id));
  return c.json({ ok: true });
});

feedback.delete("/posts/:id", async (c) => {
  const p = await loadPost(c.req.param("id"));
  const contact = await viewerContact(c);
  assertCanEdit(c, p, contact?.id ?? null, "delete");
  await db.transaction(async (tx) => {
    // Posts merged into this one become standalone again.
    await tx.update(P).set({ mergedIntoId: null }).where(eq(P.mergedIntoId, p.id));
    await tx.delete(P).where(eq(P.id, p.id));
  });
  return c.json({ ok: true });
});

/* ───────────── Team actions ───────────── */

/**
 * The one status-change path (post pane, roadmap board): updates the post, adds the
 * "Marked as …" activity item, moves it to the end of its new roadmap column and
 * emails + notifies followers.
 */
export async function changeStatus(p: typeof P.$inferSelect, status: typeof S.$inferSelect, user: User, opts: { message?: string; notify?: boolean } = {}) {
  const msg = (opts.message ?? "").trim();
  if (p.statusId === status.id && !msg) return false;
  await db.transaction(async (tx) => {
    const patch: Partial<typeof P.$inferInsert> = { statusId: status.id };
    if (p.statusId !== status.id) {
      const [{ max }] = await tx.select({ max: sql<number>`coalesce(max(${P.roadmapPosition}), 0)::int` }).from(P).where(eq(P.statusId, status.id));
      patch.roadmapPosition = Number(max) + 1;
    }
    await tx.update(P).set(patch).where(eq(P.id, p.id));
    await tx.insert(C).values({ postId: p.id, authorUserId: user.id, body: msg, statusChangeId: status.id });
  });
  if (p.statusId !== status.id) emitPostStatusChanged(p.id, p.statusId);
  if ((opts.notify ?? true) && p.approved && !p.mergedIntoId) {
    notifySubscribers({
      postId: p.id,
      excludeEmail: user.email,
      subject: `"${p.title}" is now ${status.name}`,
      markdown: `**${user.name}** marked [${p.title}](${postUrl(p.slug)}) as **${status.name}**.${msg ? `\n\n${msg.split("\n").map((l) => `> ${l}`).join("\n")}` : ""}\n\n[View the post](${postUrl(p.slug)})`,
    });
    const body = msg ? excerpt(msg, 160) : "";
    const url = `/p/${p.slug}`;
    const followers = await postFollowerIds(p.id, { email: user.email });
    const isAuthor = (id: string) => id === p.authorContactId;
    // The author gets a personal message; other followers a neutral one.
    notifyPostFollowers(p.id, { kind: "post_status", title: `Your post "${p.title}" was marked as ${status.name}`, body, url }, {}, followers.filter(isAuthor));
    notifyPostFollowers(p.id, { kind: "post_status", title: `"${p.title}" was marked as ${status.name}`, body, url }, {}, followers.filter((id) => !isAuthor(id)));
  }
  return true;
}

feedback.post("/posts/:id/status", requireUser, async (c) => {
  const p = await loadPost(c.req.param("id"));
  const body = z
    .object({ statusId: z.string(), message: z.string().max(10_000).optional().default(""), notify: z.boolean().optional().default(true) })
    .parse(await c.req.json());
  const status = await db.query.postStatuses.findFirst({ where: eq(S.id, body.statusId) });
  if (!status) throw badRequest("Status not found");
  const changed = await changeStatus(p, status, c.get("user")!, { message: body.message, notify: body.notify });
  return c.json({ ok: true, changed });
});

feedback.post("/posts/:id/merge", requireUser, async (c) => {
  const p = await loadPost(c.req.param("id"));
  const { intoId } = z.object({ intoId: z.string() }).parse(await c.req.json());
  if (intoId === p.id) throw badRequest("A post can't be merged into itself.");
  const target = await loadPost(intoId);
  if (target.mergedIntoId) throw badRequest("That post was itself merged. Merge into the post it was merged into.");
  const user = c.get("user")!;
  // Collect followers before their subscriptions move to the target.
  const followers = p.approved && !p.mergedIntoId ? await postFollowerIds(p.id, { email: user.email }) : [];
  await db.transaction(async (tx) => {
    const votes = await tx.select().from(schema.postVotes).where(eq(schema.postVotes.postId, p.id));
    if (votes.length) await tx.insert(schema.postVotes).values(votes.map((v) => ({ ...v, postId: target.id }))).onConflictDoNothing();
    await tx.delete(schema.postVotes).where(eq(schema.postVotes.postId, p.id));
    const subs = await tx.select().from(schema.postSubscriptions).where(eq(schema.postSubscriptions.postId, p.id));
    if (subs.length) await tx.insert(schema.postSubscriptions).values(subs.map((s) => ({ ...s, postId: target.id }))).onConflictDoNothing();
    await tx.update(C).set({ postId: target.id }).where(eq(C.postId, p.id));
    await tx.update(P).set({ mergedIntoId: target.id }).where(or(eq(P.id, p.id), eq(P.mergedIntoId, p.id)));
    // Imported (count-only) votes have no voters to dedupe, so carry them over as-is.
    if (p.importedVoteCount) {
      await tx.update(P).set({ importedVoteCount: sql`${P.importedVoteCount} + ${p.importedVoteCount}` }).where(eq(P.id, target.id));
      await tx.update(P).set({ importedVoteCount: 0 }).where(eq(P.id, p.id));
    }
    await recount(tx, [p.id, target.id]);
  });
  notifyPostFollowers(
    target.id,
    { kind: "post_merged", title: `"${p.title}" was merged into "${target.title}"`, body: "Your vote and follow moved to that post.", url: `/p/${target.slug}` },
    {},
    followers,
  );
  return c.json({ ok: true, into: { id: target.id, slug: target.slug } });
});

/* ───────────── Votes ───────────── */

feedback.post("/posts/:id/vote", async (c) => {
  const p = await loadPost(c.req.param("id"));
  let contact = await viewerContact(c, { create: true });
  let newToken: string | undefined;
  if (!contact) {
    if (!(await getSetting("feedback")).allowAnonymousVoting) throw unauthorized("Sign in to vote");
    contact = await createAnonymousContact(c);
    newToken = contactToken(contact.id);
  }
  await assertVisible(c, p, contact.id);
  if (p.mergedIntoId) throw badRequest("This post was merged. Vote on the post it was merged into.");
  const cid = contact.id;
  const voted = await db.transaction(async (tx) => {
    const inserted = await tx.insert(schema.postVotes).values({ postId: p.id, contactId: cid }).onConflictDoNothing().returning();
    if (inserted.length) {
      await tx.insert(schema.postSubscriptions).values({ postId: p.id, contactId: cid }).onConflictDoNothing();
      await tx.update(P).set({ voteCount: sql`${P.voteCount} + 1` }).where(eq(P.id, p.id));
      return true;
    }
    await tx.delete(schema.postVotes).where(and(eq(schema.postVotes.postId, p.id), eq(schema.postVotes.contactId, cid)));
    await tx.update(P).set({ voteCount: sql`greatest(${P.voteCount} - 1, 0)` }).where(eq(P.id, p.id));
    return false;
  });
  if (voted) emitPostVoted(p.id, cid);
  const fresh = await loadPost(p.id);
  return c.json({ voted, voteCount: fresh.voteCount, contactToken: newToken });
});

feedback.get("/posts/:id/voters", requireUser, async (c) => {
  const rows = await db
    .select({ contact: schema.contacts, createdAt: schema.postVotes.createdAt })
    .from(schema.postVotes)
    .innerJoin(schema.contacts, eq(schema.contacts.id, schema.postVotes.contactId))
    .where(eq(schema.postVotes.postId, c.req.param("id")))
    .orderBy(desc(schema.postVotes.createdAt));
  return c.json(
    rows.map((r) => ({
      id: r.contact.id,
      name: contactDisplayName(r.contact),
      email: r.contact.email,
      avatarUrl: r.contact.avatarUrl,
      kind: r.contact.kind,
      votedAt: r.createdAt,
    })),
  );
});

/** Add a vote on behalf of a contact (team "add voter", API). Returns false if they had already voted. */
export async function addVoter(postId: string, contactId: string) {
  const added = await db.transaction(async (tx) => {
    const inserted = await tx.insert(schema.postVotes).values({ postId, contactId }).onConflictDoNothing().returning();
    await tx.insert(schema.postSubscriptions).values({ postId, contactId }).onConflictDoNothing();
    await recount(tx, [postId]);
    return inserted.length > 0;
  });
  if (added) emitPostVoted(postId, contactId);
  return added;
}

export async function removeVoter(postId: string, contactId: string) {
  await db.transaction(async (tx) => {
    await tx.delete(schema.postVotes).where(and(eq(schema.postVotes.postId, postId), eq(schema.postVotes.contactId, contactId)));
    await recount(tx, [postId]);
  });
}

feedback.post("/posts/:id/voters", requireUser, async (c) => {
  const p = await loadPost(c.req.param("id"));
  const body = z.object({ email: z.string().trim().toLowerCase().email(), name: z.string().trim().optional() }).parse(await c.req.json());
  const contact = await findOrCreateContactByEmail(body.email, body.name);
  await addVoter(p.id, contact.id);
  const fresh = await loadPost(p.id);
  return c.json({ ok: true, voteCount: fresh.voteCount });
});

feedback.delete("/posts/:id/voters/:contactId", requireUser, async (c) => {
  const p = await loadPost(c.req.param("id"));
  await removeVoter(p.id, c.req.param("contactId"));
  return c.json({ ok: true });
});

/* ───────────── Subscriptions ───────────── */

feedback.post("/posts/:id/subscription", async (c) => {
  const p = await loadPost(c.req.param("id"));
  const { subscribed } = z.object({ subscribed: z.boolean() }).parse(await c.req.json());
  const contact = await viewerContact(c, { create: true });
  if (!contact) throw unauthorized("Sign in to follow this post");
  if (subscribed) await subscribe([contact.id], p.id);
  else await unsubscribe(contact.id, [p.id]);
  return c.json({ subscribed });
});

feedback.get("/posts/:id/unsubscribe", async (c) => {
  const p = await db.query.posts.findFirst({ where: eq(P.id, c.req.param("id")) });
  const contactId = p ? readUnsubscribeToken(p.id, c.req.query("token")) : null;
  if (!p || !contactId) return c.redirect("/feedback?unsubscribed=invalid");
  await unsubscribe(contactId, [p.id]);
  return c.redirect(`/p/${p.slug}?unsubscribed=1`);
});

/* ───────────── Comments ───────────── */

feedback.get("/posts/:id/comments", async (c) => {
  const p = await loadPost(c.req.param("id"));
  const contact = await viewerContact(c);
  const cid = contact?.id ?? null;
  await assertVisible(c, p, cid);
  const team = isTeam(c);
  const user = c.get("user");
  const rows = await db
    .select({
      comment: C,
      contactName: schema.contacts.name,
      contactEmail: schema.contacts.email,
      contactAvatar: schema.contacts.avatarUrl,
      userName: schema.users.name,
      userAvatar: schema.users.avatarUrl,
    })
    .from(C)
    .leftJoin(schema.contacts, eq(schema.contacts.id, C.authorContactId))
    .leftJoin(schema.users, eq(schema.users.id, C.authorUserId))
    .where(and(eq(C.postId, p.id), team ? undefined : eq(C.isInternal, false)))
    .orderBy(asc(C.createdAt));
  const statuses = await statusMap();
  const dto = rows.map((r) => {
    const m = r.comment;
    const own = Boolean((user && m.authorUserId === user.id) || (cid && m.authorContactId === cid));
    return {
      id: m.id,
      parentId: m.parentId,
      body: m.body,
      isInternal: m.isInternal,
      pinned: m.pinned,
      isTeam: Boolean(m.authorUserId),
      author: authorDTO(r),
      status: m.statusChangeId ? (statusDTO(statuses.get(m.statusChangeId)) ?? { id: m.statusChangeId, name: "a removed status", color: "#9aa29d", category: "open" }) : null,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      canEdit: own && !m.statusChangeId,
      canDelete: own || team,
      replies: [] as unknown[],
    };
  });
  const byId = new Map(dto.map((d) => [d.id, d]));
  const top: typeof dto = [];
  for (const d of dto) {
    const parent = d.parentId ? byId.get(d.parentId) : null;
    if (parent) parent.replies.push(d);
    else top.push(d);
  }
  top.sort((a, b) => Number(b.pinned) - Number(a.pinned));
  return c.json(top);
});

feedback.post("/posts/:id/comments", async (c) => {
  const p = await loadPost(c.req.param("id"));
  const body = z
    .object({ body: z.string().trim().min(1, "Write something first").max(20_000), parentId: z.string().nullish(), isInternal: z.boolean().optional() })
    .parse(await c.req.json());
  const user = c.get("user");
  const contact = user ? null : c.get("contact");
  if (!user && !contact) throw unauthorized("Sign in to comment");
  await assertVisible(c, p, contact?.id ?? null);
  const isInternal = Boolean(user && body.isInternal);

  const comment = await createComment(p, { body: body.body, parentId: body.parentId, isInternal, user, contact });
  return c.json(comment, 201);
});

/**
 * Store a comment (one level of threading), keep counts and follows in sync, and
 * email + notify followers when the team replies publicly.
 */
export async function createComment(
  p: typeof P.$inferSelect,
  input: { body: string; parentId?: string | null; isInternal: boolean; user: User | null; contact: Contact | null },
) {
  const { user, contact, isInternal } = input;
  let parentId: string | null = null;
  if (input.parentId) {
    const parent = await db.query.postComments.findFirst({ where: and(eq(C.id, input.parentId), eq(C.postId, p.id)) });
    if (!parent) throw badRequest("The comment you replied to no longer exists.");
    parentId = parent.parentId ?? parent.id; // one level of threading
  }

  const comment = await db.transaction(async (tx) => {
    const [m] = await tx
      .insert(C)
      .values({ postId: p.id, parentId, body: input.body, isInternal, authorUserId: user?.id ?? null, authorContactId: contact?.id ?? null })
      .returning();
    if (!isInternal) await recount(tx, [p.id]);
    if (contact) await tx.insert(schema.postSubscriptions).values({ postId: p.id, contactId: contact.id }).onConflictDoNothing();
    return m;
  });

  if (user && !isInternal && p.approved && !p.mergedIntoId) {
    notifySubscribers({
      postId: p.id,
      excludeEmail: user.email,
      subject: `New reply on "${p.title}"`,
      markdown: `**${user.name}** from the team commented on [${p.title}](${postUrl(p.slug)}):\n\n${input.body.split("\n").map((l) => `> ${l}`).join("\n")}\n\n[Join the conversation](${postUrl(p.slug)})`,
    });
    notifyPostFollowers(
      p.id,
      { kind: "post_comment", title: `${user.name} replied on "${p.title}"`, body: excerpt(input.body, 160), url: `/p/${p.slug}` },
      { email: user.email },
    );
  }
  emitCommentCreated(comment.id);
  return comment;
}

async function loadOwnComment(c: Ctx, id: string, mode: "edit" | "delete") {
  const m = await db.query.postComments.findFirst({ where: eq(C.id, id) });
  if (!m) throw notFound("Comment not found");
  const user = c.get("user");
  const contact = c.get("contact");
  const own = Boolean((user && m.authorUserId === user.id) || (!user && contact && m.authorContactId === contact.id));
  if (!own && !(mode === "delete" && user)) throw forbidden("You can only change your own comments.");
  return m;
}

feedback.patch("/comments/:id", async (c) => {
  const m = await loadOwnComment(c, c.req.param("id"), "edit");
  const body = z.object({ body: z.string().trim().min(1).max(20_000) }).parse(await c.req.json());
  if (m.statusChangeId && !c.get("user")) throw forbidden();
  const [u] = await db.update(C).set({ body: body.body }).where(eq(C.id, m.id)).returning();
  return c.json(u);
});

feedback.delete("/comments/:id", async (c) => {
  const m = await loadOwnComment(c, c.req.param("id"), "delete");
  await db.transaction(async (tx) => {
    await tx.delete(C).where(or(eq(C.id, m.id), eq(C.parentId, m.id)));
    await recount(tx, [m.postId]);
  });
  return c.json({ ok: true });
});

feedback.post("/comments/:id/pin", requireUser, async (c) => {
  const { pinned } = z.object({ pinned: z.boolean() }).parse(await c.req.json());
  const [u] = await db.update(C).set({ pinned }).where(eq(C.id, c.req.param("id"))).returning();
  if (!u) throw notFound("Comment not found");
  return c.json(u);
});
