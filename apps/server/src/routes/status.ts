import { Hono } from "hono";
import { z } from "zod";
import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, requireAdmin, requireUser } from "../lib/auth.js";
import { badRequest, forbidden, notFound } from "../lib/errors.js";
import { unsign } from "../lib/crypto.js";
import { escapeHtml, renderMarkdown } from "../lib/markdown.js";
import { getSetting } from "../lib/settings.js";
import { config } from "../config.js";
import { queueEmail } from "../services/email.js";
import { runCheck, validMonitorUrl } from "../services/monitor.js";
import {
  CLOSED_STATUSES,
  OPEN_STATUSES,
  getIncidentDTO,
  incidentDTOs,
  incidentStatusLabel,
  recomputeComponent,
  recordDailyWorst,
  statusChanged,
} from "../services/status/core.js";
import { advanceMaintenance, confirmToken, createIncident, postIncidentUpdate } from "../services/status/incidents.js";
import { buildSummary, listComponents, overallOf, uptimeFor } from "../services/status/summary.js";
import { emitComponentStatusChanged } from "../services/webhooks/events.js";
import { publicUrl } from "../lib/domains.js";

export const status = new Hono<AppEnv>();

const componentStatuses = schema.componentStatusEnum.enumValues;
const impacts = schema.incidentImpactEnum.enumValues;
const incidentStatuses = ["investigating", "identified", "monitoring", "resolved"] as const;
const maintenanceStatuses = ["scheduled", "in_progress", "completed"] as const;

const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

const componentInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  description: nullableText(500),
  groupName: nullableText(80),
  showUptime: z.boolean().optional(),
  status: z.enum(componentStatuses).optional(),
  monitorUrl: nullableText(2000).refine((v) => !v || validMonitorUrl(v), "Monitor URL must start with http:// or https://"),
  monitorMethod: z.enum(["GET", "HEAD"]).optional(),
  monitorExpectedStatus: z.number().int().min(100).max(599).optional(),
  monitorIntervalSeconds: z.number().int().min(30, "Check at most every 30 seconds").max(3600, "Check at least once an hour").optional(),
  monitorTimeoutMs: z.number().int().min(1000).max(60_000).optional(),
  monitorKeyword: nullableText(200),
});

/* ───────────────────────── Public ───────────────────────── */

const summaryHandler = async (c: import("hono").Context<AppEnv>) => {
  const days = Number(c.req.query("days") ?? 90) || 90;
  c.header("Cache-Control", "public, max-age=15");
  c.header("Access-Control-Allow-Origin", "*");
  return c.json(await buildSummary({ days }));
};
status.get("/summary", summaryHandler);
status.get("/summary.json", summaryHandler);

/** Resolved incident history, newest first. Cursor = ISO createdAt of the last item. */
status.get("/incidents", async (c) => {
  const cursor = c.req.query("cursor");
  const limit = Math.min(Number(c.req.query("limit") ?? 20) || 20, 50);
  const where = [inArray(schema.incidents.status, CLOSED_STATUSES)];
  if (cursor) {
    const d = new Date(cursor);
    if (Number.isNaN(d.getTime())) throw badRequest("Invalid cursor");
    where.push(lt(schema.incidents.createdAt, d));
  }
  const rows = await db
    .select()
    .from(schema.incidents)
    .where(and(...where))
    .orderBy(desc(schema.incidents.createdAt))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return c.json({
    incidents: await incidentDTOs(page),
    nextCursor: rows.length > limit ? page[page.length - 1]!.createdAt.toISOString() : null,
  });
});

status.get("/incidents/:id", async (c) => {
  const inc = await getIncidentDTO(c.req.param("id"));
  if (!inc) throw notFound("Incident not found");
  return c.json({ incident: inc });
});

