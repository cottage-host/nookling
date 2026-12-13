import { and, asc, desc, eq, inArray, isNull, ne, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db/index.js";
import { contactJSON } from "./api/serializers.js";
import { emitEvent } from "./webhooks/events.js";

/**
 * Companies (accounts) that contacts belong to. Shared by the messenger's
 * identify call, the admin routes, the REST API and CSV imports.
 *
 * Money: the database stores `monthly_spend` in cents. Everything that faces
 * customers' code (messenger, REST API, CSV) uses whole currency units
 * (e.g. 49.99), like Intercom; the admin JSON API uses cents.
 */

export type Company = typeof schema.companies.$inferSelect;
type Contact = typeof schema.contacts.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type DbLike = typeof db | Tx;

const CO = schema.companies;
const CC = schema.companyContacts;

/** Largest spend an integer cents column holds (≈ 21 million a month). */
export const MAX_SPEND = 21_000_000;
export const toCents = (v: number | null | undefined) => (v === null || v === undefined ? (v as null | undefined) : Math.round(Math.min(Math.max(v, 0), MAX_SPEND) * 100));
export const fromCents = (v: number | null | undefined) => (v === null || v === undefined ? null : v / 100);

/** Merge custom attributes; a null value removes the key. */
export function mergeAttributes(base: Record<string, unknown>, patch: Record<string, unknown> | undefined) {
  if (!patch) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

/* ───────────── API shapes ───────────── */

export const companyJSON = (co: Company, extra: { user_count?: number } = {}) => ({
  object: "company" as const,
  id: co.id,
  external_id: co.externalId,
  name: co.name,
  website: co.website,
  plan: co.plan,
  monthly_spend: fromCents(co.monthlySpend),
  size: co.size,
  custom_attributes: co.customAttributes,
  ...(extra.user_count !== undefined ? { user_count: extra.user_count } : {}),
  remote_created_at: co.remoteCreatedAt,
  last_seen_at: co.lastSeenAt,
  created_at: co.createdAt,
  updated_at: co.updatedAt,
});

const companyRefJSON = (co: Company, primary: boolean) => ({
  object: "company" as const,
  id: co.id,
  external_id: co.externalId,
  name: co.name,
  plan: co.plan,
  monthly_spend: fromCents(co.monthlySpend),
  primary,
});

export type ContactCompany = { company: Company; isPrimary: boolean };

/** Companies per contact, primary first, then by name. */
export async function companiesForContacts(contactIds: string[], dbx: DbLike = db) {
  const map = new Map<string, ContactCompany[]>();
  const ids = [...new Set(contactIds)];
  if (!ids.length) return map;
  const rows = await dbx
    .select({ contactId: CC.contactId, isPrimary: CC.isPrimary, company: CO })
    .from(CC)
    .innerJoin(CO, eq(CO.id, CC.companyId))
    .where(inArray(CC.contactId, ids))
    .orderBy(desc(CC.isPrimary), asc(CO.name));
  for (const r of rows) {
    const list = map.get(r.contactId) ?? [];
    list.push({ company: r.company, isPrimary: r.isPrimary });
    map.set(r.contactId, list);
  }
  return map;
}

/** contactJSON plus `company` (the primary one) and `companies`, for the REST API. */
export async function contactsWithCompaniesJSON(rows: Contact[]) {
  const map = await companiesForContacts(rows.map((r) => r.id));
  return rows.map((c) => {
    const list = map.get(c.id) ?? [];
    const primary = list.find((l) => l.isPrimary) ?? list[0];
    return {
      ...contactJSON(c),
      company: primary ? companyRefJSON(primary.company, primary.isPrimary) : null,
      companies: list.map((l) => companyRefJSON(l.company, l.isPrimary)),
    };
  });
}

export async function contactWithCompaniesJSON(c: Contact) {
  return (await contactsWithCompaniesJSON([c]))[0];
}

/* ───────────── Webhook events ───────────── */

export function emitCompany(type: "company.created" | "company.updated", companyId: string) {
  emitEvent(type, async () => {
    const co = await db.query.companies.findFirst({ where: eq(CO.id, companyId) });
    if (!co) return null;
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(CC).where(eq(CC.companyId, co.id));
    return { company: companyJSON(co, { user_count: n }) };
  });
}

/* ───────────── Upsert + links ───────────── */

export type CompanyInput = {
  externalId?: string | null;
  name?: string | null;
  website?: string | null;
  plan?: string | null;
  /** Cents. */
  monthlySpend?: number | null;
  size?: number | null;
  /** Merged into the existing attributes; null removes a key. */
  customAttributes?: Record<string, unknown>;
  remoteCreatedAt?: Date | null;
  lastSeenAt?: Date | null;
};

const FIELDS = ["name", "website", "plan", "monthlySpend", "size"] as const;

/**
 * Find the company by external id (or, without one, by exact name among companies
 * that have no external id) and apply the input; create it when missing.
 * A company found by name adopts the external id. Emits company.created/updated
 * unless `emit: false` (imports stay silent, as they do for contacts).
 */
export async function upsertCompany(input: CompanyInput, opts: { dbx?: DbLike; emit?: boolean } = {}): Promise<{ company: Company; outcome: "created" | "updated" | "unchanged" }> {
  const dbx = opts.dbx ?? db;
  const emit = opts.emit ?? true;
  const externalId = input.externalId?.trim() || null;
  const name = input.name?.trim() || null;
  let existing: Company | undefined;
  if (externalId) [existing] = await dbx.select().from(CO).where(eq(CO.externalId, externalId)).limit(1);
  if (!existing && name)
    [existing] = await dbx
      .select()
      .from(CO)
      .where(and(sql`lower(${CO.name}) = lower(${name})`, isNull(CO.externalId)))
      .orderBy(asc(CO.createdAt))
      .limit(1);

  if (!existing) {
    if (!name && !externalId) throw new Error("A company needs an id or a name");
    const [company] = await dbx
      .insert(CO)
      .values({
        externalId,
        name: name ?? externalId!,
        website: input.website ?? null,
        plan: input.plan ?? null,
        monthlySpend: input.monthlySpend ?? null,
        size: input.size ?? null,
        customAttributes: mergeAttributes({}, input.customAttributes),
        remoteCreatedAt: input.remoteCreatedAt ?? null,
        lastSeenAt: input.lastSeenAt ?? null,
      })
      .returning();
    if (emit) emitCompany("company.created", company.id);
    return { company, outcome: "created" };
  }

  const patch: Partial<Company> = {};
  if (externalId && !existing.externalId) patch.externalId = externalId;
  for (const f of FIELDS) {
    const v = f === "name" ? name : input[f];
    if (v !== undefined && !(f === "name" && v === null) && v !== existing[f]) (patch as Record<string, unknown>)[f] = v;
  }
  if (input.remoteCreatedAt !== undefined && input.remoteCreatedAt?.getTime() !== existing.remoteCreatedAt?.getTime()) patch.remoteCreatedAt = input.remoteCreatedAt;
  if (input.customAttributes && Object.keys(input.customAttributes).length) {
    const merged = mergeAttributes(existing.customAttributes, input.customAttributes);
    if (JSON.stringify(merged) !== JSON.stringify(existing.customAttributes)) patch.customAttributes = merged;
  }
  const changed = Object.keys(patch).length > 0;
  if (input.lastSeenAt) patch.lastSeenAt = input.lastSeenAt;
  if (!Object.keys(patch).length) return { company: existing, outcome: "unchanged" };
  // A last-seen bump alone shouldn't move updated_at (the API's updated_since filter).
  const [company] = await dbx
    .update(CO)
    .set(changed ? patch : { ...patch, updatedAt: existing.updatedAt })
    .where(eq(CO.id, existing.id))
    .returning();
  if (changed && emit) emitCompany("company.updated", company.id);
  return { company, outcome: changed ? "updated" : "unchanged" };
}

/**
 * Add a contact to a company. `primary: true` makes it the contact's primary
 * company; a contact's first company becomes primary automatically.
 */
export async function linkContact(companyId: string, contactId: string, opts: { primary?: boolean; dbx?: DbLike } = {}) {
  const dbx = opts.dbx ?? db;
  const [current] = await dbx.select().from(CC).where(and(eq(CC.contactId, contactId), eq(CC.isPrimary, true))).limit(1);
  const primary = opts.primary ?? !current;
  if (primary && current && current.companyId !== companyId) await dbx.update(CC).set({ isPrimary: false }).where(and(eq(CC.contactId, contactId), ne(CC.companyId, companyId)));
  const insert = dbx.insert(CC).values({ companyId, contactId, isPrimary: primary || current?.companyId === companyId });
  if (opts.primary === undefined) await insert.onConflictDoNothing();
  else await insert.onConflictDoUpdate({ target: [CC.companyId, CC.contactId], set: { isPrimary: opts.primary } });
}

/** Remove a contact from a company; if it was their primary company, the oldest remaining link takes over. */
export async function unlinkContact(companyId: string, contactId: string, dbx: DbLike = db) {
  const [removed] = await dbx.delete(CC).where(and(eq(CC.companyId, companyId), eq(CC.contactId, contactId))).returning();
  if (!removed) return false;
  if (removed.isPrimary) {
    const [next] = await dbx.select().from(CC).where(eq(CC.contactId, contactId)).orderBy(asc(CC.createdAt)).limit(1);
    if (next) await dbx.update(CC).set({ isPrimary: true }).where(and(eq(CC.companyId, next.companyId), eq(CC.contactId, contactId)));
  }
  return true;
}

/* ───────────── Messenger identify ───────────── */

const idValue = z
  .union([z.string().trim().max(200), z.number()])
  .nullish()
  .transform((v) => (v === null || v === undefined || v === "" ? null : String(v)));
const KNOWN = new Set(["id", "company_id", "name", "website", "plan", "monthly_spend", "size", "created_at", "remote_created_at", "custom_attributes"]);

const widgetCompany = z
  .object({
    id: idValue,
    company_id: idValue,
    name: z.string().trim().max(200).nullish(),
    website: z.string().trim().max(500).nullish(),
    /** A plan name; Intercom-style `{ name }` objects are accepted too. */
    plan: z.union([z.string().trim().max(200), z.number(), z.object({ name: z.string().trim().max(200) }).loose()]).nullish(),
    monthly_spend: z.union([z.number(), z.string().regex(/^\s*\d+(\.\d+)?\s*$/)]).nullish(),
    size: z.union([z.number(), z.string().regex(/^\s*\d+\s*$/)]).nullish(),
    created_at: z.union([z.number(), z.string().max(40)]).nullish(),
    remote_created_at: z.union([z.number(), z.string().max(40)]).nullish(),
    custom_attributes: z.record(z.string(), z.unknown()).nullish(),
  })
  .catchall(z.unknown());

/** Unix seconds, milliseconds or an ISO string → Date (or undefined when unreadable). */
export function parseWhen(v: number | string | null | undefined): Date | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  const n = typeof v === "number" ? v : /^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN;
  const d = Number.isFinite(n) ? new Date(n < 1e11 ? n * 1000 : n) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? undefined : d;
}

const primitive = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);

