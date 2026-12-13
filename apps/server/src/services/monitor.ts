import { and, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { featureOn, getSetting } from "../lib/settings.js";
import {
  OPEN_STATUSES,
  deriveMonitorStatus,
  lastCheck,
  recomputeComponent,
  statusChanged,
  utcDay,
  worstStatusMerge,
  type Component,
} from "./status/core.js";
import { advanceMaintenance, createIncident, postIncidentUpdate } from "./status/incidents.js";

const TICK_MS = 5_000;
const CONCURRENCY = 10;
const RETENTION_DAYS = 90;
const MAX_BODY_BYTES = 2_000_000;

export type CheckResult = { ok: boolean; latencyMs: number | null; statusCode: number | null; error: string | null };

/** Only plain http(s) URLs are allowed as monitor targets. */
export function validMonitorUrl(raw: string) {
  try {
    const u = new URL(raw);
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password;
  } catch {
    return false;
  }
}

async function readLimited(res: Response) {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_BODY_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  void reader.cancel().catch(() => {});
  return Buffer.concat(chunks).toString("utf8");
}

/** Perform one HTTP check (no DB writes). */
export async function probe(c: Pick<Component, "monitorUrl" | "monitorMethod" | "monitorExpectedStatus" | "monitorTimeoutMs" | "monitorKeyword">): Promise<CheckResult> {
  if (!c.monitorUrl || !validMonitorUrl(c.monitorUrl)) return { ok: false, latencyMs: null, statusCode: null, error: "Only http and https URLs can be monitored" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), c.monitorTimeoutMs);
  const started = performance.now();
  try {
    const method = c.monitorMethod === "HEAD" ? "HEAD" : "GET";
    const res = await fetch(c.monitorUrl, {
      method,
      redirect: "follow",
      signal: ctrl.signal,
      headers: { "User-Agent": "Nookling-Monitor/1.0", Accept: "*/*" },
    });
    let error: string | null = null;
    let ok = res.status === c.monitorExpectedStatus;
    if (!ok) error = `Expected HTTP ${c.monitorExpectedStatus}, got ${res.status}`;
    if (ok && c.monitorKeyword && method === "GET") {
      const body = await readLimited(res);
      if (!body.includes(c.monitorKeyword)) {
        ok = false;
        error = `Keyword "${c.monitorKeyword}" not found in response`;
      }
    } else {
      void res.body?.cancel().catch(() => {});
    }
    return { ok, latencyMs: Math.round(performance.now() - started), statusCode: res.status, error };
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    const msg = ctrl.signal.aborted
      ? `Timed out after ${c.monitorTimeoutMs} ms`
      : e.cause?.code
        ? `${e.cause.code}${e.cause.message ? `: ${e.cause.message}` : ""}`
        : e.cause?.message || e.message || "Request failed";
    return { ok: false, latencyMs: null, statusCode: null, error: msg.slice(0, 300) };
  } finally {
    clearTimeout(timer);
  }
}

const running = new Set<string>();
/** Ids handed to the pool but not finished yet, so the next tick doesn't queue them twice. */
const pending = new Set<string>();

/** Run a check for one component and apply all side effects (rollup, status, auto incidents). */
export async function runCheck(componentId: string) {
  if (running.has(componentId)) return null;
  running.add(componentId);
  try {
    const c = await db.query.statusComponents.findFirst({ where: eq(schema.statusComponents.id, componentId) });
    if (!c?.monitorUrl) return null;
    const prevLast = await lastCheck(c.id);
    const before = deriveMonitorStatus(c, prevLast);

    const r = await probe(c);
    const now = new Date();
    const [check] = await db
      .insert(schema.statusChecks)
      .values({ componentId: c.id, ok: r.ok, latencyMs: r.latencyMs, statusCode: r.statusCode, error: r.error, checkedAt: now })
      .returning();
    const failures = r.ok ? 0 : c.consecutiveFailures + 1;
    await db.update(schema.statusComponents).set({ consecutiveFailures: failures, lastCheckedAt: now }).where(eq(schema.statusComponents.id, c.id));

    const after = deriveMonitorStatus({ ...c, consecutiveFailures: failures }, r);
    let status = c.status;
    // Only act on transitions, so a manual override on a monitored component sticks until the monitor changes its mind.
    if (after && after !== before) status = (await recomputeComponent(c.id)) ?? status;

    // Daily rollup: counts, running-mean latency and the worst status seen today.
    const lat = r.latencyMs;
    const d = schema.statusDaily;
    await db
      .insert(d)
      .values({ componentId: c.id, day: utcDay(now), totalChecks: 1, failedChecks: r.ok ? 0 : 1, avgLatencyMs: lat, worstStatus: status })
      .onConflictDoUpdate({
        target: [d.componentId, d.day],
        set: {
          totalChecks: sql`${d.totalChecks} + 1`,
          failedChecks: sql`${d.failedChecks} + ${r.ok ? 0 : 1}`,
          avgLatencyMs:
            lat == null
              ? sql`${d.avgLatencyMs}`
              : sql`CASE WHEN ${d.avgLatencyMs} IS NULL THEN ${lat}::real ELSE ${d.avgLatencyMs} + (${lat}::real - ${d.avgLatencyMs}) / (${d.totalChecks} + 1) END`,
          worstStatus: worstStatusMerge(),
        },
      });

    // Automated incidents.
    const wentDown = after === "major_outage" && before !== "major_outage";
    const recovered = r.ok && (c.consecutiveFailures >= 2 || (after !== before && after !== null));
    if (wentDown || recovered) await autoIncident(c, wentDown ? "down" : "up", r);
    statusChanged({ componentId: c.id, check: true });
    return check!;
  } finally {
    running.delete(componentId);
  }
}