status.post("/subscribe", async (c) => {
  const { email } = z.object({ email: z.email("Enter a valid email address").max(320) }).parse(await c.req.json());
  const addr = email.trim().toLowerCase();
  const existing = await db.query.subscribers.findFirst({
    where: and(eq(schema.subscribers.email, addr), eq(schema.subscribers.topic, "status")),
  });
  if (!existing) await db.insert(schema.subscribers).values({ email: addr, topic: "status", confirmed: false }).onConflictDoNothing();
  if (!existing?.confirmed) {
    const ws = await getSetting("workspace");
    const link = `${config.appUrl}/api/status/subscribe/confirm?token=${encodeURIComponent(confirmToken(addr))}`;
    await queueEmail({
      to: addr,
      subject: `Confirm your subscription to ${ws.name} status updates`,
      markdown: `Confirm that you'd like email notifications when ${ws.name} creates, updates or resolves an incident or scheduled maintenance.\n\n[Confirm subscription](${link})\n\nIf you didn't ask for this, you can ignore this email.`,
    });
  }
  // Same response either way so the endpoint can't be used to probe who's subscribed.
  return c.json({ ok: true, message: "Check your inbox to confirm your subscription." });
});

status.get("/subscribe/confirm", async (c) => {
  const p = unsign(c.req.query("token"));
  if (!p?.startsWith("status-confirm:")) return c.redirect("/status?subscribed=invalid");
  const email = p.slice("status-confirm:".length);
  await db
    .insert(schema.subscribers)
    .values({ email, topic: "status", confirmed: true })
    .onConflictDoUpdate({ target: [schema.subscribers.email, schema.subscribers.topic], set: { confirmed: true } });
  // They asked for it themselves, so an earlier opt-out no longer stands.
  await db.delete(schema.subscriberSuppressions).where(and(eq(schema.subscriberSuppressions.email, email), eq(schema.subscriberSuppressions.topic, "status")));
  return c.redirect("/status?subscribed=1");
});

async function unsubscribe(token: string | undefined) {
  const p = unsign(token);
  if (!p?.startsWith("status-unsub:")) return false;
  const email = p.slice("status-unsub:".length);
  await db.delete(schema.subscribers).where(and(eq(schema.subscribers.email, email), eq(schema.subscribers.topic, "status")));
  // Remembered so an API sync of your user list can't subscribe them again.
  await db.insert(schema.subscriberSuppressions).values({ email, topic: "status" }).onConflictDoNothing();
  return true;
}
status.get("/unsubscribe", async (c) =>
  c.redirect((await unsubscribe(c.req.query("token"))) ? "/status?unsubscribed=1" : "/status?unsubscribed=invalid"),
);
// RFC 8058 one-click unsubscribe.
status.post("/unsubscribe", async (c) => {
  if (!(await unsubscribe(c.req.query("token")))) throw badRequest("Invalid unsubscribe link");
  return c.json({ ok: true });
});

const xml = (s: string) => escapeHtml(s);

