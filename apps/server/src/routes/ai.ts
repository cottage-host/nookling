import { Hono, type Context } from "hono";
import { z } from "zod";
import { and, asc, count, eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, requireAdmin, requireUser } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { decryptSecret, encryptSecret } from "../lib/crypto.js";
import { getSetting, setSetting } from "../lib/settings.js";
import { aiSettings, CLAUDE_MODELS, complete, connection, type AiSettings } from "../services/ai/client.js";
import { copilot, draftReply, rewrite, summarize } from "../services/ai/assist.js";
import { agentStats, draftAnswer } from "../services/ai/agent.js";

/** Settings → AI, and the team's AI tools. */
export const aiRoutes = new Hono<AppEnv>();
aiRoutes.use("*", requireUser);

/** Errors from the provider (or AI being off) are the user's to read, not a 500. */
async function guard<T>(c: Context<AppEnv>, fn: () => Promise<T>) {
  try {
    return c.json(await fn());
  } catch (err) {
    if (err instanceof z.ZodError) throw err;
    throw badRequest((err as Error).message);
  }
}

/* ── What the team can use (every teammate) ── */

aiRoutes.get("/status", async (c) => {
  const ai = await aiSettings();
  const c2 = await connection(ai);
  const connected = ai.enabled && Boolean(c2.model) && (c2.provider === "anthropic" ? Boolean(c2.apiKey) : Boolean(c2.baseUrl));
  return c.json({
    connected,
    features: {
      agent: connected && ai.features.agent && ai.agent.enabled,
      compose: connected && ai.features.compose,
      summarize: connected && ai.features.summarize,
      copilot: connected && ai.features.copilot,
    },
    /** AI and the AI agent feature are switched on (it may still be getting set up): show its settings. */
    agentSwitchedOn: ai.enabled && ai.features.agent,
    prompts: ai.prompts.map((p) => ({ id: p.id, title: p.title })),
    agent: { name: ai.agent.name, avatarUrl: ai.agent.avatarUrl },
  });
});

/* ── Settings (admins) ── */

const publicView = async (ai: AiSettings) => {
  const key = decryptSecret(ai.apiKey);
  return {
    ...ai,
    apiKey: undefined,
    hasKey: Boolean(key),
    keyHint: key ? `…${key.slice(-4)}` : null,
    envKey: ai.provider === "anthropic" && !key && Boolean(process.env.ANTHROPIC_API_KEY),
    claudeModels: CLAUDE_MODELS,
  };
};

aiRoutes.get("/settings", requireAdmin, async (c) => c.json(await publicView(await aiSettings())));

const lang = z.string().trim().min(1).max(40);
const agentSchema = z
  .object({
    enabled: z.boolean(),
    name: z.string().trim().min(1).max(40),
    avatarUrl: z
      .string()
      .max(2000)
      .regex(/^(https?:\/\/|\/)\S+$/, "Use an http(s) image URL or upload one")
      .nullable(),
    channels: z.object({ chat: z.boolean(), email: z.boolean() }).partial(),
    autoAnswer: z.boolean(),
    instructions: z.string().max(8000),
    guardrails: z.string().max(4000),
    notice: z.string().max(300),
    tone: z.enum(["friendly", "professional", "neutral", "casual"]),
    length: z.enum(["concise", "balanced", "detailed"]),
    languages: z.array(lang).max(20),
    handoff: z.boolean(),
    handoffTeamId: z.string().max(40).nullable(),
    citations: z.boolean(),
    maxReplies: z.number().int().min(1).max(20),
    closeWhenResolved: z.boolean(),
  })
  .partial();

