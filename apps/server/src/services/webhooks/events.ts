import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { commentJSON, componentJSON, contactJSON, conversationJSON, entryJSON, entryState, incidentJSON, postJSON, teammateJSON, ticketJSON } from "../api/serializers.js";

/**
 * Outgoing webhook events. Modules call `emitEvent(type, () => data)` after a
 * change; it never blocks or fails the request: endpoints are looked up and
 * deliveries queued on the next tick, and the data loader only runs when at
 * least one active endpoint subscribes to the event.
 */

export const EVENT_TYPES = {
  "contact.created": "A contact was created (messenger, email, portal, import or API).",
  "company.created": "A company was created (messenger identify, API or the team).",
  "company.updated": "A company's name, plan, monthly spend, size, website or custom attributes changed.",
  "conversation.created": "A new conversation was started.",
  "conversation.message_created": "A reply was added to a conversation by a contact, teammate or bot (not notes).",
  "conversation.note_created": "A teammate added an internal note.",
  "conversation.assigned": "A conversation was assigned to a teammate or unassigned.",
  "conversation.closed": "A conversation was closed.",
  "conversation.reopened": "A closed or snoozed conversation was reopened.",
  "ticket.created": "A ticket was created or a conversation was converted to a ticket.",
  "ticket.state_changed": "A ticket moved to another state.",
  "feedback.post_created": "A feedback post was submitted.",
  "feedback.post_status_changed": "A feedback post's status changed.",
  "feedback.post_voted": "Someone voted on a feedback post.",
  "feedback.comment_created": "A comment was added to a feedback post.",
  "changelog.entry_published": "A changelog entry went live.",
  "status.incident_created": "An incident or scheduled maintenance was created.",
  "status.incident_updated": "An update was posted to an open incident.",
  "status.incident_resolved": "An incident was resolved or a maintenance completed.",
  "status.component_status_changed": "A status page component changed status.",
} as const;

export type EventType = keyof typeof EVENT_TYPES | "webhook.test";
export const ALL_EVENTS = Object.keys(EVENT_TYPES) as (keyof typeof EVENT_TYPES)[];

export const newEventId = () => `evt_${randomBytes(12).toString("base64url")}`;

type Loader = () => Promise<Record<string, unknown> | null> | Record<string, unknown> | null;

/** Listeners the delivery worker registers so new deliveries go out right away. */
let onQueued: (() => void) | null = null;
export const setDeliveryKick = (fn: () => void) => void (onQueued = fn);

export const subscribes = (events: string[], type: string) => events.includes("*") || events.includes(type);

/** Queue `type` for every active endpoint that subscribes to it. Fire-and-forget. */
export function emitEvent(type: EventType, load: Loader) {
  setImmediate(() => {
    enqueue(type, load).catch((err) => console.error(`webhook event ${type} failed`, err));
  });
}

/**
 * In-process subscribers (e.g. the Slack integration). They get the same data
 * as webhook endpoints, loaded once per event. `wants` must be cheap and sync;
 * `handle` runs detached and its errors are only logged.
 */
type Listener = { wants: (type: EventType) => boolean; handle: (type: EventType, data: Record<string, unknown>) => void | Promise<void> };
const listeners: Listener[] = [];
export const onEvent = (l: Listener) => void listeners.push(l);

async function enqueue(type: EventType, load: Loader) {
  const endpoints = (await db.select().from(schema.webhookEndpoints).where(eq(schema.webhookEndpoints.active, true))).filter((e) => subscribes(e.events, type));
  const local = listeners.filter((l) => l.wants(type));
  if (!endpoints.length && !local.length) return;
  const data = await load();
  if (!data) return;
  for (const l of local) Promise.resolve().then(() => l.handle(type, data)).catch((err) => console.error(`event listener for ${type} failed`, err));
  if (!endpoints.length) return;
  const eventId = newEventId();
  const payload = { id: eventId, type, created_at: new Date().toISOString(), data };
  await db.insert(schema.webhookDeliveries).values(
    endpoints.map((e) => ({ endpointId: e.id, eventId, event: type, payload, nextAttemptAt: new Date() })),
  );
  onQueued?.();
}

/* ───────────── Small helpers used by other modules (one-line call sites) ───────────── */

const loadConversation = async (id: string) => db.query.conversations.findFirst({ where: eq(schema.conversations.id, id) });

export function emitContactCreated(contactId: string) {
  emitEvent("contact.created", async () => {
    const c = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, contactId) });
    return c ? { contact: contactJSON(c) } : null;
  });
}

export function emitConversationCreated(conversationId: string) {
  emitEvent("conversation.created", async () => {
    const conv = await loadConversation(conversationId);
    return conv && !conv.spam ? { conversation: await conversationJSON(conv) } : null;
  });
}

export function emitTicketCreated(conversationId: string) {
  emitEvent("ticket.created", async () => {
    const conv = await loadConversation(conversationId);
    return conv ? { ticket: await ticketJSON(conv) } : null;
  });
}