status.get("/feed.rss", async (c) => {
  const [settings, ws] = await Promise.all([getSetting("status"), getSetting("workspace")]);
  const rows = await db
    .select({
      id: schema.incidentUpdates.id,
      status: schema.incidentUpdates.status,
      body: schema.incidentUpdates.body,
      createdAt: schema.incidentUpdates.createdAt,
      incidentId: schema.incidents.id,
      title: schema.incidents.title,
    })
    .from(schema.incidentUpdates)
    .innerJoin(schema.incidents, eq(schema.incidents.id, schema.incidentUpdates.incidentId))
    .orderBy(desc(schema.incidentUpdates.createdAt))
    .limit(50);
  const items = rows
    .map((r) => {
      const link = publicUrl("status", `/status/incidents/${r.incidentId}`);
      return `<item>
  <title>${xml(`${r.title} — ${incidentStatusLabel[r.status]}`)}</title>
  <link>${xml(link)}</link>
  <guid isPermaLink="false">${xml(r.id)}</guid>
  <pubDate>${r.createdAt.toUTCString()}</pubDate>
  <description>${xml(`<p><strong>${incidentStatusLabel[r.status]}</strong></p>${renderMarkdown(r.body)}`)}</description>
</item>`;
    })
    .join("\n");
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>${xml(`${ws.name} — ${settings.title}`)}</title>
  <link>${xml(publicUrl("status", "/status"))}</link>
  <atom:link href="${xml(`${config.appUrl}/api/status/feed.rss`)}" rel="self" type="application/rss+xml" />
  <description>${xml(`Incident and maintenance updates for ${ws.name}`)}</description>
  <lastBuildDate>${(rows[0]?.createdAt ?? new Date()).toUTCString()}</lastBuildDate>
${items}
</channel>
</rss>`;
  c.header("Content-Type", "application/rss+xml; charset=utf-8");
  c.header("Cache-Control", "public, max-age=60");
  return c.body(body);
});

const BADGE: Record<string, { text: string; color: string }> = {
  operational: { text: "operational", color: "#3a9d5d" },
  degraded: { text: "degraded", color: "#c9a227" },
  partial_outage: { text: "partial outage", color: "#e07b39" },
  major_outage: { text: "major outage", color: "#d0453a" },
  maintenance: { text: "maintenance", color: "#3c78c4" },
};

/** Approximate Verdana 11px text width, like shields.io. */
const textWidth = (s: string) => Math.round([...s].reduce((w, ch) => w + (/[ijlt.,:'|!]/.test(ch) ? 3.6 : /[mw]/.test(ch) ? 9.5 : /[A-Z]/.test(ch) ? 7.6 : 6.6), 0));

status.get("/badge.svg", async (c) => {
  const comps = await listComponents();
  const overall = overallOf(comps.map((x) => x.status));
  const label = (c.req.query("label") ?? "status").slice(0, 40);
  const b = BADGE[overall]!;
  const lw = textWidth(label) + 12;
  const rw = textWidth(b.text) + 12;
  const w = lw + rw;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${xml(label)}: ${b.text}">
<title>${xml(label)}: ${b.text}</title>
<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>
<clipPath id="r"><rect width="${w}" height="20" rx="3" fill="#fff"/></clipPath>
<g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#555"/><rect x="${lw}" width="${rw}" height="20" fill="${b.color}"/><rect width="${w}" height="20" fill="url(#s)"/></g>
<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
<text x="${lw / 2}" y="15" fill="#010101" fill-opacity=".3">${xml(label)}</text><text x="${lw / 2}" y="14">${xml(label)}</text>
<text x="${lw + rw / 2}" y="15" fill="#010101" fill-opacity=".3">${b.text}</text><text x="${lw + rw / 2}" y="14">${b.text}</text>
</g></svg>`;
  c.header("Content-Type", "image/svg+xml; charset=utf-8");
  c.header("Cache-Control", "no-cache, max-age=0");
  return c.body(svg);
});

/* ───────────────────────── Admin: components ───────────────────────── */

const admin = new Hono<AppEnv>();
admin.use("*", requireUser);

admin.get("/components", async (c) => {
  const comps = await listComponents();
  const uptime = await uptimeFor(comps, 90);
  const since = new Date(Date.now() - 24 * 3600_000);
  const ids = comps.map((x) => x.id);
  const [stats, lasts] = await Promise.all([
    ids.length
      ? db
          .select({
            componentId: schema.statusChecks.componentId,
            total: sql<number>`count(*)::int`,
            failed: sql<number>`count(*) filter (where not ${schema.statusChecks.ok})::int`,
            avgLatency: sql<number | null>`round(avg(${schema.statusChecks.latencyMs}))::int`,
          })
          .from(schema.statusChecks)
          .where(and(inArray(schema.statusChecks.componentId, ids), gte(schema.statusChecks.checkedAt, since)))
          .groupBy(schema.statusChecks.componentId)
      : [],
    ids.length
      ? db
          .selectDistinctOn([schema.statusChecks.componentId])
          .from(schema.statusChecks)
          .where(inArray(schema.statusChecks.componentId, ids))
          .orderBy(schema.statusChecks.componentId, desc(schema.statusChecks.checkedAt))
      : [],
  ]);
  return c.json({
    components: comps.map((x) => {
      const s = stats.find((r) => r.componentId === x.id);
      const l = lasts.find((r) => r.componentId === x.id);
      return {
        ...x,
        uptimePct: uptime.get(x.id)?.uptimePct ?? null,
        uptime: uptime.get(x.id)?.days ?? [],
        last24h: s ? { checks: s.total, failed: s.failed, avgLatencyMs: s.avgLatency, uptimePct: s.total ? ((s.total - s.failed) / s.total) * 100 : null } : null,
        lastCheck: l ? { ok: l.ok, latencyMs: l.latencyMs, statusCode: l.statusCode, error: l.error, checkedAt: l.checkedAt } : null,
      };
    }),
  });
});

