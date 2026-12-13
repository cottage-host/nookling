import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, requireAdmin, requireUser } from "../lib/auth.js";
import { badRequest, unauthorized } from "../lib/errors.js";
import { randomToken } from "../lib/crypto.js";
import { getProviderConfig, isConnected, providers, redactConfig, saveProviderConfig } from "../services/integrations/issues/config.js";
import {
  applyIssueUpdate,
  connectedConfig,
  createAndLink,
  issueDraft,
  linkDTO,
  linkExisting,
  listLinks,
  pollProvider,
  unlink,
  type LinkTarget,
} from "../services/integrations/issues/service.js";
import { ISSUE_STATES, PROVIDERS, type ProviderId } from "../services/integrations/issues/types.js";

/**
 * GitHub + Linear issue tracker integrations.
 *   /api/integrations/github, /api/integrations/linear — connection settings (admins) + signed webhooks (public)
 *   /api/integrations/issues — link, create, list and unlink issues on posts and conversations (team)
 * Each router guards its own routes (no `use("*")`), because the webhooks are public.
 */

const provider = z.enum(PROVIDERS);

function providerRoutes(p: ProviderId) {
  const r = new Hono<AppEnv>();
  const client = providers[p];

  r.get("/", requireAdmin, async (c) => c.json(redactConfig(p, await getProviderConfig(p))));

  /** Check a token (the one in the body, else the stored one) without saving it. */
  r.post("/test", requireAdmin, async (c) => {
    const body = z.object({ token: z.string().trim().optional() }).parse(await c.req.json().catch(() => ({})));
    const token = body.token || (await getProviderConfig(p)).token;
    if (!token) throw badRequest(`Paste a ${p === "github" ? "token" : "API key"} to test.`);
    try {
      return c.json({ ok: true, account: (await client.testToken(token)).account });
    } catch (err) {
      return c.json({ ok: false, error: (err as Error).message });
    }
  });

  /** Repos (GitHub) or teams (Linear) the stored token can see. */
  r.get("/targets", requireAdmin, async (c) => c.json({ targets: await client.listTargets((await connectedConfig(p)).token) }));

  r.put("/", requireAdmin, async (c) => {
    const body = z
      .object({
        token: z.string().trim().max(500).optional(),
        defaultTarget: z.object({ id: z.string().min(1), name: z.string() }).nullable().optional(),
        statusMap: z.partialRecord(z.enum(ISSUE_STATES), z.string().nullable()).optional(),
        poll: z.boolean().optional(),
        noteOnClose: z.boolean().optional(),
        webhookSecret: z.string().trim().max(200).optional(),
      })
      .parse(await c.req.json());
    const patch: Parameters<typeof saveProviderConfig>[1] = {};
    // An omitted/empty token keeps the stored one. A new token is checked before it's saved.
    if (body.token) {
      const { account } = await client.testToken(body.token);
      Object.assign(patch, { token: body.token, account, connectedAt: new Date().toISOString() });
    }
    if (body.defaultTarget !== undefined) patch.defaultTarget = body.defaultTarget;
    if (body.statusMap) patch.statusMap = { ...(await getProviderConfig(p)).statusMap, ...body.statusMap };
    if (body.poll !== undefined) patch.poll = body.poll;
    if (body.noteOnClose !== undefined) patch.noteOnClose = body.noteOnClose;
    // Linear generates the signing secret; admins paste it here. GitHub's is ours (see /webhook-secret).
    if (p === "linear" && body.webhookSecret) patch.webhookSecret = body.webhookSecret;
    return c.json(redactConfig(p, await saveProviderConfig(p, patch)));
  });

  r.post("/webhook-secret", requireAdmin, async (c) => {
    if (p !== "github") throw badRequest("Linear creates the signing secret. Paste it from Linear's webhook settings.");
    return c.json(redactConfig(p, await saveProviderConfig(p, { webhookSecret: randomToken(24) })));
  });

  /** Disconnect: forget the token and default target. Existing links stay (and can be reconnected later). */
  r.delete("/", requireAdmin, async (c) =>
    c.json(redactConfig(p, await saveProviderConfig(p, { token: "", account: null, defaultTarget: null, connectedAt: null, ...(p === "linear" ? { webhookSecret: "" } : {}) }))),
  );

  /** Run the poll now (the same job the worker runs every 10 minutes). */
  r.post("/sync", requireAdmin, async (c) => {
    await connectedConfig(p);
    return c.json(await pollProvider(p, 500));
  });

  /** Incoming webhook, verified with HMAC-SHA256 over the raw body. */
  r.post("/webhook", async (c) => {
    const raw = await c.req.text();
    const cfg = await getProviderConfig(p);
    const header = (name: string) => c.req.header(name);
    if (!cfg.webhookSecret || !client.verifySignature(raw, header, cfg.webhookSecret)) throw unauthorized("Invalid webhook signature");
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw badRequest("Invalid JSON");
    }
    const issues = await client.fromWebhook(cfg, header, payload);
    let changed = 0;
    for (const issue of issues) changed += (await applyIssueUpdate(p, issue)).changed;
    return c.json({ ok: true, issues: issues.length, changed });
  });

  return r;
}

