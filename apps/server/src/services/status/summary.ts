import { and, asc, desc, eq, gte, inArray, isNull, or } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { getSetting } from "../../lib/settings.js";
import {
  OPEN_STATUSES,
  SEVERITY,
  incidentDTOs,
  utcDay,
  worse,
  type Component,
  type ComponentStatus,
  type IncidentImpact,
} from "./core.js";

const DAY_MS = 86_400_000;
/** Statuspage-style weighting of incident time when no monitor data exists. */
const DOWNTIME_WEIGHT: Partial<Record<ComponentStatus, number>> = { major_outage: 1, partial_outage: 0.3 };

export type UptimeDay = {
  day: string;
  uptimePct: number | null;
  worstStatus: ComponentStatus;
  incidents: { id: string; title: string; impact: IncidentImpact }[];
};

type Window = { incidentId: string; title: string; impact: IncidentImpact; componentId: string; status: ComponentStatus; from: Date; to: Date };

/** Days in the window, oldest first, ending today (UTC). */
export function lastDays(n: number, now = new Date()) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Array.from({ length: n }, (_, i) => utcDay(new Date(today - (n - 1 - i) * DAY_MS)));
}

/** Per-component daily uptime for the last `days` days plus the window's overall uptime %. */
export async function uptimeFor(components: Component[], days = 90) {
  const out = new Map<string, { days: UptimeDay[]; uptimePct: number | null }>();
  if (!components.length) return out;
  const now = new Date();
  const dayList = lastDays(days, now);
  const start = new Date(`${dayList[0]}T00:00:00Z`);
  const ids = components.map((c) => c.id);

  const [daily, windowsRaw] = await Promise.all([
    db
      .select()
      .from(schema.statusDaily)
      .where(and(inArray(schema.statusDaily.componentId, ids), gte(schema.statusDaily.day, dayList[0]!))),
    db
      .select({
        incidentId: schema.incidents.id,
        title: schema.incidents.title,
        impact: schema.incidents.impact,
        isMaintenance: schema.incidents.isMaintenance,
        incStatus: schema.incidents.status,
        createdAt: schema.incidents.createdAt,
        resolvedAt: schema.incidents.resolvedAt,
        scheduledFor: schema.incidents.scheduledFor,
        scheduledUntil: schema.incidents.scheduledUntil,
        componentId: schema.incidentComponents.componentId,
        status: schema.incidentComponents.status,
      })
      .from(schema.incidentComponents)
      .innerJoin(schema.incidents, eq(schema.incidents.id, schema.incidentComponents.incidentId))
      .where(
        and(
          inArray(schema.incidentComponents.componentId, ids),
          or(isNull(schema.incidents.resolvedAt), gte(schema.incidents.resolvedAt, start)),
        ),
      ),
  ]);

  const windows: Window[] = [];
  for (const w of windowsRaw) {
    if (w.incStatus === "scheduled") continue; // not started yet
    const from = w.isMaintenance && w.scheduledFor ? w.scheduledFor : w.createdAt;
    const to = w.resolvedAt ?? now;
    if (to < start || from > now) continue;
    windows.push({ incidentId: w.incidentId, title: w.title, impact: w.impact, componentId: w.componentId, status: w.isMaintenance ? "maintenance" : w.status, from, to });
  }

  const dailyKey = new Map(daily.map((d) => [`${d.componentId}:${d.day}`, d]));

  for (const c of components) {
    const createdDay = utcDay(c.createdAt);
    const cWindows = windows.filter((w) => w.componentId === c.id);
    let totalChecks = 0;
    let failedChecks = 0;
    let manualSum = 0;
    let manualDays = 0;
    const result: UptimeDay[] = dayList.map((day) => {
      const dStart = new Date(`${day}T00:00:00Z`).getTime();
      const dEnd = Math.min(dStart + DAY_MS, now.getTime());
      const row = dailyKey.get(`${c.id}:${day}`);
      let worst: ComponentStatus = row?.worstStatus ?? "operational";
      const incidents: UptimeDay["incidents"] = [];
      let downMs = 0;
      for (const w of cWindows) {
        const a = Math.max(w.from.getTime(), dStart);
        const b = Math.min(w.to.getTime(), dEnd);
        if (b <= a && !(w.from.getTime() >= dStart && w.from.getTime() < dStart + DAY_MS)) continue;
        if (!incidents.some((i) => i.id === w.incidentId)) incidents.push({ id: w.incidentId, title: w.title, impact: w.impact });
        worst = worse(worst, w.status);
        downMs += Math.max(0, b - a) * (DOWNTIME_WEIGHT[w.status] ?? 0);
      }
      let uptimePct: number | null = null;
      if (row && row.totalChecks > 0) {
        totalChecks += row.totalChecks;
        failedChecks += row.failedChecks;
        uptimePct = ((row.totalChecks - row.failedChecks) / row.totalChecks) * 100;
      } else if (!c.monitorUrl && day >= createdDay) {
        // Manual component: uptime from incident time.
        const span = Math.max(dEnd - Math.max(dStart, c.createdAt.getTime()), 1);
        uptimePct = Math.max(0, 100 - (Math.min(downMs, span) / span) * 100);
        manualSum += uptimePct;
        manualDays++;
      }
      if (uptimePct != null) uptimePct = Math.round(uptimePct * 100) / 100;
      return { day, uptimePct, worstStatus: worst, incidents };
    });
    const pct = totalChecks > 0 ? ((totalChecks - failedChecks) / totalChecks) * 100 : manualDays ? manualSum / manualDays : null;
    out.set(c.id, { days: result, uptimePct: pct == null ? null : Math.round(pct * 1000) / 1000 });
  }
  return out;
}

