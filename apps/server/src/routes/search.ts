import { Hono } from "hono";
import { z } from "zod";
import { and, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, requireUser } from "../lib/auth.js";
import { excerpt } from "../lib/markdown.js";
import { contactDisplayName } from "../services/contacts.js";

/**
 * Global admin search (the ⌘K palette): conversations, contacts, help articles,
 * feedback posts and changelog entries, grouped and capped per group.
 */
export const searchRoutes = new Hono<AppEnv>();
searchRoutes.use("*", requireUser);

const LIMIT = 5;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** A short window of `text` around the first match of `q`. */
function snippet(text: string, q: string, width = 110) {
  const plain = excerpt(text, 10_000);
  const i = plain.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return excerpt(plain, width);
  const start = Math.max(0, i - 35);
  const s = plain.slice(start, start + width);
  return `${start > 0 ? "…" : ""}${s}${start + width < plain.length ? "…" : ""}`;
}

searchRoutes.get("/", async (c) => {
  const { q } = z.object({ q: z.string().trim().max(200).default("") }).parse(c.req.query());
  if (!q) return c.json({ q, conversations: [], contacts: [], articles: [], posts: [], changelog: [] });
  const like = `%${escapeLike(q)}%`;
  const C = schema.conversations;
  const CT = schema.contacts;
  const num = /^#?(\d{1,9})$/.exec(q);

  // Conversations: by #number, contact, subject/ticket title, or any message.
  const msgMatch = sql<string | null>`(select m.body from ${schema.messages} m where m.conversation_id = "conversations"."id" and m.body ilike ${like} order by m.created_at desc limit 1)`;
  const convConds: (SQL | undefined)[] = [
    ilike(CT.name, like),
    ilike(CT.email, like),
    ilike(C.subject, like),
    ilike(C.ticketTitle, like),
    sql`exists (select 1 from ${schema.messages} m where m.conversation_id = "conversations"."id" and m.body ilike ${like})`,
  ];
  if (num) convConds.unshift(eq(C.number, Number(num[1])));

  const [convRows, contactRows, articleRows, postRows, changelogRows] = await Promise.all([
    db
      .select({
        id: C.id,
        number: C.number,
        subject: C.subject,
        ticketTitle: C.ticketTitle,
        status: C.status,
        spam: C.spam,
        channel: C.channel,
        lastMessageAt: C.lastMessageAt,
        preview: C.lastMessagePreview,
        match: msgMatch,
        contact: { id: CT.id, name: CT.name, email: CT.email, avatarUrl: CT.avatarUrl },
      })
      .from(C)
      .leftJoin(CT, eq(CT.id, C.contactId))
      .where(or(...convConds))
      .orderBy(...(num ? [sql`case when ${C.number} = ${Number(num[1])} then 0 else 1 end`] : []), desc(C.lastMessageAt))
      .limit(LIMIT),
    db
      .select({ id: CT.id, name: CT.name, email: CT.email, avatarUrl: CT.avatarUrl, kind: CT.kind })
      .from(CT)
      .where(or(ilike(CT.name, like), ilike(CT.email, like), ilike(CT.externalId, like)))
      .orderBy(desc(sql`coalesce(${CT.lastSeenAt}, ${CT.createdAt})`))
      .limit(LIMIT),
    db
      .select({ id: schema.helpArticles.id, slug: schema.helpArticles.slug, title: schema.helpArticles.title, description: schema.helpArticles.description, status: schema.helpArticles.status })
      .from(schema.helpArticles)
      .where(or(ilike(schema.helpArticles.title, like), ilike(schema.helpArticles.description, like), ilike(schema.helpArticles.body, like)))
      .orderBy(sql`case when ${schema.helpArticles.title} ilike ${like} then 0 else 1 end`, desc(schema.helpArticles.views))
      .limit(LIMIT),
    db
      .select({ id: schema.posts.id, slug: schema.posts.slug, title: schema.posts.title, voteCount: schema.posts.voteCount, status: schema.postStatuses.name, statusColor: schema.postStatuses.color })
      .from(schema.posts)
      .leftJoin(schema.postStatuses, eq(schema.postStatuses.id, schema.posts.statusId))
      .where(and(isNull(schema.posts.mergedIntoId), or(ilike(schema.posts.title, like), ilike(schema.posts.body, like))))
      .orderBy(sql`case when ${schema.posts.title} ilike ${like} then 0 else 1 end`, desc(schema.posts.voteCount))
      .limit(LIMIT),
    db
      .select({ id: schema.changelogEntries.id, slug: schema.changelogEntries.slug, title: schema.changelogEntries.title, status: schema.changelogEntries.status, publishedAt: schema.changelogEntries.publishedAt })
      .from(schema.changelogEntries)
      .where(or(ilike(schema.changelogEntries.title, like), ilike(schema.changelogEntries.body, like)))
      .orderBy(sql`case when ${schema.changelogEntries.title} ilike ${like} then 0 else 1 end`, desc(schema.changelogEntries.createdAt))
      .limit(LIMIT),
  ]);

  return c.json({
    q,
    conversations: convRows.map((r) => ({
      id: r.id,
      number: r.number,
      title: r.ticketTitle || r.subject || null,
      status: r.status,
      spam: r.spam,
      channel: r.channel,
      lastMessageAt: r.lastMessageAt,
      snippet: r.match ? snippet(r.match, q) : r.preview,
      contact: r.contact?.id ? { ...r.contact, displayName: contactDisplayName(r.contact) } : null,
    })),
    contacts: contactRows.map((r) => ({ ...r, displayName: contactDisplayName(r) })),
    articles: articleRows,
    posts: postRows,
    changelog: changelogRows,
  });
});
