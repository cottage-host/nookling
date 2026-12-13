import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { type AppEnv, requireAdmin } from "../lib/auth.js";
import { badRequest } from "../lib/errors.js";
import { randomToken, safeEqual, sign, unsign } from "../lib/crypto.js";
import { SlackApiError, slackAuthorizeUrl, slackCall } from "../services/integrations/slack/api.js";
import { BOT_SCOPES, SLACK_EVENT_KINDS, getInstall, isConnected, recordError, redactedInstall, saveInstall, slackUrls } from "../services/integrations/slack/store.js";
import { sendTestMessage } from "../services/integrations/slack/notify.js";
import { handleEventCallback, handleInteraction, verifySlackSignature } from "../services/integrations/slack/inbound.js";

/**
 * /api/integrations/slack
 *  Admin:  GET /, PUT /credentials, GET /install (→ Slack OAuth), GET /channels, PUT /channels, POST /test, DELETE /
 *  Slack:  GET /oauth/callback, POST /events, POST /interactivity (signed with the app's signing secret)
 */
export const slackRoutes = new Hono<AppEnv>();

const STATE_COOKIE = "nk_slack_oauth";
const SETTINGS_PAGE = "/admin/settings/integrations/slack";
const slackError = (e: unknown) => (e instanceof SlackApiError ? e.code : e instanceof Error ? e.message : "unknown_error");

/* ───────────── Slack → Nookling (no session; request signatures) ───────────── */

async function verified(c: { req: { header: (n: string) => string | undefined; text: () => Promise<string> } }) {
  const raw = await c.req.text();
  const install = await getInstall();
  const ok = verifySlackSignature(install?.signingSecret ?? "", c.req.header("x-slack-request-timestamp"), c.req.header("x-slack-signature"), raw);
  return ok ? raw : null;
}

slackRoutes.post("/events", async (c) => {
  const raw = await verified(c);
  if (raw === null) return c.json({ error: "Invalid Slack signature" }, 401);
  let body: Record<string, any>;
  try {
    body = JSON.parse(raw);
  } catch {
    throw badRequest("Invalid JSON");
  }
  if (body.type === "url_verification") return c.json({ challenge: String(body.challenge ?? "") });
  // Ack within Slack's 3 s; the work happens after the response.
  if (body.type === "event_callback") void handleEventCallback(body).catch(recordError);
  return c.body(null, 200);
});

slackRoutes.post("/interactivity", async (c) => {
  const raw = await verified(c);
  if (raw === null) return c.json({ error: "Invalid Slack signature" }, 401);
  let payload: Record<string, any>;
  try {
    payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "");
  } catch {
    throw badRequest("Missing payload");
  }
  void handleInteraction(payload as never).catch(recordError);
  return c.body(null, 200);
});

/* ───────────── OAuth v2 install ───────────── */

slackRoutes.get("/install", requireAdmin, async (c) => {
  const install = await getInstall();
  if (!install?.clientId || !install.clientSecret || !install.signingSecret) return c.redirect(`${SETTINGS_PAGE}?error=missing_credentials`);
  const nonce = randomToken(16);
  const exp = Date.now() + 10 * 60_000;
  setCookie(c, STATE_COOKIE, nonce, {
    httpOnly: true,
    sameSite: "Lax",
    secure: config.appUrl.startsWith("https://"),
    path: "/api/integrations/slack",
    maxAge: 600,
  });
  const state = Buffer.from(sign(`slack:${c.get("user")!.id}:${exp}:${nonce}`)).toString("base64url");
  const url = new URL(slackAuthorizeUrl());
  url.searchParams.set("client_id", install.clientId);
  url.searchParams.set("scope", BOT_SCOPES.join(","));
  url.searchParams.set("redirect_uri", slackUrls().redirect);
  url.searchParams.set("state", state);
  return c.redirect(url.toString());
});

slackRoutes.get("/oauth/callback", async (c) => {
  const back = (q: string) => c.redirect(`${SETTINGS_PAGE}?${q}`);
  const user = c.get("user");
  const nonce = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: "/api/integrations/slack" });
  if (c.req.query("error")) return back(`error=${encodeURIComponent(c.req.query("error")!)}`);
  if (!user || user.role === "agent") return back("error=not_admin");

  let payload: string | null = null;
  try {
    payload = unsign(Buffer.from(c.req.query("state") ?? "", "base64url").toString());
  } catch {
    payload = null;
  }
  const [tag, userId, exp, stateNonce] = payload?.split(":") ?? [];
  if (tag !== "slack" || userId !== user.id || Number(exp) < Date.now() || !nonce || !stateNonce || !safeEqual(nonce, stateNonce)) return back("error=invalid_state");

  const install = await getInstall();
  const code = c.req.query("code");
  if (!install?.clientId || !install.clientSecret || !code) return back("error=missing_credentials");
  try {
    const res = await slackCall<{ access_token: string; token_type: string; scope: string; bot_user_id: string; app_id: string; team: { id: string; name: string } }>(
      "oauth.v2.access",
      { code, redirect_uri: slackUrls().redirect },
      { form: true, basic: { user: install.clientId, pass: install.clientSecret } },
    );
    if (res.token_type !== "bot" || !res.access_token) return back("error=no_bot_token");
    // A different workspace: old threads and channel choices don't apply there.
    if (install.teamId && install.teamId !== res.team.id) {
      await db.delete(schema.slackMessages);
      await saveInstall({ channels: {} });
    }
    await saveInstall({
      botToken: res.access_token,
      botUserId: res.bot_user_id,
      appId: res.app_id,
      teamId: res.team.id,
      teamName: res.team.name,
      scopes: res.scope,
      installedById: user.id,
      installedAt: new Date(),
      lastError: null,
      lastErrorAt: null,
    });
    return back("connected=1");
  } catch (e) {
    return back(`error=${encodeURIComponent(slackError(e))}`);
  }
});

