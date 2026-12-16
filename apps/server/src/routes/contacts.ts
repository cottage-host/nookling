import { Hono } from "hono";
import { z } from "zod";
import { and, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, type Contact, requireUser } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { contactDisplayName, mergeContacts } from "../services/contacts.js";
import { eventDTO, eventSummary, listEvents } from "../services/events.js";

/** Team-facing contact directory (people and leads). */
export const contactsRoutes = new Hono<AppEnv>();
contactsRoutes.use("*", requireUser);

const T = schema.contacts;
const PAGE = 50;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

const toDTO = (ct: Contact) => {
  const { passwordHash: _pw, ...rest } = ct;
  return { ...rest, displayName: contactDisplayName(ct) };
};

contactsRoutes.get("/", async (c) => {
  const p = z
    .object({
      q: z.string().trim().max(200).optional(),
      kind: z.enum(["lead", "user"]).optional(),
      sort: z.enum(["last_seen", "created", "name"]).default("created"),
      cursor: z.coerce.number().int().min(0).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(PAGE),
    })
    .parse(c.req.query());
  const conds: SQL[] = [];
  if (p.kind) conds.push(eq(T.kind, p.kind));
  if (p.q) {
    const like = `%${escapeLike(p.q)}%`;
    conds.push(or(ilike(T.name, like), ilike(T.email, like), ilike(T.externalId, like))!);
  }
  const order =
    p.sort === "last_seen" ? [sql`${T.lastSeenAt} desc nulls last`, desc(T.createdAt)] : p.sort === "name" ? [sql`lower(coalesce(${T.name}, ${T.email}, '')) asc`] : [desc(T.createdAt)];
  const offset = p.cursor ?? 0;
  const where = conds.length ? and(...conds) : undefined;
  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        contact: T,
        conversationCount: sql<number>`(select count(*)::int from ${schema.conversations} cv where cv.contact_id = "contacts"."id")`,
      })
      .from(T)
      .where(where)
      .orderBy(...order)
      .limit(p.limit + 1)
      .offset(offset),
    db.select({ total: sql<number>`count(*)::int` }).from(T).where(where),
  ]);
  return c.json({
    contacts: rows.slice(0, p.limit).map((r) => ({ ...toDTO(r.contact), conversationCount: r.conversationCount })),
    total,
    nextCursor: rows.length > p.limit ? String(offset + p.limit) : null,
  });
});

contactsRoutes.post("/", async (c) => {
  const body = z
    .object({ email: z.email(), name: z.string().trim().max(200).optional() })
    .parse(await c.req.json());
  const email = body.email.trim().toLowerCase();
  const existing = await db.query.contacts.findFirst({ where: eq(T.email, email) });
  if (existing) throw badRequest("A contact with that email already exists");
  const [ct] = await db.insert(T).values({ email, name: body.name || null, kind: "user" }).returning();
  return c.json({ contact: toDTO(ct) }, 201);
});

async function getContact(id: string) {
  const ct = await db.query.contacts.findFirst({ where: eq(T.id, id) });
  if (!ct) throw notFound("Contact not found");
  return ct;
}

/** GET /api/contacts/:id/events: per-name totals and the latest events (`?before=` pages back). */
contactsRoutes.get("/:id/events", async (c) => {
  const ct = await getContact(c.req.param("id"));
  const beforeRaw = c.req.query("before");
  const before = beforeRaw && !Number.isNaN(Date.parse(beforeRaw)) ? new Date(beforeRaw) : undefined;
  const [summary, recent] = await Promise.all([before ? Promise.resolve(null) : eventSummary(ct.id), listEvents(ct.id, { limit: 30, before })]);
  return c.json({ summary, events: recent.map(eventDTO), hasMore: recent.length === 30 });
});

