/**
 * Provider-agnostic issue links: link/create/unlink, and the sync-back path shared by
 * webhooks and the poll fallback. When a linked issue changes state, linked feedback posts
 * move to the mapped status through the normal status-change path (so voters get the usual
 * emails and notifications), and linked conversations get an internal note when it closes.
 */
import { and, asc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { db, schema } from "../../../db/index.js";
import { config as appConfig } from "../../../config.js";
import { excerpt } from "../../../lib/markdown.js";
import type { User } from "../../../lib/auth.js";
import { changeStatus } from "../../../routes/feedback.js";
import { postUrl } from "../../feedback/notify.js";
import { addMessage } from "../../conversations.js";
import { contactDisplayName } from "../../contacts.js";
import { getProviderConfig, isConnected, providers, saveProviderConfig } from "./config.js";
import { IntegrationError, isFinal, PROVIDERS, type Issue, type IssueState, type ProviderId } from "./types.js";

const L = schema.issueLinks;
export type IssueLink = typeof L.$inferSelect;
export type LinkTarget = { postId: string; conversationId?: undefined } | { conversationId: string; postId?: undefined };

export const linkDTO = (l: IssueLink) => ({
  id: l.id,
  provider: l.provider,
  key: l.key,
  title: l.title,
  url: l.url,
  state: l.state,
  stateName: l.stateName,
  postId: l.postId,
  conversationId: l.conversationId,
  createdById: l.createdById,
  lastSyncedAt: l.lastSyncedAt,
  createdAt: l.createdAt,
});

const targetCond = (t: LinkTarget) => (t.postId ? eq(L.postId, t.postId) : eq(L.conversationId, t.conversationId!));

export async function listLinks(t: LinkTarget) {
  return db.select().from(L).where(targetCond(t)).orderBy(asc(L.createdAt));
}

/** Links for many posts at once (API serializers). */
export async function linksForPosts(postIds: string[]) {
  if (!postIds.length) return new Map<string, IssueLink[]>();
  const rows = await db.select().from(L).where(inArray(L.postId, postIds)).orderBy(asc(L.createdAt));
  const out = new Map<string, IssueLink[]>();
  for (const r of rows) out.set(r.postId!, [...(out.get(r.postId!) ?? []), r]);
  return out;
}

async function assertTarget(t: LinkTarget) {
  if (t.postId) {
    if (!(await db.query.posts.findFirst({ where: eq(schema.posts.id, t.postId), columns: { id: true } }))) throw new IntegrationError("Post not found", 404);
  } else if (!(await db.query.conversations.findFirst({ where: eq(schema.conversations.id, t.conversationId!), columns: { id: true } }))) {
    throw new IntegrationError("Conversation not found", 404);
  }
}

export async function connectedConfig(p: ProviderId) {
  const cfg = await getProviderConfig(p);
  if (!isConnected(cfg)) throw new IntegrationError(`${providers[p].label} isn't connected. An admin can connect it in Settings → Integrations.`);
  return cfg;
}

async function storeLink(p: ProviderId, issue: Issue, t: LinkTarget, userId: string) {
  const [row] = await db
    .insert(L)
    .values({ provider: p, externalId: issue.externalId, key: issue.key, title: issue.title, url: issue.url, state: issue.state, stateName: issue.stateName, postId: t.postId ?? null, conversationId: t.conversationId ?? null, createdById: userId, lastSyncedAt: new Date() })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new IntegrationError(`${issue.key} is already linked here.`, 409);
  return row;
}

export async function linkExisting(p: ProviderId, ref: string, t: LinkTarget, user: User) {
  await assertTarget(t);
  const cfg = await connectedConfig(p);
  const issue = await providers[p].resolve(cfg, ref);
  if (!issue) {
    throw new IntegrationError(
      p === "github"
        ? "Couldn't find that issue. Paste its URL or use owner/repo#123 (or #123 for the default repository)."
        : "Couldn't find that issue. Paste its URL or its identifier, like ENG-123.",
    );
  }
  return storeLink(p, issue, t, user.id);
}

export async function createAndLink(p: ProviderId, input: { title: string; body: string; target?: string }, t: LinkTarget, user: User) {
  await assertTarget(t);
  const cfg = await connectedConfig(p);
  const issue = await providers[p].create(cfg, { target: input.target ?? "", title: input.title, body: input.body });
  return storeLink(p, issue, t, user.id);
}

export async function unlink(id: string) {
  const [row] = await db.delete(L).where(eq(L.id, id)).returning();
  if (!row) throw new IntegrationError("Link not found", 404);
  return row;
}

/** Prefill for "Create issue": the post or conversation, with a link back. */
export async function issueDraft(t: LinkTarget) {
  if (t.postId) {
    const p = await db.query.posts.findFirst({ where: eq(schema.posts.id, t.postId) });
    if (!p) throw new IntegrationError("Post not found", 404);
    const votes = `${p.voteCount} ${p.voteCount === 1 ? "vote" : "votes"}`;
    return { title: p.title, body: `${p.body.trim() ? `${p.body.trim()}\n\n` : ""}---\nFeedback: [${p.title}](${postUrl(p.slug)}) · ${votes}` };
  }
  const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, t.conversationId!) });
  if (!conv) throw new IntegrationError("Conversation not found", 404);
  const [contact, first] = await Promise.all([
    conv.contactId ? db.query.contacts.findFirst({ where: eq(schema.contacts.id, conv.contactId) }) : undefined,
    db.query.messages.findFirst({
      where: and(eq(schema.messages.conversationId, conv.id), ne(schema.messages.authorType, "system"), eq(schema.messages.isNote, false)),
      orderBy: asc(schema.messages.createdAt),
    }),
  ]);
  const label = conv.ticketTypeId ? `Ticket #${conv.number}` : `Conversation #${conv.number}`;
  const title = conv.ticketTitle || conv.subject || (first?.body ? excerpt(first.body, 80) : label);
  const quote = first?.body ? `${excerpt(first.body, 1200).split("\n").map((l) => `> ${l}`).join("\n")}\n\n` : "";
  return { title, body: `${quote}---\nReported in [${label}](${appConfig.appUrl}/admin/inbox/all/${conv.id})${contact ? ` by ${contactDisplayName(contact)}` : ""}` };
}

