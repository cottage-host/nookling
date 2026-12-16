import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { publish } from "../lib/realtime.js";
import { fireTrigger } from "./workflows/engine.js";

/**
 * Custom events, like Intercom's: something a contact did in your website or app
 * ("export_failed", "upgraded_plan"), sent from the messenger or the REST API. Each is kept on
 * the contact and can start a workflow. Page visits aren't stored, only offered to workflows.
 */

export type ContactEvent = typeof schema.contactEvents.$inferSelect;

export const EVENT_NAME = /^[\w.:\- ]{1,100}$/;
const MAX_KEYS = 20;
const MAX_VALUE = 500;

export class EventError extends Error {}

/** Flat metadata only: strings, numbers, booleans and null, a few of them, kept short. */
export function cleanMetadata(raw: unknown): Record<string, string | number | boolean | null> {
  if (raw == null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new EventError("Event metadata must be an object");
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_KEYS) throw new EventError(`Event metadata can have at most ${MAX_KEYS} keys`);
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of entries) {
    const key = k.trim().slice(0, 100);
    if (!key) continue;
    if (v == null) out[key] = null;
    else if (typeof v === "string") out[key] = v.slice(0, MAX_VALUE);
    else if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
    else if (typeof v === "boolean") out[key] = v;
    else throw new EventError(`Event metadata "${key}" must be text, a number, true/false or null`);
  }
  return out;
}

export function cleanName(raw: unknown) {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!EVENT_NAME.test(name)) throw new EventError("An event name is 1 to 100 letters, digits, spaces, or _ . : -");
  return name;
}

/** Keep an event and let workflows react to it. */
export async function recordEvent(input: { contactId: string; name: string; metadata?: Record<string, unknown>; url?: string | null; source: ContactEvent["source"]; createdAt?: Date }) {
  const [event] = await db
    .insert(schema.contactEvents)
    .values({
      contactId: input.contactId,
      name: input.name,
      metadata: input.metadata ?? {},
      url: input.url?.slice(0, 2000) ?? null,
      source: input.source,
      ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    })
    .returning();
  publish("team", { type: "contact.event", contactId: event.contactId, event: eventDTO(event) });
  // Events from the past (an import, a backfill) are history: they don't start workflows.
  const fresh = !input.createdAt || Date.now() - input.createdAt.getTime() < 10 * 60_000;
  if (fresh) void fireTrigger("contact.event", { contactId: event.contactId, eventId: event.id });
  return event;
}

/** A messenger page view (or a page kept in view for a while): offered to "visits a page" workflows. */
export function pageVisit(contactId: string, url: string, seconds: number) {
  return fireTrigger("contact.page_visit", { contactId }, { vars: { page: { url: url.slice(0, 2000), seconds } } });
}

export const eventDTO = (e: ContactEvent) => ({ id: e.id, name: e.name, metadata: e.metadata, url: e.url, source: e.source, createdAt: e.createdAt });

/** A contact's events, newest first. */
export async function listEvents(contactId: string, opts: { limit?: number; before?: Date } = {}) {
  const E = schema.contactEvents;
  const rows = await db
    .select()
    .from(E)
    .where(and(eq(E.contactId, contactId), opts.before ? sql`${E.createdAt} < ${opts.before.toISOString()}` : undefined))
    .orderBy(desc(E.createdAt), desc(E.id))
    .limit(Math.min(Math.max(opts.limit ?? 50, 1), 200));
  return rows;
}

/** Per-name totals for a contact (the contact page's summary, as in Intercom). */
export async function eventSummary(contactId: string) {
  const E = schema.contactEvents;
  const rows = await db
    .select({ name: E.name, count: sql<number>`count(*)::int`, first: sql<string>`min(${E.createdAt})`, last: sql<string>`max(${E.createdAt})` })
    .from(E)
    .where(eq(E.contactId, contactId))
    .groupBy(E.name)
    .orderBy(sql`max(${E.createdAt}) desc`)
    .limit(100);
  return rows.map((r) => ({ name: r.name, count: Number(r.count), firstAt: new Date(r.first), lastAt: new Date(r.last) }));
}

/** Messenger events per contact: a burst of 20, then one every 3 seconds. */
const buckets = new Map<string, { tokens: number; at: number }>();
export function allowMessengerEvent(contactId: string) {
  const now = Date.now();
  const b = buckets.get(contactId) ?? { tokens: 20, at: now };
  b.tokens = Math.min(20, b.tokens + (now - b.at) / 3000);
  b.at = now;
  buckets.set(contactId, b);
  if (buckets.size > 10_000) for (const [k, v] of buckets) if (now - v.at > 10 * 60_000) buckets.delete(k);
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}
