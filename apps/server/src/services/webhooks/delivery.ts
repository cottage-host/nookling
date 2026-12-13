import { createHmac, randomBytes } from "node:crypto";
import { and, eq, gt, inArray, lt, lte, ne, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { config } from "../../config.js";
import { queueEmail } from "../email.js";
import { emitEntryPublished, newEventId, setDeliveryKick } from "./events.js";

/**
 * Webhook delivery: POST the event JSON, sign it, retry with backoff.
 *  - headers: Nookling-Event, Nookling-Delivery, Nookling-Signature (t=<unix>,v1=<hex>)
 *  - signature = HMAC-SHA256(secret, "<t>.<raw body>")
 *  - 10 s timeout; any 2xx is success
 *  - up to 8 attempts over ~24 h, then the delivery is marked failed
 *  - 50 failed attempts in a row switch the endpoint off and email the admins
 */

type Endpoint = typeof schema.webhookEndpoints.$inferSelect;
type Delivery = typeof schema.webhookDeliveries.$inferSelect;

export const MAX_ATTEMPTS = 8;
/** Wait after attempt n fails (n = 1…7): 1m, 5m, 30m, 2h, 5h, 8h, 8h ≈ 23.6 h in total. */
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000, 5 * 3600_000, 8 * 3600_000, 8 * 3600_000];
export const DISABLE_AFTER_FAILURES = 50;
const TIMEOUT_MS = 10_000;
/** A claimed delivery that never finished (crash) is retried after this lease. */
const LEASE_MS = 60_000;

export const newWebhookSecret = () => `whsec_${randomBytes(24).toString("base64url")}`;

export function signatureHeader(secret: string, body: string, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

async function attempt(d: Delivery, endpoint: Endpoint) {
  const body = JSON.stringify(d.payload);
  const started = Date.now();
  let statusCode: number | null = null;
  let responseBody: string | null = null;
  let error: string | null = null;
  try {
    const res = await fetch(endpoint.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Nookling-Webhooks/1.0",
        "Nookling-Event": d.event,
        "Nookling-Delivery": d.id,
        "Nookling-Signature": signatureHeader(endpoint.secret, body),
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    statusCode = res.status;
    responseBody = (await res.text().catch(() => "")).slice(0, 2048);
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    error = e.name === "TimeoutError" ? `Timed out after ${TIMEOUT_MS / 1000}s` : (e.cause?.code ?? e.cause?.message ?? e.message ?? "Request failed");
  }
  const ok = statusCode !== null && statusCode >= 200 && statusCode < 300;
  if (!ok && !error) error = `HTTP ${statusCode}`;
  const attempts = d.attempts + 1;
  const giveUp = !ok && attempts >= MAX_ATTEMPTS;
  await db
    .update(schema.webhookDeliveries)
    .set({
      status: ok ? "succeeded" : giveUp ? "failed" : "pending",
      statusCode,
      responseBody,
      error: ok ? null : error,
      attempts,
      lastAttemptAt: new Date(),
      durationMs: Date.now() - started,
      nextAttemptAt: ok || giveUp ? null : new Date(Date.now() + BACKOFF_MS[attempts - 1]!),
    })
    .where(eq(schema.webhookDeliveries.id, d.id));

  if (ok) {
    if (endpoint.consecutiveFailures) await db.update(schema.webhookEndpoints).set({ consecutiveFailures: 0 }).where(eq(schema.webhookEndpoints.id, endpoint.id));
    return;
  }
  const [ep] = await db
    .update(schema.webhookEndpoints)
    .set({ consecutiveFailures: sql`${schema.webhookEndpoints.consecutiveFailures} + 1` })
    .where(eq(schema.webhookEndpoints.id, endpoint.id))
    .returning();
  if (ep && ep.active && ep.consecutiveFailures >= DISABLE_AFTER_FAILURES) await disableEndpoint(ep, error ?? "Repeated failures");
}

async function disableEndpoint(ep: Endpoint, lastError: string) {
  const reason = `Disabled after ${ep.consecutiveFailures} failed deliveries in a row (last error: ${lastError}).`;
  const [row] = await db
    .update(schema.webhookEndpoints)
    .set({ active: false, disabledAt: new Date(), disabledReason: reason })
    .where(and(eq(schema.webhookEndpoints.id, ep.id), eq(schema.webhookEndpoints.active, true)))
    .returning();
  if (!row) return;
  // Waiting retries won't be sent to a disabled endpoint.
  await db
    .update(schema.webhookDeliveries)
    .set({ status: "failed", nextAttemptAt: null, error: "Endpoint disabled" })
    .where(and(eq(schema.webhookDeliveries.endpointId, ep.id), eq(schema.webhookDeliveries.status, "pending")));
  const admins = await db.select({ email: schema.users.email }).from(schema.users).where(ne(schema.users.role, "agent"));
  const link = `${config.appUrl}/admin/settings/developers`;
  for (const a of admins) {
    await queueEmail({
      to: a.email,
      subject: "A webhook endpoint was disabled",
      markdown: `Nookling stopped sending events to **${ep.url}** because the last ${ep.consecutiveFailures} deliveries failed.\n\nLast error: ${lastError}\n\nFix the endpoint, then switch it back on in [Settings → API & webhooks](${link}). Failed deliveries can be resent from the delivery log.`,
    }).catch((e) => console.error("webhook disable email", e));
  }
}

let running = false;
let again = false;

/** Send every due delivery. Safe to call often: runs one pass at a time. */
export async function processDueDeliveries() {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      // Claim a batch by pushing its next attempt out by the lease, so a crash mid-send retries later.
      const claimed = await db
        .update(schema.webhookDeliveries)
        .set({ nextAttemptAt: new Date(Date.now() + LEASE_MS) })
        .where(
          inArray(
            schema.webhookDeliveries.id,
            db
              .select({ id: schema.webhookDeliveries.id })
              .from(schema.webhookDeliveries)
              .where(and(eq(schema.webhookDeliveries.status, "pending"), lte(schema.webhookDeliveries.nextAttemptAt, new Date())))
              .orderBy(schema.webhookDeliveries.nextAttemptAt)
              .limit(25),
          ),
        )
        .returning();
      if (!claimed.length) break;
      const endpoints = await db
        .select()
        .from(schema.webhookEndpoints)
        .where(inArray(schema.webhookEndpoints.id, [...new Set(claimed.map((d) => d.endpointId))]));
      const byId = new Map(endpoints.map((e) => [e.id, e]));
      await Promise.all(
        claimed.map(async (d) => {
          const ep = byId.get(d.endpointId);
          if (!ep || !ep.active) {
            await db.update(schema.webhookDeliveries).set({ status: "failed", nextAttemptAt: null, error: "Endpoint disabled" }).where(eq(schema.webhookDeliveries.id, d.id));
            return;
          }
          await attempt(d, ep).catch((err) => console.error("webhook attempt failed", err));
        }),
      );
      if (claimed.length === 25) again = true;
    } while (again);
  } finally {
    running = false;
  }
}

