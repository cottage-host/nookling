import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { desc, eq, sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { z } from "zod";
import { db, schema } from "../../db/index.js";
import type { AppEnv, User } from "../../lib/auth.js";

export type ApiKey = typeof schema.apiKeys.$inferSelect;
export type ApiEnv = { Variables: AppEnv["Variables"] & { apiKey: ApiKey } };
export type ApiCtx = Context<ApiEnv>;

/** An error rendered as `{ error: { code, message } }`. */
export class ApiError extends HTTPException {
  constructor(
    status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500,
    public code: string,
    message: string,
  ) {
    super(status, { message });
  }
}
export const notFound = (what: string) => new ApiError(404, "not_found", `${what} not found`);
export const invalid = (message: string) => new ApiError(422, "unprocessable", message);

const STATUS_CODES: Record<number, string> = {
  400: "invalid_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  422: "unprocessable",
  429: "rate_limited",
};
export const codeFor = (status: number) => STATUS_CODES[status] ?? "server_error";

/** Parse the JSON body with a zod schema (errors become 400 invalid_request). */
export async function input<T extends z.ZodType>(c: Context, s: T): Promise<z.infer<T>> {
  const raw = await c.req.json().catch(() => {
    throw new ApiError(400, "invalid_json", "The request body must be valid JSON");
  });
  return s.parse(raw);
}

/* ───────────── Cursor pagination (newest first) ───────────── */

const encode = (at: Date, id: string) => Buffer.from(`${at.toISOString()}|${id}`).toString("base64url");
function decode(cursor: string | undefined) {
  if (!cursor) return null;
  const [at, id] = Buffer.from(cursor, "base64url").toString().split("|");
  if (!at || !id || Number.isNaN(Date.parse(at))) throw new ApiError(400, "invalid_cursor", "That cursor isn't valid. Use next_cursor from the previous page.");
  return { at, id };
}

/**
 * Keyset pagination on (created_at, id), newest first. Timestamps are compared at
 * millisecond precision so cursors round-trip through JSON exactly.
 */
export function pager(c: Context, createdCol: AnyColumn, idCol: AnyColumn) {
  const raw = Number(c.req.query("limit") ?? 25);
  const limit = Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 1), 100) : 25;
  const cur = decode(c.req.query("cursor"));
  const ts = sql`date_trunc('milliseconds', ${createdCol})`;
  return {
    fetch: limit + 1,
    where: cur ? sql`(${ts}, ${idCol}) < (${cur.at}::timestamptz, ${cur.id})` : undefined,
    orderBy: [sql`${ts} desc`, desc(idCol)] as SQL[],
    page<T>(rows: T[], key: (r: T) => { createdAt: Date; id: string }) {
      const data = rows.slice(0, limit);
      const last = data[data.length - 1];
      return { data, next_cursor: rows.length > limit && last ? encode(key(last).createdAt, key(last).id) : null };
    },
  };
}

export const isoDate = (v: string | undefined, name: string) => {
  if (!v) return undefined;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new ApiError(400, "invalid_request", `${name} must be an ISO 8601 date`);
  return d;
};

/* ───────────── Acting teammate ───────────── */

/**
 * The teammate an action is performed as: `author_id` or `author_email` when given,
 * otherwise the teammate who created the API key.
 */
export async function actingTeammate(c: ApiCtx, who: { author_id?: string | null; author_email?: string | null }): Promise<User> {
  if (who.author_id) {
    const u = await db.query.users.findFirst({ where: eq(schema.users.id, who.author_id) });
    if (!u) throw invalid("No teammate with that author_id");
    return u;
  }
  if (who.author_email) {
    const u = await db.query.users.findFirst({ where: eq(schema.users.email, who.author_email.trim().toLowerCase()) });
    if (!u) throw invalid("No teammate with that author_email");
    return u;
  }
  const key = c.get("apiKey");
  const u = key.createdById ? await db.query.users.findFirst({ where: eq(schema.users.id, key.createdById) }) : null;
  if (!u) throw invalid("Pass author_id or author_email: the teammate who created this API key no longer exists");
  return u;
}