admin.get("/components/:id/checks", async (c) => {
  const hours = Math.min(Math.max(Number(c.req.query("hours") ?? 24) || 24, 1), 24 * 7);
  const since = new Date(Date.now() - hours * 3600_000);
  const rows = await db
    .select({
      checkedAt: schema.statusChecks.checkedAt,
      ok: schema.statusChecks.ok,
      latencyMs: schema.statusChecks.latencyMs,
      statusCode: schema.statusChecks.statusCode,
      error: schema.statusChecks.error,
    })
    .from(schema.statusChecks)
    .where(and(eq(schema.statusChecks.componentId, c.req.param("id")), gte(schema.statusChecks.checkedAt, since)))
    .orderBy(asc(schema.statusChecks.checkedAt));
  return c.json({ checks: rows });
});

admin.post("/components", requireAdmin, async (c) => {
  const input = componentInput.parse(await c.req.json());
  const [{ max }] = await db.select({ max: sql<number>`coalesce(max(${schema.statusComponents.position}), -1)::int` }).from(schema.statusComponents);
  const [row] = await db
    .insert(schema.statusComponents)
    .values({ ...input, position: max + 1 })
    .returning();
  statusChanged({ componentId: row!.id });
  return c.json({ component: row }, 201);
});

admin.patch("/components/:id", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json()) as Record<string, unknown>;
  const user = c.get("user")!;
  // Agents may set a manual status; changing configuration needs an admin.
  if (user.role === "agent" && Object.keys(body).some((k) => k !== "status")) throw forbidden("Only admins can change component settings");
  const patch = componentInput.partial().parse(body);
  const current = await db.query.statusComponents.findFirst({ where: eq(schema.statusComponents.id, id) });
  if (!current) throw notFound("Component not found");
  const monitorChanged =
    (patch.monitorUrl !== undefined && patch.monitorUrl !== current.monitorUrl) ||
    (patch.monitorMethod !== undefined && patch.monitorMethod !== current.monitorMethod) ||
    (patch.monitorExpectedStatus !== undefined && patch.monitorExpectedStatus !== current.monitorExpectedStatus) ||
    (patch.monitorKeyword !== undefined && patch.monitorKeyword !== current.monitorKeyword);
  const [row] = await db
    .update(schema.statusComponents)
    .set({ ...patch, ...(monitorChanged ? { consecutiveFailures: 0, lastCheckedAt: null } : {}) })
    .where(eq(schema.statusComponents.id, id))
    .returning();
  if (patch.status) await recordDailyWorst(id, patch.status);
  if (patch.status && patch.status !== current.status) emitComponentStatusChanged(id, current.status);
  statusChanged({ componentId: id });
  return c.json({ component: row });
});

admin.delete("/components/:id", requireAdmin, async (c) => {
  const [row] = await db.delete(schema.statusComponents).where(eq(schema.statusComponents.id, c.req.param("id"))).returning();
  if (!row) throw notFound("Component not found");
  statusChanged();
  return c.json({ ok: true });
});

admin.post("/components/reorder", requireAdmin, async (c) => {
  const { ids, groups } = z
    .object({ ids: z.array(z.string()).max(500), groups: z.record(z.string(), z.string().nullable()).optional() })
    .parse(await c.req.json());
  await db.transaction(async (tx) => {
    for (const [i, id] of ids.entries()) {
      const g = groups?.[id];
      await tx
        .update(schema.statusComponents)
        .set({ position: i, ...(g !== undefined ? { groupName: g || null } : {}) })
        .where(eq(schema.statusComponents.id, id));
    }
  });
  statusChanged();
  return c.json({ ok: true });
});