/* ───────────── Sync back ───────────── */

/** Teammate the automatic status change is attributed to: whoever linked the issue, else the owner. */
async function actorFor(link: IssueLink): Promise<User | null> {
  if (link.createdById) {
    const u = await db.query.users.findFirst({ where: eq(schema.users.id, link.createdById) });
    if (u) return u;
  }
  return (await db.query.users.findFirst({ where: eq(schema.users.role, "owner") })) ?? null;
}

async function applyToPost(link: IssueLink, state: IssueState) {
  const cfg = await getProviderConfig(link.provider);
  const statusId = cfg.statusMap[state];
  if (!statusId || !link.postId) return;
  // "Completed" waits until every issue linked to the post is done.
  if (state === "completed") {
    const others = await db.select({ state: L.state }).from(L).where(and(eq(L.postId, link.postId), ne(L.id, link.id)));
    if (others.some((o) => !isFinal(o.state))) return;
  }
  const [post, status, actor] = await Promise.all([
    db.query.posts.findFirst({ where: eq(schema.posts.id, link.postId) }),
    db.query.postStatuses.findFirst({ where: eq(schema.postStatuses.id, statusId) }),
    actorFor(link),
  ]);
  if (!post || !status || !actor || post.statusId === status.id) return;
  await changeStatus(post, status, actor, { notify: true });
}

