import Anthropic from "@anthropic-ai/sdk";
import { defaults, getSetting, type Settings } from "../../lib/settings.js";
import { decryptSecret } from "../../lib/crypto.js";

/**
 * The connection to the model provider. AI is optional and off until an admin connects one in
 * Settings → AI: Anthropic's Claude (through its SDK), or any OpenAI-compatible endpoint (OpenAI,
 * OpenRouter, Ollama, LM Studio …) through its /chat/completions API. The key is stored encrypted
 * and never sent to the browser.
 */

export type AiSettings = Settings["ai"];

export const CLAUDE_MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", detail: "Most capable: the best answers for customers." },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", detail: "Fast and capable, at half the price of Opus." },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", detail: "Quickest and cheapest." },
] as const;

/** Claude models that support the server-side refusal fallback. */
const FALLBACK_MODELS = new Set<string>(["claude-opus-5-5", "claude-sonnet-5-5"]);

/** AI settings with any keys added since they were saved filled in from the defaults. */
export async function aiSettings(): Promise<AiSettings> {
  const s = await getSetting("ai");
  const d = defaults.ai;
  return {
    ...d,
    ...s,
    features: { ...d.features, ...s.features },
    agent: { ...d.agent, ...s.agent, channels: { ...d.agent.channels, ...s.agent?.channels } },
  };
}

export class AiUnavailable extends Error {
  constructor(message = "AI isn't set up. An admin can connect a provider in Settings → AI.") {
    super(message);
  }
}

export type Connection = { provider: AiSettings["provider"]; apiKey: string | null; baseUrl: string; model: string };

export async function connection(s?: AiSettings): Promise<Connection> {
  const ai = s ?? (await aiSettings());
  const apiKey = decryptSecret(ai.apiKey) ?? (ai.provider === "anthropic" ? (process.env.ANTHROPIC_API_KEY ?? null) : null);
  return { provider: ai.provider, apiKey, baseUrl: ai.baseUrl.trim().replace(/\/+$/, ""), model: ai.model.trim() };
}

const usable = (c: Connection) => Boolean(c.model) && (c.provider === "anthropic" ? Boolean(c.apiKey) : Boolean(c.baseUrl));

export type Feature = keyof AiSettings["features"];

/** Whether AI is on, connected, and (if given) the feature is switched on. */
export async function aiReady(feature?: Feature) {
  const ai = await aiSettings();
  if (!ai.enabled || (feature && !ai.features[feature])) return false;
  return usable(await connection(ai));
}

/** Throws a friendly error unless the feature can be used. */
export async function requireAi(feature?: Feature) {
  const ai = await aiSettings();
  if (!ai.enabled) throw new AiUnavailable("AI is turned off. An admin can turn it on in Settings → AI.");
  if (feature && !ai.features[feature]) throw new AiUnavailable("This AI feature is turned off in Settings → AI.");
  const c = await connection(ai);
  if (!usable(c)) throw new AiUnavailable();
  return { ai, conn: c };
}

export type Turn = { role: "user" | "assistant"; content: string };

export type Request = {
  system: string;
  messages: Turn[];
  /** JSON schema the reply must follow. */
  schema?: Record<string, unknown>;
  maxTokens?: number;
};

export type Reply = { text: string; refused: boolean; truncated: boolean };

let anthropicClient: { key: string; client: Anthropic } | null = null;
function anthropic(key: string) {
  if (anthropicClient?.key !== key) anthropicClient = { key, client: new Anthropic({ apiKey: key, maxRetries: 2, timeout: 120_000 }) };
  return anthropicClient.client;
}

/** One request to the connected model. */
export async function complete(req: Request, conn?: Connection): Promise<Reply> {
  const c = conn ?? (await connection());
  if (!usable(c)) throw new AiUnavailable();
  try {
    return c.provider === "anthropic" ? await completeClaude(c, req) : await completeOpenAi(c, req);
  } catch (err) {
    throw friendlyError(err);
  }
}

async function completeClaude(c: Connection, req: Request): Promise<Reply> {
  const fallback = FALLBACK_MODELS.has(c.model);
  const res = await anthropic(c.apiKey!).beta.messages.create({
    model: c.model,
    max_tokens: req.maxTokens ?? 4000,
    // The system prompt is stable per workspace, so repeated calls reuse the prompt cache.
    system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
    messages: req.messages,
    output_config: {
      effort: "low",
      ...(req.schema ? { format: { type: "json_schema", schema: req.schema } } : {}),
    },
    ...(fallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {}),
  } as Anthropic.Beta.MessageCreateParamsNonStreaming);
  const text = res.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
  return { text, refused: res.stop_reason === "refusal", truncated: res.stop_reason === "max_tokens" };
}

type ChatResponse = { choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[]; error?: { message?: string } };

type TokenParam = "max_tokens" | "max_completion_tokens";

/**
 * Which output-limit parameter a server takes. OpenAI has replaced `max_tokens` with
 * `max_completion_tokens` and its newer models refuse the old one, while many OpenAI-compatible
 * servers only know `max_tokens`. Start from a guess by host, and remember a server's correction.
 */
