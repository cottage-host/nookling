import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { publish } from "../../lib/realtime.js";

const N = schema.notifications;
export type NotificationRow = typeof N.$inferSelect;

export const notificationDTO = (n: NotificationRow) => ({
  id: n.id,
  kind: n.kind,
  title: n.title,
  body: n.body,
  url: n.url,
  read: Boolean(n.readAt),
  readAt: n.readAt,
  createdAt: n.createdAt,
});

export type NewNotification = { kind: string; title: string; body?: string; url?: string | null };

/**
 * Store one in-portal notification per contact and push `notification.created`
 * to `contact:<id>`. Other modules (e.g. changelog) can call this directly.
 */
export async function createNotifications(contactIds: string[], n: NewNotification) {
  const ids = [...new Set(contactIds)];
  if (!ids.length) return [];
  const rows: NotificationRow[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    rows.push(
      ...(await db
        .insert(N)
        .values(chunk.map((contactId) => ({ contactId, kind: n.kind, title: n.title, body: n.body ?? "", url: n.url ?? null })))
        .returning()),
    );
  }
  for (const r of rows) publish(`contact:${r.contactId}`, { type: "notification.created", notification: notificationDTO(r) });
  return rows;
}

/** Contact ids following a post, minus the actor (by contact id or by email). */
export async function postFollowerIds(postId: string, exclude: { contactId?: string | null; email?: string | null } = {}) {
  const conds = [eq(schema.postSubscriptions.postId, postId)];
  if (exclude.contactId) conds.push(ne(schema.postSubscriptions.contactId, exclude.contactId));
  const rows = await db
    .select({ id: schema.contacts.id, email: schema.contacts.email })
    .from(schema.postSubscriptions)
    .innerJoin(schema.contacts, eq(schema.contacts.id, schema.postSubscriptions.contactId))
    .where(and(...conds));
  const email = exclude.email?.toLowerCase();
  return rows.filter((r) => !email || r.email?.toLowerCase() !== email).map((r) => r.id);
}

/** Fire-and-forget: notify everyone following a post. Never fails the request. */
export function notifyPostFollowers(
  postId: string,
  n: NewNotification,
  exclude: { contactId?: string | null; email?: string | null } = {},
  /** Pre-collected recipients (e.g. before a merge moves subscriptions). */
  recipients?: string[],
) {
  setImmediate(() => {
    (async () => createNotifications(recipients ?? (await postFollowerIds(postId, exclude)), n))().catch((err) =>
      console.error("feedback in-app notify failed", err),
    );
  });
}

export async function markRead(contactId: string, ids: string[] | "all") {
  const conds = [eq(N.contactId, contactId), isNull(N.readAt)];
  if (ids !== "all") {
    if (!ids.length) return 0;
    conds.push(inArray(N.id, ids));
  }
  const rows = await db.update(N).set({ readAt: new Date() }).where(and(...conds)).returning({ id: N.id });
  return rows.length;
}
