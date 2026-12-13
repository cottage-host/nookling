import crypto from "node:crypto";
import { safeEqual } from "../../../lib/crypto.js";
import { IntegrationError } from "./types.js";

/** JSON request with a timeout and readable errors. `label` names the service in messages ("GitHub"). */
export async function requestJson<T>(label: string, url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<{ status: number; data: T }> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 15_000) });
  } catch (err) {
    const reason = (err as Error).name === "TimeoutError" ? "timed out" : (err as Error).message;
    throw new IntegrationError(`Couldn't reach ${label} (${reason}).`, 502);
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { status: res.status, data: data as T };
}

/** Constant-time check of a hex HMAC-SHA256 signature over the raw body. */
export function hmacMatches(secret: string, raw: string, signatureHex: string | undefined) {
  if (!secret || !signatureHex) return false;
  const expected = crypto.createHmac("sha256", secret).update(raw, "utf8").digest("hex");
  return safeEqual(expected, signatureHex.trim().toLowerCase());
}
