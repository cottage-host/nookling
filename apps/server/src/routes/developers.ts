import { Hono } from "hono";
import { z } from "zod";
import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, requireAdmin } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { ALL_EVENTS, EVENT_TYPES } from "../services/webhooks/events.js";
import { DISABLE_AFTER_FAILURES, MAX_ATTEMPTS, newWebhookSecret, resendDelivery, sendTestEvent } from "../services/webhooks/delivery.js";

/** Settings → API & webhooks (admins only): API keys, webhook endpoints, delivery log. */
export const developers = new Hono<AppEnv>();
developers.use("*", requireAdmin);

const K = schema.apiKeys;
const W = schema.webhookEndpoints;
const D = schema.webhookDeliveries;

/* ───────────── API keys ───────────── */

const keyDTO = (k: typeof K.$inferSelect, creator?: { id: string; name: string } | null) => ({
  id: k.id,
  name: k.name,
  prefix: k.prefix,
  scope: k.scope,
  createdBy: creator ?? null,
  lastUsedAt: k.lastUsedAt,
  revokedAt: k.revokedAt,
  createdAt: k.createdAt,
});

developers.get("/api-keys", async (c) => {
  const rows = await db
    .select({ key: K, creatorId: schema.users.id, creatorName: schema.users.name })
    .from(K)
    .leftJoin(schema.users, eq(schema.users.id, K.createdById))
    .orderBy(sql`${K.revokedAt} is not null`, desc(K.createdAt));
  return c.json({ keys: rows.map((r) => keyDTO(r.key, r.creatorId ? { id: r.creatorId, name: r.creatorName! } : null)) });
});

/** The full key is returned once, here; only its hash is stored. */
developers.post("/api-keys", async (c) => {
  const user = c.get("user")!;
  const body = z
    .object({ name: z.string().trim().min(1, "Give the key a name").max(80), scope: z.enum(["read", "read_write"]).default("read") })
    .parse(await c.req.json());
  const key = `nk_live_${randomToken(24)}`;
  const [row] = await db
    .insert(K)
    .values({ name: body.name, scope: body.scope, prefix: key.slice(0, 12), keyHash: sha256(key), createdById: user.id })
    .returning();
  return c.json({ key: keyDTO(row!, { id: user.id, name: user.name }), secret: key }, 201);
});

developers.delete("/api-keys/:id", async (c) => {
  const [row] = await db.update(K).set({ revokedAt: new Date() }).where(and(eq(K.id, c.req.param("id")), isNull(K.revokedAt))).returning();
  if (!row) throw notFound("API key not found or already revoked");
  return c.json({ ok: true });
});

/* ───────────── Webhook endpoints ───────────── */

developers.get("/webhooks/events", (c) =>
  c.json({ events: Object.entries(EVENT_TYPES).map(([type, description]) => ({ type, description })), maxAttempts: MAX_ATTEMPTS, disableAfter: DISABLE_AFTER_FAILURES }),
);

const endpointDTO = (e: typeof W.$inferSelect, stats?: { failed: number; succeeded: number; pending: number }) => ({
  id: e.id,
  url: e.url,
  description: e.description,
  events: e.events,
  active: e.active,
  consecutiveFailures: e.consecutiveFailures,
  disabledAt: e.disabledAt,
  disabledReason: e.disabledReason,
  insecure: e.url.startsWith("http://"),
  stats: stats ?? null,
  createdAt: e.createdAt,
  updatedAt: e.updatedAt,
});

const endpointInput = z.object({
  url: z
    .string()
    .trim()
    .max(2000)
    .refine((u) => {
      try {
        const p = new URL(u);
        return p.protocol === "https:" || p.protocol === "http:";
      } catch {
        return false;
      }
    }, "Enter a full URL starting with https://"),
  description: z.string().trim().max(300).nullish(),
  events: z
    .array(z.string())
    .min(1, "Choose at least one event")
    .refine((list) => list.every((e) => e === "*" || (ALL_EVENTS as string[]).includes(e)), "Unknown event type"),
  active: z.boolean().optional(),
});

const normalizeEvents = (events: string[]) => (events.includes("*") ? ["*"] : [...new Set(events)]);

developers.get("/webhooks", async (c) => {
  const rows = await db.select().from(W).orderBy(desc(W.createdAt));
  const since = new Date(Date.now() - 7 * 86400_000);
  const stats = rows.length
    ? await db
        .select({ id: D.endpointId, status: D.status, n: sql<number>`count(*)::int` })
        .from(D)
        .where(and(inArray(D.endpointId, rows.map((r) => r.id)), sql`${D.createdAt} > ${since.toISOString()}::timestamptz`))
        .groupBy(D.endpointId, D.status)
    : [];
  const statFor = (id: string) => {
    const s = { failed: 0, succeeded: 0, pending: 0 };
    for (const r of stats) if (r.id === id) s[r.status] = r.n;
    return s;
  };
  return c.json({ endpoints: rows.map((r) => endpointDTO(r, statFor(r.id))) });
});

