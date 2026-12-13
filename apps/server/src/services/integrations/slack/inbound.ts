import { createHmac } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../../../db/index.js";
import { safeEqual } from "../../../lib/crypto.js";
import { addMessage, updateConversation } from "../../conversations.js";
import { respondTo, slackCall } from "./api.js";
import { fromMrkdwn, mentionedUserIds } from "./format.js";
import { fromSlack, refreshConversationRoot } from "./notify.js";
import { getInstall, isConnected, recordError, saveInstall } from "./store.js";

/**
 * Incoming side: Events API (thread replies → customer replies) and
 * interactivity (buttons on new-conversation messages).
 */

/** Slack v0 request signature with a 5-minute replay window. */
export function verifySlackSignature(signingSecret: string, timestamp: string | undefined, signature: string | undefined, rawBody: string, now = Date.now()) {
  if (!signingSecret || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > 300) return false;
  const expected = `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`;
  return safeEqual(expected, signature);
}

/* ── Slack user → Nookling teammate (by email; users:read.email) ── */

const userCache = new Map<string, { at: number; email: string | null; name: string | null }>();

async function slackProfile(token: string, slackUserId: string) {
  const hit = userCache.get(slackUserId);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit;
  const res = await slackCall<{ user: { name?: string; real_name?: string; profile?: { email?: string; real_name?: string } } }>(
    "users.info",
    { user: slackUserId },
    { token, form: true },
  );
  const entry = { at: Date.now(), email: res.user.profile?.email?.toLowerCase() ?? null, name: res.user.profile?.real_name || res.user.real_name || res.user.name || null };
  userCache.set(slackUserId, entry);
  if (userCache.size > 500) userCache.delete(userCache.keys().next().value!);
  return entry;
}

export async function teammateForSlackUser(token: string, slackUserId: string) {
  const profile = await slackProfile(token, slackUserId);
  if (!profile.email) return { user: null, email: null };
  const user = await db.query.users.findFirst({ where: sql`lower(${schema.users.email}) = ${profile.email}` });
  return { user: user ?? null, email: profile.email };
}

const notLinked = (email: string | null) =>
  email
    ? `Your reply wasn't sent: no Nookling teammate uses ${email}. Ask an admin to invite that address, or reply from the inbox.`
    : "Your reply wasn't sent: Nookling couldn't read your Slack email address. Reply from the inbox instead.";

/* ── Events API ── */

const seenEvents = new Map<string, number>();
function firstTime(eventId: string | undefined) {
  if (!eventId) return true;
  if (seenEvents.has(eventId)) return false;
  seenEvents.set(eventId, Date.now());
  if (seenEvents.size > 2000) seenEvents.delete(seenEvents.keys().next().value!);
  return true;
}

type SlackMessageEvent = {
  type: string;
  subtype?: string;
  user?: string;
  bot_id?: string;
  app_id?: string;
  text?: string;
  ts: string;
  thread_ts?: string;
  channel: string;
  files?: unknown[];
};

export async function handleEventCallback(body: { team_id?: string; api_app_id?: string; event_id?: string; event?: SlackMessageEvent }) {
  if (!firstTime(body.event_id)) return;
  const install = await getInstall();
  if (!isConnected(install) || !body.event) return;
  if (install.teamId && body.team_id && body.team_id !== install.teamId) return;
  const ev = body.event;

  if (ev.type === "app_uninstalled" || ev.type === "tokens_revoked") {
    await saveInstall({ botToken: null, lastError: "The app was uninstalled from Slack", lastErrorAt: new Date() });
    return;
  }
  if (ev.type !== "message") return;
  // Only plain human messages in a thread; bots (including us) are ignored to avoid loops.
  if (ev.bot_id || !ev.user || ev.user === install.botUserId) return;
  if (ev.subtype && ev.subtype !== "thread_broadcast" && ev.subtype !== "file_share") return;
  if (!ev.thread_ts || ev.thread_ts === ev.ts) return;

  const thread = await db.query.slackMessages.findFirst({
    where: and(eq(schema.slackMessages.kind, "conversation"), eq(schema.slackMessages.channelId, ev.channel), eq(schema.slackMessages.ts, ev.thread_ts)),
  });
  if (!thread) return;

  const ephemeral = (text: string) =>
    slackCall("chat.postEphemeral", { channel: ev.channel, user: ev.user, thread_ts: ev.thread_ts, text }, { token: install.botToken }).catch(recordError);

  const { user, email } = await teammateForSlackUser(install.botToken, ev.user);
  if (!user) return void (await ephemeral(notLinked(email)));

  // Resolve <@U…> mentions to names (the customer shouldn't see Slack ids).
  const names = new Map<string, string>();
  for (const id of mentionedUserIds(ev.text ?? "").slice(0, 10)) {
    const p = await slackProfile(install.botToken, id).catch(() => null);
    if (p?.name) names.set(id, p.name);
  }
  const body_ = fromMrkdwn(ev.text ?? "", names);
  if (!body_) return void (await ephemeral("Only text is sent to the customer. Attach files from the Nookling inbox."));
  const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, thread.objectId) });
  if (!conv) return void (await ephemeral("This conversation no longer exists in Nookling."));

  await fromSlack.run(true, () => addMessage({ conversationId: conv.id, authorType: "agent", authorUserId: user.id, body: body_ }));
  if (ev.files?.length) await ephemeral("Your text was sent to the customer. Files aren't sent from Slack; attach them from the Nookling inbox.");
}

/* ── Interactivity ── */

type BlockActions = {
  type: string;
  user?: { id: string };
  team?: { id: string };
  response_url?: string;
  actions?: { action_id: string; value?: string }[];
};

export async function handleInteraction(payload: BlockActions) {
  if (payload.type !== "block_actions" || !payload.actions?.length || !payload.user) return;
  const install = await getInstall();
  if (!isConnected(install)) return;
  if (install.teamId && payload.team?.id && payload.team.id !== install.teamId) return;
  const action = payload.actions[0]!;
  if (!["conv_close", "conv_reopen", "conv_assign_me"].includes(action.action_id) || !action.value) return;

  const reply = (text: string) =>
    payload.response_url ? respondTo(payload.response_url, { response_type: "ephemeral", replace_original: false, text }) : Promise.resolve();

  const { user, email } = await teammateForSlackUser(install.botToken, payload.user.id);
  if (!user) return void (await reply(notLinked(email).replace("Your reply wasn't sent", "That didn't work")));
  const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, action.value) });
  if (!conv) return void (await reply("This conversation no longer exists in Nookling."));

  const change =
    action.action_id === "conv_close" ? { status: "closed" as const } : action.action_id === "conv_reopen" ? { status: "open" as const } : { assigneeId: user.id };
  const updated = await updateConversation(conv.id, change, { userId: user.id });
  // Nothing changed (e.g. someone closed it a moment ago): still bring the buttons up to date.
  const changed = "status" in change ? updated.status !== conv.status : updated.assigneeId !== conv.assigneeId;
  if (!changed) await refreshConversationRoot(conv.id);
}
