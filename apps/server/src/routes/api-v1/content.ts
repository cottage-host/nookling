import { Hono } from "hono";
import { z } from "zod";
import { and, asc, desc, eq, gt, ilike, inArray, isNull, lte, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { slugify, uniqueSlug } from "../../lib/slug.js";
import { findOrCreateContactByEmail } from "../../services/contacts.js";
import { notifyEntry } from "../../services/content/changelog-notify.js";
import { CLOSED_STATUSES, OPEN_STATUSES, recordDailyWorst, statusChanged, type IncidentStatus } from "../../services/status/core.js";
import { advanceMaintenance, createIncident, postIncidentUpdate } from "../../services/status/incidents.js";
import { emitComponentStatusChanged, emitEntryIfWentLive } from "../../services/webhooks/events.js";
import {
  articleJSON,
  boardJSON,
  collectionJSON,
  commentsJSON,
  commentJSON,
  componentJSON,
  contactJSON,
  entryJSON,
  entryState,
  incidentJSON,
  incidentsJSON,
  postStatusJSON,
  postsJSON as basePostsJSON,
} from "../../services/api/serializers.js";
import { linksForPosts } from "../../services/integrations/issues/service.js";
import { addVoter, changeStatus, createComment, insertPost, removeVoter } from "../feedback.js";
import { normalizeCategories, validPostIds } from "../changelog.js";
import { ApiError, actingTeammate, input, invalid, notFound, pager, type ApiEnv } from "./helpers.js";

/** Feedback, changelog, help center and status page. */
export const contentApi = new Hono<ApiEnv>();

const author = { author_id: z.string().optional(), author_email: z.email().optional() };
const like = (q: string) => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/* ───────────────────────── Feedback ───────────────────────── */

const P = schema.posts;

/** Posts with their linked GitHub/Linear issues. */
async function postsJSON(list: (typeof P.$inferSelect)[]) {
  const [rows, links] = await Promise.all([basePostsJSON(list), linksForPosts(list.map((p) => p.id))]);
  return rows.map((r) => ({
    ...r,
    linked_issues: (links.get(r.id) ?? []).map((l) => ({ provider: l.provider, key: l.key, title: l.title, url: l.url, state: l.state, state_name: l.stateName, linked_at: l.createdAt })),
  }));
}
const postJSON = async (p: typeof P.$inferSelect) => (await postsJSON([p]))[0]!;

contentApi.get("/boards", async (c) => {
  const rows = await db.select().from(schema.boards).orderBy(asc(schema.boards.position), asc(schema.boards.createdAt));
  return c.json({ data: rows.map(boardJSON), next_cursor: null });
});

contentApi.get("/post_statuses", async (c) => {
  const rows = await db.select().from(schema.postStatuses).orderBy(asc(schema.postStatuses.position));
  return c.json({ data: rows.map(postStatusJSON), next_cursor: null });
});

async function getPost(id: string) {
  const p = await db.query.posts.findFirst({ where: eq(P.id, id) });
  if (!p) throw notFound("Post");
  return p;
}

contentApi.get("/posts", async (c) => {
  const p = pager(c, P.createdAt, P.id);
  const q = z
    .object({ board_id: z.string().optional(), status_id: z.string().optional(), q: z.string().trim().max(200).optional(), include_merged: z.enum(["true", "false"]).optional() })
    .parse(c.req.query());
  const conds: (SQL | undefined)[] = [p.where];
  if (q.board_id) conds.push(eq(P.boardId, q.board_id));
  if (q.status_id) conds.push(eq(P.statusId, q.status_id));
  if (q.q) conds.push(ilike(P.title, like(q.q)));
  if (q.include_merged !== "true") conds.push(isNull(P.mergedIntoId));
  const rows = await db.select().from(P).where(and(...conds)).orderBy(...p.orderBy).limit(p.fetch);
  const page = p.page(rows, (r) => r);
  return c.json({ data: await postsJSON(page.data), next_cursor: page.next_cursor });
});

contentApi.get("/posts/:id", async (c) => c.json({ data: await postJSON(await getPost(c.req.param("id"))) }));

/** New post on behalf of a contact (contact_email) or a teammate (author_id / author_email / the key's creator). */
contentApi.post("/posts", async (c) => {
  const body = await input(
    c,
    z.object({
      board_id: z.string(),
      title: z.string().trim().min(3, "Give the post a title of at least 3 characters").max(200),
      body: z.string().max(20_000).default(""),
      contact_email: z.email().optional(),
      contact_name: z.string().trim().max(200).optional(),
      status_id: z.string().optional(),
      ...author,
    }),
  );
  const board = await db.query.boards.findFirst({ where: eq(schema.boards.id, body.board_id) });
  if (!board) throw invalid("Board not found");
  if (body.status_id && !(await db.query.postStatuses.findFirst({ where: eq(schema.postStatuses.id, body.status_id) }))) throw invalid("Status not found");
  const contact = body.contact_email ? await findOrCreateContactByEmail(body.contact_email, body.contact_name) : null;
  const user = contact ? null : await actingTeammate(c, body);
  const post = await insertPost({
    boardId: board.id,
    statusId: body.status_id,
    title: body.title,
    body: body.body,
    authorContactId: contact?.id ?? null,
    authorUserId: user?.id ?? null,
    approved: true,
  });
  return c.json({ data: await postJSON(post) }, 201);
});

contentApi.patch("/posts/:id", async (c) => {
  const p = await getPost(c.req.param("id"));
  const body = await input(
    c,
    z.object({
      title: z.string().trim().min(3).max(200).optional(),
      body: z.string().max(20_000).optional(),
      board_id: z.string().optional(),
      owner_id: z.string().nullable().optional(),
      eta: z.coerce.date().nullable().optional(),
      tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
      pinned: z.boolean().optional(),
      approved: z.boolean().optional(),
      status_id: z.string().optional(),
      /** Shown with the status change and emailed to followers. */
      status_message: z.string().max(10_000).optional(),
      /** Email + notify followers about the status change (default true). */
      notify: z.boolean().default(true),
      ...author,
    }),
  );
  if (body.board_id && !(await db.query.boards.findFirst({ where: eq(schema.boards.id, body.board_id) }))) throw invalid("Board not found");
  if (body.owner_id && !(await db.query.users.findFirst({ where: eq(schema.users.id, body.owner_id) }))) throw invalid("Teammate not found");
  const patch: Partial<typeof P.$inferInsert> = {};
  if (body.title !== undefined) patch.title = body.title;
  if (body.body !== undefined) patch.body = body.body;
  if (body.board_id !== undefined) patch.boardId = body.board_id;
  if (body.owner_id !== undefined) patch.ownerId = body.owner_id;
  if (body.eta !== undefined) patch.eta = body.eta;
  if (body.tags !== undefined) patch.tags = [...new Set(body.tags)];
  if (body.pinned !== undefined) patch.pinned = body.pinned;
  if (body.approved !== undefined) patch.approved = body.approved;
  if (Object.keys(patch).length) await db.update(P).set(patch).where(eq(P.id, p.id));
  if (body.status_id) {
    const status = await db.query.postStatuses.findFirst({ where: eq(schema.postStatuses.id, body.status_id) });
    if (!status) throw invalid("Status not found");
    await changeStatus(await getPost(p.id), status, await actingTeammate(c, body), { message: body.status_message, notify: body.notify });
  }
  return c.json({ data: await postJSON(await getPost(p.id)) });
});

contentApi.get("/posts/:id/voters", async (c) => {
  const p = await getPost(c.req.param("id"));
  const rows = await db
    .select({ contact: schema.contacts, votedAt: schema.postVotes.createdAt })
    .from(schema.postVotes)
    .innerJoin(schema.contacts, eq(schema.contacts.id, schema.postVotes.contactId))
    .where(eq(schema.postVotes.postId, p.id))
    .orderBy(desc(schema.postVotes.createdAt));
  return c.json({ data: rows.map((r) => ({ ...contactJSON(r.contact), voted_at: r.votedAt })), next_cursor: null });
});

contentApi.post("/posts/:id/voters", async (c) => {
  const p = await getPost(c.req.param("id"));
  if (p.mergedIntoId) throw invalid("This post was merged. Add the vote to the post it was merged into.");
  const body = await input(c, z.object({ email: z.email(), name: z.string().trim().max(200).optional() }));
  const contact = await findOrCreateContactByEmail(body.email, body.name);
  const added = await addVoter(p.id, contact.id);
  return c.json({ data: { added, post: await postJSON(await getPost(p.id)) } }, added ? 201 : 200);
});

/** Remove a vote by contact id, or by `?email=`. */
async function removeVote(postId: string, contactId: string | undefined) {
  const p = await getPost(postId);
  if (contactId) await removeVoter(p.id, contactId);
  return { data: { removed: Boolean(contactId), post: await postJSON(await getPost(p.id)) } };
}
contentApi.delete("/posts/:id/voters", async (c) => {
  const email = c.req.query("email")?.trim().toLowerCase();
  if (!email) throw invalid("Pass ?email= or use DELETE /posts/:id/voters/:contact_id");
  const ct = await db.query.contacts.findFirst({ where: eq(schema.contacts.email, email), columns: { id: true } });
  return c.json(await removeVote(c.req.param("id"), ct?.id));
});
contentApi.delete("/posts/:id/voters/:contactId", async (c) => c.json(await removeVote(c.req.param("id"), c.req.param("contactId"))));

contentApi.get("/posts/:id/comments", async (c) => {
  const p = await getPost(c.req.param("id"));
  const rows = await db.select().from(schema.postComments).where(eq(schema.postComments.postId, p.id)).orderBy(asc(schema.postComments.createdAt));
  return c.json({ data: await commentsJSON(rows), next_cursor: null });
});

/** Comment as a contact (contact_email) or a teammate (internal comments are team-only). */
contentApi.post("/posts/:id/comments", async (c) => {
  const p = await getPost(c.req.param("id"));
  const body = await input(
    c,
    z.object({
      body: z.string().trim().min(1, "Write something first").max(20_000),
      parent_id: z.string().nullish(),
      is_internal: z.boolean().default(false),
      contact_email: z.email().optional(),
      contact_name: z.string().trim().max(200).optional(),
      ...author,
    }),
  );
  const contact = body.contact_email ? await findOrCreateContactByEmail(body.contact_email, body.contact_name) : null;
  if (contact && body.is_internal) throw invalid("Internal comments are written by teammates");
  const user = contact ? null : await actingTeammate(c, body);
  const comment = await createComment(p, { body: body.body, parentId: body.parent_id, isInternal: body.is_internal, user, contact });
  return c.json({ data: await commentJSON(comment) }, 201);
});

/* ───────────────────────── Changelog ───────────────────────── */

const E = schema.changelogEntries;
type Entry = typeof E.$inferSelect;
const entrySlugExists = async (s: string) => Boolean(await db.query.changelogEntries.findFirst({ where: eq(E.slug, s), columns: { id: true } }));

async function getEntry(id: string) {
  const e = await db.query.changelogEntries.findFirst({ where: eq(E.id, id) });
  if (!e) throw notFound("Changelog entry");
  return e;
}

/** Email subscribers when the entry is live and notify is on (same as the admin editor). */
async function afterSave(before: Entry | null, row: Entry) {
  emitEntryIfWentLive(before, row);
  if (row.notify && !row.notifiedAt && entryState(row) === "published") await notifyEntry(row.id);
  return getEntry(row.id);
}

contentApi.get("/changelog/entries", async (c) => {
  const p = pager(c, E.createdAt, E.id);
  const state = c.req.query("state");
  const conds: (SQL | undefined)[] = [p.where];
  if (state === "draft") conds.push(eq(E.status, "draft"));
  if (state === "scheduled") conds.push(and(eq(E.status, "published"), gt(E.publishedAt, new Date())));
  if (state === "published") conds.push(and(eq(E.status, "published"), lte(E.publishedAt, new Date())));
  const rows = await db.select().from(E).where(and(...conds)).orderBy(...p.orderBy).limit(p.fetch);
  const page = p.page(rows, (r) => r);
  return c.json({ data: page.data.map(entryJSON), next_cursor: page.next_cursor });
});

contentApi.get("/changelog/entries/:id", async (c) => c.json({ data: entryJSON(await getEntry(c.req.param("id"))) }));

const entryInput = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  body: z.string().max(200_000).default(""),
  categories: z.array(z.string()).max(20).default([]),
  cover_image_url: z.string().trim().max(2000).nullish(),
  linked_post_ids: z.array(z.string()).max(50).default([]),
  notify: z.boolean().optional(),
  slug: z.string().trim().max(80).optional(),
  status: z.enum(["draft", "published"]).optional(),
  published_at: z.coerce.date().nullish(),
  ...author,
});