export async function listComponents() {
  return db.select().from(schema.statusComponents).orderBy(asc(schema.statusComponents.position), asc(schema.statusComponents.createdAt));
}

/** Overall status = worst of all components. */
export function overallOf(statuses: ComponentStatus[]): ComponentStatus {
  return statuses.reduce<ComponentStatus>((a, s) => worse(a, s), "operational");
}

/** Public summary JSON used by the portal page, summary.json and the badge. */
export async function buildSummary(opts: { days?: number } = {}) {
  const days = Math.min(Math.max(opts.days ?? 90, 1), 90);
  const [settings, ws, comps] = await Promise.all([getSetting("status"), getSetting("workspace"), listComponents()]);
  const uptime = await uptimeFor(comps, days);

  const groups: { name: string | null; status: ComponentStatus; components: unknown[] }[] = [];
  for (const c of comps) {
    let g = groups.find((x) => x.name === (c.groupName || null));
    if (!g) groups.push((g = { name: c.groupName || null, status: "operational", components: [] }));
    g.status = worse(g.status, c.status);
    const u = uptime.get(c.id);
    g.components.push({
      id: c.id,
      name: c.name,
      description: c.description,
      status: c.status,
      monitored: Boolean(c.monitorUrl),
      showUptime: c.showUptime,
      uptimePct: c.showUptime ? (u?.uptimePct ?? null) : null,
      uptime: c.showUptime ? (u?.days ?? []) : [],
    });
  }

  const [active, upcoming] = await Promise.all([
    db.select().from(schema.incidents).where(inArray(schema.incidents.status, OPEN_STATUSES)).orderBy(desc(schema.incidents.createdAt)),
    db
      .select()
      .from(schema.incidents)
      .where(and(eq(schema.incidents.isMaintenance, true), eq(schema.incidents.status, "scheduled")))
      .orderBy(asc(schema.incidents.scheduledFor)),
  ]);

  // Recently resolved incidents for the "past incidents" list (last 14 days).
  const since = new Date(Date.now() - 14 * DAY_MS);
  const recent = await db
    .select()
    .from(schema.incidents)
    .where(and(inArray(schema.incidents.status, ["resolved", "completed"]), gte(schema.incidents.createdAt, since)))
    .orderBy(desc(schema.incidents.createdAt));

  const status = overallOf(comps.map((c) => c.status));
  const lastChecked = comps.reduce<Date | null>((a, c) => (c.lastCheckedAt && (!a || c.lastCheckedAt > a) ? c.lastCheckedAt : a), null);
  return {
    page: { title: settings.title, name: ws.name, collapseGroups: settings.collapseGroups, showUptime: settings.showUptime },
    status,
    severity: SEVERITY[status],
    updatedAt: new Date(),
    lastCheckedAt: lastChecked,
    groups,
    activeIncidents: await incidentDTOs(active),
    upcomingMaintenance: await incidentDTOs(upcoming),
    recentIncidents: await incidentDTOs(recent),
  };
}
