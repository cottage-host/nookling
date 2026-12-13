import { and, asc, eq, max, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../../db/index.js";
import { slugify, uniqueSlug } from "../../lib/slug.js";
import { excerpt } from "../../lib/markdown.js";
import { attributeKey, norm, type ImportType } from "./fields.js";
import { toMarkdown } from "./html-to-markdown.js";
import { MAX_SPEND, linkContact, toCents, upsertCompany } from "../companies.js";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Outcome = "created" | "updated" | "skipped";

export const importOptionsSchema = z.object({
  dryRun: z.boolean().default(true),
  /** What to do when a row matches an existing record. */
  dedupe: z.enum(["skip", "update"]).default("skip"),
  /** Create boards / statuses / collections that don't exist yet (otherwise use the defaults). */
  createMissing: z.boolean().default(true),
  defaultBoardId: z.string().nullish(),
  defaultStatusId: z.string().nullish(),
  defaultCollectionId: z.string().nullish(),
  /** Status for articles/changelog entries when the file has no status column. */
  defaultPublishStatus: z.enum(["published", "draft"]).default("published"),
  /** Source value → Nookling id, or "__create" / "__default". */
  valueMaps: z
    .object({ status: z.record(z.string(), z.string()).default({}), board: z.record(z.string(), z.string()).default({}) })
    .default({ status: {}, board: {} }),
  /** Contacts: CSV headers stored as custom attributes. */
  attributeColumns: z.array(z.string()).default([]),
  /** Conversations: status when the file doesn't say, and channel. */
  conversationStatus: z.enum(["closed", "open"]).default("closed"),
  channel: z.enum(["chat", "email"]).default("chat"),
});
export type ImportOptions = z.infer<typeof importOptionsSchema>;

export class RowError extends Error {}

/** A unit of work: one row, or (conversations) every row of one conversation. */
export type Unit = { rows: number[] };

export type ImportContext = {
  tx: Tx;
  options: ImportOptions;
  jobId: string;
  userId: string | null;
  /** Value of a mapped field in a row ("" if unmapped/empty). */
  get: (row: number, field: string) => string;
  /** Raw cell by header. */
  cell: (row: number, header: string) => string;
  /** Lookup caches (boards, statuses …), cleared whenever a row fails so rolled-back records aren't reused. */
  cache: Map<string, unknown>;
};

/* ───────────── Value parsing ───────────── */

const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

export function parseDate(value: string, label: string): Date | null {
  const v = value.trim();
  if (!v) return null;
  let d: Date;
  if (/^\d{13}$/.test(v)) d = new Date(Number(v));
  else if (/^\d{9,10}(\.\d+)?$/.test(v)) d = new Date(Number(v) * 1000);
  else if (/^\d{1,2}\.\d{1,2}\.\d{4}/.test(v)) {
    // European 31.12.2024 [12:00]
    const [, dd, mm, yyyy, rest] = v.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(.*)$/)!;
    d = new Date(`${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}${rest.trim() ? `T${rest.trim()}` : ""}`);
  } else if (/^\d{4}-\d{2}-\d{2}([ T]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?)?$/.test(v)) {
    // ISO-ish without a zone: read as UTC.
    d = new Date(v.length === 10 ? v : v.replace(" ", "T") + "Z");
  } else {
    // Anything else (05/14/2023, "Mar 1, 2024 10:00", RFC 2822 …): read as UTC unless it names a zone.
    const hasZone = /(?:\b(?:UTC|GMT|Z)\b|[+-]\d{2}:?\d{2})\s*$/i.test(v);
    d = new Date(hasZone ? v : `${v} UTC`);
    if (Number.isNaN(d.getTime())) d = new Date(v);
  }
  if (Number.isNaN(d.getTime())) throw new RowError(`Couldn't read the date "${v.slice(0, 40)}" in ${label}`);
  return d;
}

export const splitList = (v: string) =>
  v
    .split(/[,;\n|]+/)
    .map((s) => s.trim())
    .filter(Boolean);

function parseEmail(v: string, label: string) {
  const e = v.trim().toLowerCase().replace(/^mailto:/, "");
  if (!e) return null;
  const angle = e.match(/<([^>]+)>/);
  const email = angle ? angle[1] : e;
  if (!EMAIL.test(email)) throw new RowError(`"${v.slice(0, 60)}" in ${label} isn't an email address`);
  return email;
}

