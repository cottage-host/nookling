import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { config } from "../../config.js";
import { publish } from "../../lib/realtime.js";
import { excerpt } from "../../lib/markdown.js";
import { addMessage, createConversation, updateConversation, type Actor } from "../conversations.js";
import { convertToTicket } from "../tickets.js";
import { queueEmail } from "../email.js";
import { pushToUsers } from "../push.js";
import { getInstall, isConnected } from "../integrations/slack/store.js";
import { postMessage } from "../integrations/slack/notify.js";
import { toMrkdwn } from "../integrations/slack/format.js";
import { changeStatus, createComment, insertPost } from "../../routes/feedback.js";
import { actionMeta } from "./catalog.js";
import { adopt, agentAvailable, takeOver } from "../ai/agent.js";
import { fieldValue, has, renderTemplate, type Ctx } from "./context.js";
import type { Step } from "./definition.js";

/** Who a run acts as. Teammate-only records (post comments, status changes) need a person. */
export type RunInfo = {
  workflowId: string;
  workflowName: string;
  runId: string;
  actorUserId: string | null;
};

export type ActionResult = {
  /** What happened, for the run log. */
  note: string;
  ok?: boolean;
  /** Stop here and resume later. */
  wait?: { kind: "time"; until: Date } | { kind: "reply" };
  /** End the run here (e.g. the person was skipped). */
  stop?: boolean;
};

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : Number.isFinite(Number(v)) && v !== "" && v != null ? Number(v) : d);

async function actingUser(info: RunInfo) {
  if (info.actorUserId) {
    const u = await db.query.users.findFirst({
      where: eq(schema.users.id, info.actorUserId),
    });
    if (u) return u;
  }
  return (
    (await db.query.users.findFirst({
      where: eq(schema.users.role, "owner"),
    })) ?? null
  );
}

const actor = (info: RunInfo): Actor => ({
  userId: null,
  workflow: info.workflowName,
});

async function reloadConversation(ctx: Ctx) {
  if (ctx.conversation)
    ctx.conversation =
      (await db.query.conversations.findFirst({
        where: eq(schema.conversations.id, ctx.conversation.id),
      })) ?? ctx.conversation;
}

