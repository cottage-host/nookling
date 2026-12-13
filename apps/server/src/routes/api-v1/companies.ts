import { Hono } from "hono";
import { z } from "zod";
import { and, eq, gte, ilike, inArray, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import {
  MAX_SPEND,
  type Company,
  companyJSON,
  contactWithCompaniesJSON,
  contactsWithCompaniesJSON,
  emitCompany,
  linkContact,
  mergeAttributes,
  parseWhen,
  toCents,
  unlinkContact,
} from "../../services/companies.js";
import { ApiError, input, isoDate, notFound, pager, type ApiEnv } from "./helpers.js";

/** Companies and their contacts. `monthly_spend` is in whole currency units (e.g. 49.99). */
export const companiesApi = new Hono<ApiEnv>();

const CO = schema.companies;
const CC = schema.companyContacts;

async function getCompany(id: string) {
  const co = await db.query.companies.findFirst({ where: eq(CO.id, id) });
  if (!co) throw notFound("Company");
  return co;
}

async function userCounts(ids: string[]) {
  if (!ids.length) return new Map<string, number>();
  const rows = await db.select({ id: CC.companyId, n: sql<number>`count(*)::int` }).from(CC).where(inArray(CC.companyId, ids)).groupBy(CC.companyId);
  return new Map(rows.map((r) => [r.id, r.n]));
}

const withCount = async (co: Company) => companyJSON(co, { user_count: (await userCounts([co.id])).get(co.id) ?? 0 });

companiesApi.get("/companies", async (c) => {
  const p = pager(c, CO.createdAt, CO.id);
  const conds: (SQL | undefined)[] = [p.where];
  const externalId = c.req.query("external_id");
  if (externalId) conds.push(eq(CO.externalId, externalId));
  const name = c.req.query("name");
  if (name) conds.push(ilike(CO.name, name.replace(/[\\%_]/g, (m) => `\\${m}`)));
  const since = isoDate(c.req.query("updated_since"), "updated_since");
  if (since) conds.push(gte(CO.updatedAt, since));
  const rows = await db.select().from(CO).where(and(...conds)).orderBy(...p.orderBy).limit(p.fetch);
  const page = p.page(rows, (r) => r);
  const counts = await userCounts(page.data.map((r) => r.id));
  return c.json({ data: page.data.map((co) => companyJSON(co, { user_count: counts.get(co.id) ?? 0 })), next_cursor: page.next_cursor });
});

companiesApi.get("/companies/:id", async (c) => c.json({ data: await withCount(await getCompany(c.req.param("id"))) }));

const fields = {
  name: z.string().trim().min(1).max(200),
  website: z.string().trim().max(500).nullable().optional(),
  plan: z.string().trim().max(200).nullable().optional(),
  monthly_spend: z.number().min(0).max(MAX_SPEND).nullable().optional(),
  size: z.number().int().min(0).max(2_000_000_000).nullable().optional(),
  /** Merged into existing attributes; a null value removes the key. */
  custom_attributes: z.record(z.string(), z.unknown()).optional(),
  /** When the company signed up in your app: ISO 8601 or unix seconds. */
  remote_created_at: z.union([z.string(), z.number()]).nullable().optional(),
};

const columns = (b: Partial<{ [K in keyof typeof fields]: z.infer<(typeof fields)[K]> }>, base: Record<string, unknown>) => {
  const out: Partial<Company> = {};
  if (b.name !== undefined) out.name = b.name;
  if (b.website !== undefined) out.website = b.website || null;
  if (b.plan !== undefined) out.plan = b.plan || null;
  if (b.monthly_spend !== undefined) out.monthlySpend = toCents(b.monthly_spend);
  if (b.size !== undefined) out.size = b.size;
  if (b.custom_attributes !== undefined) out.customAttributes = mergeAttributes(base, b.custom_attributes);
  if (b.remote_created_at !== undefined) {
    const d = b.remote_created_at === null ? null : parseWhen(b.remote_created_at);
    if (d === undefined) throw new ApiError(400, "invalid_request", "remote_created_at must be an ISO 8601 date or unix seconds");
    out.remoteCreatedAt = d;
  }
  return out;
};

/** Create, or update the company with the same external_id. */
companiesApi.post("/companies", async (c) => {
  const body = await input(c, z.object({ external_id: z.string().trim().min(1).max(200).optional(), ...fields }));
  const existing = body.external_id ? await db.query.companies.findFirst({ where: eq(CO.externalId, body.external_id) }) : undefined;
  if (existing) {
    const [row] = await db.update(CO).set(columns(body, existing.customAttributes)).where(eq(CO.id, existing.id)).returning();
    emitCompany("company.updated", row.id);
    return c.json({ data: await withCount(row) });
  }
  const [row] = await db
    .insert(CO)
    .values({ customAttributes: {}, ...columns(body, {}), name: body.name, externalId: body.external_id ?? null })
    .returning();
  emitCompany("company.created", row.id);
  return c.json({ data: await withCount(row) }, 201);
});

companiesApi.patch("/companies/:id", async (c) => {
  const co = await getCompany(c.req.param("id"));
  const body = await input(c, z.object({ external_id: z.string().trim().min(1).max(200).nullable().optional(), ...fields }).partial());
  if (body.external_id) {
    const other = await db.query.companies.findFirst({ where: eq(CO.externalId, body.external_id), columns: { id: true } });
    if (other && other.id !== co.id) throw new ApiError(409, "conflict", "Another company already has that external_id");
  }
  const patch = { ...columns(body, co.customAttributes), ...(body.external_id !== undefined ? { externalId: body.external_id } : {}) };
  if (!Object.keys(patch).length) return c.json({ data: await withCount(co) });
  const [row] = await db.update(CO).set(patch).where(eq(CO.id, co.id)).returning();
  emitCompany("company.updated", row.id);
  return c.json({ data: await withCount(row) });
});

companiesApi.delete("/companies/:id", async (c) => {
  const co = await getCompany(c.req.param("id"));
  const primaries = await db.select({ contactId: CC.contactId }).from(CC).where(and(eq(CC.companyId, co.id), eq(CC.isPrimary, true)));
  await db.transaction(async (tx) => {
    for (const m of primaries) await unlinkContact(co.id, m.contactId, tx);
    await tx.delete(CO).where(eq(CO.id, co.id));
  });
  return c.json({ data: { object: "company", id: co.id, deleted: true } });
});

/* ───────────── Contacts in a company ───────────── */

companiesApi.get("/companies/:id/contacts", async (c) => {
  const co = await getCompany(c.req.param("id"));
  const p = pager(c, CC.createdAt, CC.contactId);
  const rows = await db
    .select({ contact: schema.contacts, createdAt: CC.createdAt, id: CC.contactId })
    .from(CC)
    .innerJoin(schema.contacts, eq(schema.contacts.id, CC.contactId))
    .where(and(eq(CC.companyId, co.id), p.where))
    .orderBy(...p.orderBy)
    .limit(p.fetch);
  const page = p.page(rows, (r) => r);
  return c.json({ data: await contactsWithCompaniesJSON(page.data.map((r) => r.contact)), next_cursor: page.next_cursor });
});

/** Attach a contact (idempotent). `primary: true` makes this the contact's primary company. */
companiesApi.post("/companies/:id/contacts", async (c) => {
  const co = await getCompany(c.req.param("id"));
  const body = await input(c, z.object({ contact_id: z.string().min(1), primary: z.boolean().optional() }));
  const ct = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, body.contact_id) });
  if (!ct) throw new ApiError(422, "unprocessable", "No contact with that contact_id");
  await linkContact(co.id, ct.id, body.primary !== undefined ? { primary: body.primary } : {});
  return c.json({ data: await contactWithCompaniesJSON(ct) });
});

companiesApi.delete("/companies/:id/contacts/:contact_id", async (c) => {
  const co = await getCompany(c.req.param("id"));
  const ct = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, c.req.param("contact_id")) });
  if (!ct) throw notFound("Contact");
  if (!(await unlinkContact(co.id, ct.id))) throw new ApiError(404, "not_found", "That contact isn't attached to this company");
  return c.json({ data: await contactWithCompaniesJSON(ct) });
});