const settingsPatch = z
  .object({
    enabled: z.boolean(),
    provider: z.enum(["anthropic", "openai"]),
    /** New key; "" or null removes the saved one. Omit to keep it. */
    apiKey: z.string().max(500).nullable(),
    baseUrl: z
      .string()
      .trim()
      .max(500)
      .refine((v) => !v || /^https?:\/\/\S+$/.test(v), "Use an http(s) URL"),
    model: z.string().trim().max(120),
    instructions: z.string().max(4000),
    features: z.object({ agent: z.boolean(), compose: z.boolean(), summarize: z.boolean(), copilot: z.boolean() }).partial(),
    prompts: z.array(z.object({ id: z.string().trim().min(1).max(40), title: z.string().trim().min(1).max(60), prompt: z.string().trim().min(1).max(2000) })).max(30),
    agent: agentSchema,
  })
  .partial();

aiRoutes.patch("/settings", requireAdmin, async (c) => {
  const patch = settingsPatch.parse(await c.req.json());
  const cur = await aiSettings();
  const next: AiSettings = {
    ...cur,
    ...(patch as Partial<AiSettings>),
    apiKey: patch.apiKey === undefined ? cur.apiKey : patch.apiKey ? encryptSecret(patch.apiKey.trim()) : null,
    features: { ...cur.features, ...patch.features },
    agent: { ...cur.agent, ...patch.agent, channels: { ...cur.agent.channels, ...patch.agent?.channels } } as AiSettings["agent"],
  };
  if (patch.provider && patch.provider !== cur.provider && patch.model === undefined) next.model = patch.provider === "anthropic" ? "claude-opus-5-5" : "";
  if (next.agent.handoffTeamId && !(await db.query.teams.findFirst({ where: eq(schema.teams.id, next.agent.handoffTeamId) }))) throw badRequest("That team no longer exists");
  if (new Set(next.prompts.map((p) => p.id)).size !== next.prompts.length) throw badRequest("Writing actions need unique ids");
  await setSetting("ai", next);
  return c.json(await publicView(next));
});

/** Try the connection (unsaved values override the saved ones). */
aiRoutes.post("/test", requireAdmin, async (c) => {
  const body = z
    .object({ provider: z.enum(["anthropic", "openai"]).optional(), apiKey: z.string().max(500).optional(), baseUrl: z.string().max(500).optional(), model: z.string().max(120).optional() })
    .parse(await c.req.json().catch(() => ({})));
  const saved = await connection();
  const conn = {
    provider: body.provider ?? saved.provider,
    apiKey: body.apiKey?.trim() || (body.provider && body.provider !== saved.provider ? null : saved.apiKey),
    baseUrl: (body.baseUrl ?? saved.baseUrl).trim().replace(/\/+$/, ""),
    model: (body.model ?? saved.model).trim(),
  };
  if (!conn.model) throw badRequest("Pick a model first");
  if (conn.provider === "anthropic" && !conn.apiKey) throw badRequest("Add an API key first");
  if (conn.provider === "openai" && !conn.baseUrl) throw badRequest("Add the base URL first");
  return guard(c, async () => {
    const started = Date.now();
    const r = await complete({ system: "You are a connection test.", messages: [{ role: "user", content: "Reply with the single word: ok" }], maxTokens: 400 }, conn);
    return { ok: true, reply: r.text.slice(0, 80), ms: Date.now() - started };
  });
});

/* ── Reply box, summaries and Copilot ── */

aiRoutes.post("/rewrite", async (c) => {
  const body = z
    .object({ text: z.string().min(1).max(20000), promptId: z.string().max(40).optional(), instruction: z.string().max(2000).optional(), conversationId: z.string().max(40).optional() })
    .parse(await c.req.json());
  return guard(c, async () => ({ text: await rewrite(body) }));
});

aiRoutes.post("/conversations/:id/draft", async (c) => {
  const body = z.object({ hint: z.string().max(8000).optional() }).parse(await c.req.json().catch(() => ({})));
  const user = c.get("user")!;
  return guard(c, () => draftReply(c.req.param("id"), { hint: body.hint, authorName: user.name }));
});

aiRoutes.post("/conversations/:id/summarize", async (c) => {
  const user = c.get("user")!;
  return guard(c, async () => ({ message: await summarize(c.req.param("id"), user.id) }));
});