export async function runAction(ctx: Ctx, step: Step, info: RunInfo): Promise<ActionResult> {
  const meta = actionMeta(step.type);
  if (!meta) return { ok: false, note: `Unknown step “${step.type}”` };
  const missing = meta.needs.find((o) => !has(ctx, o));
  if (missing) return { ok: false, note: `Skipped: this run has no ${missing}` };
  const p = step.params ?? {};
  const conv = ctx.conversation;
  const text = (v: unknown) => renderTemplate(ctx, str(v));

  switch (step.type) {
    /* ── Messages ── */
    case "send_message": {
      const body = (await text(p.body)).trim();
      if (!body) return { ok: false, note: "Skipped: the message is empty" };
      await addMessage({ conversationId: conv!.id, authorType: "bot", body });
      return { note: "Sent a message" };
    }
    case "start_conversation":
      return startConversation(ctx, p, text);
    case "reply_buttons": {
      const body = (await text(p.body)).trim();
      const labels = (step.buttons ?? []).map((b) => b.label.trim()).filter(Boolean);
      if (!labels.length) return { ok: false, note: "Skipped: no buttons" };
      await addMessage({
        conversationId: conv!.id,
        authorType: "bot",
        body: body || "Choose an option:",
        quickReplies: labels,
      });
      return {
        note: `Asked with ${labels.length} button${labels.length === 1 ? "" : "s"}`,
        wait: { kind: "reply" },
      };
    }
    case "collect_reply": {
      const body = (await text(p.body)).trim();
      if (body) await addMessage({ conversationId: conv!.id, authorType: "bot", body });
      return {
        note: "Waiting for the customer's reply",
        wait: { kind: "reply" },
      };
    }

    case "ai_agent":
      return takeOver(conv!.id);

    /* ── Conversation ── */
    case "add_note": {
      const body = (await text(p.body)).trim();
      if (!body) return { ok: false, note: "Skipped: the note is empty" };
      await addMessage({
        conversationId: conv!.id,
        authorType: "bot",
        body,
        isNote: true,
      });
      return { note: "Added a note" };
    }
    case "assign_teammate": {
      const userId = str(p.userId) || null;
      if (
        userId &&
        !(await db.query.users.findFirst({
          where: eq(schema.users.id, userId),
        }))
      )
        return { ok: false, note: "Skipped: that teammate no longer exists" };
      await updateConversation(conv!.id, { assigneeId: userId }, actor(info));
      return { note: userId ? "Assigned to a teammate" : "Unassigned" };
    }
    case "assign_team": {
      const teamId = str(p.teamId) || null;
      if (
        teamId &&
        !(await db.query.teams.findFirst({
          where: eq(schema.teams.id, teamId),
        }))
      )
        return { ok: false, note: "Skipped: that team no longer exists" };
      await updateConversation(conv!.id, { teamAssigneeId: teamId }, actor(info));
      return { note: teamId ? "Assigned to a team" : "Removed the team" };
    }
    case "tag_conversation":
    case "untag_conversation": {
      const tag = await db.query.tags.findFirst({
        where: eq(schema.tags.id, str(p.tagId)),
      });
      if (!tag) return { ok: false, note: "Skipped: that tag no longer exists" };
      if (step.type === "tag_conversation") await db.insert(schema.conversationTags).values({ conversationId: conv!.id, tagId: tag.id }).onConflictDoNothing();
      else await db.delete(schema.conversationTags).where(and(eq(schema.conversationTags.conversationId, conv!.id), eq(schema.conversationTags.tagId, tag.id)));
      const tags = await db
        .select({
          id: schema.tags.id,
          name: schema.tags.name,
          color: schema.tags.color,
        })
        .from(schema.conversationTags)
        .innerJoin(schema.tags, eq(schema.tags.id, schema.conversationTags.tagId))
        .where(eq(schema.conversationTags.conversationId, conv!.id));
      ctx.conversationTagIds = tags.map((t) => t.id);
      publish("team", {
        type: "conversation.updated",
        conversation: conv,
        tags,
      });
      return {
        note: `${step.type === "tag_conversation" ? "Tagged" : "Removed tag"} “${tag.name}”`,
      };
    }
    case "set_priority": {
      const priority = p.priority !== false;
      await updateConversation(conv!.id, { priority }, actor(info));
      return { note: priority ? "Marked as priority" : "Removed priority" };
    }
    case "snooze": {
      const minutes = Math.max(1, num(p.minutes, 1440));
      await updateConversation(
        conv!.id,
        {
          status: "snoozed",
          snoozedUntil: new Date(Date.now() + minutes * 60_000),
        },
        actor(info),
      );
      return { note: `Snoozed for ${formatMinutes(minutes)}` };
    }
    case "close":
      await updateConversation(conv!.id, { status: "closed" }, actor(info));
      return { note: "Closed the conversation" };
    case "reopen":
      await updateConversation(conv!.id, { status: "open" }, actor(info));
      return { note: "Reopened the conversation" };

    /* ── Tickets ── */
    case "convert_to_ticket": {
      if (conv!.ticketTypeId) return { note: "Skipped: it's already a ticket" };
      if (!conv!.contactId) return { ok: false, note: "Skipped: no customer on this conversation" };
      const type = await db.query.ticketTypes.findFirst({
        where: eq(schema.ticketTypes.id, str(p.ticketTypeId)),
      });
      if (!type || type.archived)
        return {
          ok: false,
          note: "Skipped: that ticket type is gone or archived",
        };
      if (type.category !== "customer")
        return {
          ok: false,
          note: "Skipped: conversations can only become customer tickets",
        };
      const updated = await convertToTicket(
        conv!,
        type,
        {
          title: conv!.subject ?? (ctx.message ? excerpt(ctx.message.body, 80) : null),
        },
        null,
        { requireAll: false, workflow: info.workflowName },
      );
      publish("team", { type: "conversation.updated", conversation: updated });
      await reloadConversation(ctx);
      return { note: `Converted to a ${type.name} ticket` };
    }
    case "set_ticket_state": {
      if (!conv!.ticketTypeId) return { note: "Skipped: not a ticket" };
      const state = str(p.state) as "submitted" | "in_progress" | "waiting_on_customer" | "resolved";
      await updateConversation(conv!.id, { ticketState: state }, actor(info));
      return { note: `Moved the ticket to ${state.replace(/_/g, " ")}` };
    }

    /* ── People ── */
    case "set_contact_attribute": {
      const key = str(p.key).trim();
      if (!key) return { ok: false, note: "Skipped: no attribute name" };
      const value = (await text(p.value)).trim();
      const attributes = { ...(ctx.contact!.attributes ?? {}) };
      if (value) attributes[key] = value;
      else delete attributes[key];
      await db.update(schema.contacts).set({ attributes }).where(eq(schema.contacts.id, ctx.contact!.id));
      ctx.contact = { ...ctx.contact!, attributes };
      return { note: value ? `Set ${key}` : `Cleared ${key}` };
    }

    /* ── Feedback ── */
    case "create_post": {
      const board = await db.query.boards.findFirst({
        where: eq(schema.boards.id, str(p.boardId)),
      });
      if (!board) return { ok: false, note: "Skipped: that board no longer exists" };
      const existing = await db.query.posts.findFirst({
        where: eq(schema.posts.sourceConversationId, conv!.id),
        columns: { id: true },
      });
      if (existing)
        return {
          note: "Skipped: a post was already created from this conversation",
        };
      const title = excerpt((await text(p.title || "{conversation.subject|message.body}")).replace(/\s+/g, " ").trim(), 200);
      if (title.length < 3) return { ok: false, note: "Skipped: the title came out empty" };
      const body = ctx.message && ctx.message.body.trim() !== title ? ctx.message.body : "";
      const post = await insertPost({
        boardId: board.id,
        title,
        body,
        authorContactId: conv!.contactId,
        authorUserId: null,
        approved: true,
        sourceConversationId: conv!.id,
      });
      ctx.post = post;
      ctx.refs.postId = post.id;
      return { note: `Created feedback post “${title}”` };
    }
    case "set_post_status":
      return setPostStatus(ctx, [ctx.post!.id], p, info);
    case "comment_on_post": {
      const body = (await text(p.body)).trim();
      if (!body) return { ok: false, note: "Skipped: the comment is empty" };
      const user = await actingUser(info);
      await createComment(ctx.post!, {
        body,
        isInternal: p.internal === true,
        user,
        contact: null,
      });
      return {
        note: p.internal === true ? "Added an internal comment" : "Commented on the post",
      };
    }
    case "set_post_owner": {
      const userId = str(p.userId) || null;
      await db.update(schema.posts).set({ ownerId: userId }).where(eq(schema.posts.id, ctx.post!.id));
      return { note: userId ? "Set the post owner" : "Cleared the post owner" };
    }
    case "tag_post": {
      const tag = str(p.tag).trim();
      if (!tag) return { ok: false, note: "Skipped: no tag" };
      const tags = [...new Set([...ctx.post!.tags, tag])];
      await db.update(schema.posts).set({ tags }).where(eq(schema.posts.id, ctx.post!.id));
      ctx.post = { ...ctx.post!, tags };
      return { note: `Tagged the post “${tag}”` };
    }
    case "reply_to_source_conversation": {
      const id = ctx.post!.sourceConversationId;
      if (!id) return { note: "Skipped: the post didn't come from a conversation" };
      const source = await db.query.conversations.findFirst({
        where: eq(schema.conversations.id, id),
      });
      if (!source) return { ok: false, note: "Skipped: the conversation was deleted" };
      const body = (await text(p.body)).trim();
      if (!body) return { ok: false, note: "Skipped: the message is empty" };
      await addMessage({ conversationId: source.id, authorType: "bot", body });
      return { note: `Replied in conversation #${source.number}` };
    }

    /* ── Changelog ── */
    case "set_linked_posts_status":
      return setPostStatus(ctx, ctx.entry!.linkedPostIds, p, info);
    case "comment_on_linked_posts": {
      const body = (await text(p.body)).trim();
      if (!body) return { ok: false, note: "Skipped: the comment is empty" };
      const ids = ctx.entry!.linkedPostIds;
      if (!ids.length) return { note: "Skipped: no linked posts" };
      const user = await actingUser(info);
      const posts = await db.select().from(schema.posts).where(inArray(schema.posts.id, ids));
      for (const post of posts)
        await createComment(post, {
          body,
          isInternal: false,
          user,
          contact: null,
        });
      return {
        note: `Commented on ${posts.length} post${posts.length === 1 ? "" : "s"}`,
      };
    }

    /* ── Notify ── */
    case "notify_teammate": {
      const userId = str(p.userId) || conv?.assigneeId || ctx.post?.ownerId || null;
      const user = userId ? await db.query.users.findFirst({ where: eq(schema.users.id, userId) }) : null;
      if (!user) return { note: "Skipped: no teammate to notify (nobody assigned)" };
      const subject = (await text(p.subject)).trim() || info.workflowName;
      const body = (await text(p.body)).trim();
      const url = conv ? `/admin/inbox/all/${conv.id}` : ctx.post ? `/admin/feedback?post=${ctx.post.id}` : "/admin";
      await queueEmail({
        to: user.email,
        subject,
        markdown: `${body}\n\n[Open in Nookling](${config.appUrl}${url})`,
      });
      await pushToUsers([user.id], {
        title: subject,
        body: excerpt(body, 140),
        url,
        tag: `workflow:${info.runId}`,
      }).catch(() => {});
      return { note: `Notified ${user.name}` };
    }
    case "send_email": {
      const to = (await text(p.to)).trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { ok: false, note: "Skipped: not a valid email address" };
      await queueEmail({
        to,
        subject: (await text(p.subject)).trim() || info.workflowName,
        markdown: (await text(p.body)).trim(),
      });
      return { note: `Emailed ${to}` };
    }
    case "slack_message": {
      const install = await getInstall();
      if (!isConnected(install)) return { ok: false, note: "Skipped: Slack isn't connected" };
      const body = (await text(p.body)).trim();
      if (!body) return { ok: false, note: "Skipped: the message is empty" };
      await postMessage(install, {
        channel: str(p.channelId),
        text: toMrkdwn(body),
      });
      return { note: "Posted to Slack" };
    }
    case "webhook": {
      const url = str(p.url).trim();
      if (!/^https?:\/\//i.test(url))
        return {
          ok: false,
          note: "Skipped: the URL must start with http:// or https://",
        };
      const payload = {
        type: "workflow.webhook",
        workflow: { id: info.workflowId, name: info.workflowName },
        run_id: info.runId,
        sent_at: new Date().toISOString(),
        data: {
          conversation_id: ctx.conversation?.id ?? null,
          contact: ctx.contact
            ? {
                id: ctx.contact.id,
                name: ctx.contact.name,
                email: ctx.contact.email,
                external_id: ctx.contact.externalId,
              }
            : null,
          post_id: ctx.post?.id ?? null,
          entry_id: ctx.entry?.id ?? null,
          incident_id: ctx.incident?.id ?? null,
          component_id: ctx.component?.id ?? null,
          reply: ctx.vars.reply ?? null,
        },
      };
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "Nookling-Workflows",
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10_000),
        });
        return res.ok ? { note: `Webhook answered ${res.status}` } : { ok: false, note: `Webhook answered ${res.status}` };
      } catch (err) {
        return { ok: false, note: `Webhook failed: ${(err as Error).message}` };
      }
    }

    /* ── Flow ── */
    case "wait": {
      const minutes = Math.max(1, num(p.minutes, 60));
      return {
        note: `Waiting ${formatMinutes(minutes)}`,
        wait: { kind: "time", until: new Date(Date.now() + minutes * 60_000) },
      };
    }
    default:
      return { ok: false, note: `Step “${meta.label}” isn't handled here` };
  }
}