const kick = () => void processDueDeliveries().catch((e) => console.error("webhooks", e));

/** Send one event to one endpoint now, regardless of its subscriptions (Send test event). */
export async function sendTestEvent(endpoint: Endpoint) {
  const eventId = newEventId();
  const payload = {
    id: eventId,
    type: "webhook.test",
    created_at: new Date().toISOString(),
    data: { message: "This is a test event from Nookling.", endpoint: { id: endpoint.id, url: endpoint.url } },
  };
  const [d] = await db.insert(schema.webhookDeliveries).values({ endpointId: endpoint.id, eventId, event: "webhook.test", payload, nextAttemptAt: null }).returning();
  await attempt(d!, endpoint);
  return (await db.query.webhookDeliveries.findFirst({ where: eq(schema.webhookDeliveries.id, d!.id) }))!;
}

/** Resend a delivery's payload as a new delivery (same event id), sent right away. */
export async function resendDelivery(d: Delivery, endpoint: Endpoint) {
  const [copy] = await db
    .insert(schema.webhookDeliveries)
    .values({ endpointId: d.endpointId, eventId: d.eventId, event: d.event, payload: d.payload, nextAttemptAt: null })
    .returning();
  await attempt(copy!, endpoint);
  return (await db.query.webhookDeliveries.findFirst({ where: eq(schema.webhookDeliveries.id, copy!.id) }))!;
}

let started = false;
export function startWebhookWorker() {
  if (started) return;
  started = true;
  setDeliveryKick(kick);
  setInterval(kick, 5_000).unref();
  setTimeout(kick, 2_000).unref();
  setInterval(() => void scheduledEntriesWentLive().catch((e) => console.error("webhooks changelog", e)), 30_000).unref();
}

let lastLiveCheck = new Date();
/** Scheduled changelog entries go live without a request: emit `changelog.entry_published` when their time passes. */
async function scheduledEntriesWentLive() {
  const now = new Date();
  const e = schema.changelogEntries;
  const rows = await db
    .select({ id: e.id })
    .from(e)
    .where(and(eq(e.status, "published"), gt(e.publishedAt, lastLiveCheck), lte(e.publishedAt, now), lt(e.updatedAt, e.publishedAt)));
  lastLiveCheck = now;
  for (const r of rows) emitEntryPublished(r.id);
}