type Conv = typeof schema.conversations.$inferSelect;

/**
 * Called by updateConversation with the row before, the row after and the
 * columns that actually changed.
 */
export function emitConversationChanges(before: Conv, after: Conv, patch: Partial<Conv>) {
  const reload = async () => (await loadConversation(after.id)) ?? after;
  if (patch.assigneeId !== undefined && patch.assigneeId !== before.assigneeId) {
    emitEvent("conversation.assigned", async () => {
      const assignee = patch.assigneeId ? await db.query.users.findFirst({ where: eq(schema.users.id, patch.assigneeId) }) : null;
      return { conversation: await conversationJSON(await reload()), assignee: assignee ? teammateJSON(assignee) : null, previous_assignee_id: before.assigneeId };
    });
  }
  // Marking as spam closes silently; it isn't a "closed" event.
  if (patch.spam === undefined && patch.status && patch.status !== before.status) {
    if (patch.status === "closed") emitEvent("conversation.closed", async () => ({ conversation: await conversationJSON(await reload()) }));
    if (patch.status === "open") emitEvent("conversation.reopened", async () => ({ conversation: await conversationJSON(await reload()), previous_status: before.status }));
  }
  if (after.ticketTypeId && patch.ticketState && patch.ticketState !== before.ticketState) emitTicketStateChanged(after.id, before.ticketState);
}

export function emitTicketStateChanged(conversationId: string, previous: string | null) {
  emitEvent("ticket.state_changed", async () => {
    const conv = await loadConversation(conversationId);
    return conv ? { ticket: await ticketJSON(conv), previous_state: previous } : null;
  });
}

/* ───────────── Feedback, changelog, status ───────────── */

const loadPost = (id: string) => db.query.posts.findFirst({ where: eq(schema.posts.id, id) });

export function emitPostCreated(postId: string) {
  emitEvent("feedback.post_created", async () => {
    const p = await loadPost(postId);
    return p ? { post: await postJSON(p) } : null;
  });
}

export function emitPostStatusChanged(postId: string, previousStatusId: string | null) {
  emitEvent("feedback.post_status_changed", async () => {
    const p = await loadPost(postId);
    if (!p) return null;
    const prev = previousStatusId ? await db.query.postStatuses.findFirst({ where: eq(schema.postStatuses.id, previousStatusId) }) : null;
    return { post: await postJSON(p), previous_status: prev ? { id: prev.id, name: prev.name, color: prev.color, category: prev.category } : null };
  });
}

export function emitPostVoted(postId: string, contactId: string) {
  emitEvent("feedback.post_voted", async () => {
    const [p, c] = await Promise.all([loadPost(postId), db.query.contacts.findFirst({ where: eq(schema.contacts.id, contactId) })]);
    return p ? { post: await postJSON(p), voter: c ? contactJSON(c) : null } : null;
  });
}

export function emitCommentCreated(commentId: string) {
  emitEvent("feedback.comment_created", async () => {
    const m = await db.query.postComments.findFirst({ where: eq(schema.postComments.id, commentId) });
    const p = m ? await loadPost(m.postId) : null;
    return m && p ? { post: await postJSON(p), comment: await commentJSON(m) } : null;
  });
}

/** Entry id → publishedAt already announced (a save and the scheduler may both see the same go-live). */
const announcedEntries = new Map<string, number>();

export function emitEntryPublished(entryId: string) {
  emitEvent("changelog.entry_published", async () => {
    const e = await db.query.changelogEntries.findFirst({ where: eq(schema.changelogEntries.id, entryId) });
    if (!e || entryState(e) !== "published") return null;
    const at = e.publishedAt!.getTime();
    if (announcedEntries.get(e.id) === at) return null;
    announcedEntries.set(e.id, at);
    if (announcedEntries.size > 1000) announcedEntries.delete(announcedEntries.keys().next().value!);
    return { entry: entryJSON(e) };
  });
}

/** Emit when an entry save made it live (not for drafts or future-scheduled entries). */
export function emitEntryIfWentLive(before: { status: string; publishedAt: Date | null } | null, after: typeof schema.changelogEntries.$inferSelect) {
  const live = (e: { status: string; publishedAt: Date | null } | null) => Boolean(e && e.status === "published" && e.publishedAt && e.publishedAt.getTime() <= Date.now());
  if (live(after) && !live(before)) emitEntryPublished(after.id);
}

export function emitIncident(type: "status.incident_created" | "status.incident_updated" | "status.incident_resolved", incidentId: string) {
  emitEvent(type, async () => {
    const i = await db.query.incidents.findFirst({ where: eq(schema.incidents.id, incidentId) });
    return i ? { incident: await incidentJSON(i) } : null;
  });
}

export function emitComponentStatusChanged(componentId: string, previous: string) {
  emitEvent("status.component_status_changed", async () => {
    const c = await db.query.statusComponents.findFirst({ where: eq(schema.statusComponents.id, componentId) });
    return c && c.status !== previous ? { component: componentJSON(c), previous_status: previous } : null;
  });
}
