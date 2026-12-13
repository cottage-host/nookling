import { Hono } from "hono";
import { z } from "zod";
import { and, count, desc, eq, isNull, lt } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, requireContact } from "../lib/auth.js";
import { markRead, notificationDTO } from "../services/feedback/notifications.js";

/** In-portal notifications for the signed-in contact (the portal bell). */
export const notificationsRoutes = new Hono<AppEnv>();
const N = schema.notifications;

notificationsRoutes.use("*", requireContact);

async function unreadCount(contactId: string) {
  const [r] = await db.select({ n: count() }).from(N).where(and(eq(N.contactId, contactId), isNull(N.readAt)));
  return Number(r?.n ?? 0);
}

notificationsRoutes.get("/", async (c) => {
  const contact = c.get("contact")!;
  const q = z
    .object({ limit: z.coerce.number().int().min(1).max(100).optional(), before: z.coerce.date().optional(), unread: z.enum(["1", "true"]).optional() })
    .parse(c.req.query());
  const limit = q.limit ?? 20;
  const conds = [eq(N.contactId, contact.id)];
  if (q.before) conds.push(lt(N.createdAt, q.before));
  if (q.unread) conds.push(isNull(N.readAt));
  const rows = await db.select().from(N).where(and(...conds)).orderBy(desc(N.createdAt)).limit(limit + 1);
  return c.json({
    notifications: rows.slice(0, limit).map(notificationDTO),
    hasMore: rows.length > limit,
    unreadCount: await unreadCount(contact.id),
  });
});

notificationsRoutes.get("/unread-count", async (c) => c.json({ count: await unreadCount(c.get("contact")!.id) }));

notificationsRoutes.post("/read", async (c) => {
  const contact = c.get("contact")!;
  const body = z.object({ ids: z.array(z.string()).max(200).optional(), all: z.boolean().optional() }).parse(await c.req.json().catch(() => ({})));
  const updated = await markRead(contact.id, body.all ? "all" : (body.ids ?? []));
  return c.json({ updated, unreadCount: await unreadCount(contact.id) });
});

notificationsRoutes.post("/read-all", async (c) => {
  const contact = c.get("contact")!;
  const updated = await markRead(contact.id, "all");
  return c.json({ updated, unreadCount: 0 });
});

notificationsRoutes.post("/:id/read", async (c) => {
  const contact = c.get("contact")!;
  const updated = await markRead(contact.id, [c.req.param("id")]);
  return c.json({ updated, unreadCount: await unreadCount(contact.id) });
});