aiRoutes.post("/copilot", async (c) => {
  const body = z
    .object({
      conversationId: z.string().max(40).nullable().optional(),
      messages: z
        .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(20000) }))
        .min(1)
        .max(40),
    })
    .parse(await c.req.json());
  const user = c.get("user")!;
  return guard(c, () => copilot(body.conversationId ?? null, body.messages, { authorName: user.name }));
});

/* ── AI agent: test panel and performance (admins) ── */

aiRoutes.post("/agent/test", requireAdmin, async (c) => {
  const body = z
    .object({
      messages: z
        .array(z.object({ from: z.enum(["customer", "agent"]), text: z.string().min(1).max(8000) }))
        .min(1)
        .max(30),
    })
    .parse(await c.req.json());
  const ai = await aiSettings();
  return guard(c, async () => {
    const workspace = await getSetting("workspace");
    const conversation = body.messages.map((m) => `[${m.from === "customer" ? "Customer" : `AI agent (${ai.agent.name})`}]\n${m.text}`).join("\n\n");
    const query = body.messages
      .filter((m) => m.from === "customer")
      .slice(-3)
      .map((m) => m.text)
      .join("\n");
    const { out, passages, used } = await draftAnswer({
      ai,
      workspaceName: workspace.name,
      conversation,
      customer: "<customer>\nChannel: live chat (messenger). This is a test by a teammate.\n</customer>",
      query,
    });
    return {
      ...out,
      used: used.map((p) => ({ kind: p.kind, title: p.title, url: p.url })),
      searched: [...new Map(passages.map((p) => [`${p.kind}:${p.id}`, { kind: p.kind, title: p.title, url: p.url }])).values()],
    };
  });
});

aiRoutes.get("/agent/stats", requireAdmin, async (c) => {
  const days = Math.min(365, Math.max(1, Number(c.req.query("days") ?? 30) || 30));
  return c.json(await agentStats(days));
});

/* ── Knowledge: snippets, and how many articles the AI can use ── */

aiRoutes.get("/knowledge", requireAdmin, async (c) => {
  const [[articles], [optedOut], snippets] = await Promise.all([
    db
      .select({ n: count() })
      .from(schema.helpArticles)
      .where(and(eq(schema.helpArticles.status, "published"), eq(schema.helpArticles.aiEnabled, true))),
    db
      .select({ n: count() })
      .from(schema.helpArticles)
      .where(and(eq(schema.helpArticles.status, "published"), eq(schema.helpArticles.aiEnabled, false))),
    db.select().from(schema.aiSnippets).orderBy(asc(schema.aiSnippets.title)),
  ]);
  return c.json({ articles: articles?.n ?? 0, articlesExcluded: optedOut?.n ?? 0, helpOn: (await getSetting("workspace")).features.help !== false, snippets });
});

const snippetSchema = z.object({ title: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(50000), enabled: z.boolean().optional() });

aiRoutes.post("/snippets", requireAdmin, async (c) => {
  const body = snippetSchema.parse(await c.req.json());
  const [row] = await db
    .insert(schema.aiSnippets)
    .values({ ...body, createdById: c.get("user")!.id })
    .returning();
  return c.json(row, 201);
});

aiRoutes.patch("/snippets/:id", requireAdmin, async (c) => {
  const body = snippetSchema.partial().parse(await c.req.json());
  const [row] = await db
    .update(schema.aiSnippets)
    .set(body)
    .where(eq(schema.aiSnippets.id, c.req.param("id")))
    .returning();
  if (!row) throw notFound("Snippet not found");
  return c.json(row);
});

aiRoutes.delete("/snippets/:id", requireAdmin, async (c) => {
  const [row] = await db
    .delete(schema.aiSnippets)
    .where(eq(schema.aiSnippets.id, c.req.param("id")))
    .returning({ id: schema.aiSnippets.id });
  if (!row) throw notFound("Snippet not found");
  return c.json({ ok: true });
});