contactsRoutes.get("/:id", async (c) => {
  const ct = await getContact(c.req.param("id"));
  const C = schema.conversations;
  const [conversations, [stats], posts] = await Promise.all([
    db
      .select({
        id: C.id,
        number: C.number,
        subject: C.subject,
        channel: C.channel,
        status: C.status,
        preview: C.lastMessagePreview,
        lastMessageAt: C.lastMessageAt,
        createdAt: C.createdAt,
        assignee: { id: schema.users.id, name: schema.users.name, avatarUrl: schema.users.avatarUrl },
      })
      .from(C)
      .leftJoin(schema.users, eq(schema.users.id, C.assigneeId))
      .where(eq(C.contactId, ct.id))
      .orderBy(desc(C.lastMessageAt))
      .limit(50),
    db.execute<{ postsAuthored: number; votes: number; comments: number }>(sql`
      select
        (select count(*)::int from ${schema.posts} p where p.author_contact_id = ${ct.id}) as "postsAuthored",
        (select count(*)::int from ${schema.postVotes} v where v.contact_id = ${ct.id}) as "votes",
        (select count(*)::int from ${schema.postComments} pc where pc.author_contact_id = ${ct.id}) as "comments"`),
    db
      .select({ id: schema.posts.id, title: schema.posts.title, slug: schema.posts.slug, voteCount: schema.posts.voteCount, createdAt: schema.posts.createdAt })
      .from(schema.posts)
      .where(eq(schema.posts.authorContactId, ct.id))
      .orderBy(desc(schema.posts.createdAt))
      .limit(10),
  ]);
  return c.json({
    contact: toDTO(ct),
    conversations: conversations.map((cv) => ({ ...cv, assignee: cv.assignee?.id ? cv.assignee : null })),
    feedback: { ...stats, posts },
  });
});

contactsRoutes.patch("/:id", async (c) => {
  const ct = await getContact(c.req.param("id"));
  const body = z
    .object({
      name: z.string().trim().max(200).nullable().optional(),
      email: z.union([z.email(), z.literal("")]).nullable().optional(),
      attributes: z.record(z.string(), z.unknown()).optional(),
      blocked: z.boolean().optional(),
    })
    .parse(await c.req.json());
  const patch: Partial<Contact> = {};
  if (body.name !== undefined) patch.name = body.name || null;
  if (body.email !== undefined) {
    const email = body.email ? body.email.trim().toLowerCase() : null;
    if (email && email !== ct.email) {
      const clash = await db.query.contacts.findFirst({ where: eq(T.email, email) });
      if (clash && clash.id !== ct.id) throw badRequest("Another contact already uses that email. Merge the two contacts instead.");
      patch.emailVerified = false;
    }
    patch.email = email;
    if (email && ct.kind === "lead") patch.kind = "user";
  }
  if (body.attributes !== undefined) patch.attributes = body.attributes;
  if (body.blocked !== undefined) patch.blocked = body.blocked;
  if (!Object.keys(patch).length) return c.json({ contact: toDTO(ct) });
  const [updated] = await db.update(T).set(patch).where(eq(T.id, ct.id)).returning();
  return c.json({ contact: toDTO(updated) });
});

contactsRoutes.delete("/:id", async (c) => {
  const ct = await getContact(c.req.param("id"));
  await db.delete(T).where(eq(T.id, ct.id));
  return c.json({ ok: true });
});

/** Merge this contact into another one; this contact is deleted. */
contactsRoutes.post("/:id/merge", async (c) => {
  const from = await getContact(c.req.param("id"));
  const { intoId } = z.object({ intoId: z.string().min(1) }).parse(await c.req.json());
  if (intoId === from.id) throw badRequest("Pick a different contact to merge into");
  const into = await getContact(intoId);
  await mergeContacts(from.id, into.id);
  // Keep useful profile data the target is missing.
  const patch: Partial<Contact> = {};
  if (!into.name && from.name) patch.name = from.name;
  if (!into.email && from.email) patch.email = from.email;
  if (!into.externalId && from.externalId) patch.externalId = from.externalId;
  if (Object.keys(from.attributes ?? {}).length) patch.attributes = { ...from.attributes, ...into.attributes };
  if (from.lastSeenAt && (!into.lastSeenAt || from.lastSeenAt > into.lastSeenAt)) {
    patch.lastSeenAt = from.lastSeenAt;
    patch.lastSeenUrl = from.lastSeenUrl;
    patch.userAgent = from.userAgent;
  }
  if (patch.email && into.kind === "lead") patch.kind = "user";
  const [updated] = Object.keys(patch).length ? await db.update(T).set(patch).where(eq(T.id, into.id)).returning() : [into];
  return c.json({ contact: toDTO(updated) });
});