contentApi.post("/changelog/entries", async (c) => {
  const body = await input(c, entryInput);
  const user = await actingTeammate(c, body);
  const status = body.status ?? "draft";
  const [row] = await db
    .insert(E)
    .values({
      title: body.title,
      body: body.body,
      categories: normalizeCategories(body.categories),
      coverImageUrl: body.cover_image_url || null,
      linkedPostIds: await validPostIds(body.linked_post_ids),
      notify: body.notify ?? false,
      status,
      publishedAt: status === "published" ? (body.published_at ?? new Date()) : (body.published_at ?? null),
      authorId: user.id,
      slug: await uniqueSlug(body.slug || body.title, entrySlugExists),
    })
    .returning();
  return c.json({ data: entryJSON(await afterSave(null, row!)) }, 201);
});

contentApi.patch("/changelog/entries/:id", async (c) => {
  const existing = await getEntry(c.req.param("id"));
  const body = await input(c, entryInput.partial());
  const patch: Partial<Entry> = {};
  if (body.title !== undefined) patch.title = body.title;
  if (body.body !== undefined) patch.body = body.body;
  if (body.categories !== undefined) patch.categories = normalizeCategories(body.categories);
  if (body.cover_image_url !== undefined) patch.coverImageUrl = body.cover_image_url || null;
  if (body.linked_post_ids !== undefined) patch.linkedPostIds = await validPostIds(body.linked_post_ids);
  if (body.notify !== undefined) patch.notify = body.notify;
  if (body.slug && slugify(body.slug) !== existing.slug) patch.slug = await uniqueSlug(body.slug, entrySlugExists);
  if (body.status !== undefined) patch.status = body.status;
  if (body.published_at !== undefined) patch.publishedAt = body.published_at;
  if ((patch.status ?? existing.status) === "published" && !(patch.publishedAt ?? existing.publishedAt)) patch.publishedAt = new Date();
  const [row] = await db.update(E).set(patch).where(eq(E.id, existing.id)).returning();
  return c.json({ data: entryJSON(await afterSave(existing, row!)) });
});

