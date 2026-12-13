import { eq } from "drizzle-orm";
import { db, schema } from "../../../db/index.js";
import { config } from "../../../config.js";
import { getSetting } from "../../../lib/settings.js";

export type SlackInstall = typeof schema.slackInstallation.$inferSelect;

/** Event kinds an admin can route to a channel. */
export const SLACK_EVENT_KINDS = {
  conversation: "New conversation",
  ticket: "New ticket",
  post: "New feedback post",
  comment: "New comment on a post",
  incident: "Status incident created or updated",
  changelog: "Changelog entry published",
} as const;
export type SlackEventKind = keyof typeof SLACK_EVENT_KINDS;

export const BOT_SCOPES = [
  "chat:write",
  "chat:write.public",
  "chat:write.customize",
  "channels:read",
  "channels:join",
  "channels:history",
  "groups:read",
  "groups:history",
  "users:read",
  "users:read.email",
];
export const BOT_EVENTS = ["message.channels", "message.groups", "app_uninstalled", "tokens_revoked"];

const base = () => `${config.appUrl}/api/integrations/slack`;
export const slackUrls = () => ({
  redirect: `${base()}/oauth/callback`,
  events: `${base()}/events`,
  interactivity: `${base()}/interactivity`,
});

/** A ready-to-paste app manifest for api.slack.com/apps → Create New App → From a manifest. */
export async function slackManifest() {
  const ws = await getSetting("workspace");
  const urls = slackUrls();
  const name = `${ws.name} Nookling`.slice(0, 35);
  return {
    display_information: {
      name,
      description: "Conversations, tickets, feedback and status updates from Nookling.",
      background_color: /^#[0-9a-f]{6}$/i.test(ws.brandColor) ? ws.brandColor : "#2563eb",
    },
    features: { bot_user: { display_name: "Nookling", always_online: true } },
    oauth_config: { redirect_urls: [urls.redirect], scopes: { bot: BOT_SCOPES } },
    settings: {
      event_subscriptions: { request_url: urls.events, bot_events: BOT_EVENTS },
      interactivity: { is_enabled: true, request_url: urls.interactivity },
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
    },
  };
}

/* ── The single installation row, cached in memory (one process) ── */

let cache: SlackInstall | null | undefined;

export async function getInstall(): Promise<SlackInstall | null> {
  if (cache !== undefined) return cache;
  cache = (await db.query.slackInstallation.findFirst({ where: eq(schema.slackInstallation.id, "default") })) ?? null;
  return cache;
}

/** Cached copy for sync checks (event listeners); `undefined` until first loaded. */
export const cachedInstall = () => cache;

export async function saveInstall(patch: Partial<Omit<SlackInstall, "id" | "updatedAt">>) {
  const [row] = await db
    .insert(schema.slackInstallation)
    .values({ id: "default", ...patch })
    .onConflictDoUpdate({ target: schema.slackInstallation.id, set: patch })
    .returning();
  cache = row ?? null;
  return row!;
}

export const isConnected = (i: SlackInstall | null): i is SlackInstall & { botToken: string } => Boolean(i?.botToken);

/** Remember the last failure so the settings page can show it. Never throws. */
export async function recordError(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  console.error("slack:", msg);
  await saveInstall({ lastError: msg.slice(0, 500), lastErrorAt: new Date() }).catch(() => {});
}

/** What admins see: secrets replaced by flags, never the bot token. */
export async function redactedInstall() {
  const i = await getInstall();
  const installedBy = i?.installedById ? await db.query.users.findFirst({ where: eq(schema.users.id, i.installedById) }) : null;
  return {
    clientId: i?.clientId ?? "",
    clientSecretSet: Boolean(i?.clientSecret),
    signingSecretSet: Boolean(i?.signingSecret),
    credentialsSet: Boolean(i?.clientId && i?.clientSecret && i?.signingSecret),
    connected: isConnected(i),
    team: i?.teamId ? { id: i.teamId, name: i.teamName } : null,
    botUserId: i?.botUserId ?? null,
    appId: i?.appId ?? null,
    installedAt: i?.installedAt ?? null,
    installedBy: installedBy ? { id: installedBy.id, name: installedBy.name } : null,
    channels: i?.channels ?? {},
    lastError: i?.lastError ?? null,
    lastErrorAt: i?.lastErrorAt ?? null,
    events: SLACK_EVENT_KINDS,
    urls: slackUrls(),
    httpsWarning: !config.appUrl.startsWith("https://"),
    manifest: await slackManifest(),
  };
}

// Warm the cache so the first event after a restart is routed.
void getInstall().catch(() => {});
