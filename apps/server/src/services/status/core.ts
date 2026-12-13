import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { publish } from "../../lib/realtime.js";
import { emitComponentStatusChanged } from "../webhooks/events.js";

export type Component = typeof schema.statusComponents.$inferSelect;
export type Incident = typeof schema.incidents.$inferSelect;
export type ComponentStatus = (typeof schema.componentStatusEnum.enumValues)[number];
export type IncidentStatus = (typeof schema.incidentStatusEnum.enumValues)[number];
export type IncidentImpact = (typeof schema.incidentImpactEnum.enumValues)[number];

/** Severity order used for "worst of". Maintenance is visible but outranked by any real problem. */
export const SEVERITY: Record<ComponentStatus, number> = {
  operational: 0,
  maintenance: 1,
  degraded: 2,
  partial_outage: 3,
  major_outage: 4,
};
export const worse = (a: ComponentStatus, b: ComponentStatus): ComponentStatus => (SEVERITY[b] > SEVERITY[a] ? b : a);

/** Incident statuses that are "live" and can override component status. */
export const OPEN_STATUSES: IncidentStatus[] = ["investigating", "identified", "monitoring", "in_progress"];
export const CLOSED_STATUSES: IncidentStatus[] = ["resolved", "completed"];

export const componentStatusLabel: Record<ComponentStatus, string> = {
  operational: "Operational",
  degraded: "Degraded performance",
  partial_outage: "Partial outage",
  major_outage: "Major outage",
  maintenance: "Under maintenance",
};
export const incidentStatusLabel: Record<IncidentStatus, string> = {
  investigating: "Investigating",
  identified: "Identified",
  monitoring: "Monitoring",
  resolved: "Resolved",
  scheduled: "Scheduled",
  in_progress: "In progress",
  completed: "Completed",
};

/** YYYY-MM-DD in UTC — the bucket used by status_daily. */
export const utcDay = (d: Date = new Date()) => d.toISOString().slice(0, 10);

/** Tell connected team members that something on the status page changed. */
export function statusChanged(detail: Record<string, unknown> = {}) {
  publish("team", { type: "status.updated", ...detail });
}

const rank = (col: SQL) =>
  sql`(CASE ${col} WHEN 'major_outage' THEN 4 WHEN 'partial_outage' THEN 3 WHEN 'degraded' THEN 2 WHEN 'maintenance' THEN 1 ELSE 0 END)`;

/** SQL fragment for ON CONFLICT: keep the worse of the stored and incoming worst_status. */
export const worstStatusMerge = () =>
  sql`CASE WHEN ${rank(sql.raw("excluded.worst_status"))} > ${rank(sql.raw(`"status_daily"."worst_status"`))} THEN excluded.worst_status ELSE "status_daily"."worst_status" END`;

/** Record a status into today's rollup (keeps the worst seen). */
export async function recordDailyWorst(componentId: string, status: ComponentStatus) {
  if (status === "operational") return;
  await db
    .insert(schema.statusDaily)
    .values({ componentId, day: utcDay(), worstStatus: status })
    .onConflictDoUpdate({
      target: [schema.statusDaily.componentId, schema.statusDaily.day],
      set: { worstStatus: worstStatusMerge() },
    });
}

/** What the monitor alone says. `null` = no opinion (no monitor, no data, or a single unconfirmed failure). */
export function deriveMonitorStatus(
  c: Pick<Component, "monitorUrl" | "consecutiveFailures" | "monitorTimeoutMs">,
  last: { ok: boolean; latencyMs: number | null } | null | undefined,
): ComponentStatus | null {
  if (!c.monitorUrl) return null;
  if (c.consecutiveFailures >= 2) return "major_outage";
  if (c.consecutiveFailures === 1 || !last) return null;
  if (last.ok && last.latencyMs != null && last.latencyMs > 0.8 * c.monitorTimeoutMs) return "degraded";
  return last.ok ? "operational" : null;
}

export async function lastCheck(componentId: string) {
  const [row] = await db
    .select()
    .from(schema.statusChecks)
    .where(eq(schema.statusChecks.componentId, componentId))
    .orderBy(desc(schema.statusChecks.checkedAt))
    .limit(1);
  return row ?? null;
}

