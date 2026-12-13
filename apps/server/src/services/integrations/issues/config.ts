/**
 * Per-provider connection settings, kept in the `settings` table under `integration.github` /
 * `integration.linear`. They aren't keys of lib/settings.ts `defaults`, so the general
 * settings response never includes them; admins read a redacted copy through
 * /api/integrations/<provider>.
 */
import { asc, eq } from "drizzle-orm";
import { db, schema } from "../../../db/index.js";
import { config as appConfig } from "../../../config.js";
import { randomToken } from "../../../lib/crypto.js";
import { github } from "../github/client.js";
import { linear } from "../linear/client.js";
import { ISSUE_STATES, type IssueProvider, type IssueState, type ProviderConfig, type ProviderId } from "./types.js";

export const providers: Record<ProviderId, IssueProvider> = { github, linear };

const settingsKey = (p: ProviderId) => `integration.${p}`;
const cache = new Map<ProviderId, ProviderConfig>();

const emptyMap = (): Record<IssueState, string | null> => ({ open: null, in_progress: null, completed: null, canceled: null });

/** Sensible first mapping: started → "In progress" (else the last "active" status), completed → the first "done" status. */
async function defaultStatusMap() {
  const statuses = await db.select().from(schema.postStatuses).orderBy(asc(schema.postStatuses.position));
  const active = statuses.filter((s) => s.category === "active");
  return {
    ...emptyMap(),
    in_progress: (active.find((s) => /progress/i.test(s.name)) ?? active.at(-1))?.id ?? null,
    completed: statuses.find((s) => s.category === "done")?.id ?? null,
  };
}

export async function getProviderConfig(p: ProviderId): Promise<ProviderConfig> {
  const hit = cache.get(p);
  if (hit) return hit;
  const row = await db.query.settings.findFirst({ where: eq(schema.settings.key, settingsKey(p)) });
  const stored = (row?.value ?? {}) as Partial<ProviderConfig>;
  const cfg: ProviderConfig = {
    token: "",
    account: null,
    defaultTarget: null,
    // GitHub lets you choose the secret, so we make one; Linear generates its own for you to paste.
    webhookSecret: p === "github" ? randomToken(24) : "",
    statusMap: stored.statusMap ? { ...emptyMap(), ...stored.statusMap } : await defaultStatusMap(),
    poll: true,
    noteOnClose: true,
    connectedAt: null,
    lastSyncAt: null,
    ...stored,
  };
  if (stored.statusMap) cfg.statusMap = { ...emptyMap(), ...stored.statusMap };
  if (!row || (p === "github" && !stored.webhookSecret)) await write(p, cfg);
  cache.set(p, cfg);
  return cfg;
}

async function write(p: ProviderId, value: ProviderConfig) {
  await db
    .insert(schema.settings)
    .values({ key: settingsKey(p), value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
  cache.set(p, value);
}

export async function saveProviderConfig(p: ProviderId, patch: Partial<ProviderConfig>) {
  const next = { ...(await getProviderConfig(p)), ...patch };
  if (patch.statusMap) next.statusMap = { ...emptyMap(), ...Object.fromEntries(Object.entries(patch.statusMap).filter(([k]) => (ISSUE_STATES as readonly string[]).includes(k))) };
  await write(p, next);
  return next;
}

export const isConnected = (cfg: ProviderConfig) => Boolean(cfg.token);

export const webhookUrl = (p: ProviderId) => `${appConfig.appUrl}/api/integrations/${p}/webhook`;

/** What admins see: the token is replaced by a flag and its last four characters. */
export function redactConfig(p: ProviderId, cfg: ProviderConfig) {
  const { token, webhookSecret, ...rest } = cfg;
  return {
    ...rest,
    provider: p,
    connected: Boolean(token),
    tokenHint: token ? `…${token.slice(-4)}` : null,
    webhookUrl: webhookUrl(p),
    // GitHub's secret is ours and has to be copied into GitHub; Linear's came from Linear, so it stays write-only.
    webhookSecret: p === "github" ? webhookSecret : "",
    webhookSecretSet: Boolean(webhookSecret),
  };
}