/** Publish now, or schedule with a future published_at. */
contentApi.post("/changelog/entries/:id/publish", async (c) => {
  const existing = await getEntry(c.req.param("id"));
  const body = z.object({ published_at: z.coerce.date().nullish(), notify: z.boolean().optional() }).parse(await c.req.json().catch(() => ({})));
  const patch: Partial<Entry> = { status: "published", publishedAt: body.published_at ?? new Date() };
  if (body.notify !== undefined) patch.notify = body.notify;
  const [row] = await db.update(E).set(patch).where(eq(E.id, existing.id)).returning();
  return c.json({ data: entryJSON(await afterSave(existing, row!)) });
});

/* ───────────────────────── Help center ───────────────────────── */

const HC = schema.helpCollections;
const HA = schema.helpArticles;
const collectionSlugExists = async (s: string) => Boolean(await db.query.helpCollections.findFirst({ where: eq(HC.slug, s), columns: { id: true } }));
const articleSlugExists = async (s: string) => Boolean(await db.query.helpArticles.findFirst({ where: eq(HA.slug, s), columns: { id: true } }));

async function getCollection(id: string) {
  const col = await db.query.helpCollections.findFirst({ where: eq(HC.id, id) });
  if (!col) throw notFound("Collection");
  return col;
}
async function getArticle(id: string) {
  const a = await db.query.helpArticles.findFirst({ where: eq(HA.id, id) });
  if (!a) throw notFound("Article");
  return a;
}