async function setPostStatus(ctx: Ctx, postIds: string[], p: Record<string, unknown>, info: RunInfo): Promise<ActionResult> {
  const status = await db.query.postStatuses.findFirst({
    where: eq(schema.postStatuses.id, str(p.statusId)),
  });
  if (!status) return { ok: false, note: "Skipped: that status no longer exists" };
  if (!postIds.length) return { note: "Skipped: no posts" };
  const user = await actingUser(info);
  if (!user) return { ok: false, note: "Skipped: no teammate to act as" };
  const message = (await renderTemplate(ctx, str(p.message))).trim();
  const posts = await db.select().from(schema.posts).where(inArray(schema.posts.id, postIds));
  let changed = 0;
  for (const post of posts)
    if (
      await changeStatus(post, status, user, {
        message,
        notify: p.notify !== false,
      })
    )
      changed++;
  return {
    note: changed ? `Marked ${changed} post${changed === 1 ? "" : "s"} as ${status.name}` : `Already ${status.name}`,
  };
}

export function formatMinutes(m: number) {
  if (m % 1440 === 0) return `${m / 1440} day${m === 1440 ? "" : "s"}`;
  if (m % 60 === 0) return `${m / 60} hour${m === 60 ? "" : "s"}`;
  return `${m} minute${m === 1 ? "" : "s"}`;
}

