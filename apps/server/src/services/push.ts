import { generateVAPIDKeys, sendNotification } from "web-push";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { isOnScreen, subscribe, type RealtimeEvent } from "../lib/realtime.js";

/**
 * Web push for team members: the installed admin app on a phone (iOS 16.4+, Android) or a
 * desktop browser. It follows the admin's own in-app alerts (inbox/effects.ts): a customer
 * message pings the assignee, or everyone who isn't away when it's unassigned; an @mention
 * pings the people mentioned. Nobody is pushed while they have the admin on screen.
 */

type Vapid = { publicKey: string; privateKey: string };
const VAPID_KEY = "push"; // settings row; deliberately not in lib/settings defaults, so no API returns it

let vapid: Vapid | null = null;

/** The workspace's VAPID key pair, created on first use. */
export async function getVapid(): Promise<Vapid> {
  if (vapid) return vapid;
  const row = await db.query.settings.findFirst({ where: eq(schema.settings.key, VAPID_KEY) });
  const stored = row?.value as Partial<Vapid> | undefined;
  if (stored?.publicKey && stored.privateKey) vapid = { publicKey: stored.publicKey, privateKey: stored.privateKey };
  else {
    const keys = generateVAPIDKeys();
    vapid = { publicKey: keys.publicKey, privateKey: keys.privateKey };
    await db.insert(schema.settings).values({ key: VAPID_KEY, value: vapid }).onConflictDoNothing();
    // Another process may have won the race: use whatever is stored.
    const again = await db.query.settings.findFirst({ where: eq(schema.settings.key, VAPID_KEY) });
    vapid = (again?.value as Vapid) ?? vapid;
  }
  return vapid;
}

/** Push services want a contact for the sender: the app's https URL, else a placeholder address. */
function subject() {
  if (config.appUrl.startsWith("https://")) return config.appUrl;
  const host = new URL(config.appUrl).hostname;
  return `mailto:push@${host.includes(".") ? host : "example.invalid"}`;
}

export type PushPayload = { title: string; body: string; url: string; tag?: string };

/** Send to every device of these users. Gone subscriptions (404/410) are removed. */
export async function pushToUsers(userIds: string[], payload: PushPayload) {
  if (!userIds.length) return;
  const subs = await db.select().from(schema.pushSubscriptions).where(inArray(schema.pushSubscriptions.userId, userIds));
  if (!subs.length) return;
  const keys = await getVapid();
  const options = { vapidDetails: { subject: subject(), publicKey: keys.publicKey, privateKey: keys.privateKey }, TTL: 60 * 60 * 12, urgency: "high" as const };
  await Promise.all(
    subs.map(async (s) => {
      try {
        await sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), options);
        await db.update(schema.pushSubscriptions).set({ lastUsedAt: new Date() }).where(eq(schema.pushSubscriptions.id, s.id));
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) await db.delete(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, s.id));
        else console.warn("push failed", status ?? (err as Error).message);
      }
    }),
  );
}

const plain = (md: string) =>
  md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "[Image]")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#~]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);

type MessageEvent = {
  message: { author: { type: string; name: string }; body: string; isNote: boolean; attachments?: unknown[] };
  conversation: { id: string; assigneeId: string | null; spam?: boolean };
};

async function onTeamEvent(e: RealtimeEvent) {
  if (e.type === "message.created") {
    const { message: msg, conversation: conv } = e as unknown as MessageEvent;
    if (!conv || msg.author.type !== "contact" || msg.isNote || conv.spam) return;
    let ids: string[];
    if (conv.assigneeId) ids = [conv.assigneeId];
    else ids = (await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.away, false))).map((u) => u.id);
    await pushToUsers(
      ids.filter((id) => !isOnScreen(id)),
      { title: msg.author.name, body: plain(msg.body) || "Sent an attachment", url: `/admin/inbox/${conv.assigneeId ? "mine" : "unassigned"}/${conv.id}`, tag: conv.id },
    );
  }
  if (e.type === "mention") {
    const ids = ((e.userIds as string[]) ?? []).filter((id) => !isOnScreen(id));
    const by = (e.by as { name?: string } | undefined)?.name ?? "A teammate";
    const convId = String(e.conversationId);
    await pushToUsers(ids, { title: `${by} mentioned you`, body: String(e.excerpt ?? ""), url: `/admin/inbox/mentions/${convId}`, tag: `mention:${convId}` });
  }
}

/** Listen to team events for the life of the process. */
export function startPushDispatcher() {
  subscribe("team", (e) => {
    if (e.type !== "message.created" && e.type !== "mention") return;
    onTeamEvent(e).catch((err) => console.error("push dispatch failed", err));
  });
}

/** Save (or move to this user) a browser's subscription. */
export async function saveSubscription(userId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, userAgent: string | null) {
  await db
    .insert(schema.pushSubscriptions)
    .values({ userId, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent })
    .onConflictDoUpdate({ target: schema.pushSubscriptions.endpoint, set: { userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent } });
}

export async function removeSubscription(userId: string, endpoint: string) {
  await db.delete(schema.pushSubscriptions).where(and(eq(schema.pushSubscriptions.userId, userId), eq(schema.pushSubscriptions.endpoint, endpoint)));
}
