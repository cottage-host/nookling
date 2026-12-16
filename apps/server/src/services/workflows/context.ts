import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { config } from "../../config.js";
import { publicUrl } from "../../lib/domains.js";
import { getSetting } from "../../lib/settings.js";
import { onlineAgentIds } from "../../lib/realtime.js";
import { OPEN_STATUSES } from "../status/core.js";
import { overallOf } from "../status/summary.js";
import { postUrl } from "../feedback/notify.js";
import type { Obj } from "./catalog.js";

/**
 * What a run is about. The engine stores only ids (`Refs`) and loads fresh rows before each
 * stretch of steps, so conditions see the conversation as it is now, not as it was when the
 * run started (a wait of a day changes a lot).
 */
export type Refs = Partial<Record<"conversationId" | "contactId" | "messageId" | "postId" | "commentId" | "entryId" | "incidentId" | "componentId" | "eventId" | "previousStatus", string | null>>;

type Row<T extends keyof typeof schema> = (typeof schema)[T] extends {
  $inferSelect: infer R;
}
  ? R
  : never;

export type Ctx = {
  refs: Refs;
  conversation?: Row<"conversations">;
  conversationTagIds?: string[];
  contact?: Row<"contacts">;
  company?: Row<"companies"> | null;
  message?: Row<"messages">;
  post?: Row<"posts">;
  postStatus?: Row<"postStatuses"> | null;
  comment?: Row<"postComments">;
  entry?: Row<"changelogEntries">;
  incident?: Row<"incidents">;
  incidentComponentIds?: string[];
  component?: Row<"statusComponents">;
  /** The custom event that started the run. */
  event?: Row<"contactEvents">;
  vars: Record<string, unknown>;
  workspace: { name: string; timezone: string };
  /** Computed once per load, only when a rule or placeholder asks. */
  statusPage?: { activeIncident: boolean; overall: string };
  now: Date;
};

export async function loadContext(refs: Refs, vars: Record<string, unknown> = {}): Promise<Ctx> {
  const ws = await getSetting("workspace");
  const ctx: Ctx = {
    refs,
    vars,
    workspace: { name: ws.name, timezone: ws.timezone || "UTC" },
    now: new Date(),
  };
  const [conversation, message, post, comment, entry, incident, component, event] = await Promise.all([
    refs.conversationId
      ? db.query.conversations.findFirst({
          where: eq(schema.conversations.id, refs.conversationId),
        })
      : undefined,
    refs.messageId
      ? db.query.messages.findFirst({
          where: eq(schema.messages.id, refs.messageId),
        })
      : undefined,
    refs.postId ? db.query.posts.findFirst({ where: eq(schema.posts.id, refs.postId) }) : undefined,
    refs.commentId
      ? db.query.postComments.findFirst({
          where: eq(schema.postComments.id, refs.commentId),
        })
      : undefined,
    refs.entryId
      ? db.query.changelogEntries.findFirst({
          where: eq(schema.changelogEntries.id, refs.entryId),
        })
      : undefined,
    refs.incidentId
      ? db.query.incidents.findFirst({
          where: eq(schema.incidents.id, refs.incidentId),
        })
      : undefined,
    refs.componentId
      ? db.query.statusComponents.findFirst({
          where: eq(schema.statusComponents.id, refs.componentId),
        })
      : undefined,
    refs.eventId ? db.query.contactEvents.findFirst({ where: eq(schema.contactEvents.id, refs.eventId) }) : undefined,
  ]);
  Object.assign(ctx, {
    conversation,
    message,
    post,
    comment,
    entry,
    incident,
    component,
    event,
  });
  const contactId = refs.contactId ?? conversation?.contactId ?? null;
  if (contactId) {
    ctx.contact = await db.query.contacts.findFirst({
      where: eq(schema.contacts.id, contactId),
    });
    if (ctx.contact) {
      const [link] = await db
        .select({ company: schema.companies })
        .from(schema.companyContacts)
        .innerJoin(schema.companies, eq(schema.companies.id, schema.companyContacts.companyId))
        .where(eq(schema.companyContacts.contactId, ctx.contact.id))
        .orderBy(desc(schema.companyContacts.isPrimary), desc(schema.companyContacts.createdAt))
        .limit(1);
      ctx.company = link?.company ?? null;
    }
  }
  if (conversation) {
    const tags = await db.select({ id: schema.conversationTags.tagId }).from(schema.conversationTags).where(eq(schema.conversationTags.conversationId, conversation.id));
    ctx.conversationTagIds = tags.map((t) => t.id);
  }
  if (post?.statusId)
    ctx.postStatus =
      (await db.query.postStatuses.findFirst({
        where: eq(schema.postStatuses.id, post.statusId),
      })) ?? null;
  if (incident) {
    const rows = await db.select({ id: schema.incidentComponents.componentId }).from(schema.incidentComponents).where(eq(schema.incidentComponents.incidentId, incident.id));
    ctx.incidentComponentIds = rows.map((r) => r.id);
  }
  return ctx;
}