/**
 * Outbound: open a messenger conversation with the person, the first message from the workspace,
 * a teammate or the AI agent. The run carries on in it, so later steps (buttons, assign, Let
 * Ollie answer) work as in any conversation.
 */
async function startConversation(ctx: Ctx, p: Record<string, unknown>, text: (v: unknown) => Promise<string>): Promise<ActionResult> {
  const contact = ctx.contact!;
  if (contact.blocked) return { ok: false, stop: true, note: "Skipped: this person is blocked" };
  if (p.skipIfOpen !== false && Number(await fieldValue(ctx, "contact.open_conversations")) > 0)
    return { ok: false, stop: true, note: "Skipped: they already have an open conversation" };
  const body = (await text(p.body)).trim();
  if (!body) return { ok: false, stop: true, note: "Skipped: the message is empty" };

  let from = str(p.from) || "workspace";
  let note = "";
  let userId: string | null = null;
  if (from === "teammate") {
    userId = str(p.userId) || null;
    const user = userId ? await db.query.users.findFirst({ where: eq(schema.users.id, userId) }) : null;
    if (!user) {
      from = "workspace";
      note = " (that teammate no longer exists, so it's from the workspace)";
    }
  } else if (from === "ai" && !(await agentAvailable())) {
    from = "workspace";
    note = " (Ollie is off, so it's from the workspace)";
  }

  const conv = await createConversation({ contactId: contact.id, channel: "chat", assigneeId: from === "teammate" ? userId : null });
  ctx.conversation = conv;
  ctx.conversationTagIds = [];
  ctx.refs.conversationId = conv.id;
  if (from === "ai") await adopt(conv.id);
  await addMessage({
    conversationId: conv.id,
    authorType: from === "teammate" ? "agent" : "bot",
    authorUserId: from === "teammate" ? userId : null,
    body,
    ai: from === "ai",
  });
  ctx.conversation = (await db.query.conversations.findFirst({ where: eq(schema.conversations.id, conv.id) })) ?? conv;
  // The messenger opens on it, if it's on screen; otherwise the message waits there, unread.
  if (str(p.display || "open") === "open") publish(`contact:${contact.id}`, { type: "messenger.open", conversationId: conv.id });
  return { note: `Started conversation #${conv.number}${note}` };
}