admin.post("/components/:id/check", async (c) => {
  const comp = await db.query.statusComponents.findFirst({ where: eq(schema.statusComponents.id, c.req.param("id")) });
  if (!comp) throw notFound("Component not found");
  if (!comp.monitorUrl) throw badRequest("This component has no monitor. Add a URL to check first.");
  const check = await runCheck(comp.id);
  if (!check) throw badRequest("A check is already running for this component. Try again in a moment.");
  const updated = await db.query.statusComponents.findFirst({ where: eq(schema.statusComponents.id, comp.id) });
  return c.json({ check, component: updated });
});

/* ───────────────────────── Admin: incidents ───────────────────────── */

const componentChange = z.object({ id: z.string(), status: z.enum(componentStatuses) });

admin.get("/incidents", async (c) => {
  const state = c.req.query("state") ?? "active";
  const filter =
    state === "scheduled"
      ? and(eq(schema.incidents.isMaintenance, true), eq(schema.incidents.status, "scheduled"))
      : state === "resolved"
        ? inArray(schema.incidents.status, CLOSED_STATUSES)
        : inArray(schema.incidents.status, OPEN_STATUSES);
  const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 200);
  const rows = await db
    .select()
    .from(schema.incidents)
    .where(filter)
    .orderBy(state === "scheduled" ? asc(schema.incidents.scheduledFor) : desc(schema.incidents.createdAt))
    .limit(limit);
  const counts = await db
    .select({ status: schema.incidents.status, isMaintenance: schema.incidents.isMaintenance, n: sql<number>`count(*)::int` })
    .from(schema.incidents)
    .groupBy(schema.incidents.status, schema.incidents.isMaintenance);
  const sum = (pred: (r: (typeof counts)[number]) => boolean) => counts.filter(pred).reduce((a, r) => a + r.n, 0);
  return c.json({
    incidents: await incidentDTOs(rows, { withAuthors: true }),
    counts: {
      active: sum((r) => OPEN_STATUSES.includes(r.status)),
      scheduled: sum((r) => r.isMaintenance && r.status === "scheduled"),
      resolved: sum((r) => CLOSED_STATUSES.includes(r.status)),
    },
  });
});

admin.get("/incidents/:id", async (c) => {
  const inc = await getIncidentDTO(c.req.param("id"), { withAuthors: true });
  if (!inc) throw notFound("Incident not found");
  return c.json({ incident: inc });
});

admin.post("/incidents", async (c) => {
  const input = z
    .object({
      title: z.string().trim().min(1, "Give the incident a title").max(200),
      impact: z.enum(impacts).default("minor"),
      status: z.enum(incidentStatuses).default("investigating"),
      message: z.string().trim().min(1, "Write a first update").max(20_000),
      components: z.array(componentChange).max(200).default([]),
      notify: z.boolean().default(true),
    })
    .parse(await c.req.json());
  const inc = await createIncident({
    title: input.title,
    impact: input.impact,
    status: input.status,
    body: input.message,
    components: input.components,
    authorId: c.get("user")!.id,
    notify: input.notify,
  });
  return c.json({ incident: await getIncidentDTO(inc.id, { withAuthors: true }) }, 201);
});

admin.post("/maintenance", async (c) => {
  const input = z
    .object({
      title: z.string().trim().min(1, "Give the maintenance a title").max(200),
      message: z.string().trim().min(1, "Describe the maintenance").max(20_000),
      scheduledFor: z.coerce.date(),
      scheduledUntil: z.coerce.date(),
      componentIds: z.array(z.string()).max(200).default([]),
      notify: z.boolean().default(true),
    })
    .refine((v) => v.scheduledUntil > v.scheduledFor, { message: "The window must end after it starts", path: ["scheduledUntil"] })
    .parse(await c.req.json());
  const inc = await createIncident({
    title: input.title,
    impact: "maintenance",
    status: "scheduled",
    body: input.message,
    components: input.componentIds.map((id) => ({ id, status: "maintenance" as const })),
    isMaintenance: true,
    scheduledFor: input.scheduledFor,
    scheduledUntil: input.scheduledUntil,
    authorId: c.get("user")!.id,
    notify: input.notify,
  });
  await advanceMaintenance(); // starts right away if the window is already open
  return c.json({ incident: await getIncidentDTO(inc.id, { withAuthors: true }) }, 201);
});

