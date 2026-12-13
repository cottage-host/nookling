import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { config } from "../config.js";

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");
export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
export const hmac = (key: string, s: string) => crypto.createHmac("sha256", key).update(s).digest("hex");

export const hashPassword = (pw: string) => bcrypt.hash(pw, 11);
export const verifyPassword = (pw: string, hash: string | null | undefined) =>
  hash ? bcrypt.compare(pw, hash) : Promise.resolve(false);

export function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/** Signed, stateless token: `<payload>.<sig>`. Used for widget contact tokens. */
export function sign(payload: string) {
  return `${payload}.${hmac(config.secret, payload).slice(0, 32)}`;
}
export function unsign(token: string | undefined | null): string | null {
  if (!token) return null;
  const i = token.lastIndexOf(".");
  if (i < 0) return null;
  const payload = token.slice(0, i);
  return safeEqual(sign(payload), token) ? payload : null;
}

/* Reversible encryption for secrets we must use later (mailbox passwords). AES-256-GCM, keyed from SECRET_KEY.
   The "inglenook" salt predates the rename to Nookling; changing it would make every stored secret unreadable. */
const secretKey = () => crypto.createHash("sha256").update(`inglenook:secrets:${config.secret}`).digest();

export function encryptSecret(plain: string) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", secretKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(":");
}

/** Null when missing or unreadable (e.g. SECRET_KEY changed since it was saved). */
export function decryptSecret(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const [v, iv, tag, data] = stored.split(":");
  if (v !== "v1" || !iv || !tag || data === undefined) return null;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", secretKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
