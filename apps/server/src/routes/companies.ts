import { Hono } from "hono";
import { z } from "zod";
import { and, asc, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, requireAdmin, requireUser } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { contactDisplayName } from "../services/contacts.js";
import { type Company, MAX_SPEND, companiesForContacts, emitCompany, linkContact, unlinkContact } from "../services/companies.js";

/** Team-facing company directory (mounted at /api/companies). Money is in cents here. */
export const companiesRoutes = new Hono<AppEnv>();
companiesRoutes.use("*", requireUser);

const CO = schema.companies;
const CC = schema.companyContacts;
const CT = schema.contacts;
const C = schema.conversations;
const PAGE = 50;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

const peopleCount = sql<number>`(select count(*)::int from ${CC} cc where cc.company_id = "companies"."id")`;
const toDTO = (co: Company) => co;

/* ───────────── List ───────────── */

companiesRoutes.get("/", async (c) => {
  const p = z
    .object({
      q: z.string().trim().max(200).optional(),
      sort: z.enum(["name", "people", "spend", "last_seen", "created"]).default("name"),
      cursor: z.coerce.number().int().min(0).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(PAGE),
    })
    .parse(c.req.query());
  const conds: SQL[] = [];
  if (p.q) {
    const like = `%${escapeLike(p.q)}%`;
    conds.push(or(ilike(CO.name, like), ilike(CO.externalId, like), ilike(CO.website, like), ilike(CO.plan, like))!);
  }
  const order: SQL[] =
    p.sort === "people"
      ? [sql`${peopleCount} desc`, asc(CO.name)]
      : p.sort === "spend"
        ? [sql`${CO.monthlySpend} desc nulls last`, asc(CO.name)]
        : p.sort === "last_seen"
          ? [sql`${CO.lastSeenAt} desc nulls last`, asc(CO.name)]
          : p.sort === "created"
            ? [desc(CO.createdAt)]
            : [sql`lower(${CO.name}) asc`, asc(CO.id)];
  const where = conds.length ? and(...conds) : undefined;
  const offset = p.cursor ?? 0;
  const [rows, [{ total }]] = await Promise.all([
    db.select({ company: CO, peopleCount }).from(CO).where(where).orderBy(...order).limit(p.limit + 1).offset(offset),
    db.select({ total: sql<number>`count(*)::int` }).from(CO).where(where),
  ]);
  return c.json({
    companies: rows.slice(0, p.limit).map((r) => ({ ...toDTO(r.company), peopleCount: r.peopleCount })),
    total,
    nextCursor: rows.length > p.limit ? String(offset + p.limit) : null,
  });
});

/** A contact's companies (contact page, inbox side panel). */
companiesRoutes.get("/for-contact/:contactId", async (c) => {
  const list = (await companiesForContacts([c.req.param("contactId")])).get(c.req.param("contactId")) ?? [];
  return c.json({ companies: list.map((l) => ({ ...toDTO(l.company), isPrimary: l.isPrimary })) });
});

/* ───────────── Create / edit ───────────── */

const fields = {
  name: z.string().trim().min(1, "Give the company a name").max(200),
  externalId: z.string().trim().max(200).nullable().optional(),
  website: z.string().trim().max(500).nullable().optional(),
  plan: z.string().trim().max(200).nullable().optional(),
  /** Cents. */
  monthlySpend: z.number().int().min(0).max(MAX_SPEND * 100).nullable().optional(),
  size: z.number().int().min(0).max(2_000_000_000).nullable().optional(),
  customAttributes: z.record(z.string(), z.unknown()).optional(),
};

async function assertExternalIdFree(externalId: string | null | undefined, exceptId?: string) {
  if (!externalId) return;
  const other = await db.query.companies.findFirst({ where: eq(CO.externalId, externalId), columns: { id: true } });
  if (other && other.id !== exceptId) throw badRequest("Another company already has that company ID");
}

companiesRoutes.post("/", async (c) => {
  const body = z.object(fields).parse(await c.req.json());
  const externalId = body.externalId || null;
  await assertExternalIdFree(externalId);
  const [co] = await db
    .insert(CO)
    .values({
      name: body.name,
      externalId,
      website: body.website || null,
      plan: body.plan || null,
      monthlySpend: body.monthlySpend ?? null,
      size: body.size ?? null,
      customAttributes: body.customAttributes ?? {},
    })
    .returning();
  emitCompany("company.created", co.id);
  return c.json({ company: toDTO(co) }, 201);
});

async function getCompany(id: string) {
  const co = await db.query.companies.findFirst({ where: eq(CO.id, id) });
  if (!co) throw notFound("Company not found");
  return co;
}

companiesRoutes.patch("/:id", async (c) => {
  const co = await getCompany(c.req.param("id"));
  const body = z.object(fields).partial().parse(await c.req.json());
  if (body.externalId !== undefined) await assertExternalIdFree(body.externalId || null, co.id);
  const patch: Partial<Company> = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.externalId !== undefined) patch.externalId = body.externalId || null;
  if (body.website !== undefined) patch.website = body.website || null;
  if (body.plan !== undefined) patch.plan = body.plan || null;
  if (body.monthlySpend !== undefined) patch.monthlySpend = body.monthlySpend;
  if (body.size !== undefined) patch.size = body.size;
  if (body.customAttributes !== undefined) patch.customAttributes = body.customAttributes;
  if (!Object.keys(patch).length) return c.json({ company: toDTO(co) });
  const [updated] = await db.update(CO).set(patch).where(eq(CO.id, co.id)).returning();
  emitCompany("company.updated", co.id);
  return c.json({ company: toDTO(updated) });
});

