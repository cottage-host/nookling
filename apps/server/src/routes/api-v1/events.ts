import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../../db/index.js";
import { EventError, cleanMetadata, cleanName, listEvents, recordEvent, type ContactEvent } from "../../services/events.js";
import { ApiError, input, invalid, isoDate, notFound, type ApiEnv } from "./helpers.js";

/** Custom events: what your contacts do in your app, for the contact page and workflows. */
export const eventsApi = new Hono<ApiEnv>();

const CT = schema.contacts;

export const eventJSON = (e: ContactEvent) => ({
  object: "event" as const,
  id: e.id,
  contact_id: e.contactId,
  name: e.name,
  metadata: e.metadata,
  url: e.url,
  source: e.source,
  created_at: e.createdAt.toISOString(),
});

/** The contact an event is for: by id, your app's user id, or email (in that order). */
async function contactFor(body: { contact_id?: string; external_id?: string; email?: string }) {
  const found = body.contact_id
    ? await db.query.contacts.findFirst({ where: eq(CT.id, body.contact_id) })
    : body.external_id
      ? await db.query.contacts.findFirst({ where: eq(CT.externalId, body.external_id) })
      : body.email
        ? await db.query.contacts.findFirst({ where: eq(CT.email, body.email.trim().toLowerCase()) })
        : null;
  if (!body.contact_id && !body.external_id && !body.email) throw invalid("Say who did it: contact_id, external_id or email");
  if (!found) throw notFound("Contact");
  return found;
}

eventsApi.post("/events", async (c) => {
  const body = await input(
    c,
    z.object({
      name: z.string(),
      contact_id: z.string().optional(),
      external_id: z.string().optional(),
      email: z.string().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
      created_at: z.string().optional(),
    }),
  );
  const contact = await contactFor(body);
  const createdAt = isoDate(body.created_at, "created_at");
  if (createdAt && createdAt.getTime() > Date.now() + 5 * 60_000) throw invalid("created_at can't be in the future");
  try {
    const event = await recordEvent({ contactId: contact.id, name: cleanName(body.name), metadata: cleanMetadata(body.metadata), source: "api", createdAt });
    return c.json({ data: eventJSON(event) }, 201);
  } catch (err) {
    if (err instanceof EventError) throw new ApiError(422, "unprocessable", err.message);
    throw err;
  }
});

eventsApi.get("/contacts/:id/events", async (c) => {
  const contact = await db.query.contacts.findFirst({ where: eq(CT.id, c.req.param("id")), columns: { id: true } });
  if (!contact) throw notFound("Contact");
  const raw = Number(c.req.query("limit") ?? 50);
  const rows = await listEvents(contact.id, { limit: Number.isFinite(raw) ? raw : 50, before: isoDate(c.req.query("before"), "before") });
  return c.json({ data: rows.map(eventJSON), next_cursor: null });
});
