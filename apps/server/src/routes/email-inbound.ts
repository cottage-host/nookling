import { Hono } from "hono";
import type { AppEnv } from "../lib/auth.js";
import { config } from "../config.js";
import { safeEqual } from "../lib/crypto.js";
import { badRequest, notFound, unauthorized } from "../lib/errors.js";
import { processInboundEmail } from "../services/email/inbound.js";

/**
 * Inbound email webhook, an alternative to IMAP polling:
 *   POST /api/email/inbound?secret=<INBOUND_EMAIL_SECRET>
 * Body: raw MIME (message/rfc822 or text/plain), JSON `{ raw }` or Postmark-style
 * `{ RawEmail }`, or a Mailgun-style form with a `body-mime` field.
 */
export const emailInbound = new Hono<AppEnv>();

const MAX_BYTES = 30 * 1024 * 1024;

async function readRaw(req: Request): Promise<Buffer | string | null> {
  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("application/json")) {
    const body = (await req.json()) as Record<string, unknown>;
    const raw = body.raw ?? body.RawEmail ?? body["body-mime"];
    return typeof raw === "string" ? raw : null;
  }
  if (type.includes("application/x-www-form-urlencoded")) {
    // Mailgun posts `body-mime`; anything else (e.g. curl's default type) is the raw email itself.
    const text = await req.text();
    const field = /(^|&)body-mime=/.test(text) ? new URLSearchParams(text).get("body-mime") : null;
    return field ?? text;
  }
  if (type.includes("multipart/form-data")) {
    const form = await req.formData();
    const field = form.get("body-mime") ?? form.get("raw") ?? form.get("email") ?? form.get("message");
    if (typeof field === "string") return field;
    if (field instanceof File) return Buffer.from(await field.arrayBuffer());
    return null;
  }
  return Buffer.from(await req.arrayBuffer());
}

emailInbound.post("/inbound", async (c) => {
  const expected = config.inboundWebhookSecret;
  if (!expected) throw notFound();
  const given = c.req.query("secret") ?? c.req.header("x-inbound-secret") ?? "";
  if (!safeEqual(given, expected)) throw unauthorized("Invalid secret");
  const len = Number(c.req.header("content-length") ?? 0);
  if (len > MAX_BYTES) throw badRequest("Email is too large");

  const raw = await readRaw(c.req.raw);
  if (!raw || raw.length === 0) throw badRequest("Send the raw email as the body, as JSON { raw }, or as a body-mime form field");
  const result = await processInboundEmail(raw);
  return c.json({ ok: true, ...result });
});