/* ───────────── Admin settings ───────────── */

slackRoutes.get("/", requireAdmin, async (c) => c.json(await redactedInstall()));

slackRoutes.put("/credentials", requireAdmin, async (c) => {
  const body = z
    .object({
      clientId: z.string().trim().max(200),
      // Empty keeps the stored secret (secrets are write-only).
      clientSecret: z.string().trim().max(200).optional(),
      signingSecret: z.string().trim().max(200).optional(),
    })
    .parse(await c.req.json());
  const current = await getInstall();
  await saveInstall({
    clientId: body.clientId,
    clientSecret: body.clientSecret || current?.clientSecret || "",
    signingSecret: body.signingSecret || current?.signingSecret || "",
  });
  return c.json(await redactedInstall());
});

async function connectedInstall() {
  const install = await getInstall();
  if (!isConnected(install)) throw badRequest("Connect Slack first");
  return install;
}

slackRoutes.get("/channels", requireAdmin, async (c) => {
  const install = await connectedInstall();
  const channels: { id: string; name: string; isPrivate: boolean; isMember: boolean }[] = [];
  let cursor: string | undefined;
  try {
    for (let page = 0; page < 10; page++) {
      const res = await slackCall<{ channels: { id: string; name: string; is_private: boolean; is_member: boolean }[]; response_metadata?: { next_cursor?: string } }>(
        "conversations.list",
        { types: "public_channel,private_channel", exclude_archived: "true", limit: "200", ...(cursor ? { cursor } : {}) },
        { token: install.botToken, form: true },
      );
      for (const ch of res.channels) channels.push({ id: ch.id, name: ch.name, isPrivate: ch.is_private, isMember: ch.is_member });
      cursor = res.response_metadata?.next_cursor || undefined;
      if (!cursor) break;
    }
  } catch (e) {
    throw badRequest(`Couldn't load channels from Slack (${slackError(e)})`);
  }
  channels.sort((a, b) => a.name.localeCompare(b.name));
  return c.json({ channels });
});

const kinds = Object.keys(SLACK_EVENT_KINDS) as (keyof typeof SLACK_EVENT_KINDS)[];

slackRoutes.put("/channels", requireAdmin, async (c) => {
  const install = await connectedInstall();
  const channel = z.object({ id: z.string().min(1).max(40), name: z.string().max(200), isPrivate: z.boolean().optional() }).nullable();
  const body = z.object({ channels: z.record(z.string(), channel) }).parse(await c.req.json());
  const next: Record<string, { id: string; name: string }> = { ...install.channels };
  const warnings: string[] = [];
  for (const [kind, ch] of Object.entries(body.channels)) {
    if (!kinds.includes(kind as never)) throw badRequest(`Unknown event ${kind}`);
    if (!ch) {
      delete next[kind];
      continue;
    }
    next[kind] = { id: ch.id, name: ch.name };
  }
  // Thread replies only reach us from channels the bot is in: join public ones, ask for private ones.
  const conv = next.conversation;
  if (conv && conv.id !== install.channels.conversation?.id) {
    try {
      await slackCall("conversations.join", { channel: conv.id }, { token: install.botToken });
    } catch (e) {
      const code = slackError(e);
      warnings.push(
        code === "method_not_supported_for_channel_type" || code === "channel_not_found"
          ? `Invite the app to #${conv.name} (type /invite @Nookling there) so replies in threads reach Nookling.`
          : `Couldn't join #${conv.name} (${code}). Invite the app to the channel so replies in threads reach Nookling.`,
      );
    }
  }
  await saveInstall({ channels: next });
  return c.json({ ...(await redactedInstall()), warnings });
});

slackRoutes.post("/test", requireAdmin, async (c) => {
  await connectedInstall();
  const { channelId } = z.object({ channelId: z.string().min(1).max(40) }).parse(await c.req.json());
  try {
    await sendTestMessage(channelId);
  } catch (e) {
    const code = slackError(e);
    throw badRequest(
      code === "not_in_channel" || code === "channel_not_found"
        ? "The app isn't in that channel. Invite it there (/invite @Nookling) and try again."
        : `Slack didn't accept the message (${code})`,
    );
  }
  return c.json({ ok: true });
});

slackRoutes.delete("/", requireAdmin, async (c) => {
  const install = await getInstall();
  const forget = c.req.query("forget") === "true";
  if (install?.botToken) await slackCall("auth.revoke", {}, { token: install.botToken, form: true }).catch(() => {});
  await db.delete(schema.slackMessages);
  if (install) {
    await saveInstall({
      botToken: null,
      botUserId: null,
      appId: null,
      teamId: null,
      teamName: null,
      scopes: null,
      installedById: null,
      installedAt: null,
      lastError: null,
      lastErrorAt: null,
      ...(forget ? { clientId: "", clientSecret: "", signingSecret: "", channels: {} } : {}),
    });
  }
  return c.json(await redactedInstall());
});