/** Which objects this context actually has (a post from the portal has no conversation). */
export const has = (ctx: Ctx, o: Obj) =>
  o === "conversation"
    ? !!ctx.conversation
    : o === "contact"
      ? !!ctx.contact
      : o === "message"
        ? !!ctx.message
        : o === "post"
          ? !!ctx.post
          : o === "comment"
            ? !!ctx.comment
            : o === "entry"
              ? !!ctx.entry
              : o === "incident"
                ? !!ctx.incident
                : o === "event"
                  ? !!ctx.event
                  : o === "page"
                    ? !!pageOf(ctx)
                    : !!ctx.component;

/** The page a "visits a page" run is about (kept in the run's vars). */
export const pageOf = (ctx: Ctx) => {
  const p = ctx.vars.page as { url?: unknown; seconds?: unknown } | undefined;
  return p && typeof p.url === "string" ? { url: p.url, seconds: Number(p.seconds) || 0 } : null;
};

/** How often, and how recently, the contact did an event (by name, any case). */
async function eventStats(contactId: string, name: string) {
  const E = schema.contactEvents;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int`, last: sql<string | null>`max(${E.createdAt})` })
    .from(E)
    .where(and(eq(E.contactId, contactId), sql`lower(${E.name}) = ${name.trim().toLowerCase()}`));
  return { count: Number(row?.n ?? 0), last: row?.last ? new Date(row.last) : null };
}

async function statusPage(ctx: Ctx) {
  if (!ctx.statusPage) {
    const [open, comps] = await Promise.all([
      db
        .select({ id: schema.incidents.id })
        .from(schema.incidents)
        .where(and(eq(schema.incidents.isMaintenance, false), inArray(schema.incidents.status, OPEN_STATUSES)))
        .limit(1),
      db.select({ status: schema.statusComponents.status }).from(schema.statusComponents),
    ]);
    ctx.statusPage = {
      activeIncident: open.length > 0,
      overall: overallOf(comps.map((c) => c.status)),
    };
  }
  return ctx.statusPage;
}

/** Weekday (1 = Monday … 7 = Sunday) and hour in the workspace's time zone. */
export function localTime(now: Date, timezone: string) {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      weekday: "short",
      hour: "numeric",
      hourCycle: "h23",
    }).formatToParts(now);
    const wd = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
    const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
    return {
      weekday: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(wd) + 1,
      hour,
    };
  } catch {
    return {
      weekday: ((now.getUTCDay() + 6) % 7) + 1,
      hour: now.getUTCHours(),
    };
  }
}

const firstName = (name: string | null | undefined) => name?.trim().split(/\s+/)[0] ?? null;
const dollars = (cents: number | null | undefined) => (cents == null ? null : cents / 100);

/** A field's current value. Undefined when the run doesn't have the object it needs. */
export async function fieldValue(ctx: Ctx, key: string, attrKey?: string): Promise<unknown> {
  const c = ctx.conversation;
  const ct = ctx.contact;
  const p = ctx.post;
  switch (key) {
    case "conversation.channel":
      return c?.channel;
    case "conversation.status":
      return c?.status;
    case "conversation.priority":
      return c?.priority;
    case "conversation.assignee":
      return c ? c.assigneeId : undefined;
    case "conversation.team":
      return c ? c.teamAssigneeId : undefined;
    case "conversation.tags":
      return ctx.conversationTagIds;
    case "conversation.subject":
      return c ? (c.ticketTitle ?? c.subject) : undefined;
    case "conversation.rating":
      return c ? c.rating : undefined;
    case "conversation.is_ticket":
      return c ? Boolean(c.ticketTypeId) : undefined;
    case "conversation.ticket_type":
      return c ? c.ticketTypeId : undefined;
    case "conversation.ticket_state":
      return c ? c.ticketState : undefined;
    case "message.body":
      return ctx.message?.body;
    case "message.has_attachments":
      return ctx.message ? ctx.message.attachments.length > 0 : undefined;
    case "contact.name":
      return ct ? ct.name : undefined;
    case "contact.email":
      return ct ? ct.email : undefined;
    case "contact.email_domain":
      return ct ? (ct.email?.split("@")[1]?.toLowerCase() ?? null) : undefined;
    case "contact.type":
      return ct?.kind;
    case "contact.email_verified":
      return ct?.emailVerified;
    case "contact.attribute": {
      if (!ct || !attrKey) return undefined;
      const v = ct.attributes?.[attrKey];
      return v == null ? null : typeof v === "object" ? JSON.stringify(v) : String(v);
    }
    case "contact.event_count":
      if (!ct) return undefined;
      return attrKey?.trim() ? (await eventStats(ct.id, attrKey)).count : null;
    case "contact.days_since_event": {
      if (!ct) return undefined;
      const last = attrKey?.trim() ? (await eventStats(ct.id, attrKey)).last : null;
      return last ? Math.floor((ctx.now.getTime() - last.getTime()) / 86_400_000) : null;
    }
    case "contact.open_conversations": {
      if (!ct) return undefined;
      const C = schema.conversations;
      const [row] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(C)
        .where(and(eq(C.contactId, ct.id), eq(C.status, "open"), eq(C.spam, false), sql`${C.ticketCategory} is distinct from 'back_office'`, sql`${C.ticketCategory} is distinct from 'tracker'`));
      return Number(row?.n ?? 0);
    }
    case "event.name":
      return ctx.event?.name;
    case "event.metadata": {
      if (!ctx.event || !attrKey) return ctx.event ? null : undefined;
      const v = ctx.event.metadata?.[attrKey.trim()];
      return v == null ? null : typeof v === "object" ? JSON.stringify(v) : String(v);
    }
    case "page.url":
      return pageOf(ctx)?.url;
    case "team.online": {
      const online = new Set(onlineAgentIds());
      if (!online.size) return false;
      const users = await db.select({ id: schema.users.id, away: schema.users.away }).from(schema.users);
      return users.some((u) => online.has(u.id) && !u.away);
    }
    case "company.name":
      return ct ? (ctx.company?.name ?? null) : undefined;
    case "company.plan":
      return ct ? (ctx.company?.plan ?? null) : undefined;
    case "company.monthly_spend":
      return ct ? dollars(ctx.company?.monthlySpend) : undefined;
    case "company.size":
      return ct ? (ctx.company?.size ?? null) : undefined;
    case "post.board":
      return p?.boardId;
    case "post.status":
      return p ? p.statusId : undefined;
    case "post.votes":
      return p?.voteCount;
    case "post.comments":
      return p?.commentCount;
    case "post.title":
      return p?.title;
    case "post.body":
      return p?.body;
    case "post.tags":
      return p?.tags;
    case "post.owner":
      return p ? p.ownerId : undefined;
    case "post.from_conversation":
      return p ? Boolean(p.sourceConversationId) : undefined;
    case "comment.body":
      return ctx.comment?.body;
    case "comment.by_team":
      return ctx.comment ? Boolean(ctx.comment.authorUserId) : undefined;
    case "entry.title":
      return ctx.entry?.title;
    case "entry.categories":
      return ctx.entry?.categories;
    case "entry.linked_posts":
      return ctx.entry?.linkedPostIds.length;
    case "incident.impact":
      return ctx.incident?.impact;
    case "incident.status":
      return ctx.incident?.status;
    case "incident.maintenance":
      return ctx.incident?.isMaintenance;
    case "incident.automated":
      return ctx.incident?.automated;
    case "incident.components":
      return ctx.incidentComponentIds;
    case "component.id":
      return ctx.component?.id;
    case "component.status":
      return ctx.component?.status;
    case "component.previous_status":
      return ctx.component ? (ctx.refs.previousStatus ?? null) : undefined;
    case "status.active_incident":
      return (await statusPage(ctx)).activeIncident;
    case "status.overall":
      return (await statusPage(ctx)).overall;
    case "time.weekday":
      return String(localTime(ctx.now, ctx.workspace.timezone).weekday);
    case "time.hour":
      return localTime(ctx.now, ctx.workspace.timezone).hour;
    case "workflow.reply":
      return (ctx.vars.reply as string | undefined) ?? null;
    default:
      return undefined;
  }
}

/** Text for a placeholder, or null when there's nothing to put there. */
export async function placeholderValue(ctx: Ctx, key: string): Promise<string | null> {
  const str = (v: unknown) => (v == null || v === "" ? null : String(v));
  switch (key) {
    case "first_name":
    case "contact.first_name":
      return firstName(ctx.contact?.name);
    case "name":
      return str(ctx.contact?.name);
    case "conversation.number":
      return ctx.conversation ? `#${ctx.conversation.number}` : null;
    case "conversation.url":
      return ctx.conversation ? `${config.appUrl}/admin/inbox/all/${ctx.conversation.id}` : null;
    case "post.status":
      return str(ctx.postStatus?.name);
    case "post.url":
      return ctx.post ? postUrl(ctx.post.slug) : null;
    case "entry.url":
      return ctx.entry ? publicUrl("changelog", `/changelog/${ctx.entry.slug}`) : null;
    case "incident.title":
      return str(ctx.incident?.title);
    case "incident.url":
      return ctx.incident ? publicUrl("status", `/status/incidents/${ctx.incident.id}`) : null;
    case "component.name":
      return str(ctx.component?.name);
    case "status.url":
      return publicUrl("status", "/status");
    case "workspace.name":
      return ctx.workspace.name;
    case "incident.status":
    case "component.status": {
      const v = await fieldValue(ctx, key);
      return v == null ? null : String(v).replace(/_/g, " ");
    }
    default: {
      const v = await fieldValue(ctx, key);
      if (Array.isArray(v)) return v.length ? v.join(", ") : null;
      return str(v);
    }
  }
}