async function noteOnConversation(link: IssueLink, issue: Issue) {
  const cfg = await getProviderConfig(link.provider);
  if (!cfg.noteOnClose || !link.conversationId || !isFinal(issue.state)) return;
  const label = providers[link.provider].label;
  const body =
    issue.state === "completed"
      ? `[${issue.key}](${issue.url}) “${issue.title}” was ${issue.stateName === "Merged" ? "merged" : "completed"} in ${label}. Let the customer know it's done.`
      : `[${issue.key}](${issue.url}) “${issue.title}” was closed in ${label} without being completed (${issue.stateName}).`;
  await addMessage({ conversationId: link.conversationId, authorType: "bot", body, isNote: true, silent: true });
}

/**
 * Record a fresh copy of an issue on every link to it and run the side effects for links
 * whose state changed. The conditional update makes a webhook and a poll racing each other
 * apply the change once.
 */
export async function applyIssueUpdate(p: ProviderId, issue: Issue) {
  const links = await db.select().from(L).where(and(eq(L.provider, p), or(eq(L.externalId, issue.externalId), eq(L.key, issue.key))));
  let changed = 0;
  for (const link of links) {
    const fields = { title: issue.title, url: issue.url, key: issue.key, stateName: issue.stateName, lastSyncedAt: new Date() };
    if (link.state === issue.state) {
      await db.update(L).set(fields).where(eq(L.id, link.id));
      continue;
    }
    const [won] = await db.update(L).set({ ...fields, state: issue.state }).where(and(eq(L.id, link.id), eq(L.state, link.state))).returning();
    if (!won) continue;
    changed++;
    try {
      if (won.postId) await applyToPost(won, issue.state);
      if (won.conversationId) await noteOnConversation(won, issue);
    } catch (err) {
      console.error(`issue sync: side effects for ${issue.key} failed`, err);
    }
  }
  return { links: links.length, changed };
}

/** Poll fallback: re-read linked issues, least recently synced first. */
export async function pollProvider(p: ProviderId, limit = 100) {
  const cfg = await getProviderConfig(p);
  if (!isConnected(cfg)) return { checked: 0, changed: 0 };
  const rows = await db
    .selectDistinctOn([L.externalId], { externalId: L.externalId, key: L.key, at: L.lastSyncedAt })
    .from(L)
    .where(eq(L.provider, p))
    .orderBy(L.externalId, sql`${L.lastSyncedAt} asc nulls first`);
  rows.sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
  let checked = 0;
  let changed = 0;
  for (const r of rows.slice(0, limit)) {
    try {
      const issue = await providers[p].fetch(cfg, r);
      checked++;
      if (issue) changed += (await applyIssueUpdate(p, { ...issue, externalId: r.externalId })).changed;
      else await db.update(L).set({ lastSyncedAt: new Date() }).where(and(eq(L.provider, p), eq(L.externalId, r.externalId)));
    } catch (err) {
      // A bad token fails every call; stop this round and try again next time.
      console.error(`issue sync: ${p} ${r.key} failed:`, (err as Error).message);
      if (err instanceof IntegrationError && /rejected/.test(err.message)) break;
    }
  }
  await saveProviderConfig(p, { lastSyncAt: new Date().toISOString() });
  return { checked, changed };
}

let timer: NodeJS.Timeout | null = null;

/** Every 10 minutes (ISSUE_SYNC_INTERVAL_SECONDS), poll each connected provider that has polling on. */
export function startIssueSyncWorker() {
  if (timer) return;
  const every = Math.max(10, Number(process.env.ISSUE_SYNC_INTERVAL_SECONDS ?? 600)) * 1000;
  const tick = async () => {
    for (const p of PROVIDERS) {
      const cfg = await getProviderConfig(p);
      if (isConnected(cfg) && cfg.poll) await pollProvider(p);
    }
  };
  const run = () => void tick().catch((err) => console.error("issue sync failed", err));
  setTimeout(run, Math.min(every, 60_000)).unref?.();
  timer = setInterval(run, every);
  timer.unref?.();
}