async function validParent(collectionId: string | null, parentId: string | null | undefined) {
  if (!parentId) return null;
  if (parentId === collectionId) throw invalid("A collection can't be its own parent");
  const parent = await db.query.helpCollections.findFirst({ where: eq(HC.id, parentId) });
  if (!parent) throw invalid("Parent collection not found");
  if (parent.parentId) throw invalid("Sub-collections can only be one level deep");
  if (collectionId && (await db.query.helpCollections.findFirst({ where: eq(HC.parentId, collectionId), columns: { id: true } })))
    throw invalid("This collection has sub-collections, so it can't be nested");
  return parent.id;
}

contentApi.get("/help/collections", async (c) => {
  const rows = await db.select().from(HC).orderBy(asc(HC.position), asc(HC.createdAt));
  return c.json({ data: rows.map(collectionJSON), next_cursor: null });
});

contentApi.get("/help/collections/:id", async (c) => c.json({ data: collectionJSON(await getCollection(c.req.param("id"))) }));

const collectionInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  description: z.string().trim().max(500).nullish(),
  icon: z.string().trim().max(40).nullish(),
  parent_id: z.string().nullish(),
  slug: z.string().trim().max(80).optional(),
});

contentApi.post("/help/collections", async (c) => {
  const body = await input(c, collectionInput);
  const parentId = await validParent(null, body.parent_id);
  const [{ max }] = await db.select({ max: sql<number>`coalesce(max(${HC.position}), -1)::int` }).from(HC);
  const [row] = await db
    .insert(HC)
    .values({ name: body.name, description: body.description || null, icon: body.icon || null, parentId, slug: await uniqueSlug(body.slug || body.name, collectionSlugExists), position: max! + 1 })
    .returning();
  return c.json({ data: collectionJSON(row!) }, 201);
});