/** Deleting a company keeps its people; they just lose the link. */
companiesRoutes.delete("/:id", requireAdmin, async (c) => {
  const co = await getCompany(c.req.param("id"));
  const members = await db.select({ contactId: CC.contactId, isPrimary: CC.isPrimary }).from(CC).where(eq(CC.companyId, co.id));
  await db.transaction(async (tx) => {
    for (const m of members.filter((m) => m.isPrimary)) await unlinkContact(co.id, m.contactId, tx);
    await tx.delete(CO).where(eq(CO.id, co.id));
  });
  return c.json({ ok: true });
});

/* ───────────── People ───────────── */

companiesRoutes.post("/:id/people", async (c) => {
  const co = await getCompany(c.req.param("id"));
  const body = z.object({ contactId: z.string().min(1), primary: z.boolean().optional() }).parse(await c.req.json());
  const ct = await db.query.contacts.findFirst({ where: eq(CT.id, body.contactId), columns: { id: true } });
  if (!ct) throw notFound("Contact not found");
  await linkContact(co.id, ct.id, body.primary !== undefined ? { primary: body.primary } : {});
  return c.json({ ok: true });
});

companiesRoutes.patch("/:id/people/:contactId", async (c) => {
  const co = await getCompany(c.req.param("id"));
  const { primary } = z.object({ primary: z.boolean() }).parse(await c.req.json());
  const link = await db.query.companyContacts.findFirst({ where: and(eq(CC.companyId, co.id), eq(CC.contactId, c.req.param("contactId"))) });
  if (!link) throw notFound("That person isn't in this company");
  await linkContact(co.id, link.contactId, { primary });
  return c.json({ ok: true });
});

companiesRoutes.delete("/:id/people/:contactId", async (c) => {
  const co = await getCompany(c.req.param("id"));
  if (!(await unlinkContact(co.id, c.req.param("contactId")))) throw notFound("That person isn't in this company");
  return c.json({ ok: true });
});

/* ───────────── Company page ───────────── */

companiesRoutes.get("/:id", async (c) => {
  const co = await getCompany(c.req.param("id"));
  const members = sql`(select cc.contact_id from ${CC} cc where cc.company_id = ${co.id})`;
  const P = schema.posts;
  const [people, conversations, [stats], posts] = await Promise.all([
    db
      .select({ contact: CT, isPrimary: CC.isPrimary, linkedAt: CC.createdAt })
      .from(CC)
      .innerJoin(CT, eq(CT.id, CC.contactId))
      .where(eq(CC.companyId, co.id))
      .orderBy(sql`${CT.lastSeenAt} desc nulls last`, asc(CT.name))
      .limit(500),
    db
      .select({
        id: C.id,
        number: C.number,
        subject: C.subject,
        channel: C.channel,
        status: C.status,
        preview: C.lastMessagePreview,
        lastMessageAt: C.lastMessageAt,
        contact: { id: CT.id, name: CT.name, email: CT.email, avatarUrl: CT.avatarUrl },
        assignee: { id: schema.users.id, name: schema.users.name, avatarUrl: schema.users.avatarUrl },
      })
      .from(C)
      .innerJoin(CT, eq(CT.id, C.contactId))
      .leftJoin(schema.users, eq(schema.users.id, C.assigneeId))
      .where(and(sql`${C.contactId} in ${members}`, eq(C.spam, false)))
      .orderBy(desc(C.lastMessageAt))
      .limit(20),
    db.execute<{ conversations: number; open: number }>(sql`
      select count(*)::int as conversations, count(*) filter (where status = 'open')::int as open
      from ${C} where contact_id in ${members} and spam = false`),
    db
      .select({
        id: P.id,
        slug: P.slug,
        title: P.title,
        voteCount: P.voteCount,
        createdAt: P.createdAt,
        status: { id: schema.postStatuses.id, name: schema.postStatuses.name, color: schema.postStatuses.color },
        companyVotes: sql<number>`(select count(*)::int from ${schema.postVotes} v where v.post_id = ${P.id} and v.contact_id in ${members})`,
        authored: sql<boolean>`${P.authorContactId} in ${members}`,
      })
      .from(P)
      .leftJoin(schema.postStatuses, eq(schema.postStatuses.id, P.statusId))
      .where(
        and(
          isNull(P.mergedIntoId),
          or(sql`${P.authorContactId} in ${members}`, sql`exists (select 1 from ${schema.postVotes} v where v.post_id = ${P.id} and v.contact_id in ${members})`),
        ),
      )
      .orderBy(desc(P.voteCount), desc(P.createdAt))
      .limit(50),
  ]);
  return c.json({
    company: toDTO(co),
    people: people.map((r) => ({
      id: r.contact.id,
      displayName: contactDisplayName(r.contact),
      name: r.contact.name,
      email: r.contact.email,
      avatarUrl: r.contact.avatarUrl,
      kind: r.contact.kind,
      lastSeenAt: r.contact.lastSeenAt,
      isPrimary: r.isPrimary,
      linkedAt: r.linkedAt,
    })),
    conversations: conversations.map((cv) => ({
      ...cv,
      contact: { ...cv.contact, displayName: contactDisplayName(cv.contact) },
      assignee: cv.assignee?.id ? cv.assignee : null,
    })),
    stats: { people: people.length, conversations: Number(stats?.conversations ?? 0), openConversations: Number(stats?.open ?? 0) },
    posts: posts.map((p) => ({ ...p, status: p.status?.id ? p.status : null, authored: Boolean(p.authored) })),
  });
});