/** One company object from the messenger (or the REST API's nested form) → CompanyInput; null when unusable. */
export function parseCompanyPayload(raw: unknown): CompanyInput | null {
  const r = widgetCompany.safeParse(raw);
  if (!r.success) return null;
  const c = r.data;
  const externalId = c.id ?? c.company_id;
  if (!externalId && !c.name) return null;
  const custom: Record<string, unknown> = {};
  for (const [k, v] of Object.entries({ ...(c.custom_attributes ?? {}) })) if (primitive(v)) custom[k.slice(0, 100)] = typeof v === "string" ? v.slice(0, 1000) : v;
  for (const [k, v] of Object.entries(c)) {
    if (KNOWN.has(k) || !primitive(v)) continue;
    custom[k.slice(0, 100)] = typeof v === "string" ? v.slice(0, 1000) : v;
  }
  const keys = Object.keys(custom).slice(0, 50);
  const plan = c.plan === null || c.plan === undefined ? c.plan : typeof c.plan === "object" ? c.plan.name : String(c.plan);
  const size = c.size === null || c.size === undefined ? c.size : Math.min(Number(c.size), 2_000_000_000);
  return {
    externalId,
    name: c.name ?? null,
    ...(c.website !== undefined ? { website: c.website || null } : {}),
    ...(plan !== undefined ? { plan: plan || null } : {}),
    ...(c.monthly_spend !== undefined ? { monthlySpend: c.monthly_spend === null ? null : toCents(Number(c.monthly_spend)) } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(parseWhen(c.remote_created_at ?? c.created_at) ? { remoteCreatedAt: parseWhen(c.remote_created_at ?? c.created_at) } : {}),
    customAttributes: Object.fromEntries(keys.map((k) => [k, custom[k]])),
  };
}

/**
 * Messenger identify: upsert `company` and every entry of `companies`, link the
 * contact to each, and make `company` (or the first of `companies`) primary.
 * Only call this for identified, verified users. Bad entries are ignored so a
 * malformed company never stops the messenger from booting.
 */
export async function syncIdentifiedCompanies(contactId: string, company: unknown, companies: unknown) {
  const list = [company, ...(Array.isArray(companies) ? companies.slice(0, 10) : [])].map(parseCompanyPayload).filter((c): c is CompanyInput => Boolean(c));
  const now = new Date();
  const seen = new Set<string>();
  for (const [i, input] of list.entries()) {
    try {
      const { company: co } = await upsertCompany({ ...input, lastSeenAt: now });
      if (seen.has(co.id)) continue;
      seen.add(co.id);
      await linkContact(co.id, contactId, i === 0 ? { primary: true } : {});
    } catch (err) {
      // e.g. two boots racing to create the same external id; the next boot fixes it.
      console.error("messenger company sync failed", err);
    }
  }
}

/* ───────────── Feedback revenue ───────────── */

/** Distinct companies whose people voted on the post. */
const voterCompanies = (postId: AnyColumn | SQL | string) =>
  sql`(select distinct cc.company_id from ${schema.postVotes} v join ${CC} cc on cc.contact_id = v.contact_id where v.post_id = ${postId})`;

/** Total monthly spend (cents) of the companies that voted on the post, as a SQL expression. */
export const postSpendSql = (postId: AnyColumn | SQL) =>
  sql<number>`(select coalesce(sum(co.monthly_spend), 0)::float8 from ${CO} co where co.id in ${voterCompanies(postId)})`;

/** Company count and total monthly spend (cents) of voters' companies, per post. */
export async function revenueForPosts(postIds: string[]) {
  const map = new Map<string, { companyCount: number; monthlySpend: number }>();
  if (!postIds.length) return map;
  const rows = await db.execute<{ post_id: string; n: number; spend: number }>(sql`
    select x.post_id, count(*)::int as n, coalesce(sum(co.monthly_spend), 0)::float8 as spend
    from (select distinct v.post_id, cc.company_id from ${schema.postVotes} v join ${CC} cc on cc.contact_id = v.contact_id
          where v.post_id in ${postIds}) x
    join ${CO} co on co.id = x.company_id
    group by x.post_id`);
  for (const r of rows) map.set(r.post_id, { companyCount: Number(r.n), monthlySpend: Number(r.spend) });
  return map;
}

/** The companies behind a post's votes, biggest spend first, with how many of their people voted. */
export async function postCompanies(postId: string, limit = 50) {
  const rows = await db.execute<{ id: string; name: string; plan: string | null; monthly_spend: number | null; voters: number }>(sql`
    select co.id, co.name, co.plan, co.monthly_spend, count(distinct v.contact_id)::int as voters
    from ${schema.postVotes} v join ${CC} cc on cc.contact_id = v.contact_id join ${CO} co on co.id = cc.company_id
    where v.post_id = ${postId}
    group by co.id
    order by co.monthly_spend desc nulls last, voters desc, co.name
    limit ${limit}`);
  return rows.map((r) => ({ id: r.id, name: r.name, plan: r.plan, monthlySpend: r.monthly_spend, voters: Number(r.voters) }));
}