contentApi.patch("/help/collections/:id", async (c) => {
  const existing = await getCollection(c.req.param("id"));
  const body = await input(c, collectionInput.partial());
  const patch: Partial<typeof HC.$inferInsert> = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.description !== undefined) patch.description = body.description || null;
  if (body.icon !== undefined) patch.icon = body.icon || null;
  if (body.parent_id !== undefined) patch.parentId = await validParent(existing.id, body.parent_id);
  if (body.slug && slugify(body.slug) !== existing.slug) patch.slug = await uniqueSlug(body.slug, collectionSlugExists);
  const [row] = Object.keys(patch).length ? await db.update(HC).set(patch).where(eq(HC.id, existing.id)).returning() : [existing];
  return c.json({ data: collectionJSON(row!) });
});

contentApi.get("/help/articles", async (c) => {
  const p = pager(c, HA.createdAt, HA.id);
  const q = z.object({ collection_id: z.string().optional(), status: z.enum(["draft", "published"]).optional() }).parse(c.req.query());
  const conds: (SQL | undefined)[] = [p.where];
  if (q.collection_id) conds.push(q.collection_id === "none" ? isNull(HA.collectionId) : eq(HA.collectionId, q.collection_id));
  if (q.status) conds.push(eq(HA.status, q.status));
  const rows = await db.select().from(HA).where(and(...conds)).orderBy(...p.orderBy).limit(p.fetch);
  const page = p.page(rows, (r) => r);
  return c.json({ data: page.data.map(articleJSON), next_cursor: page.next_cursor });
});

contentApi.get("/help/articles/:id", async (c) => c.json({ data: articleJSON(await getArticle(c.req.param("id"))) }));

const articleInput = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  description: z.string().trim().max(400).nullish(),
  body: z.string().max(200_000).default(""),
  collection_id: z.string().nullish(),
  status: z.enum(["draft", "published"]).optional(),
  slug: z.string().trim().max(80).optional(),
  ...author,
});

async function checkCollection(id: string | null | undefined) {
  if (!id) return null;
  return (await getCollection(id).catch(() => {
    throw invalid("Collection not found");
  })).id;
}
async function nextPosition(collectionId: string | null) {
  const [{ max }] = await db
    .select({ max: sql<number>`coalesce(max(${HA.position}), -1)::int` })
    .from(HA)
    .where(collectionId ? eq(HA.collectionId, collectionId) : isNull(HA.collectionId));
  return max! + 1;
}

contentApi.post("/help/articles", async (c) => {
  const body = await input(c, articleInput);
  const user = await actingTeammate(c, body);
  const collectionId = await checkCollection(body.collection_id);
  const status = body.status ?? "draft";
  const [row] = await db
    .insert(HA)
    .values({
      title: body.title,
      description: body.description || null,
      body: body.body,
      collectionId,
      status,
      publishedAt: status === "published" ? new Date() : null,
      authorId: user.id,
      slug: await uniqueSlug(body.slug || body.title, articleSlugExists),
      position: await nextPosition(collectionId),
    })
    .returning();
  return c.json({ data: articleJSON(row!) }, 201);
});

contentApi.patch("/help/articles/:id", async (c) => {
  const existing = await getArticle(c.req.param("id"));
  const body = await input(c, articleInput.partial());
  const patch: Partial<typeof HA.$inferInsert> = {};
  if (body.title !== undefined) patch.title = body.title;
  if (body.description !== undefined) patch.description = body.description || null;
  if (body.body !== undefined) patch.body = body.body;
  if (body.collection_id !== undefined) {
    patch.collectionId = await checkCollection(body.collection_id);
    if (patch.collectionId !== existing.collectionId) patch.position = await nextPosition(patch.collectionId);
  }
  if (body.status && body.status !== existing.status) {
    patch.status = body.status;
    patch.publishedAt = body.status === "published" ? new Date() : null;
  }
  if (body.slug && slugify(body.slug) !== existing.slug) patch.slug = await uniqueSlug(body.slug, articleSlugExists);
  const [row] = Object.keys(patch).length ? await db.update(HA).set(patch).where(eq(HA.id, existing.id)).returning() : [existing];
  return c.json({ data: articleJSON(row!) });
});

contentApi.post("/help/articles/:id/publish", async (c) => {
  const existing = await getArticle(c.req.param("id"));
  const [row] = await db.update(HA).set({ status: "published", publishedAt: new Date() }).where(eq(HA.id, existing.id)).returning();
  return c.json({ data: articleJSON(row!) });
});

