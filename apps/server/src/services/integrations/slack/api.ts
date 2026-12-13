/**
 * Minimal Slack Web API client on plain fetch.
 *  - `SLACK_API_URL` overrides the base (default https://slack.com/api), e.g. for a local mock.
 *  - 429s are retried after `Retry-After` seconds (up to 3 tries, waits capped at 30 s).
 *  - `ok: false` responses throw a SlackApiError carrying Slack's error code.
 */

export const slackApiBase = () => (process.env.SLACK_API_URL ?? "https://slack.com/api").replace(/\/$/, "");
/** The OAuth authorize page lives next to the API: https://slack.com/oauth/v2/authorize. */
export const slackAuthorizeUrl = () => `${slackApiBase().replace(/\/api$/, "")}/oauth/v2/authorize`;

export class SlackApiError extends Error {
  constructor(public code: string, public method: string) {
    super(`Slack ${method} failed: ${code}`);
  }
}

const MAX_TRIES = 3;
const TIMEOUT_MS = 10_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Opts = {
  /** Bot token (Bearer). */
  token?: string;
  /** Send as application/x-www-form-urlencoded (oauth.v2.access, users.info …) instead of JSON. */
  form?: boolean;
  /** HTTP basic auth (client id + secret) for oauth.v2.access. */
  basic?: { user: string; pass: string };
};

export async function slackCall<T = Record<string, unknown>>(method: string, args: Record<string, unknown> = {}, opts: Opts = {}): Promise<T & { ok: true }> {
  const headers: Record<string, string> = { "User-Agent": "Nookling-Slack/1.0" };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.basic) headers.Authorization = `Basic ${Buffer.from(`${opts.basic.user}:${opts.basic.pass}`).toString("base64")}`;
  let body: string;
  if (opts.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(args)) if (v !== undefined && v !== null) p.set(k, typeof v === "string" ? v : JSON.stringify(v));
    body = p.toString();
  } else {
    headers["Content-Type"] = "application/json; charset=utf-8";
    body = JSON.stringify(args);
  }

  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${slackApiBase()}/${method}`, { method: "POST", headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      const e = err as Error & { cause?: { code?: string } };
      throw new SlackApiError(e.name === "TimeoutError" ? "timeout" : `network_error (${e.cause?.code ?? e.message})`, method);
    }
    if (res.status === 429 && attempt < MAX_TRIES) {
      const wait = Math.min(Number(res.headers.get("retry-after")) || 1, 30);
      await res.body?.cancel().catch(() => {});
      await sleep(wait * 1000);
      continue;
    }
    if (res.status === 429) throw new SlackApiError("ratelimited", method);
    const data = (await res.json().catch(() => null)) as (Record<string, unknown> & { ok?: boolean; error?: string }) | null;
    if (!data) throw new SlackApiError(`http_${res.status}`, method);
    if (!data.ok) throw new SlackApiError(data.error ?? "unknown_error", method);
    return data as T & { ok: true };
  }
}

/** POST a message to a Slack `response_url` (interactivity), best-effort. */
export async function respondTo(responseUrl: string, payload: Record<string, unknown>) {
  await fetch(responseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch((e) => console.error("slack response_url", e));
}