export const githubRoutes = providerRoutes("github");
export const linearRoutes = providerRoutes("linear");

/* ───────────── Links on posts and conversations ───────────── */

export const issueLinkRoutes = new Hono<AppEnv>();

const targetSchema = z
  .object({ postId: z.string().min(1).optional(), conversationId: z.string().min(1).optional() })
  .refine((t) => Boolean(t.postId) !== Boolean(t.conversationId), "Pass either postId or conversationId");
const toTarget = (t: z.infer<typeof targetSchema>): LinkTarget => (t.postId ? { postId: t.postId } : { conversationId: t.conversationId! });

/** Which providers are connected (no secrets), for the link UI. */
async function providerStatus() {
  const out = [];
  for (const p of PROVIDERS) {
    const cfg = await getProviderConfig(p);
    out.push({ id: p, label: providers[p].label, connected: isConnected(cfg), defaultTarget: cfg.defaultTarget });
  }
  return out;
}

issueLinkRoutes.get("/providers", requireUser, async (c) => c.json({ providers: await providerStatus() }));

issueLinkRoutes.get("/links", requireUser, async (c) => {
  const t = toTarget(targetSchema.parse(c.req.query()));
  const [links, provs] = await Promise.all([listLinks(t), providerStatus()]);
  return c.json({ links: links.map(linkDTO), providers: provs });
});

issueLinkRoutes.get("/draft", requireUser, async (c) => c.json(await issueDraft(toTarget(targetSchema.parse(c.req.query())))));

/** Targets for the create form, readable by any teammate. */
issueLinkRoutes.get("/targets", requireUser, async (c) => {
  const p = provider.parse(c.req.query("provider"));
  return c.json({ targets: await providers[p].listTargets((await connectedConfig(p)).token) });
});

issueLinkRoutes.get("/search", requireUser, async (c) => {
  const p = provider.parse(c.req.query("provider"));
  const q = (c.req.query("q") ?? "").trim().slice(0, 200);
  if (!q) return c.json({ issues: [] });
  return c.json({ issues: await providers[p].search(await connectedConfig(p), q) });
});

issueLinkRoutes.post("/links", requireUser, async (c) => {
  const body = z.object({ provider, ref: z.string().trim().min(1, "Paste an issue URL or key").max(500) }).and(targetSchema).parse(await c.req.json());
  const link = await linkExisting(body.provider, body.ref, toTarget(body), c.get("user")!);
  return c.json({ link: linkDTO(link) }, 201);
});

issueLinkRoutes.post("/create", requireUser, async (c) => {
  const body = z
    .object({
      provider,
      title: z.string().trim().min(1, "Give the issue a title").max(256),
      body: z.string().max(60_000).default(""),
      target: z.string().max(200).optional(),
    })
    .and(targetSchema)
    .parse(await c.req.json());
  const link = await createAndLink(body.provider, { title: body.title, body: body.body, target: body.target }, toTarget(body), c.get("user")!);
  return c.json({ link: linkDTO(link) }, 201);
});

issueLinkRoutes.delete("/links/:id", requireUser, async (c) => {
  await unlink(c.req.param("id"));
  return c.json({ ok: true });
});