/* ───────────────────────── Status page ───────────────────────── */

const SC = schema.statusComponents;
const I = schema.incidents;
const componentStatuses = schema.componentStatusEnum.enumValues;
const incidentStatuses = ["investigating", "identified", "monitoring", "resolved"] as const;
const maintenanceStatuses = ["scheduled", "in_progress", "completed"] as const;
const componentChange = z.object({ id: z.string(), status: z.enum(componentStatuses) });

contentApi.get("/status/components", async (c) => {
  const rows = await db.select().from(SC).orderBy(asc(SC.position), asc(SC.createdAt));
  return c.json({ data: rows.map(componentJSON), next_cursor: null });
});

/** Set a component's manual status (as the status page editor does). */
contentApi.patch("/status/components/:id", async (c) => {
  const current = await db.query.statusComponents.findFirst({ where: eq(SC.id, c.req.param("id")) });
  if (!current) throw notFound("Component");
  const { status } = await input(c, z.object({ status: z.enum(componentStatuses) }));
  const [row] = await db.update(SC).set({ status }).where(eq(SC.id, current.id)).returning();
  await recordDailyWorst(current.id, status);
  if (status !== current.status) emitComponentStatusChanged(current.id, current.status);
  statusChanged({ componentId: current.id });
  return c.json({ data: componentJSON(row!) });
});

async function getIncident(id: string) {
  const inc = await db.query.incidents.findFirst({ where: eq(I.id, id) });
  if (!inc) throw notFound("Incident");
  return inc;
}

contentApi.get("/status/incidents", async (c) => {
  const p = pager(c, I.createdAt, I.id);
  const state = c.req.query("state");
  const conds: (SQL | undefined)[] = [p.where];
  if (state === "active") conds.push(inArray(I.status, OPEN_STATUSES));
  if (state === "resolved") conds.push(inArray(I.status, CLOSED_STATUSES));
  if (state === "scheduled") conds.push(and(eq(I.isMaintenance, true), eq(I.status, "scheduled")));
  const rows = await db.select().from(I).where(and(...conds)).orderBy(...p.orderBy).limit(p.fetch);
  const page = p.page(rows, (r) => r);
  return c.json({ data: await incidentsJSON(page.data), next_cursor: page.next_cursor });
});

contentApi.get("/status/incidents/:id", async (c) => c.json({ data: await incidentJSON(await getIncident(c.req.param("id"))) }));

/** Open an incident, or schedule maintenance with is_maintenance + scheduled_for/until. */
contentApi.post("/status/incidents", async (c) => {
  const body = await input(
    c,
    z.object({
      title: z.string().trim().min(1, "Give the incident a title").max(200),
      impact: z.enum(schema.incidentImpactEnum.enumValues).default("minor"),
      status: z.enum(incidentStatuses).default("investigating"),
      message: z.string().trim().min(1, "Write a first update").max(20_000),
      components: z.array(componentChange).max(200).default([]),
      notify: z.boolean().default(true),
      is_maintenance: z.boolean().default(false),
      scheduled_for: z.coerce.date().optional(),
      scheduled_until: z.coerce.date().optional(),
      ...author,
    }),
  );
  const user = await actingTeammate(c, body);
  if (body.is_maintenance) {
    if (!body.scheduled_for || !body.scheduled_until) throw invalid("Maintenance needs scheduled_for and scheduled_until");
    if (body.scheduled_until <= body.scheduled_for) throw invalid("The window must end after it starts");
  }
  const inc = await createIncident({
    title: body.title,
    impact: body.is_maintenance ? "maintenance" : body.impact,
    status: body.is_maintenance ? "scheduled" : body.status,
    body: body.message,
    components: body.is_maintenance ? body.components.map((x) => ({ id: x.id, status: "maintenance" as const })) : body.components,
    isMaintenance: body.is_maintenance,
    scheduledFor: body.scheduled_for ?? null,
    scheduledUntil: body.scheduled_until ?? null,
    authorId: user.id,
    notify: body.notify,
  });
  if (body.is_maintenance) await advanceMaintenance();
  return c.json({ data: await incidentJSON(await getIncident(inc.id)) }, 201);
});

const updateInput = {
  status: z.enum([...incidentStatuses, ...maintenanceStatuses]),
  message: z.string().trim().min(1, "Write an update").max(20_000),
  components: z.array(componentChange).max(200).default([]),
  notify: z.boolean().default(true),
};

