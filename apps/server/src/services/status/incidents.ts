import { and, eq, inArray, lte } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { config } from "../../config.js";
import { sign } from "../../lib/crypto.js";
import { getSetting } from "../../lib/settings.js";
import { queueEmail } from "../email.js";
import {
  CLOSED_STATUSES,
  componentStatusLabel,
  incidentStatusLabel,
  recomputeComponent,
  statusChanged,
  type ComponentStatus,
  type IncidentImpact,
  type IncidentStatus,
} from "./core.js";
import { emitIncident } from "../webhooks/events.js";
import { publicUrl } from "../../lib/domains.js";

export type ComponentChange = { id: string; status: ComponentStatus };

/** Insert or update the incident's affected component rows. */
async function setIncidentComponents(incidentId: string, changes: ComponentChange[]) {
  if (!changes.length) return;
  const existing = await db
    .select({ id: schema.statusComponents.id })
    .from(schema.statusComponents)
    .where(inArray(schema.statusComponents.id, changes.map((c) => c.id)));
  const valid = new Set(existing.map((e) => e.id));
  for (const ch of changes) {
    if (!valid.has(ch.id)) continue;
    await db
      .insert(schema.incidentComponents)
      .values({ incidentId, componentId: ch.id, status: ch.status })
      .onConflictDoUpdate({
        target: [schema.incidentComponents.incidentId, schema.incidentComponents.componentId],
        set: { status: ch.status },
      });
  }
}

async function affectedComponentIds(incidentId: string) {
  const rows = await db
    .select({ id: schema.incidentComponents.componentId })
    .from(schema.incidentComponents)
    .where(eq(schema.incidentComponents.incidentId, incidentId));
  return rows.map((r) => r.id);
}

async function recomputeAll(ids: string[], closed: boolean) {
  for (const id of ids) await recomputeComponent(id, closed ? { fallback: "operational" } : {});
}

export type CreateIncidentInput = {
  title: string;
  impact: IncidentImpact;
  status: IncidentStatus;
  body: string;
  components: ComponentChange[];
  isMaintenance?: boolean;
  scheduledFor?: Date | null;
  scheduledUntil?: Date | null;
  automated?: boolean;
  authorId?: string | null;
  notify?: boolean;
};

export async function createIncident(input: CreateIncidentInput) {
  const closed = CLOSED_STATUSES.includes(input.status);
  const [inc] = await db
    .insert(schema.incidents)
    .values({
      title: input.title,
      impact: input.impact,
      status: input.status,
      isMaintenance: input.isMaintenance ?? false,
      scheduledFor: input.scheduledFor ?? null,
      scheduledUntil: input.scheduledUntil ?? null,
      automated: input.automated ?? false,
      resolvedAt: closed ? new Date() : null,
    })
    .returning();
  await setIncidentComponents(inc!.id, input.components);
  const [upd] = await db
    .insert(schema.incidentUpdates)
    .values({ incidentId: inc!.id, status: input.status, body: input.body, authorId: input.authorId ?? null })
    .returning();
  await recomputeAll(await affectedComponentIds(inc!.id), closed);
  statusChanged({ incidentId: inc!.id });
  emitIncident(closed ? "status.incident_resolved" : "status.incident_created", inc!.id);
  if (input.notify !== false) notifySubscribers(inc!.id, upd!.id, "created");
  return inc!;
}

export async function postIncidentUpdate(
  incidentId: string,
  input: { status: IncidentStatus; body: string; components?: ComponentChange[]; authorId?: string | null; notify?: boolean },
) {
  const inc = await db.query.incidents.findFirst({ where: eq(schema.incidents.id, incidentId) });
  if (!inc) return null;
  const closed = CLOSED_STATUSES.includes(input.status);
  // Rows keep the worst impact they were given, which feeds uptime history; closed incidents
  // no longer override live status, so resolving restores components via recompute below.
  await setIncidentComponents(incidentId, input.components ?? []);
  await db
    .update(schema.incidents)
    .set({ status: input.status, resolvedAt: closed ? (inc.resolvedAt ?? new Date()) : null, updatedAt: new Date() })
    .where(eq(schema.incidents.id, incidentId));
  const [upd] = await db
    .insert(schema.incidentUpdates)
    .values({ incidentId, status: input.status, body: input.body, authorId: input.authorId ?? null })
    .returning();
  await recomputeAll(await affectedComponentIds(incidentId), closed);
  statusChanged({ incidentId });
  emitIncident(closed && !CLOSED_STATUSES.includes(inc.status) ? "status.incident_resolved" : "status.incident_updated", incidentId);
  if (input.notify !== false) notifySubscribers(incidentId, upd!.id, closed ? "resolved" : "updated");
  return upd!;
}

