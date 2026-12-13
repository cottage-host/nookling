import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { and, eq, gt } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { randomToken, sha256, unsign, sign } from "./crypto.js";
import { forbidden, unauthorized } from "./errors.js";

export type User = typeof schema.users.$inferSelect;
export type Contact = typeof schema.contacts.$inferSelect;

export type AppEnv = {
  Variables: {
    user: User | null;
    contact: Contact | null;
  };
};

const USER_COOKIE = "nk_session";
const CONTACT_COOKIE = "nk_contact";
/** Cookie names from before the rename; still read so nobody is signed out. */
const LEGACY_COOKIE: Record<string, string> = { [USER_COOKIE]: "ing_session", [CONTACT_COOKIE]: "ing_contact" };
const readCookie = (c: Context, name: string) => getCookie(c, name) ?? getCookie(c, LEGACY_COOKIE[name]!);
const SESSION_DAYS = 30;

export async function createSession(c: Context, who: { userId?: string; contactId?: string }) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await db.insert(schema.sessions).values({ id: sha256(token), userId: who.userId, contactId: who.contactId, expiresAt });
  setCookie(c, who.userId ? USER_COOKIE : CONTACT_COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: config.appUrl.startsWith("https://"),
    path: "/",
    expires: expiresAt,
  });
}

export async function destroySession(c: Context, kind: "user" | "contact") {
  const name = kind === "user" ? USER_COOKIE : CONTACT_COOKIE;
  const token = readCookie(c, name);
  if (token) await db.delete(schema.sessions).where(eq(schema.sessions.id, sha256(token)));
  deleteCookie(c, name, { path: "/" });
  deleteCookie(c, LEGACY_COOKIE[name]!, { path: "/" });
}

async function sessionFor(token: string | undefined) {
  if (!token) return null;
  return db.query.sessions.findFirst({
    where: and(eq(schema.sessions.id, sha256(token)), gt(schema.sessions.expiresAt, new Date())),
  });
}

/** Widget contact tokens are stateless signed ids, sent as `Authorization: Contact <token>`. */
export const contactToken = (contactId: string) => sign(`c:${contactId}`);
export function contactIdFromToken(token: string | undefined | null) {
  const p = unsign(token);
  return p?.startsWith("c:") ? p.slice(2) : null;
}

/**
 * Short-lived proof that a customer is signed in to the portal, handed by the portal page to
 * its own messenger (whose frame sends no cookies). Issued only from a real portal session.
 */
const PORTAL_IDENTITY_MS = 10 * 60_000;
export const portalIdentityToken = (contactId: string) => sign(`pi:${contactId}:${Date.now() + PORTAL_IDENTITY_MS}`);
/**
 * The contact a portal identity token names, if it's still fresh. An expired one still counts
 * for the contact this messenger already chats as (`sessionContactId`): the portal is a
 * single-page app and the messenger re-boots on navigation long after the token was issued.
 */
export function contactIdFromPortalIdentity(token: string | undefined | null, sessionContactId: string | null) {
  const p = unsign(token);
  const m = p?.match(/^pi:(.+):(\d+)$/);
  if (!m) return null;
  return Number(m[2]) > Date.now() || m[1] === sessionContactId ? m[1] : null;
}

/** The customer signed in to the portal by cookie (ignores widget tokens in the Authorization header). */
export async function portalSessionContactId(c: Context) {
  return (await sessionFor(readCookie(c, CONTACT_COOKIE)))?.contactId ?? null;
}

/** Resolves the current team member and/or contact on every request. */
export const loadIdentity: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set("user", null);
  c.set("contact", null);

  const userSession = await sessionFor(readCookie(c, USER_COOKIE));
  if (userSession?.userId) {
    const user = await db.query.users.findFirst({ where: eq(schema.users.id, userSession.userId) });
    c.set("user", user ?? null);
  }

  let contactId: string | null = null;
  const authz = c.req.header("authorization");
  if (authz?.startsWith("Contact ")) contactId = contactIdFromToken(authz.slice(8));
  if (!contactId) {
    const s = await sessionFor(readCookie(c, CONTACT_COOKIE));
    contactId = s?.contactId ?? null;
  }
  if (contactId) {
    const contact = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, contactId) });
    if (contact && !contact.blocked) c.set("contact", contact);
  }
  await next();
};

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get("user")) throw unauthorized();
  await next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get("user");
  if (!user) throw unauthorized();
  if (user.role === "agent") throw forbidden("Admins only");
  await next();
};

export const requireContact: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get("contact")) throw unauthorized("Sign in to continue");
  await next();
};

/** Public-facing shape of a team member. */
export const publicUser = (u: Pick<User, "id" | "name" | "avatarUrl">) => ({ id: u.id, name: u.name, avatarUrl: u.avatarUrl });
export const meUser = (u: User) => ({ id: u.id, name: u.name, email: u.email, role: u.role, avatarUrl: u.avatarUrl, away: u.away });
export const meContact = (ct: Contact) => ({ id: ct.id, name: ct.name, email: ct.email, avatarUrl: ct.avatarUrl, kind: ct.kind });