function parseCount(v: string) {
  const n = Number(v.replace(/[\s,_]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

/* ───────────── Shared lookups ───────────── */

async function sourceTarget(ctx: ImportContext, type: ImportType, sourceId: string) {
  if (!sourceId) return null;
  const [r] = await ctx.tx
    .select({ targetId: schema.importRecords.targetId })
    .from(schema.importRecords)
    .where(and(eq(schema.importRecords.type, type), eq(schema.importRecords.sourceId, sourceId)));
  return r?.targetId ?? null;
}

async function rememberSource(ctx: ImportContext, type: ImportType, sourceId: string, targetId: string) {
  if (!sourceId) return;
  await ctx.tx
    .insert(schema.importRecords)
    .values({ type, sourceId, targetId, jobId: ctx.jobId })
    .onConflictDoUpdate({ target: [schema.importRecords.type, schema.importRecords.sourceId], set: { targetId, jobId: ctx.jobId } });
}

/** Find a contact by email or create one — without any of the side effects of sign-up (no emails). */
async function upsertContact(ctx: ImportContext, email: string, name?: string | null) {
  const [existing] = await ctx.tx.select().from(schema.contacts).where(eq(schema.contacts.email, email)).orderBy(asc(schema.contacts.createdAt)).limit(1);
  if (existing) {
    if (!existing.name && name) await ctx.tx.update(schema.contacts).set({ name }).where(eq(schema.contacts.id, existing.id));
    return existing;
  }
  const [created] = await ctx.tx.insert(schema.contacts).values({ email, name: name || null, kind: "user" }).returning();
  return created;
}

async function cached<T>(ctx: ImportContext, key: string, load: () => Promise<T>): Promise<T> {
  if (ctx.cache.has(key)) return ctx.cache.get(key) as T;
  const v = await load();
  ctx.cache.set(key, v);
  return v;
}

/* ───────────── Contacts ───────────── */

async function importContact(ctx: ImportContext, unit: Unit): Promise<Outcome> {
  const r = unit.rows[0];
  const email = parseEmail(ctx.get(r, "email"), "Email");
  const externalId = ctx.get(r, "externalId") || null;
  if (!email && !externalId) throw new RowError("Needs an email or an external ID");
  const name = ctx.get(r, "name") || [ctx.get(r, "firstName"), ctx.get(r, "lastName")].filter(Boolean).join(" ") || null;
  const avatarUrl = ctx.get(r, "avatarUrl") || null;
  const createdAt = parseDate(ctx.get(r, "createdAt"), "Created at");
  const attributes: Record<string, unknown> = {};
  for (const h of ctx.options.attributeColumns) {
    const v = ctx.cell(r, h);
    if (v === "") continue;
    attributes[attributeKey(h)] = /^-?\d+(\.\d+)?$/.test(v) && v.length < 16 ? Number(v) : v === "true" ? true : v === "false" ? false : v;
  }

  const C = schema.contacts;
  let existing = externalId ? (await ctx.tx.select().from(C).where(eq(C.externalId, externalId)))[0] : undefined;
  if (!existing && email) existing = (await ctx.tx.select().from(C).where(eq(C.email, email)).orderBy(asc(C.createdAt)).limit(1))[0];

  if (existing) {
    if (ctx.options.dedupe === "skip") return "skipped";
    await ctx.tx
      .update(C)
      .set({
        ...(name ? { name } : {}),
        ...(email ? { email } : {}),
        ...(externalId && !existing.externalId ? { externalId } : {}),
        ...(avatarUrl ? { avatarUrl } : {}),
        attributes: { ...existing.attributes, ...attributes },
        kind: "user",
      })
      .where(eq(C.id, existing.id));
    await linkImportedCompany(ctx, r, existing.id);
    return "updated";
  }
  const [created] = await ctx.tx.insert(C).values({ email, name, externalId, avatarUrl, kind: "user", attributes, ...(createdAt ? { createdAt } : {}) }).returning({ id: C.id });
  await linkImportedCompany(ctx, r, created.id);
  return "created";
}

/** Contacts "Company" / "Company ID" columns: find the company (ID first, then name), create it if missing, add the contact. */
async function linkImportedCompany(ctx: ImportContext, r: number, contactId: string) {
  const companyName = clip(ctx.get(r, "company"), 200) || null;
  const companyId = clip(ctx.get(r, "companyId"), 200) || null;
  if (!companyName && !companyId) return;
  const { company } = await upsertCompany({ externalId: companyId, name: companyName }, { dbx: ctx.tx, emit: false });
  await linkContact(company.id, contactId, { dbx: ctx.tx });
}

/* ───────────── Companies ───────────── */

/** "$1,299.50" / "1 299" / "EUR 49" → 1299.5 / 1299 / 49; empty → null. */
function parseMoney(v: string, label: string) {
  const t = v.trim();
  if (!t) return null;
  const n = Number(t.replace(/[^\d.\-]/g, ""));
  if (!Number.isFinite(n) || n < 0 || !/\d/.test(t)) throw new RowError(`Couldn't read "${t.slice(0, 40)}" in ${label} as an amount`);
  if (n > MAX_SPEND) throw new RowError(`${label} is too large`);
  return n;
}

async function importCompany(ctx: ImportContext, unit: Unit): Promise<Outcome> {
  const r = unit.rows[0];
  const name = clip(ctx.get(r, "name"), 200);
  if (!name) throw new RowError("Needs a company name");
  const externalId = clip(ctx.get(r, "externalId"), 200) || null;
  const spend = parseMoney(ctx.get(r, "monthlySpend"), "Monthly spend");
  const sizeRaw = ctx.get(r, "size").replace(/[\s,_]/g, "");
  const size = sizeRaw ? Number.parseInt(sizeRaw, 10) : null;
  if (sizeRaw && (!Number.isFinite(size) || size! < 0)) throw new RowError(`Couldn't read "${sizeRaw.slice(0, 20)}" in Employees as a number`);
  const remoteCreatedAt = parseDate(ctx.get(r, "createdAt"), "Signed up at");
  const customAttributes: Record<string, unknown> = {};
  for (const h of ctx.options.attributeColumns) {
    const v = ctx.cell(r, h);
    if (v === "") continue;
    customAttributes[attributeKey(h)] = /^-?\d+(\.\d+)?$/.test(v) && v.length < 16 ? Number(v) : v === "true" ? true : v === "false" ? false : v;
  }

  const CO = schema.companies;
  let existing = externalId ? (await ctx.tx.select({ id: CO.id }).from(CO).where(eq(CO.externalId, externalId)))[0] : undefined;
  if (!existing)
    existing = (
      await ctx.tx
        .select({ id: CO.id })
        .from(CO)
        .where(sql`lower(${CO.name}) = lower(${name}) and ${CO.externalId} is null`)
        .limit(1)
    )[0];
  if (existing && ctx.options.dedupe === "skip") return "skipped";

  const website = ctx.get(r, "website");
  const plan = ctx.get(r, "plan");
  const { outcome } = await upsertCompany(
    {
      externalId,
      name,
      ...(website ? { website: clip(website, 500) } : {}),
      ...(plan ? { plan: clip(plan, 200) } : {}),
      ...(spend !== null ? { monthlySpend: toCents(spend) } : {}),
      ...(size !== null ? { size: Math.min(size, 2_000_000_000) } : {}),
      ...(remoteCreatedAt ? { remoteCreatedAt } : {}),
      customAttributes,
    },
    { dbx: ctx.tx, emit: false },
  );
  return outcome === "created" ? "created" : "updated";
}

/* ───────────── Feedback posts ───────────── */

/** Common status names in other tools → the seeded Nookling status names / categories. */
const STATUS_ALIASES: Record<string, string[]> = {
  open: ["open", "new", "pending", "submitted", "needs review", "awaiting review", "inbox", "idea"],
  "under review": ["under review", "in review", "reviewing", "considering", "under consideration", "evaluating", "researching", "gathering feedback", "needs more info"],
  planned: ["planned", "next", "upcoming", "scheduled", "later", "now", "backlog", "accepted", "on roadmap", "roadmap"],
  "in progress": ["in progress", "inprogress", "started", "building", "in development", "working on it", "doing", "active", "beta", "in beta"],
  complete: ["complete", "completed", "done", "shipped", "released", "live", "launched", "fixed", "resolved", "implemented"],
  closed: ["closed", "declined", "rejected", "wont do", "will not do", "not planned", "duplicate", "archived", "wont fix", "not now"],
};

type StatusRow = typeof schema.postStatuses.$inferSelect;
type BoardRow = typeof schema.boards.$inferSelect;

/** Best guess for a source status value among the workspace's statuses. */
export function guessStatus(value: string, statuses: StatusRow[]): StatusRow | null {
  const v = norm(value);
  if (!v) return null;
  const byName = statuses.find((s) => norm(s.name) === v);
  if (byName) return byName;
  for (const [target, aliases] of Object.entries(STATUS_ALIASES)) {
    if (aliases.includes(v)) {
      const s = statuses.find((x) => norm(x.name) === target) ??
        statuses.find((x) => x.category === ({ open: "open", "under review": "open", planned: "active", "in progress": "active", complete: "done", closed: "closed" } as const)[target as "open"]);
      if (s) return s;
    }
  }
  return null;
}

export function guessBoard(value: string, boards: BoardRow[]): BoardRow | null {
  const v = norm(value);
  if (!v) return null;
  return boards.find((b) => norm(b.name) === v || b.slug === slugify(value)) ?? boards.find((b) => norm(b.name).replace(/s$/, "") === v.replace(/s$/, "")) ?? null;
}

const statusesOf = (ctx: ImportContext) => cached(ctx, "statuses", () => ctx.tx.select().from(schema.postStatuses).orderBy(asc(schema.postStatuses.position)));
const boardsOf = (ctx: ImportContext) => cached(ctx, "boards", () => ctx.tx.select().from(schema.boards).orderBy(asc(schema.boards.position)));

async function resolveStatus(ctx: ImportContext, value: string): Promise<string | null> {
  const statuses = await statusesOf(ctx);
  const fallback = ctx.options.defaultStatusId ?? statuses.find((s) => s.isDefault)?.id ?? statuses[0]?.id ?? null;
  if (!value) return fallback;
  const mapped = ctx.options.valueMaps.status[value];
  if (mapped === "__default") return fallback;
  if (mapped && mapped !== "__create") {
    if (!statuses.some((s) => s.id === mapped)) throw new RowError(`Status mapping for "${value}" points to a status that no longer exists`);
    return mapped;
  }
  if (!mapped) {
    const guess = guessStatus(value, statuses);
    if (guess) return guess.id;
    if (!ctx.options.createMissing) return fallback;
  } else {
    const same = statuses.find((s) => norm(s.name) === norm(value));
    if (same) return same.id;
  }
  const [{ pos }] = await ctx.tx.select({ pos: max(schema.postStatuses.position) }).from(schema.postStatuses);
  const [created] = await ctx.tx
    .insert(schema.postStatuses)
    .values({ name: clip(value, 60), color: "#64748b", category: "open", showOnRoadmap: false, position: (pos ?? 0) + 1 })
    .returning();
  statuses.push(created);
  return created.id;
}

async function resolveBoard(ctx: ImportContext, value: string): Promise<string> {
  const boards = await boardsOf(ctx);
  const fallback = ctx.options.defaultBoardId ?? null;
  const needFallback = () => {
    if (!fallback) throw new RowError(value ? `No board matches "${value}". Map it or choose a default board.` : "No board given. Choose a default board.");
    return fallback;
  };
  if (!value) return needFallback();
  const mapped = ctx.options.valueMaps.board[value];
  if (mapped === "__default") return needFallback();
  if (mapped && mapped !== "__create") {
    if (!boards.some((b) => b.id === mapped)) throw new RowError(`Board mapping for "${value}" points to a board that no longer exists`);
    return mapped;
  }
  const guess = guessBoard(value, boards);
  if (guess) return guess.id;
  if (!mapped && !ctx.options.createMissing) return needFallback();
  const slug = await uniqueSlug(value, async (s) => boards.some((b) => b.slug === s) || (await ctx.tx.select({ id: schema.boards.id }).from(schema.boards).where(eq(schema.boards.slug, s))).length > 0);
  const [created] = await ctx.tx.insert(schema.boards).values({ name: clip(value, 80), slug, position: boards.length }).returning();
  boards.push(created);
  return created.id;
}

const COMMENT_AUTHOR = /^\s*(?:\[[^\]]*\]\s*)?(?:([^:<>]*?)\s*<([^>\s]+@[^>\s]+)>|([^\s:@]+@[^\s:]+))\s*:\s*([\s\S]+)$/;

async function importPost(ctx: ImportContext, unit: Unit): Promise<Outcome> {
  const r = unit.rows[0];
  const P = schema.posts;
  const title = clip(ctx.get(r, "title"), 200);
  if (!title) throw new RowError("Title is empty");
  const body = toMarkdown(ctx.get(r, "body"));
  const boardId = await resolveBoard(ctx, ctx.get(r, "board"));
  const statusId = await resolveStatus(ctx, ctx.get(r, "status"));
  const createdAt = parseDate(ctx.get(r, "createdAt"), "Created at");
  const eta = parseDate(ctx.get(r, "eta"), "ETA");
  const tags = [...new Set(splitList(ctx.get(r, "tags")).map((t) => clip(t, 40)))];
  const countFromFile = parseCount(ctx.get(r, "voteCount"));
  const voterEmails = [...new Set(splitList(ctx.get(r, "voters")).map((v) => parseEmail(v, "Voter emails")!))];
  const authorEmail = parseEmail(ctx.get(r, "authorEmail"), "Author email");
  const authorName = ctx.get(r, "authorName") || null;
  const sourceId = ctx.get(r, "sourceId");

  const author = authorEmail ? await upsertContact(ctx, authorEmail, authorName) : null;

  let existingId = await sourceTarget(ctx, "posts", sourceId);
  if (existingId && !(await ctx.tx.select({ id: P.id }).from(P).where(eq(P.id, existingId))).length) existingId = null;
  if (!existingId) {
    const [same] = await ctx.tx.select({ id: P.id }).from(P).where(and(eq(P.boardId, boardId), sql`lower(${P.title}) = lower(${title})`)).limit(1);
    existingId = same?.id ?? null;
  }

  const addVotes = async (postId: string) => {
    for (const email of voterEmails) {
      const voter = await upsertContact(ctx, email);
      await ctx.tx.insert(schema.postVotes).values({ postId, contactId: voter.id, ...(createdAt ? { createdAt } : {}) }).onConflictDoNothing();
      await ctx.tx.insert(schema.postSubscriptions).values({ postId, contactId: voter.id }).onConflictDoNothing();
    }
    const [{ n }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(schema.postVotes).where(eq(schema.postVotes.postId, postId));
    // A count beyond the voters we know about is kept as imported votes, so totals match the old tool.
    const imported = Math.max(0, countFromFile - n);
    await ctx.tx.update(P).set({ importedVoteCount: imported, voteCount: n + imported }).where(eq(P.id, postId));
  };

  if (existingId) {
    if (ctx.options.dedupe === "skip") return "skipped";
    await ctx.tx
      .update(P)
      .set({
        title,
        ...(body ? { body } : {}),
        boardId,
        ...(ctx.get(r, "status") ? { statusId } : {}),
        ...(tags.length ? { tags } : {}),
        ...(eta ? { eta } : {}),
        ...(author ? { authorContactId: author.id, authorUserId: null } : {}),
      })
      .where(eq(P.id, existingId));
    await addVotes(existingId);
    await rememberSource(ctx, "posts", sourceId, existingId);
    return "updated";
  }

  const slug = await uniqueSlug(title, async (s) => (await ctx.tx.select({ id: P.id }).from(P).where(eq(P.slug, s))).length > 0);
  const [post] = await ctx.tx
    .insert(P)
    .values({
      slug,
      boardId,
      statusId,
      title,
      body,
      authorContactId: author?.id ?? null,
      tags,
      eta,
      approved: true,
      ...(createdAt ? { createdAt } : {}),
    })
    .returning();
  if (author) await ctx.tx.insert(schema.postSubscriptions).values({ postId: post.id, contactId: author.id }).onConflictDoNothing();
  await addVotes(post.id);

  // Optional comments column: one per line, "Name <email>: text" or "email: text" attributes it.
  const lines = ctx.get(r, "comments").split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const base = (createdAt ?? new Date()).getTime();
  let i = 0;
  for (const line of lines) {
    const m = line.match(COMMENT_AUTHOR);
    const email = m ? (m[2] ?? m[3]).toLowerCase() : null;
    const commenter = email && EMAIL.test(email) ? await upsertContact(ctx, email, m?.[1] || null) : null;
    await ctx.tx.insert(schema.postComments).values({
      postId: post.id,
      authorContactId: commenter?.id ?? null,
      body: commenter ? m![4].trim() : line,
      createdAt: new Date(base + ++i * 1000),
    });
  }
  if (lines.length) await ctx.tx.update(P).set({ commentCount: lines.length }).where(eq(P.id, post.id));
  await rememberSource(ctx, "posts", sourceId, post.id);
  return "created";
}

/* ───────────── Help articles ───────────── */

const isPublished = (v: string, fallback: "published" | "draft") => {
  if (!v) return fallback === "published";
  return /^(published|publish|live|public|visible|true|yes|1|active)$/i.test(v.trim());
};

async function resolveCollection(ctx: ImportContext, value: string): Promise<string | null> {
  const fallback = ctx.options.defaultCollectionId ?? null;
  if (!value) return fallback;
  const cols = await cached(ctx, "collections", () => ctx.tx.select().from(schema.helpCollections));
  const v = norm(value);
  const found = cols.find((c) => norm(c.name) === v || c.slug === slugify(value));
  if (found) return found.id;
  if (!ctx.options.createMissing) return fallback;
  const slug = await uniqueSlug(value, async (s) => (await ctx.tx.select({ id: schema.helpCollections.id }).from(schema.helpCollections).where(eq(schema.helpCollections.slug, s))).length > 0);
  const [created] = await ctx.tx.insert(schema.helpCollections).values({ name: clip(value, 80), slug, position: cols.length }).returning();
  cols.push(created);
  return created.id;
}

async function importArticle(ctx: ImportContext, unit: Unit): Promise<Outcome> {
  const r = unit.rows[0];
  const A = schema.helpArticles;
  const title = clip(ctx.get(r, "title"), 200);
  if (!title) throw new RowError("Title is empty");
  const body = toMarkdown(ctx.get(r, "body"));
  const description = ctx.get(r, "description") || null;
  const collectionId = await resolveCollection(ctx, ctx.get(r, "collection"));
  const published = isPublished(ctx.get(r, "status"), ctx.options.defaultPublishStatus);
  const createdAt = parseDate(ctx.get(r, "createdAt"), "Created at");
  const wantedSlug = ctx.get(r, "slug") ? slugify(ctx.get(r, "slug").split("/").filter(Boolean).pop() ?? "") : "";
  const sourceId = ctx.get(r, "sourceId");

  let existingId = await sourceTarget(ctx, "articles", sourceId);
  if (existingId && !(await ctx.tx.select({ id: A.id }).from(A).where(eq(A.id, existingId))).length) existingId = null;
  if (!existingId && wantedSlug) existingId = (await ctx.tx.select({ id: A.id }).from(A).where(eq(A.slug, wantedSlug)))[0]?.id ?? null;
  if (!existingId) existingId = (await ctx.tx.select({ id: A.id }).from(A).where(sql`lower(${A.title}) = lower(${title})`).limit(1))[0]?.id ?? null;

  if (existingId) {
    if (ctx.options.dedupe === "skip") return "skipped";
    const [cur] = await ctx.tx.select().from(A).where(eq(A.id, existingId));
    await ctx.tx
      .update(A)
      .set({
        title,
        ...(body ? { body } : {}),
        ...(description ? { description } : {}),
        ...(ctx.get(r, "collection") ? { collectionId } : {}),
        status: published ? "published" : "draft",
        publishedAt: published ? (cur.publishedAt ?? createdAt ?? new Date()) : cur.publishedAt,
      })
      .where(eq(A.id, existingId));
    await rememberSource(ctx, "articles", sourceId, existingId);
    return "updated";
  }
  const slug = await uniqueSlug(wantedSlug || title, async (s) => (await ctx.tx.select({ id: A.id }).from(A).where(eq(A.slug, s))).length > 0);
  const [article] = await ctx.tx
    .insert(A)
    .values({
      slug,
      title,
      body,
      description,
      collectionId,
      status: published ? "published" : "draft",
      publishedAt: published ? (createdAt ?? new Date()) : null,
      authorId: ctx.userId,
      ...(createdAt ? { createdAt } : {}),
    })
    .returning();
  await rememberSource(ctx, "articles", sourceId, article.id);
  return "created";
}

/* ───────────── Changelog ───────────── */

const CATEGORY_ALIASES: Record<string, string[]> = {
  new: ["new", "added", "feature", "features", "new feature", "launch", "announcement"],
  improved: ["improved", "improvement", "improvements", "enhancement", "enhancements", "changed", "update", "updated"],
  fixed: ["fixed", "fix", "fixes", "bug fix", "bugfix", "bug fixes", "bug"],
};
const normalizeCategory = (c: string) => {
  const v = norm(c);
  for (const [k, aliases] of Object.entries(CATEGORY_ALIASES)) if (aliases.includes(v)) return k;
  return clip(c.trim().toLowerCase(), 40);
};

async function importChangelog(ctx: ImportContext, unit: Unit): Promise<Outcome> {
  const r = unit.rows[0];
  const E = schema.changelogEntries;
  const title = clip(ctx.get(r, "title"), 200);
  if (!title) throw new RowError("Title is empty");
  const body = toMarkdown(ctx.get(r, "body"));
  const date = parseDate(ctx.get(r, "publishedAt"), "Date");
  const statusValue = ctx.get(r, "status");
  const published = statusValue ? !/^(draft|unpublished|hidden|private|false|no|0)$/i.test(statusValue) : ctx.options.defaultPublishStatus === "published";
  const categories = [...new Set(splitList(ctx.get(r, "categories")).map(normalizeCategory))];
  const coverImageUrl = ctx.get(r, "coverImageUrl") || null;
  const wantedSlug = ctx.get(r, "slug") ? slugify(ctx.get(r, "slug").split("/").filter(Boolean).pop() ?? "") : "";
  const sourceId = ctx.get(r, "sourceId");
  const publishedAt = published ? (date ?? new Date()) : null;

  let existingId = await sourceTarget(ctx, "changelog", sourceId);
  if (existingId && !(await ctx.tx.select({ id: E.id }).from(E).where(eq(E.id, existingId))).length) existingId = null;
  if (!existingId && wantedSlug) existingId = (await ctx.tx.select({ id: E.id }).from(E).where(eq(E.slug, wantedSlug)))[0]?.id ?? null;
  if (!existingId) existingId = (await ctx.tx.select({ id: E.id }).from(E).where(sql`lower(${E.title}) = lower(${title})`).limit(1))[0]?.id ?? null;

  if (existingId) {
    if (ctx.options.dedupe === "skip") return "skipped";
    await ctx.tx
      .update(E)
      .set({
        title,
        ...(body ? { body } : {}),
        ...(categories.length ? { categories } : {}),
        ...(coverImageUrl ? { coverImageUrl } : {}),
        status: published ? "published" : "draft",
        publishedAt,
        // Never email subscribers about imported history.
        notify: false,
        ...(published ? { notifiedAt: sql`coalesce(${E.notifiedAt}, now())` } : {}),
      })
      .where(eq(E.id, existingId));
    await rememberSource(ctx, "changelog", sourceId, existingId);
    return "updated";
  }
  const slug = await uniqueSlug(wantedSlug || title, async (s) => (await ctx.tx.select({ id: E.id }).from(E).where(eq(E.slug, s))).length > 0);
  const [entry] = await ctx.tx
    .insert(E)
    .values({
      slug,
      title,
      body,
      categories,
      coverImageUrl,
      status: published ? "published" : "draft",
      publishedAt,
      authorId: ctx.userId,
      // Imported history is never emailed: published entries count as already announced. Drafts stay
      // un-notified so publishing one later with "notify" on works as usual.
      notify: false,
      notifiedAt: published ? new Date() : null,
      ...(date ? { createdAt: date } : {}),
    })
    .returning();
  await rememberSource(ctx, "changelog", sourceId, entry.id);
  return "created";
}

/* ───────────── Conversations ───────────── */

function authorKind(v: string): { type: "contact" | "agent" | "bot"; note: boolean } {
  const t = norm(v);
  if (!t) return { type: "contact", note: false };
  if (/note/.test(t)) return { type: "agent", note: true };
  if (/^(bot|operator|fin|automation|workflow|system)/.test(t)) return { type: "bot", note: false };
  if (/^(admin|agent|teammate|team|staff|support|user reply|reply|assignment|outbound)/.test(t)) return { type: "agent", note: false };
  return { type: "contact", note: false };
}

/** Group rows by conversation id, keeping file order. */
export function conversationUnits(rowCount: number, get: (row: number, field: string) => string): Unit[] {
  const groups = new Map<string, number[]>();
  const units: Unit[] = [];
  for (let r = 0; r < rowCount; r++) {
    const key = get(r, "conversationId");
    if (!key) {
      units.push({ rows: [r] });
      continue;
    }
    let g = groups.get(key);
    if (!g) {
      g = [];
      groups.set(key, g);
      units.push({ rows: g });
    }
    g.push(r);
  }
  return units;
}

async function importConversation(ctx: ImportContext, unit: Unit): Promise<Outcome> {
  const rows = unit.rows;
  const first = rows[0];
  const key = ctx.get(first, "conversationId");
  if (!key) throw new RowError("Conversation ID is empty");
  const firstOf = (field: string) => rows.map((r) => ctx.get(r, field)).find(Boolean) ?? "";

  const contactEmail = parseEmail(firstOf("contactEmail"), "Contact email");
  const contactName = firstOf("contactName") || null;
  const subject = clip(firstOf("subject"), 250) || null;
  const convCreatedAt = parseDate(firstOf("createdAt"), "Conversation created at");
  const statusValue = norm(firstOf("status"));
  const status: "open" | "snoozed" | "closed" =
    statusValue === "open" || statusValue === "snoozed" || statusValue === "closed" ? statusValue : statusValue === "resolved" ? "closed" : ctx.options.conversationStatus;

  const C = schema.conversations;
  let existingId = await sourceTarget(ctx, "conversations", key);
  if (existingId && !(await ctx.tx.select({ id: C.id }).from(C).where(eq(C.id, existingId))).length) existingId = null;
  if (existingId && ctx.options.dedupe === "skip") return "skipped";

  const contact = contactEmail
    ? await upsertContact(ctx, contactEmail, contactName)
    : (await ctx.tx.insert(schema.contacts).values({ name: contactName, kind: "lead" }).returning())[0];

  const users = await cached(ctx, "users", () => ctx.tx.select({ id: schema.users.id, email: schema.users.email }).from(schema.users));
  const fallbackTime = convCreatedAt ?? new Date();
  const msgs: (typeof schema.messages.$inferInsert & { createdAt: Date })[] = [];
  for (const r of rows) {
    const body = ctx.get(r, "body");
    if (!body) continue;
    const kind = authorKind(ctx.get(r, "authorType"));
    const authorEmail = (ctx.get(r, "authorEmail") || "").toLowerCase();
    const sentAt = parseDate(ctx.get(r, "sentAt"), "Sent at") ?? fallbackTime;
    msgs.push({
      conversationId: "",
      authorType: kind.type,
      authorUserId: kind.type === "agent" ? (users.find((u) => u.email.toLowerCase() === authorEmail)?.id ?? null) : null,
      authorContactId: kind.type === "contact" ? contact.id : null,
      body: toMarkdown(body),
      isNote: kind.note,
      createdAt: sentAt,
    });
  }
  if (!msgs.length) throw new RowError("No messages: every Message cell for this conversation is empty");
  msgs.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  const visible = msgs.filter((m) => !m.isNote);
  const last = visible.at(-1) ?? msgs.at(-1)!;
  const firstContact = msgs.find((m) => m.authorType === "contact");
  const firstAgent = msgs.find((m) => m.authorType === "agent" && !m.isNote && (!firstContact || m.createdAt >= firstContact.createdAt));
  const state = {
    contactId: contact.id,
    subject,
    channel: ctx.options.channel,
    status,
    closedAt: status === "closed" ? last.createdAt : null,
    lastMessageAt: last.createdAt,
    lastMessagePreview: excerpt(last.body, 160),
    waitingSince: status === "open" && last.authorType === "contact" ? last.createdAt : null,
    firstResponseAt: firstAgent?.createdAt ?? null,
    // Imported history isn't unread for anyone.
    contactLastReadAt: last.createdAt,
    agentLastReadAt: last.createdAt,
  };

  let convId: string;
  if (existingId) {
    convId = existingId;
    await ctx.tx.update(C).set(state).where(eq(C.id, convId));
    await ctx.tx.delete(schema.messages).where(eq(schema.messages.conversationId, convId));
  } else {
    // Direct inserts: no realtime events, no message hooks, so nothing is emailed or notified.
    const [conv] = await ctx.tx.insert(C).values({ ...state, createdAt: convCreatedAt ?? msgs[0].createdAt }).returning({ id: C.id });
    convId = conv.id;
  }
  await ctx.tx.insert(schema.messages).values(msgs.map((m) => ({ ...m, conversationId: convId })));
  await rememberSource(ctx, "conversations", key, convId);
  return existingId ? "updated" : "created";
}

export const importers: Record<ImportType, (ctx: ImportContext, unit: Unit) => Promise<Outcome>> = {
  contacts: importContact,
  companies: importCompany,
  posts: importPost,
  articles: importArticle,
  changelog: importChangelog,
  conversations: importConversation,
};

/** Distinct values of a column with counts, plus our best guess for each (status/board mapping step). */
export async function columnValues(kind: "status" | "board", values: string[]) {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 200);
  if (kind === "status") {
    const statuses = await db.select().from(schema.postStatuses).orderBy(asc(schema.postStatuses.position));
    return rows.map(([value, count]) => ({ value, count, suggestion: guessStatus(value, statuses)?.id ?? null }));
  }
  const boards = await db.select().from(schema.boards).orderBy(asc(schema.boards.position));
  return rows.map(([value, count]) => ({ value, count, suggestion: guessBoard(value, boards)?.id ?? null }));
}