/** Scheduled maintenance: start windows that are due, complete windows that ended. */
export async function advanceMaintenance(now = new Date()) {
  const toStart = await db
    .select()
    .from(schema.incidents)
    .where(and(eq(schema.incidents.isMaintenance, true), eq(schema.incidents.status, "scheduled"), lte(schema.incidents.scheduledFor, now)));
  for (const m of toStart) {
    // Window already over (e.g. server was down): go straight to completed.
    if (m.scheduledUntil && m.scheduledUntil <= now) {
      await postIncidentUpdate(m.id, { status: "completed", body: "This scheduled maintenance has been completed.", notify: false });
      continue;
    }
    await db
      .update(schema.incidentComponents)
      .set({ status: "maintenance" })
      .where(eq(schema.incidentComponents.incidentId, m.id));
    await postIncidentUpdate(m.id, { status: "in_progress", body: "Scheduled maintenance is now in progress. We will provide updates as necessary." });
  }
  const toComplete = await db
    .select()
    .from(schema.incidents)
    .where(and(eq(schema.incidents.isMaintenance, true), eq(schema.incidents.status, "in_progress"), lte(schema.incidents.scheduledUntil, now)));
  for (const m of toComplete) {
    await postIncidentUpdate(m.id, { status: "completed", body: "This scheduled maintenance has been completed." });
  }
}

/* ───────────── Subscriber email ───────────── */

export const unsubscribeToken = (email: string) => sign(`status-unsub:${email.toLowerCase()}`);
export const confirmToken = (email: string) => sign(`status-confirm:${email.toLowerCase()}`);
export const unsubscribeUrl = (email: string) =>
  `${config.appUrl}/api/status/unsubscribe?token=${encodeURIComponent(unsubscribeToken(email))}`;

/** Fire-and-forget: email every confirmed status subscriber about an incident change. */
export function notifySubscribers(incidentId: string, updateId: string, kind: "created" | "updated" | "resolved") {
  void sendIncidentEmails(incidentId, updateId, kind).catch((e) => console.error("status notify", e));
}

async function sendIncidentEmails(incidentId: string, updateId: string, kind: "created" | "updated" | "resolved") {
  const subs = await db
    .select({ email: schema.subscribers.email })
    .from(schema.subscribers)
    .where(and(eq(schema.subscribers.topic, "status"), eq(schema.subscribers.confirmed, true)));
  if (!subs.length) return;
  const inc = await db.query.incidents.findFirst({ where: eq(schema.incidents.id, incidentId) });
  const upd = await db.query.incidentUpdates.findFirst({ where: eq(schema.incidentUpdates.id, updateId) });
  if (!inc || !upd) return;
  const comps = await db
    .select({ name: schema.statusComponents.name, status: schema.incidentComponents.status })
    .from(schema.incidentComponents)
    .innerJoin(schema.statusComponents, eq(schema.statusComponents.id, schema.incidentComponents.componentId))
    .where(eq(schema.incidentComponents.incidentId, incidentId));
  const { title } = await getSetting("status");
  const ws = await getSetting("workspace");
  const label = incidentStatusLabel[upd.status];
  const kindWord = inc.isMaintenance
    ? upd.status === "scheduled"
      ? "Scheduled maintenance"
      : upd.status === "completed"
        ? "Maintenance completed"
        : "Maintenance in progress"
    : kind === "created"
      ? "New incident"
      : kind === "resolved"
        ? "Resolved"
        : incidentStatusLabel[upd.status];
  const subject = `[${ws.name}] ${kindWord}: ${inc.title}`;
  const link = publicUrl("status", `/status/incidents/${inc.id}`);
  const compLines = comps.length
    ? `\n\n**Affected:** ${comps.map((c) => `${c.name}${kind === "resolved" ? "" : ` (${componentStatusLabel[c.status].toLowerCase()})`}`).join(", ")}`
    : "";
  const markdown = `## ${inc.title}\n\n**${label}** — ${upd.body}${compLines}\n\n[View on the ${title.toLowerCase()} page](${link})`;
  for (const s of subs) {
    const unsub = unsubscribeUrl(s.email);
    await queueEmail({
      to: s.email,
      subject,
      markdown,
      footer: `You're receiving this because you subscribed to ${ws.name} status updates. <a href="${unsub}">Unsubscribe</a>`,
      headers: { "List-Unsubscribe": `<${unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
  }
}