admin.patch("/incidents/:id", async (c) => {
  const id = c.req.param("id");
  const patch = z
    .object({
      title: z.string().trim().min(1).max(200).optional(),
      impact: z.enum(impacts).optional(),
      scheduledFor: z.coerce.date().optional(),
      scheduledUntil: z.coerce.date().optional(),
    })
    .parse(await c.req.json());
  const [row] = await db.update(schema.incidents).set({ ...patch, updatedAt: new Date() }).where(eq(schema.incidents.id, id)).returning();
  if (!row) throw notFound("Incident not found");
  statusChanged({ incidentId: id });
  return c.json({ incident: await getIncidentDTO(id, { withAuthors: true }) });
});

admin.post("/incidents/:id/updates", async (c) => {
  const id = c.req.param("id");
  const inc = await db.query.incidents.findFirst({ where: eq(schema.incidents.id, id) });
  if (!inc) throw notFound("Incident not found");
  const allowed = inc.isMaintenance ? maintenanceStatuses : incidentStatuses;
  const input = z
    .object({
      status: z.enum([...incidentStatuses, ...maintenanceStatuses]),
      message: z.string().trim().min(1, "Write an update").max(20_000),
      components: z.array(componentChange).max(200).default([]),
      notify: z.boolean().default(true),
    })
    .parse(await c.req.json());
  if (!(allowed as readonly string[]).includes(input.status)) throw badRequest(`Status must be one of: ${allowed.join(", ")}`);
  await postIncidentUpdate(id, {
    status: input.status,
    body: input.message,
    components: input.components,
    authorId: c.get("user")!.id,
    notify: input.notify,
  });
  return c.json({ incident: await getIncidentDTO(id, { withAuthors: true }) }, 201);
});

admin.patch("/incidents/:id/updates/:updateId", async (c) => {
  const { body } = z.object({ body: z.string().trim().min(1).max(20_000) }).parse(await c.req.json());
  const [row] = await db
    .update(schema.incidentUpdates)
    .set({ body })
    .where(and(eq(schema.incidentUpdates.id, c.req.param("updateId")), eq(schema.incidentUpdates.incidentId, c.req.param("id"))))
    .returning();
  if (!row) throw notFound("Update not found");
  return c.json({ incident: await getIncidentDTO(c.req.param("id"), { withAuthors: true }) });
});

admin.delete("/incidents/:id", requireAdmin, async (c) => {
  const id = c.req.param("id");
  const comps = await db
    .select({ id: schema.incidentComponents.componentId })
    .from(schema.incidentComponents)
    .where(eq(schema.incidentComponents.incidentId, id));
  const [row] = await db.delete(schema.incidents).where(eq(schema.incidents.id, id)).returning();
  if (!row) throw notFound("Incident not found");
  for (const comp of comps) await recomputeComponent(comp.id, { fallback: "operational" });
  statusChanged({ incidentId: id });
  return c.json({ ok: true });
});

/* ───────────────────────── Admin: subscribers ───────────────────────── */

admin.get("/subscribers", async (c) => {
  const rows = await db
    .select()
    .from(schema.subscribers)
    .where(eq(schema.subscribers.topic, "status"))
    .orderBy(desc(schema.subscribers.createdAt));
  return c.json({ subscribers: rows, confirmed: rows.filter((r) => r.confirmed).length });
});

admin.delete("/subscribers/:id", requireAdmin, async (c) => {
  await db.delete(schema.subscribers).where(and(eq(schema.subscribers.id, c.req.param("id")), eq(schema.subscribers.topic, "status")));
  return c.json({ ok: true });
});

status.route("/admin", admin);
