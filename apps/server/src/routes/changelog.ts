import { Hono } from "hono";
import { z } from "zod";
import { and, asc, desc, eq, gt, ilike, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { type AppEnv, requireUser, publicUser } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { uniqueSlug, slugify } from "../lib/slug.js";
import { escapeHtml, excerpt, renderMarkdown } from "../lib/markdown.js";
import { getSetting } from "../lib/settings.js";
import {
  categoryLabel,
  emailFromUnsubscribeToken,
  notifyEntry,
  sendSubscribedEmail,
  startChangelogScheduler,
  unsubscribe,
} from "../services/content/changelog-notify.js";

import { emitEntryIfWentLive } from "../services/webhooks/events.js";
import { publicUrl } from "../lib/domains.js";

export const changelog = new Hono<AppEnv>();

// Scheduled releases get their notification when their time passes.
startChangelogScheduler();

const { changelogEntries: entries, changelogReactions: reactions, subscribers } = schema;
type Entry = typeof entries.$inferSelect;

export const ALLOWED_EMOJI = ["👍", "❤️", "🎉", "🔥", "👀"] as const;
const FIXED_CATEGORIES = ["new", "improved", "fixed"];

const entrySlugExists = async (s: string) => Boolean(await db.query.changelogEntries.findFirst({ where: eq(entries.slug, s), columns: { id: true } }));

/** Lowercase the fixed categories ("New" → "new"); keep custom tags as typed. Deduped, max 8. */
export function normalizeCategories(input: string[]) {
  const out: string[] = [];
  for (const raw of input) {
    const t = raw.trim().slice(0, 32);
    if (!t) continue;
    const v = FIXED_CATEGORIES.includes(t.toLowerCase()) ? t.toLowerCase() : t;
    if (!out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out.slice(0, 8);
}

const isLive = sql`${entries.status} = 'published' and ${entries.publishedAt} <= now()`;

/** Who is reacting: the signed-in contact, otherwise an anonymous browser key sent by the client. */
function reactorKeyFor(contactId: string | undefined, anonKey: string | undefined | null) {
  if (contactId) return contactId;
  if (anonKey && /^[A-Za-z0-9_-]{8,64}$/.test(anonKey)) return `anon:${anonKey}`;
  return null;
}

async function reactionSummary(ids: string[], reactorKey: string | null) {
  const counts = new Map<string, Record<string, number>>();
  const mine = new Map<string, string[]>();
  if (!ids.length) return { counts, mine };
  const rows = await db
    .select({ entryId: reactions.entryId, emoji: reactions.emoji, n: sql<number>`count(*)::int` })
    .from(reactions)
    .where(inArray(reactions.entryId, ids))
    .groupBy(reactions.entryId, reactions.emoji);
  for (const r of rows) counts.set(r.entryId, { ...counts.get(r.entryId), [r.emoji]: r.n });
  if (reactorKey) {
    const my = await db
      .select({ entryId: reactions.entryId, emoji: reactions.emoji })
      .from(reactions)
      .where(and(inArray(reactions.entryId, ids), eq(reactions.reactorKey, reactorKey)));
    for (const r of my) mine.set(r.entryId, [...(mine.get(r.entryId) ?? []), r.emoji]);
  }
  return { counts, mine };
}

async function linkedPostsFor(list: Entry[]) {
  const ids = [...new Set(list.flatMap((e) => e.linkedPostIds))];
  if (!ids.length) return new Map<string, { id: string; slug: string; title: string; voteCount: number }>();
  const rows = await db
    .select({ id: schema.posts.id, slug: schema.posts.slug, title: schema.posts.title, voteCount: schema.posts.voteCount })
    .from(schema.posts)
    .where(inArray(schema.posts.id, ids));
  return new Map(rows.map((r) => [r.id, r]));
}

async function authorsFor(list: Entry[]) {
  const ids = [...new Set(list.map((e) => e.authorId).filter(Boolean))] as string[];
  if (!ids.length) return new Map<string, ReturnType<typeof publicUser>>();
  const rows = await db.select().from(schema.users).where(inArray(schema.users.id, ids));
  return new Map(rows.map((u) => [u.id, publicUser(u)]));
}

/** Public DTOs for a page of entries. */
async function toPublic(list: Entry[], reactorKey: string | null) {
  const [{ counts, mine }, posts, authors] = await Promise.all([
    reactionSummary(list.map((e) => e.id), reactorKey),
    linkedPostsFor(list),
    authorsFor(list),
  ]);
  return list.map((e) => ({
    id: e.id,
    slug: e.slug,
    title: e.title,
    html: renderMarkdown(e.body),
    excerpt: excerpt(e.body, 200),
    categories: e.categories,
    coverImageUrl: e.coverImageUrl,
    publishedAt: e.publishedAt,
    reactions: counts.get(e.id) ?? {},
    myReactions: mine.get(e.id) ?? [],
    linkedPosts: e.linkedPostIds.map((id) => posts.get(id)).filter(Boolean),
    author: e.authorId ? (authors.get(e.authorId) ?? null) : null,
  }));
}

const encodeCursor = (e: Entry) => Buffer.from(`${e.publishedAt!.toISOString()}|${e.id}`).toString("base64url");
function decodeCursor(cursor: string | undefined) {
  if (!cursor) return null;
  const [ts, id] = Buffer.from(cursor, "base64url").toString().split("|");
  const d = new Date(ts ?? "");
  if (!id || Number.isNaN(d.getTime())) throw badRequest("Invalid cursor");
  return { d, id };
}

/* ───────────────────────── Public ───────────────────────── */

changelog.get("/", async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 10, 1), 50);
  const cursor = decodeCursor(c.req.query("cursor"));
  const category = c.req.query("category")?.trim();
  const where: (SQL | undefined)[] = [isLive];
  if (category) {
    const v = FIXED_CATEGORIES.includes(category.toLowerCase()) ? category.toLowerCase() : category;
    where.push(sql`${entries.categories} @> ${JSON.stringify([v])}::jsonb`);
  }
  if (cursor) {
    where.push(or(sql`${entries.publishedAt} < ${cursor.d.toISOString()}`, and(sql`${entries.publishedAt} = ${cursor.d.toISOString()}`, sql`${entries.id} < ${cursor.id}`)));
  }
  const rows = await db
    .select()
    .from(entries)
    .where(and(...where))
    .orderBy(desc(entries.publishedAt), desc(entries.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const key = reactorKeyFor(c.get("contact")?.id, c.req.query("reactorKey"));
  return c.json({ entries: await toPublic(page, key), nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1]) : null });
});