async function postUpdate(c: Parameters<typeof actingTeammate>[0], incId: string, body: { status: string; message: string; components: z.infer<typeof componentChange>[]; notify: boolean; author_id?: string; author_email?: string }) {
  const inc = await getIncident(incId);
  const allowed: readonly string[] = inc.isMaintenance ? maintenanceStatuses : incidentStatuses;
  if (!allowed.includes(body.status)) throw invalid(`status must be one of: ${allowed.join(", ")}`);
  const user = await actingTeammate(c, body);
  await postIncidentUpdate(inc.id, { status: body.status as IncidentStatus, body: body.message, components: body.components, authorId: user.id, notify: body.notify });
}

/** Post an update (new status + message, optionally changing affected components). */
contentApi.post("/status/incidents/:id/updates", async (c) => {
  const body = await input(c, z.object({ ...updateInput, ...author }));
  await postUpdate(c, c.req.param("id"), body);
  return c.json({ data: await incidentJSON(await getIncident(c.req.param("id"))) }, 201);
});

/** Edit title/impact/window; pass status + message to post an update at the same time. */
contentApi.patch("/status/incidents/:id", async (c) => {
  const inc = await getIncident(c.req.param("id"));
  const body = await input(
    c,
    z.object({
      title: z.string().trim().min(1).max(200).optional(),
      impact: z.enum(schema.incidentImpactEnum.enumValues).optional(),
      scheduled_for: z.coerce.date().optional(),
      scheduled_until: z.coerce.date().optional(),
      status: updateInput.status.optional(),
      message: updateInput.message.optional(),
      components: updateInput.components,
      notify: updateInput.notify,
      ...author,
    }),
  );
  const patch: Partial<typeof I.$inferInsert> = {};
  if (body.title !== undefined) patch.title = body.title;
  if (body.impact !== undefined) patch.impact = body.impact;
  if (body.scheduled_for !== undefined) patch.scheduledFor = body.scheduled_for;
  if (body.scheduled_until !== undefined) patch.scheduledUntil = body.scheduled_until;
  if (Object.keys(patch).length) {
    await db.update(I).set({ ...patch, updatedAt: new Date() }).where(eq(I.id, inc.id));
    statusChanged({ incidentId: inc.id });
  }
  if (body.status || body.message) {
    if (!body.status || !body.message) throw invalid("Pass both status and message to post an update");
    await postUpdate(c, inc.id, { ...body, status: body.status, message: body.message });
  }
  return c.json({ data: await incidentJSON(await getIncident(inc.id)) });
});

/* ───────────── Status subscribers ───────────── */
// For keeping the status page's email list in step with your own user list. Addresses added here are
// subscribed straight away: you vouch for them, so no confirmation email goes out.

const SUB = schema.subscribers;
const subscriberJSON = (s: typeof SUB.$inferSelect) => ({ object: "status_subscriber" as const, id: s.id, email: s.email, confirmed: s.confirmed, created_at: s.createdAt });
const normEmail = (e: string) => e.trim().toLowerCase();
const emailSchema = z.email("Enter a valid email address").max(320);

const SUP = schema.subscriberSuppressions;

/** Of these addresses, the ones that unsubscribed themselves. */
async function suppressedOf(addrs: string[]) {
  if (!addrs.length) return new Set<string>();
  const rows = await db.select({ email: SUP.email }).from(SUP).where(and(eq(SUP.topic, "status"), inArray(SUP.email, addrs)));
  return new Set(rows.map((r) => r.email));
}

/** Subscribes (and confirms) each address, except those who unsubscribed themselves; returns the rows, which were new, and which were skipped. */
async function subscribeEmails(emails: string[]) {
  const all = [...new Set(emails.map(normEmail))];
  const suppressed = await suppressedOf(all);
  const addrs = all.filter((a) => !suppressed.has(a));
  if (!addrs.length) return { rows: [] as (typeof SUB.$inferSelect)[], added: new Set<string>(), suppressed };
  const before = await db.select({ email: SUB.email, confirmed: SUB.confirmed }).from(SUB).where(and(eq(SUB.topic, "status"), inArray(SUB.email, addrs)));
  const had = new Set(before.filter((r) => r.confirmed).map((r) => r.email));
  const rows = await db
    .insert(SUB)
    .values(addrs.map((email) => ({ email, topic: "status" as const, confirmed: true })))
    // Someone who asked on the status page but never clicked the link is confirmed now too.
    .onConflictDoUpdate({ target: [SUB.email, SUB.topic], set: { confirmed: true } })
    .returning();
  return { rows, added: new Set(addrs.filter((a) => !had.has(a))), suppressed };
}