async function getEndpoint(id: string) {
  const e = await db.query.webhookEndpoints.findFirst({ where: eq(W.id, id) });
  if (!e) throw notFound("Webhook endpoint not found");
  return e;
}

developers.get("/webhooks/:id", async (c) => c.json({ endpoint: endpointDTO(await getEndpoint(c.req.param("id"))) }));

developers.post("/webhooks", async (c) => {
  const body = endpointInput.parse(await c.req.json());
  const [row] = await db
    .insert(W)
    .values({ url: body.url, description: body.description || null, events: normalizeEvents(body.events), active: body.active ?? true, secret: newWebhookSecret(), createdById: c.get("user")!.id })
    .returning();
  return c.json({ endpoint: endpointDTO(row!), secret: row!.secret }, 201);
});

developers.patch("/webhooks/:id", async (c) => {
  const current = await getEndpoint(c.req.param("id"));
  const body = endpointInput.partial().parse(await c.req.json());
  const patch: Partial<typeof W.$inferInsert> = {};
  if (body.url !== undefined) patch.url = body.url;
  if (body.description !== undefined) patch.description = body.description || null;
  if (body.events !== undefined) patch.events = normalizeEvents(body.events);
  if (body.active !== undefined) {
    patch.active = body.active;
    // Switching back on clears the automatic-disable state.
    if (body.active && !current.active) Object.assign(patch, { disabledAt: null, disabledReason: null, consecutiveFailures: 0 });
  }
  const [row] = await db.update(W).set(patch).where(eq(W.id, current.id)).returning();
  return c.json({ endpoint: endpointDTO(row!) });
});

developers.delete("/webhooks/:id", async (c) => {
  const [row] = await db.delete(W).where(eq(W.id, c.req.param("id"))).returning();
  if (!row) throw notFound("Webhook endpoint not found");
  return c.json({ ok: true });
});

developers.get("/webhooks/:id/secret", async (c) => c.json({ secret: (await getEndpoint(c.req.param("id"))).secret }));

developers.post("/webhooks/:id/rotate-secret", async (c) => {
  const e = await getEndpoint(c.req.param("id"));
  const [row] = await db.update(W).set({ secret: newWebhookSecret() }).where(eq(W.id, e.id)).returning();
  return c.json({ secret: row!.secret });
});

/* ───────────── Deliveries ───────────── */

const deliveryDTO = (d: typeof D.$inferSelect, full = false) => ({
  id: d.id,
  endpointId: d.endpointId,
  eventId: d.eventId,
  event: d.event,
  status: d.status,
  statusCode: d.statusCode,
  error: d.error,
  attempts: d.attempts,
  nextAttemptAt: d.nextAttemptAt,
  lastAttemptAt: d.lastAttemptAt,
  durationMs: d.durationMs,
  createdAt: d.createdAt,
  ...(full ? { payload: d.payload, responseBody: d.responseBody } : {}),
});

developers.post("/webhooks/:id/test", async (c) => {
  const e = await getEndpoint(c.req.param("id"));
  const d = await sendTestEvent(e);
  return c.json({ delivery: deliveryDTO(d, true) });
});

developers.get("/webhooks/:id/deliveries", async (c) => {
  const e = await getEndpoint(c.req.param("id"));
  const status = c.req.query("status");
  const before = c.req.query("before");
  const conds: (SQL | undefined)[] = [eq(D.endpointId, e.id)];
  if (status === "pending" || status === "succeeded" || status === "failed") conds.push(eq(D.status, status));
  if (before) {
    const [at, id] = before.split("|");
    if (!at || !id) throw badRequest("Invalid cursor");
    conds.push(sql`(date_trunc('milliseconds', ${D.createdAt}), ${D.id}) < (${at}::timestamptz, ${id})`);
  }
  const rows = await db
    .select()
    .from(D)
    .where(and(...conds))
    .orderBy(sql`date_trunc('milliseconds', ${D.createdAt}) desc`, desc(D.id))
    .limit(51);
  const page = rows.slice(0, 50);
  const last = page[page.length - 1];
  return c.json({ deliveries: page.map((d) => deliveryDTO(d)), nextCursor: rows.length > 50 && last ? `${last.createdAt.toISOString()}|${last.id}` : null });
});

async function getDelivery(id: string) {
  const d = await db.query.webhookDeliveries.findFirst({ where: eq(D.id, id) });
  if (!d) throw notFound("Delivery not found");
  return d;
}

developers.get("/deliveries/:id", async (c) => c.json({ delivery: deliveryDTO(await getDelivery(c.req.param("id")), true) }));

developers.post("/deliveries/:id/resend", async (c) => {
  const d = await getDelivery(c.req.param("id"));
  const e = await getEndpoint(d.endpointId);
  const copy = await resendDelivery(d, e);
  return c.json({ delivery: deliveryDTO(copy, true) });
});