const PLACEHOLDER = /\{([a-z_]+(?:\.[a-z_]+)?)(?:\|([^{}]*))?\}/gi;

/**
 * Fill `{first_name|there}`-style placeholders, the same syntax as the messenger greeting.
 * The fallback can be text or another placeholder key ({conversation.subject|message.body}).
 * Unknown keys are left as typed, so a literal `{curly}` survives.
 */
export async function renderTemplate(ctx: Ctx, text: string): Promise<string> {
  const matches = [...text.matchAll(PLACEHOLDER)];
  if (!matches.length) return text;
  const values = await Promise.all(
    matches.map(async (m) => {
      const key = m[1]!.toLowerCase();
      const fallback = m[2];
      const known = KNOWN_KEYS.has(key);
      const v = known ? await placeholderValue(ctx, key) : null;
      if (v) return v;
      if (fallback === undefined) return known ? "" : m[0];
      const fb = fallback.trim().toLowerCase();
      if (KNOWN_KEYS.has(fb)) return (await placeholderValue(ctx, fb)) ?? "";
      return fallback;
    }),
  );
  let out = "";
  let last = 0;
  matches.forEach((m, i) => {
    out += text.slice(last, m.index) + values[i];
    last = m.index! + m[0].length;
  });
  out += text.slice(last);
  // A placeholder with nothing to show can leave "Hi , thanks" or doubled spaces behind.
  return out.replace(/ +([,.!?])/g, "$1").replace(/[ \t]{2,}/g, " ");
}

const KNOWN_KEYS = new Set([
  "first_name",
  "name",
  "contact.first_name",
  "contact.name",
  "contact.email",
  "contact.email_domain",
  "company.name",
  "company.plan",
  "conversation.number",
  "conversation.subject",
  "conversation.url",
  "conversation.rating",
  "message.body",
  "workflow.reply",
  "post.title",
  "post.status",
  "post.votes",
  "post.url",
  "comment.body",
  "entry.title",
  "entry.url",
  "incident.title",
  "incident.status",
  "incident.url",
  "component.name",
  "component.status",
  "status.url",
  "workspace.name",
  "event.name",
  "page.url",
]);