async function openAutomatedIncidents(componentId: string) {
  return db
    .select({ id: schema.incidents.id })
    .from(schema.incidents)
    .innerJoin(schema.incidentComponents, eq(schema.incidentComponents.incidentId, schema.incidents.id))
    .where(
      and(
        eq(schema.incidentComponents.componentId, componentId),
        eq(schema.incidents.automated, true),
        inArray(schema.incidents.status, OPEN_STATUSES),
      ),
    );
}

async function autoIncident(c: Component, dir: "down" | "up", r: CheckResult) {
  const open = await openAutomatedIncidents(c.id);
  if (dir === "up") {
    for (const i of open) {
      await postIncidentUpdate(i.id, {
        status: "resolved",
        body: `${c.name} has recovered and is responding normally${r.latencyMs != null ? ` (${r.latencyMs} ms)` : ""}.`,
      });
    }
    return;
  }
  const { autoIncidents } = await getSetting("status");
  if (!autoIncidents || open.length) return;
  await createIncident({
    title: `${c.name} is down`,
    impact: "major",
    status: "investigating",
    body: `Our automated monitoring detected that ${c.name} is not responding as expected${r.error ? ` (${r.error})` : ""}. We're investigating.`,
    components: [{ id: c.id, status: "major_outage" }],
    automated: true,
  });
}

/* ───────────── Scheduler ───────────── */

async function dueComponentIds() {
  const rows = await db
    .select({ id: schema.statusComponents.id, interval: schema.statusComponents.monitorIntervalSeconds, last: schema.statusComponents.lastCheckedAt })
    .from(schema.statusComponents)
    .where(isNotNull(schema.statusComponents.monitorUrl));
  const now = Date.now();
  return rows.filter((r) => !running.has(r.id) && !pending.has(r.id) && (!r.last || r.last.getTime() + r.interval * 1000 <= now + 500)).map((r) => r.id);
}

async function runPool(ids: string[]) {
  for (const id of ids) pending.add(id);
  let i = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, ids.length) }, async () => {
    while (i < ids.length) {
      const id = ids[i++]!;
      try {
        await runCheck(id);
      } catch (e) {
        console.error("monitor check failed", id, e);
      } finally {
        pending.delete(id);
      }
    }
  });
  await Promise.all(workers);
}

export async function pruneChecks() {
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 86_400_000);
  await db.delete(schema.statusChecks).where(lt(schema.statusChecks.checkedAt, cutoff));
}

let started = false;
let ticking = false;
let lastPrune = 0;

async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    // Status module turned off: no checks and no automatic incidents.
    if (!(await featureOn("status"))) return;
    await advanceMaintenance();
    // Checks run in the background so a slow target never blocks the scheduler.
    const ids = await dueComponentIds();
    if (ids.length) void runPool(ids);
    if (Date.now() - lastPrune > 86_400_000) {
      lastPrune = Date.now();
      await pruneChecks();
    }
  } catch (e) {
    console.error("monitor tick", e);
  } finally {
    ticking = false;
  }
}

export function startMonitorWorker() {
  if (started) return;
  started = true;
  setTimeout(() => void tick(), 2_000);
  setInterval(() => void tick(), TICK_MS);
}