const tokenParams = new Map<string, TokenParam>();
const tokenParamKey = (c: Connection) => `${c.baseUrl} ${c.model}`;
function tokenParamFor(c: Connection): TokenParam {
  const known = tokenParams.get(tokenParamKey(c));
  if (known) return known;
  try {
    return new URL(c.baseUrl).hostname.endsWith("openai.com") ? "max_completion_tokens" : "max_tokens";
  } catch {
    return "max_tokens";
  }
}

/** The other limit parameter, when an error says this one isn't supported. */
function otherTokenParam(param: TokenParam, message: string): TokenParam | null {
  const other: TokenParam = param === "max_tokens" ? "max_completion_tokens" : "max_tokens";
  const m = message.toLowerCase();
  if (!m.includes(param)) return null;
  return /unsupported|not supported|unknown|unrecognized|extra (inputs|fields)|not permitted|invalid/.test(m) ? other : null;
}

/**
 * Reasoning models count their thinking against `max_completion_tokens`, so the limit leaves room
 * for it on top of the answer. Only tokens actually used are billed.
 */
const REASONING_ROOM = 16_000;

async function completeOpenAi(c: Connection, req: Request): Promise<Reply> {
  const limit = req.maxTokens ?? 4000;
  const post = async (format: "schema" | "none", param: TokenParam) => {
    const res = await fetch(`${c.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {}) },
      body: JSON.stringify({
        model: c.model,
        [param]: param === "max_completion_tokens" ? limit + REASONING_ROOM : limit,
        messages: [
          {
            role: "system",
            content: req.schema && format === "none" ? `${req.system}\n\nReply with a single JSON object only, matching this JSON schema:\n${JSON.stringify(req.schema)}` : req.system,
          },
          ...req.messages,
        ],
        ...(req.schema && format === "schema" ? { response_format: { type: "json_schema", json_schema: { name: "reply", strict: true, schema: req.schema } } } : {}),
      }),
      signal: AbortSignal.timeout(120_000),
    });
    const body = (await res.json().catch(() => ({}))) as ChatResponse;
    return { res, body };
  };
  let param = tokenParamFor(c);
  let format: "schema" | "none" = req.schema ? "schema" : "none";
  let { res, body } = await post(format, param);
  const swap = res.status === 400 ? otherTokenParam(param, body.error?.message ?? "") : null;
  if (swap) {
    param = swap;
    tokenParams.set(tokenParamKey(c), param);
    ({ res, body } = await post(format, param));
  }
  // Some servers don't support structured output: ask for JSON in the prompt instead.
  if (!res.ok && format === "schema" && res.status === 400) {
    format = "none";
    ({ res, body } = await post(format, param));
  }
  if (!res.ok) throw new ProviderError(res.status, body.error?.message ?? res.statusText);
  const choice = body.choices?.[0];
  return { text: (choice?.message?.content ?? "").trim(), refused: Boolean(choice?.message?.refusal), truncated: choice?.finish_reason === "length" };
}

class ProviderError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** A JSON reply, parsed (tolerating text around the object). */
export function parseJson<T>(text: string): T | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

/** Ask for JSON that follows `schema`; throws when it can't be had. */
export async function completeJson<T>(req: Request & { schema: Record<string, unknown> }, conn?: Connection): Promise<T> {
  const r = await complete(req, conn);
  if (r.refused) throw new Error("The AI declined to answer that.");
  const out = parseJson<T>(r.text);
  if (!out) throw new Error(r.truncated ? "The AI's answer was cut off. Try again." : "The AI's answer couldn't be read. Try again.");
  return out;
}

/** Ask for plain text; throws when the model declined or said nothing. */
export async function completeText(req: Request, conn?: Connection) {
  const r = await complete(req, conn);
  if (r.refused) throw new Error("The AI declined to answer that.");
  if (!r.text) throw new Error("The AI returned an empty answer. Try again.");
  return r.text;
}

/** Provider errors, worded for the person who'll see them. */
export function friendlyError(err: unknown): Error {
  if (err instanceof AiUnavailable) return err;
  const status = err instanceof Anthropic.APIError ? err.status : err instanceof ProviderError ? err.status : undefined;
  if (err instanceof Anthropic.APIConnectionError || (err instanceof TypeError && /fetch/i.test(err.message))) return new Error("Couldn't reach the AI provider. Check the base URL in Settings → AI.");
  if (err instanceof Error && err.name === "TimeoutError") return new Error("The AI provider took too long to answer. Try again.");
  if (status === 401) return new Error("The AI provider rejected the API key. Check it in Settings → AI.");
  if (status === 403) return new Error("The API key isn't allowed to use this model.");
  if (status === 404) return new Error("The AI provider doesn't know that model (or the base URL is wrong). Check Settings → AI.");
  if (status === 429) return new Error("The AI provider is rate limiting requests. Try again in a minute.");
  if (status && status >= 400 && status < 500) return new Error(`The AI provider refused the request: ${(err as Error).message}`);
  if (status) return new Error(`The AI provider had a problem (${status}). Try again.`);
  return err instanceof Error ? err : new Error(String(err));
}
