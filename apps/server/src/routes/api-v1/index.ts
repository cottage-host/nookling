import { Hono, type MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, eq, isNull } from "drizzle-orm";
import { ZodError } from "zod";
import { db, schema } from "../../db/index.js";
import { sha256 } from "../../lib/crypto.js";
import { ApiError, codeFor, type ApiEnv } from "./helpers.js";
import { inboxApi } from "./inbox.js";
import { contentApi } from "./content.js";
import { companiesApi } from "./companies.js";
import { eventsApi } from "./events.js";
import { openApiDocument } from "./openapi.js";
import "../../services/webhooks/hooks.js";

/**
 * Public REST API, v1. `Authorization: Bearer nk_live_…`.
 * JSON in and out; lists are `{ data, next_cursor }`, single objects `{ data }`,
 * errors `{ error: { code, message } }`.
 */
export const apiV1 = new Hono<ApiEnv>();

export const RATE_LIMIT = 600;
const WINDOW_MS = 60_000;
const windows = new Map<string, { start: number; count: number }>();
const lastUsedWrites = new Map<string, number>();

/** Bearer API key → `apiKey`; per-key fixed-window rate limit; throttled lastUsedAt. */
const apiKeyAuth: MiddlewareHandler<ApiEnv> = async (c, next) => {
  const authz = c.req.header("authorization") ?? "";
  const token = /^Bearer\s+(\S+)$/i.exec(authz)?.[1];
  if (!token) throw new ApiError(401, "unauthorized", "Send your API key as `Authorization: Bearer nk_live_…`");
  const key = await db.query.apiKeys.findFirst({ where: and(eq(schema.apiKeys.keyHash, sha256(token)), isNull(schema.apiKeys.revokedAt)) });
  if (!key) throw new ApiError(401, "unauthorized", "This API key is invalid or has been revoked");

  const now = Date.now();
  let w = windows.get(key.id);
  if (!w || now - w.start >= WINDOW_MS) windows.set(key.id, (w = { start: now, count: 0 }));
  w.count++;
  c.header("X-RateLimit-Limit", String(RATE_LIMIT));
  c.header("X-RateLimit-Remaining", String(Math.max(0, RATE_LIMIT - w.count)));
  c.header("X-RateLimit-Reset", String(Math.ceil((w.start + WINDOW_MS) / 1000)));
  if (w.count > RATE_LIMIT) {
    c.header("Retry-After", String(Math.ceil((w.start + WINDOW_MS - now) / 1000)));
    throw new ApiError(429, "rate_limited", `Rate limit of ${RATE_LIMIT} requests per minute exceeded`);
  }

  if (now - (lastUsedWrites.get(key.id) ?? 0) > 60_000) {
    lastUsedWrites.set(key.id, now);
    void db.update(schema.apiKeys).set({ lastUsedAt: new Date() }).where(eq(schema.apiKeys.id, key.id)).catch(() => {});
  }
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && key.scope !== "read_write")
    throw new ApiError(403, "insufficient_scope", "This API key is read-only. Create a key with read & write access to make changes.");
  c.set("apiKey", key);
  await next();
};

apiV1.onError((err, c) => {
  if (err instanceof ZodError) {
    const first = err.issues[0];
    const message = first ? `${first.path.join(".") || "body"}: ${first.message}` : "Invalid request";
    return c.json({ error: { code: "invalid_request", message } }, 400);
  }
  if (err instanceof ApiError) return c.json({ error: { code: err.code, message: err.message } }, err.status);
  if (err instanceof HTTPException) {
    const status = err.status === 400 ? 422 : err.status;
    return c.json({ error: { code: codeFor(status), message: err.message } }, status);
  }
  if (err instanceof SyntaxError) return c.json({ error: { code: "invalid_json", message: "The request body must be valid JSON" } }, 400);
  console.error(err);
  return c.json({ error: { code: "server_error", message: "Something went wrong on our side" } }, 500);
});

// The spec is public, so tools can fetch it without a key.
apiV1.get("/openapi.json", (c) => c.json(openApiDocument()));

apiV1.use("*", apiKeyAuth);
apiV1.route("/", inboxApi);
apiV1.route("/", contentApi);
apiV1.route("/", companiesApi);
apiV1.route("/", eventsApi);
apiV1.all("*", (c) => c.json({ error: { code: "not_found", message: `No endpoint ${c.req.method} ${c.req.path}` } }, 404));