/** Categories in use on live entries (for the filter), fixed ones first. */
changelog.get("/categories", async (c) => {
  const rows = await db.execute<{ cat: string; n: number }>(
    sql`select cat, count(*)::int as n from ${entries}, jsonb_array_elements_text(${entries.categories}) as cat where ${isLive} group by cat order by n desc`,
  );
  const used = [...rows].map((r) => r.cat);
  const ordered = [...FIXED_CATEGORIES.filter((f) => used.includes(f)), ...used.filter((u) => !FIXED_CATEGORIES.includes(u))];
  return c.json(ordered.map((value) => ({ value, label: categoryLabel(value) })));
});

const xml = (s: string) => escapeHtml(s);
const cdata = (s: string) => `<![CDATA[${s.replace(/]]>/g, "]]]]><![CDATA[>")}]]>`;

changelog.get("/rss.xml", async (c) => {
  const ws = await getSetting("workspace");
  const rows = await db.select().from(entries).where(isLive).orderBy(desc(entries.publishedAt)).limit(30);
  const site = publicUrl("portal", "/changelog");
  const items = rows
    .map((e) => {
      const link = `${site}/${e.slug}`;
      const cover = e.coverImageUrl ? `<p><img src="${xml(e.coverImageUrl)}" alt=""></p>` : "";
      return `<item>
<title>${xml(e.title)}</title>
<link>${xml(link)}</link>
<guid isPermaLink="false">${xml(e.id)}</guid>
<pubDate>${e.publishedAt!.toUTCString()}</pubDate>
${e.categories.map((cat) => `<category>${xml(categoryLabel(cat))}</category>`).join("")}
<description>${cdata(cover + renderMarkdown(e.body))}</description>
</item>`;
    })
    .join("\n");
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
<title>${xml(ws.name)} changelog</title>
<link>${xml(site)}</link>
<atom:link href="${xml(`${config.appUrl}/api/changelog/rss.xml`)}" rel="self" type="application/rss+xml"/>
<description>${xml(`New features, improvements and fixes from ${ws.name}.`)}</description>
<language>en</language>
${rows[0]?.publishedAt ? `<lastBuildDate>${rows[0].publishedAt.toUTCString()}</lastBuildDate>` : ""}
${items}
</channel>
</rss>`;
  return c.body(body, 200, { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "public, max-age=300" });
});

changelog.post("/subscribe", async (c) => {
  const { email } = z.object({ email: z.email("Enter a valid email address").max(320) }).parse(await c.req.json());
  const normalized = email.trim().toLowerCase();
  const existing = await db.query.subscribers.findFirst({ where: and(eq(subscribers.email, normalized), eq(subscribers.topic, "changelog")) });
  if (existing?.confirmed) return c.json({ ok: true, alreadySubscribed: true });
  await db
    .insert(subscribers)
    .values({ email: normalized, topic: "changelog", confirmed: true })
    .onConflictDoUpdate({ target: [subscribers.email, subscribers.topic], set: { confirmed: true } });
  await sendSubscribedEmail(normalized);
  return c.json({ ok: true, alreadySubscribed: false });
});

async function handleUnsubscribe(token: string | undefined) {
  const email = emailFromUnsubscribeToken(token);
  if (!email) throw badRequest("This unsubscribe link is invalid or incomplete.");
  await unsubscribe(email);
}

/** One-click unsubscribe link from emails. */
changelog.get("/unsubscribe", async (c) => {
  const email = emailFromUnsubscribeToken(c.req.query("token"));
  if (!email) return c.redirect("/changelog?unsubscribed=invalid");
  await unsubscribe(email);
  return c.redirect("/changelog?unsubscribed=1");
});
/** RFC 8058 one-click (List-Unsubscribe-Post). */
changelog.post("/unsubscribe", async (c) => {
  await handleUnsubscribe(c.req.query("token"));
  return c.json({ ok: true });
});

/* ───────────────────────── Admin ───────────────────────── */

const admin = new Hono<AppEnv>();
admin.use("*", requireUser);

type EntryState = "draft" | "scheduled" | "published";
const stateOf = (e: Entry): EntryState =>
  e.status !== "published" ? "draft" : e.publishedAt && e.publishedAt.getTime() > Date.now() ? "scheduled" : "published";

async function toAdmin(list: Entry[]) {
  const [{ counts }, posts, authors] = await Promise.all([reactionSummary(list.map((e) => e.id), null), linkedPostsFor(list), authorsFor(list)]);
  return list.map((e) => ({
    id: e.id,
    slug: e.slug,
    title: e.title,
    body: e.body,
    excerpt: excerpt(e.body, 160),
    categories: e.categories,
    coverImageUrl: e.coverImageUrl,
    status: e.status,
    state: stateOf(e),
    publishedAt: e.publishedAt,
    notify: e.notify,
    notifiedAt: e.notifiedAt,
    linkedPostIds: e.linkedPostIds,
    linkedPosts: e.linkedPostIds.map((id) => posts.get(id)).filter(Boolean),
    reactions: counts.get(e.id) ?? {},
    author: e.authorId ? (authors.get(e.authorId) ?? null) : null,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  }));
}

admin.get("/entries", async (c) => {
  const state = c.req.query("status");
  const q = c.req.query("q")?.trim();
  const where: (SQL | undefined)[] = [];
  if (state === "draft") where.push(eq(entries.status, "draft"));
  if (state === "scheduled") where.push(and(eq(entries.status, "published"), gt(entries.publishedAt, new Date())));
  if (state === "published") where.push(and(eq(entries.status, "published"), lte(entries.publishedAt, new Date())));
  if (q) where.push(ilike(entries.title, `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`));
  const rows = await db
    .select()
    .from(entries)
    .where(and(...where))
    .orderBy(sql`case when ${entries.status} = 'draft' then 0 else 1 end`, sql`${entries.publishedAt} desc nulls first`, desc(entries.updatedAt))
    .limit(500);
  const [{ n: subscriberCount }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(subscribers)
    .where(and(eq(subscribers.topic, "changelog"), eq(subscribers.confirmed, true)));
  return c.json({ entries: (await toAdmin(rows)).map((e) => ({ ...e, body: undefined })), subscriberCount });
});

admin.get("/entries/:id", async (c) => {
  const e = await db.query.changelogEntries.findFirst({ where: eq(entries.id, c.req.param("id")) });
  if (!e) throw notFound("Entry not found");
  return c.json({ entry: (await toAdmin([e]))[0] });
});

const entryInput = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  body: z.string().max(200_000).default(""),
  categories: z.array(z.string()).max(20).default([]),
  coverImageUrl: z.string().trim().max(2000).nullish(),
  linkedPostIds: z.array(z.string()).max(50).default([]),
  notify: z.boolean().optional(),
  slug: z.string().trim().max(80).optional(),
  /** "draft" saves; "published" publishes at publishedAt (default now; future = scheduled). */
  status: z.enum(["draft", "published"]).optional(),
  publishedAt: z.coerce.date().nullish(),
});

export async function validPostIds(ids: string[]) {
  if (!ids.length) return [];
  const rows = await db.select({ id: schema.posts.id }).from(schema.posts).where(inArray(schema.posts.id, ids));
  const found = new Set(rows.map((r) => r.id));
  return [...new Set(ids)].filter((id) => found.has(id));
}

/** After a publish/save, send the email right away if it's live and notify is on. */
async function maybeNotify(e: Entry) {
  if (e.notify && !e.notifiedAt && stateOf(e) === "published") return notifyEntry(e.id);
  return 0;
}

admin.post("/entries", async (c) => {
  const body = entryInput.parse(await c.req.json());
  const status = body.status ?? "draft";
  const [row] = await db
    .insert(entries)
    .values({
      title: body.title,
      body: body.body,
      categories: normalizeCategories(body.categories),
      coverImageUrl: body.coverImageUrl || null,
      linkedPostIds: await validPostIds(body.linkedPostIds),
      notify: body.notify ?? false,
      status,
      publishedAt: status === "published" ? (body.publishedAt ?? new Date()) : (body.publishedAt ?? null),
      authorId: c.get("user")!.id,
      slug: await uniqueSlug(body.slug || body.title, entrySlugExists),
    })
    .returning();
  emitEntryIfWentLive(null, row);
  const notified = await maybeNotify(row);
  const fresh = notified ? ((await db.query.changelogEntries.findFirst({ where: eq(entries.id, row.id) })) ?? row) : row;
  return c.json({ entry: (await toAdmin([fresh]))[0], notified }, 201);
});

admin.patch("/entries/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await db.query.changelogEntries.findFirst({ where: eq(entries.id, id) });
  if (!existing) throw notFound("Entry not found");
  const body = entryInput.partial().parse(await c.req.json());
  const patch: Partial<Entry> = {};
  if (body.title !== undefined) patch.title = body.title;
  if (body.body !== undefined) patch.body = body.body;
  if (body.categories !== undefined) patch.categories = normalizeCategories(body.categories);
  if (body.coverImageUrl !== undefined) patch.coverImageUrl = body.coverImageUrl || null;
  if (body.linkedPostIds !== undefined) patch.linkedPostIds = await validPostIds(body.linkedPostIds);
  if (body.notify !== undefined) patch.notify = body.notify;
  if (body.slug && slugify(body.slug) !== existing.slug) patch.slug = await uniqueSlug(body.slug, entrySlugExists);
  if (body.status !== undefined) patch.status = body.status;
  if (body.publishedAt !== undefined) patch.publishedAt = body.publishedAt;
  if ((patch.status ?? existing.status) === "published" && !(patch.publishedAt ?? existing.publishedAt)) patch.publishedAt = new Date();
  const [row] = await db.update(entries).set(patch).where(eq(entries.id, id)).returning();
  emitEntryIfWentLive(existing, row);
  const notified = await maybeNotify(row);
  const fresh = notified ? ((await db.query.changelogEntries.findFirst({ where: eq(entries.id, id) })) ?? row) : row;
  return c.json({ entry: (await toAdmin([fresh]))[0], notified });
});

/** Publish now, or schedule by passing a future `publishedAt`. */
admin.post("/entries/:id/publish", async (c) => {
  const body = z.object({ publishedAt: z.coerce.date().nullish(), notify: z.boolean().optional() }).parse(await c.req.json().catch(() => ({})));
  const patch: Partial<Entry> = { status: "published", publishedAt: body.publishedAt ?? new Date() };
  if (body.notify !== undefined) patch.notify = body.notify;
  const before = await db.query.changelogEntries.findFirst({ where: eq(entries.id, c.req.param("id")) });
  const [row] = await db.update(entries).set(patch).where(eq(entries.id, c.req.param("id"))).returning();
  if (!row) throw notFound("Entry not found");
  emitEntryIfWentLive(before ?? null, row);
  const notified = await maybeNotify(row);
  const fresh = notified ? ((await db.query.changelogEntries.findFirst({ where: eq(entries.id, row.id) })) ?? row) : row;
  return c.json({ entry: (await toAdmin([fresh]))[0], notified });
});

admin.post("/entries/:id/unpublish", async (c) => {
  const [row] = await db.update(entries).set({ status: "draft" }).where(eq(entries.id, c.req.param("id"))).returning();
  if (!row) throw notFound("Entry not found");
  return c.json({ entry: (await toAdmin([row]))[0] });
});

admin.delete("/entries/:id", async (c) => {
  const [row] = await db.delete(entries).where(eq(entries.id, c.req.param("id"))).returning();
  if (!row) throw notFound("Entry not found");
  return c.json({ ok: true });
});

/** Search feedback posts to link as "shipped" in an entry. */
admin.get("/post-search", async (c) => {
  const q = c.req.query("q")?.trim() ?? "";
  const { posts, postStatuses, boards } = schema;
  const where: (SQL | undefined)[] = [isNull(posts.mergedIntoId)];
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    where.push(/^\d+$/.test(q) ? or(ilike(posts.title, like), eq(posts.number, Number(q))) : ilike(posts.title, like));
  }
  const rows = await db
    .select({
      id: posts.id,
      number: posts.number,
      slug: posts.slug,
      title: posts.title,
      voteCount: posts.voteCount,
      statusName: postStatuses.name,
      statusColor: postStatuses.color,
      boardName: boards.name,
    })
    .from(posts)
    .leftJoin(postStatuses, eq(postStatuses.id, posts.statusId))
    .leftJoin(boards, eq(boards.id, posts.boardId))
    .where(and(...where))
    .orderBy(desc(posts.voteCount), desc(posts.createdAt))
    .limit(15);
  return c.json(
    rows.map((r) => ({
      id: r.id,
      number: r.number,
      slug: r.slug,
      title: r.title,
      voteCount: r.voteCount,
      status: r.statusName ? { name: r.statusName, color: r.statusColor } : null,
      board: r.boardName,
    })),
  );
});

admin.get("/subscribers", async (c) => {
  const rows = await db
    .select({ id: subscribers.id, email: subscribers.email, createdAt: subscribers.createdAt })
    .from(subscribers)
    .where(and(eq(subscribers.topic, "changelog"), eq(subscribers.confirmed, true)))
    .orderBy(desc(subscribers.createdAt))
    .limit(1000);
  return c.json({ count: rows.length, subscribers: rows });
});

admin.delete("/subscribers/:id", async (c) => {
  await db.update(subscribers).set({ confirmed: false }).where(and(eq(subscribers.id, c.req.param("id")), eq(subscribers.topic, "changelog")));
  return c.json({ ok: true });
});

changelog.route("/admin", admin);

/* ── Single entry + reactions (after fixed paths so they don't shadow them) ── */

changelog.get("/:slug", async (c) => {
  const isTeam = Boolean(c.get("user"));
  const e = await db.query.changelogEntries.findFirst({ where: eq(entries.slug, c.req.param("slug")) });
  if (!e || (!isTeam && stateOf(e) !== "published")) throw notFound("Update not found");
  const key = reactorKeyFor(c.get("contact")?.id, c.req.query("reactorKey"));
  const [entry] = await toPublic([e], key);
  // Neighbours for "older / newer" navigation.
  const [older] = e.publishedAt
    ? await db.select({ slug: entries.slug, title: entries.title }).from(entries).where(and(isLive, sql`${entries.publishedAt} < ${e.publishedAt.toISOString()}`)).orderBy(desc(entries.publishedAt)).limit(1)
    : [];
  const [newer] = e.publishedAt
    ? await db.select({ slug: entries.slug, title: entries.title }).from(entries).where(and(isLive, sql`${entries.publishedAt} > ${e.publishedAt.toISOString()}`)).orderBy(asc(entries.publishedAt)).limit(1)
    : [];
  return c.json({ entry: { ...entry, state: stateOf(e) }, older: older ?? null, newer: newer ?? null });
});

/** Toggle an emoji reaction. Max one of each emoji per reactor. */
changelog.post("/:slug/reactions", async (c) => {
  const body = z.object({ emoji: z.string(), reactorKey: z.string().optional() }).parse(await c.req.json());
  if (!(ALLOWED_EMOJI as readonly string[]).includes(body.emoji)) throw badRequest(`Reaction must be one of ${ALLOWED_EMOJI.join(" ")}`);
  const e = await db.query.changelogEntries.findFirst({ where: eq(entries.slug, c.req.param("slug")) });
  if (!e || stateOf(e) !== "published") throw notFound("Update not found");
  const key = reactorKeyFor(c.get("contact")?.id, body.reactorKey);
  if (!key) throw badRequest("Missing reactorKey");
  const removed = await db
    .delete(reactions)
    .where(and(eq(reactions.entryId, e.id), eq(reactions.reactorKey, key), eq(reactions.emoji, body.emoji)))
    .returning();
  if (!removed.length) await db.insert(reactions).values({ entryId: e.id, reactorKey: key, emoji: body.emoji }).onConflictDoNothing();
  const { counts, mine } = await reactionSummary([e.id], key);
  return c.json({ reacted: !removed.length, reactions: counts.get(e.id) ?? {}, myReactions: mine.get(e.id) ?? [] });
});
