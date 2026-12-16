import { Hono } from "hono";
import { z } from "zod";
import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, requireUser, publicUser } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { uniqueSlug, slugify } from "../lib/slug.js";
import { renderMarkdown } from "../lib/markdown.js";

export const help = new Hono<AppEnv>();

const { helpCollections: cols, helpArticles: arts } = schema;
type Article = typeof arts.$inferSelect;
type Collection = typeof cols.$inferSelect;

const collectionSlugExists = async (s: string) => Boolean(await db.query.helpCollections.findFirst({ where: eq(cols.slug, s), columns: { id: true } }));
const articleSlugExists = async (s: string) => Boolean(await db.query.helpArticles.findFirst({ where: eq(arts.slug, s), columns: { id: true } }));

/** Full-text document used for search (kept in sync with the brief). */
const ftsDoc = sql`to_tsvector('simple', ${arts.title} || ' ' || coalesce(${arts.description}, '') || ' ' || ${arts.body})`;

/** Prefix query ("inst" matches "install"), built only from safe word characters. */
function prefixQuery(q: string) {
  const words = q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.slice(0, 8).map((w) => `${w}:*`).join(" & ");
}

async function searchArticles(q: string, opts: { drafts: boolean; limit?: number }) {
  const term = q.trim().slice(0, 200);
  if (!term) return [];
  const prefix = prefixQuery(term);
  const web = sql`websearch_to_tsquery('simple', ${term})`;
  const pre = prefix ? sql`to_tsquery('simple', ${prefix})` : null;
  const like = `%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  const match = or(
    sql`${ftsDoc} @@ ${web}`,
    pre ? sql`${ftsDoc} @@ ${pre}` : undefined,
    ilike(arts.title, like),
  );
  const rank = sql<number>`(ts_rank(${ftsDoc}, ${web}) + ${pre ? sql`ts_rank(${ftsDoc}, ${pre})` : sql`0`} + case when ${arts.title} ilike ${like} then 1 else 0 end)`;
  const rows = await db
    .select({
      slug: arts.slug,
      title: arts.title,
      description: arts.description,
      status: arts.status,
      collectionSlug: cols.slug,
      collectionName: cols.name,
      rank,
    })
    .from(arts)
    .leftJoin(cols, eq(cols.id, arts.collectionId))
    .where(and(match, opts.drafts ? undefined : eq(arts.status, "published")))
    .orderBy(desc(rank), asc(arts.title))
    .limit(opts.limit ?? 20);
  return rows.map((r) => ({
    slug: r.slug,
    title: r.title,
    description: r.description,
    status: r.status,
    collection: r.collectionSlug ? { slug: r.collectionSlug, name: r.collectionName } : null,
  }));
}

/** Published article counts per collection id. */
async function publishedCounts() {
  const rows = await db
    .select({ id: arts.collectionId, n: sql<number>`count(*)::int` })
    .from(arts)
    .where(eq(arts.status, "published"))
    .groupBy(arts.collectionId);
  return new Map(rows.map((r) => [r.id, r.n]));
}

const publicCollection = (c: Collection, articleCount: number) => ({
  id: c.id,
  slug: c.slug,
  name: c.name,
  description: c.description,
  icon: c.icon,
  parentId: c.parentId,
  articleCount,
});

/* ───────────────────────── Public ───────────────────────── */

help.get("/collections", async (c) => {
  const [all, counts] = await Promise.all([db.select().from(cols).orderBy(asc(cols.position), asc(cols.createdAt)), publishedCounts()]);
  // A top-level collection's count includes its sub-collections' articles.
  const total = (col: Collection) =>
    (counts.get(col.id) ?? 0) + all.filter((x) => x.parentId === col.id).reduce((a, x) => a + (counts.get(x.id) ?? 0), 0);
  // Top-level collections only (sub-collections show on their parent's page); `?all=1` lists every collection.
  const list = c.req.query("all") === "1" ? all : all.filter((col) => !col.parentId);
  return c.json(list.map((col) => publicCollection(col, total(col))));
});

/** Sidebar navigation: top-level collections with their published articles and sub-collections. */
help.get("/tree", async (c) => {
  const [all, articles] = await Promise.all([
    db.select().from(cols).orderBy(asc(cols.position), asc(cols.createdAt)),
    db
      .select({ slug: arts.slug, title: arts.title, collectionId: arts.collectionId })
      .from(arts)
      .where(eq(arts.status, "published"))
      .orderBy(asc(arts.position), asc(arts.createdAt)),
  ]);
  const articlesOf = (id: string) => articles.filter((a) => a.collectionId === id).map(({ slug, title }) => ({ slug, title }));
  const node = (col: Collection) => ({ slug: col.slug, name: col.name, icon: col.icon, articles: articlesOf(col.id) });
  return c.json(
    all
      .filter((col) => !col.parentId)
      .map((col) => ({ ...node(col), children: all.filter((x) => x.parentId === col.id).map(node) }))
      .filter((n) => n.articles.length || n.children.some((ch) => ch.articles.length)),
  );
});

help.get("/collections/:slug", async (c) => {
  const collection = await db.query.helpCollections.findFirst({ where: eq(cols.slug, c.req.param("slug")) });
  if (!collection) throw notFound("Collection not found");
  const [articles, children, counts, parent] = await Promise.all([
    db
      .select({ slug: arts.slug, title: arts.title, description: arts.description })
      .from(arts)
      .where(and(eq(arts.collectionId, collection.id), eq(arts.status, "published")))
      .orderBy(asc(arts.position), asc(arts.createdAt)),
    db.select().from(cols).where(eq(cols.parentId, collection.id)).orderBy(asc(cols.position)),
    publishedCounts(),
    collection.parentId ? db.query.helpCollections.findFirst({ where: eq(cols.id, collection.parentId) }) : null,
  ]);
  const childCount = children.reduce((a, x) => a + (counts.get(x.id) ?? 0), 0);
  // Who wrote this collection's articles (its sub-collections included), most prolific first.
  const authors = await db
    .select({ name: schema.users.name, avatarUrl: schema.users.avatarUrl, n: sql<number>`count(*)::int` })
    .from(arts)
    .innerJoin(schema.users, eq(schema.users.id, arts.authorId))
    .where(and(inArray(arts.collectionId, [collection.id, ...children.map((x) => x.id)]), eq(arts.status, "published")))
    .groupBy(schema.users.id)
    .orderBy(desc(sql`count(*)`), asc(schema.users.name));
  return c.json({
    authors: authors.map(({ name, avatarUrl }) => ({ name, avatarUrl })),
    collection: publicCollection(collection, (counts.get(collection.id) ?? 0) + childCount),
    articles,
    children: children.map((x) => publicCollection(x, counts.get(x.id) ?? 0)),
    parent: parent ? { slug: parent.slug, name: parent.name } : null,
  });
});

help.get("/search", async (c) => {
  const drafts = Boolean(c.get("user")) && c.req.query("drafts") === "1";
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 20, 1), 50);
  return c.json(await searchArticles(c.req.query("q") ?? "", { drafts, limit }));
});

help.get("/articles/:slug", async (c) => {
  const isTeam = Boolean(c.get("user"));
  const article = await db.query.helpArticles.findFirst({ where: eq(arts.slug, c.req.param("slug")) });
  if (!article || (article.status !== "published" && !isTeam)) throw notFound("Article not found");
  if (article.status === "published" && !isTeam) {
    await db.update(arts).set({ views: sql`${arts.views} + 1`, updatedAt: sql`${arts.updatedAt}` }).where(eq(arts.id, article.id));
  }
  const collection = article.collectionId ? await db.query.helpCollections.findFirst({ where: eq(cols.id, article.collectionId) }) : null;
  const parent = collection?.parentId ? await db.query.helpCollections.findFirst({ where: eq(cols.id, collection.parentId) }) : null;
  const related = collection
    ? await db
        .select({ slug: arts.slug, title: arts.title, description: arts.description })
        .from(arts)
        .where(and(eq(arts.collectionId, collection.id), eq(arts.status, "published"), ne(arts.id, article.id)))
        .orderBy(asc(arts.position), asc(arts.createdAt))
        .limit(5)
    : [];
  const author = article.authorId ? await db.query.users.findFirst({ where: eq(schema.users.id, article.authorId) }) : null;
  return c.json({
    article: {
      id: article.id,
      slug: article.slug,
      title: article.title,
      description: article.description,
      html: renderMarkdown(article.body),
      body: article.body,
      status: article.status,
      updatedAt: article.updatedAt,
      publishedAt: article.publishedAt,
      author: author ? publicUser(author) : null,
      collection: collection ? { slug: collection.slug, name: collection.name } : undefined,
      parentCollection: parent ? { slug: parent.slug, name: parent.name } : undefined,
    },
    related,
  });
});

const reactionColumn = { sad: arts.reactionsSad, neutral: arts.reactionsNeutral, happy: arts.reactionsHappy } as const;
const reactionKey = { sad: "reactionsSad", neutral: "reactionsNeutral", happy: "reactionsHappy" } as const;

/** Record a 😞 😐 😃 reaction. Pass `previous` to change an earlier choice. */
help.post("/articles/:slug/reaction", async (c) => {
  const body = z
    .object({ reaction: z.enum(["sad", "neutral", "happy"]), previous: z.enum(["sad", "neutral", "happy"]).optional() })
    .parse(await c.req.json());
  const article = await db.query.helpArticles.findFirst({ where: and(eq(arts.slug, c.req.param("slug")), eq(arts.status, "published")) });
  if (!article) throw notFound("Article not found");
  const set: Record<string, SQL> = { updatedAt: sql`${arts.updatedAt}` };
  if (body.previous && body.previous !== body.reaction) {
    set[reactionKey[body.previous]] = sql`greatest(${reactionColumn[body.previous]} - 1, 0)`;
  }
  if (body.previous !== body.reaction) set[reactionKey[body.reaction]] = sql`${reactionColumn[body.reaction]} + 1`;
  await db.update(arts).set(set).where(eq(arts.id, article.id));
  return c.json({ ok: true });
});

/* ───────────────────────── Admin ───────────────────────── */

const admin = new Hono<AppEnv>();
admin.use("*", requireUser);

const collectionInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  description: z.string().trim().max(500).nullish(),
  icon: z.string().trim().max(40).nullish(),
  parentId: z.string().nullish(),
  slug: z.string().trim().max(80).optional(),
});

async function validateParent(collectionId: string | null, parentId: string | null | undefined) {
  if (!parentId) return null;
  if (parentId === collectionId) throw badRequest("A collection can't be its own parent");
  const parent = await db.query.helpCollections.findFirst({ where: eq(cols.id, parentId) });
  if (!parent) throw badRequest("Parent collection not found");
  if (parent.parentId) throw badRequest("Sub-collections can only be one level deep");
  if (collectionId) {
    const child = await db.query.helpCollections.findFirst({ where: eq(cols.parentId, collectionId), columns: { id: true } });
    if (child) throw badRequest("This collection has sub-collections, so it can't be nested");
  }
  return parent.id;
}

admin.get("/collections", async (c) => {
  const all = await db.select().from(cols).orderBy(asc(cols.position), asc(cols.createdAt));
  const rows = await db
    .select({ id: arts.collectionId, status: arts.status, n: sql<number>`count(*)::int` })
    .from(arts)
    .groupBy(arts.collectionId, arts.status);
  const count = (id: string | null, status?: string) => rows.filter((r) => r.id === id && (!status || r.status === status)).reduce((a, r) => a + r.n, 0);
  return c.json({
    collections: all.map((col) => ({ ...col, articleCount: count(col.id), publishedCount: count(col.id, "published") })),
    uncategorizedCount: count(null),
    totalCount: rows.reduce((a, r) => a + r.n, 0),
  });
});

admin.post("/collections", async (c) => {
  const body = collectionInput.parse(await c.req.json());
  const parentId = await validateParent(null, body.parentId);
  const [{ max }] = await db.select({ max: sql<number>`coalesce(max(${cols.position}), -1)::int` }).from(cols);
  const [row] = await db
    .insert(cols)
    .values({
      name: body.name,
      description: body.description || null,
      icon: body.icon || null,
      parentId,
      slug: await uniqueSlug(body.slug || body.name, collectionSlugExists),
      position: max + 1,
    })
    .returning();
  return c.json({ collection: row }, 201);
});

admin.patch("/collections/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await db.query.helpCollections.findFirst({ where: eq(cols.id, id) });
  if (!existing) throw notFound("Collection not found");
  const body = collectionInput.partial().parse(await c.req.json());
  const patch: Partial<Collection> = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.description !== undefined) patch.description = body.description || null;
  if (body.icon !== undefined) patch.icon = body.icon || null;
  if (body.parentId !== undefined) patch.parentId = await validateParent(id, body.parentId);
  if (body.slug && slugify(body.slug) !== existing.slug) patch.slug = await uniqueSlug(body.slug, collectionSlugExists);
  const [row] = await db.update(cols).set(patch).where(eq(cols.id, id)).returning();
  return c.json({ collection: row });
});

admin.delete("/collections/:id", async (c) => {
  const id = c.req.param("id");
  // Articles become uncategorized; sub-collections move up a level.
  await db.update(cols).set({ parentId: null }).where(eq(cols.parentId, id));
  const [row] = await db.delete(cols).where(eq(cols.id, id)).returning();
  if (!row) throw notFound("Collection not found");
  return c.json({ ok: true });
});

admin.post("/collections/reorder", async (c) => {
  const { ids } = z.object({ ids: z.array(z.string()).max(500) }).parse(await c.req.json());
  await db.transaction(async (tx) => {
    for (const [i, id] of ids.entries()) await tx.update(cols).set({ position: i }).where(eq(cols.id, id));
  });
  return c.json({ ok: true });
});

function adminArticle(a: Article, author?: { id: string; name: string; avatarUrl: string | null } | null) {
  return {
    id: a.id,
    slug: a.slug,
    title: a.title,
    description: a.description,
    body: a.body,
    status: a.status,
    collectionId: a.collectionId,
    position: a.position,
    views: a.views,
    aiEnabled: a.aiEnabled,
    reactions: { sad: a.reactionsSad, neutral: a.reactionsNeutral, happy: a.reactionsHappy },
    publishedAt: a.publishedAt,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    author: author ? publicUser(author) : null,
  };
}

admin.get("/articles", async (c) => {
  const status = c.req.query("status");
  const collection = c.req.query("collection");
  const q = c.req.query("q")?.trim();
  const where: (SQL | undefined)[] = [];
  if (status === "draft" || status === "published") where.push(eq(arts.status, status));
  if (collection === "none") where.push(isNull(arts.collectionId));
  else if (collection) {
    // Include articles in sub-collections when filtering by a parent.
    const children = await db.select({ id: cols.id }).from(cols).where(eq(cols.parentId, collection));
    where.push(inArray(arts.collectionId, [collection, ...children.map((x) => x.id)]));
  }
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const prefix = prefixQuery(q);
    where.push(or(ilike(arts.title, like), ilike(arts.description, like), prefix ? sql`${ftsDoc} @@ to_tsquery('simple', ${prefix})` : undefined));
  }
  const rows = await db
    .select({ a: arts, author: { id: schema.users.id, name: schema.users.name, avatarUrl: schema.users.avatarUrl } })
    .from(arts)
    .leftJoin(schema.users, eq(schema.users.id, arts.authorId))
    .where(and(...where))
    .orderBy(collection ? asc(arts.position) : desc(arts.updatedAt), desc(arts.updatedAt))
    .limit(500);
  return c.json({ articles: rows.map((r) => ({ ...adminArticle(r.a, r.author?.id ? r.author : null), body: undefined })) });
});

admin.get("/articles/:id", async (c) => {
  const a = await db.query.helpArticles.findFirst({ where: eq(arts.id, c.req.param("id")) });
  if (!a) throw notFound("Article not found");
  const author = a.authorId ? await db.query.users.findFirst({ where: eq(schema.users.id, a.authorId) }) : null;
  return c.json({ article: adminArticle(a, author) });
});

const articleInput = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  description: z.string().trim().max(400).nullish(),
  body: z.string().max(200_000).default(""),
  collectionId: z.string().nullish(),
  status: z.enum(["draft", "published"]).optional(),
  slug: z.string().trim().max(80).optional(),
  /** The AI agent and Copilot may use it. */
  aiEnabled: z.boolean().optional(),
});

async function checkCollection(id: string | null | undefined) {
  if (!id) return null;
  const col = await db.query.helpCollections.findFirst({ where: eq(cols.id, id), columns: { id: true } });
  if (!col) throw badRequest("Collection not found");
  return col.id;
}

async function nextPosition(collectionId: string | null) {
  const [{ max }] = await db
    .select({ max: sql<number>`coalesce(max(${arts.position}), -1)::int` })
    .from(arts)
    .where(collectionId ? eq(arts.collectionId, collectionId) : isNull(arts.collectionId));
  return max + 1;
}

admin.post("/articles", async (c) => {
  const body = articleInput.parse(await c.req.json());
  const collectionId = await checkCollection(body.collectionId);
  const status = body.status ?? "draft";
  const [row] = await db
    .insert(arts)
    .values({
      title: body.title,
      description: body.description || null,
      body: body.body,
      collectionId,
      status,
      publishedAt: status === "published" ? new Date() : null,
      authorId: c.get("user")!.id,
      slug: await uniqueSlug(body.slug || body.title, articleSlugExists),
      position: await nextPosition(collectionId),
      aiEnabled: body.aiEnabled ?? true,
    })
    .returning();
  return c.json({ article: adminArticle(row) }, 201);
});

admin.patch("/articles/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await db.query.helpArticles.findFirst({ where: eq(arts.id, id) });
  if (!existing) throw notFound("Article not found");
  const body = articleInput.partial().parse(await c.req.json());
  const patch: Partial<Article> = {};
  if (body.title !== undefined) patch.title = body.title;
  if (body.description !== undefined) patch.description = body.description || null;
  if (body.body !== undefined) patch.body = body.body;
  if (body.aiEnabled !== undefined) patch.aiEnabled = body.aiEnabled;
  if (body.collectionId !== undefined) {
    patch.collectionId = await checkCollection(body.collectionId);
    if (patch.collectionId !== existing.collectionId) patch.position = await nextPosition(patch.collectionId);
  }
  if (body.status && body.status !== existing.status) {
    patch.status = body.status;
    if (body.status === "published") patch.publishedAt = new Date();
  }
  if (body.slug && slugify(body.slug) !== existing.slug) patch.slug = await uniqueSlug(body.slug, articleSlugExists);
  const [row] = await db.update(arts).set(patch).where(eq(arts.id, id)).returning();
  return c.json({ article: adminArticle(row) });
});

admin.post("/articles/:id/publish", async (c) => {
  const [row] = await db.update(arts).set({ status: "published", publishedAt: new Date() }).where(eq(arts.id, c.req.param("id"))).returning();
  if (!row) throw notFound("Article not found");
  return c.json({ article: adminArticle(row) });
});

admin.post("/articles/:id/unpublish", async (c) => {
  const [row] = await db.update(arts).set({ status: "draft", publishedAt: null }).where(eq(arts.id, c.req.param("id"))).returning();
  if (!row) throw notFound("Article not found");
  return c.json({ article: adminArticle(row) });
});

admin.post("/articles/:id/move", async (c) => {
  const { collectionId } = z.object({ collectionId: z.string().nullable() }).parse(await c.req.json());
  const target = await checkCollection(collectionId);
  const [row] = await db
    .update(arts)
    .set({ collectionId: target, position: await nextPosition(target) })
    .where(eq(arts.id, c.req.param("id")))
    .returning();
  if (!row) throw notFound("Article not found");
  return c.json({ article: adminArticle(row) });
});

/** Set the order of articles within one collection. */
admin.post("/articles/reorder", async (c) => {
  const { ids } = z.object({ collectionId: z.string().nullish(), ids: z.array(z.string()).max(1000) }).parse(await c.req.json());
  await db.transaction(async (tx) => {
    for (const [i, id] of ids.entries()) {
      await tx.update(arts).set({ position: i, updatedAt: sql`${arts.updatedAt}` }).where(eq(arts.id, id));
    }
  });
  return c.json({ ok: true });
});

admin.delete("/articles/:id", async (c) => {
  const [row] = await db.delete(arts).where(eq(arts.id, c.req.param("id"))).returning();
  if (!row) throw notFound("Article not found");
  return c.json({ ok: true });
});

admin.get("/stats", async (c) => {
  const [totals] = await db
    .select({
      articles: sql<number>`count(*)::int`,
      published: sql<number>`(count(*) filter (where ${arts.status} = 'published'))::int`,
      views: sql<number>`coalesce(sum(${arts.views}), 0)::int`,
      sad: sql<number>`coalesce(sum(${arts.reactionsSad}), 0)::int`,
      neutral: sql<number>`coalesce(sum(${arts.reactionsNeutral}), 0)::int`,
      happy: sql<number>`coalesce(sum(${arts.reactionsHappy}), 0)::int`,
    })
    .from(arts);
  const top = await db
    .select({ id: arts.id, slug: arts.slug, title: arts.title, views: arts.views, sad: arts.reactionsSad, neutral: arts.reactionsNeutral, happy: arts.reactionsHappy })
    .from(arts)
    .where(eq(arts.status, "published"))
    .orderBy(desc(arts.views))
    .limit(10);
  return c.json({
    totals: { articles: totals.articles, published: totals.published, views: totals.views },
    reactions: { sad: totals.sad, neutral: totals.neutral, happy: totals.happy },
    topArticles: top.map((t) => ({ id: t.id, slug: t.slug, title: t.title, views: t.views, reactions: { sad: t.sad, neutral: t.neutral, happy: t.happy } })),
  });
});

help.route("/admin", admin);