/**
 * Recalculate a component's displayed status:
 *  1. open manual incidents / in-progress maintenance win (worst of their component statuses);
 *  2. otherwise the monitor's verdict;
 *  3. otherwise `fallback` (e.g. operational after an incident resolves) or the current value.
 */
export async function recomputeComponent(componentId: string, opts: { fallback?: ComponentStatus } = {}) {
  const c = await db.query.statusComponents.findFirst({ where: eq(schema.statusComponents.id, componentId) });
  if (!c) return null;
  const rows = await db
    .select({ status: schema.incidentComponents.status, incidentStatus: schema.incidents.status })
    .from(schema.incidentComponents)
    .innerJoin(schema.incidents, eq(schema.incidents.id, schema.incidentComponents.incidentId))
    .where(
      and(
        eq(schema.incidentComponents.componentId, componentId),
        inArray(schema.incidents.status, OPEN_STATUSES),
        eq(schema.incidents.automated, false),
      ),
    );
  let next: ComponentStatus;
  if (rows.length) {
    next = rows.reduce<ComponentStatus>(
      (acc, r) => worse(acc, r.incidentStatus === "in_progress" && r.status === "operational" ? "maintenance" : r.status),
      "operational",
    );
  } else {
    const m = deriveMonitorStatus(c, c.monitorUrl ? await lastCheck(c.id) : null);
    next = m ?? opts.fallback ?? c.status;
  }
  if (next !== c.status) {
    await db.update(schema.statusComponents).set({ status: next }).where(eq(schema.statusComponents.id, c.id));
    statusChanged({ componentId: c.id, status: next });
    emitComponentStatusChanged(c.id, c.status);
  }
  await recordDailyWorst(c.id, next);
  return next;
}

/* ───────────── Incident DTOs ───────────── */

export type IncidentDTO = Incident & {
  components: { id: string; name: string; status: ComponentStatus; currentStatus: ComponentStatus }[];
  updates: { id: string; status: IncidentStatus; body: string; createdAt: Date; author: { id: string; name: string } | null }[];
};

/** Attach affected components + updates (newest first) to incidents. */
export async function incidentDTOs(list: Incident[], opts: { withAuthors?: boolean } = {}): Promise<IncidentDTO[]> {
  if (!list.length) return [];
  const ids = list.map((i) => i.id);
  const [comps, updates] = await Promise.all([
    db
      .select({
        incidentId: schema.incidentComponents.incidentId,
        id: schema.statusComponents.id,
        name: schema.statusComponents.name,
        status: schema.incidentComponents.status,
        currentStatus: schema.statusComponents.status,
        position: schema.statusComponents.position,
      })
      .from(schema.incidentComponents)
      .innerJoin(schema.statusComponents, eq(schema.statusComponents.id, schema.incidentComponents.componentId))
      .where(inArray(schema.incidentComponents.incidentId, ids))
      .orderBy(asc(schema.statusComponents.position)),
    db
      .select({
        id: schema.incidentUpdates.id,
        incidentId: schema.incidentUpdates.incidentId,
        status: schema.incidentUpdates.status,
        body: schema.incidentUpdates.body,
        createdAt: schema.incidentUpdates.createdAt,
        authorId: schema.users.id,
        authorName: schema.users.name,
      })
      .from(schema.incidentUpdates)
      .leftJoin(schema.users, eq(schema.users.id, schema.incidentUpdates.authorId))
      .where(inArray(schema.incidentUpdates.incidentId, ids))
      .orderBy(desc(schema.incidentUpdates.createdAt)),
  ]);
  return list.map((i) => ({
    ...i,
    components: comps
      .filter((c) => c.incidentId === i.id)
      .map(({ id, name, status, currentStatus }) => ({ id, name, status, currentStatus })),
    updates: updates
      .filter((u) => u.incidentId === i.id)
      .map((u) => ({
        id: u.id,
        status: u.status,
        body: u.body,
        createdAt: u.createdAt,
        author: opts.withAuthors && u.authorId ? { id: u.authorId, name: u.authorName ?? "" } : null,
      })),
  }));
}

export async function getIncidentDTO(id: string, opts: { withAuthors?: boolean } = {}) {
  const inc = await db.query.incidents.findFirst({ where: eq(schema.incidents.id, id) });
  if (!inc) return null;
  return (await incidentDTOs([inc], opts))[0]!;
}