async function unsubscribeEmails(emails: string[]) {
  const addrs = [...new Set(emails.map(normEmail))];
  if (!addrs.length) return [] as string[];
  const gone = await db.delete(SUB).where(and(eq(SUB.topic, "status"), inArray(SUB.email, addrs))).returning({ email: SUB.email });
  return gone.map((g) => g.email);
}

contentApi.get("/status/subscribers", async (c) => {
  const p = pager(c, SUB.createdAt, SUB.id);
  const email = c.req.query("email");
  const conds: (SQL | undefined)[] = [p.where, eq(SUB.topic, "status")];
  if (email) conds.push(eq(SUB.email, normEmail(email)));
  if (c.req.query("confirmed") === "true") conds.push(eq(SUB.confirmed, true));
  if (c.req.query("confirmed") === "false") conds.push(eq(SUB.confirmed, false));
  const rows = await db.select().from(SUB).where(and(...conds)).orderBy(...p.orderBy).limit(p.fetch);
  const page = p.page(rows, (r) => r);
  return c.json({ data: page.data.map(subscriberJSON), next_cursor: page.next_cursor });
});

/** Subscribe one address, confirmed, without a confirmation email. 201 when new, 200 when it was already subscribed. */
contentApi.post("/status/subscribers", async (c) => {
  const { email } = await input(c, z.object({ email: emailSchema }));
  const { rows, added, suppressed } = await subscribeEmails([email]);
  if (suppressed.size)
    throw new ApiError(409, "unsubscribed", `${normEmail(email)} unsubscribed from status updates themselves. They can sign up again on your status page.`);
  return c.json({ data: subscriberJSON(rows[0]!) }, added.size ? 201 : 200);
});

/** Unsubscribe by id, or by address with DELETE /status/subscribers?email=. */
async function deleteSubscriber(where: SQL) {
  const [gone] = await db.delete(SUB).where(and(eq(SUB.topic, "status"), where)).returning();
  if (!gone) throw notFound("Subscriber");
  return { data: { object: "status_subscriber" as const, id: gone.id, email: gone.email, deleted: true } };
}
contentApi.delete("/status/subscribers", async (c) => {
  const email = c.req.query("email");
  if (!email) throw invalid("Pass ?email= or use DELETE /status/subscribers/:id");
  return c.json(await deleteSubscriber(eq(SUB.email, normEmail(email))));
});
contentApi.delete("/status/subscribers/:id", async (c) => c.json(await deleteSubscriber(eq(SUB.id, c.req.param("id")))));

/**
 * Sync in bulk: subscribe and/or unsubscribe up to 1,000 addresses per call. Addresses not listed are
 * left alone, so people who subscribed on the status page themselves stay subscribed.
 */
contentApi.post("/status/subscribers/sync", async (c) => {
  const body = await input(c, z.object({ subscribe: z.array(emailSchema).max(1000).default([]), unsubscribe: z.array(emailSchema).max(1000).default([]) }));
  const unsub = new Set(body.unsubscribe.map(normEmail));
  const both = body.subscribe.map(normEmail).filter((e) => unsub.has(e));
  if (both.length) throw invalid(`An address can't be in both lists: ${both.slice(0, 5).join(", ")}`);
  const { rows, added, suppressed } = await subscribeEmails(body.subscribe);
  const removed = await unsubscribeEmails(body.unsubscribe);
  return c.json({
    data: {
      subscribed: rows.length,
      added: added.size,
      already_subscribed: rows.length - added.size,
      skipped_unsubscribed: [...suppressed],
      unsubscribed: removed.length,
      not_subscribed: new Set(body.unsubscribe.map(normEmail)).size - removed.length,
    },
  });
});

/** Addresses that unsubscribed themselves, which subscribe and sync skip. Newest first. */
contentApi.get("/status/subscribers/unsubscribed", async (c) => {
  const p = pager(c, SUP.createdAt, SUP.id);
  const conds: (SQL | undefined)[] = [p.where, eq(SUP.topic, "status")];
  const email = c.req.query("email");
  if (email) conds.push(eq(SUP.email, normEmail(email)));
  const rows = await db.select().from(SUP).where(and(...conds)).orderBy(...p.orderBy).limit(p.fetch);
  const page = p.page(rows, (r) => r);
  return c.json({ data: page.data.map((r) => ({ object: "status_unsubscribe" as const, email: r.email, unsubscribed_at: r.createdAt })), next_cursor: page.next_cursor });
});
