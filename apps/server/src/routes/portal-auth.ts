import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, createSession, destroySession, meContact, portalIdentityToken, portalSessionContactId, requireContact } from "../lib/auth.js";
import { hashPassword, randomToken, sha256, sign, unsign, verifyPassword } from "../lib/crypto.js";
import { ensureDomains, findDomain, requestDomain, requestHost, requestOrigin, stripPort } from "../lib/domains.js";
import { badRequest, forbidden, notFound, unauthorized } from "../lib/errors.js";
import { getSetting } from "../lib/settings.js";
import { queueEmail } from "../services/email.js";
import { findOrCreateContactByEmail } from "../services/contacts.js";
import { config } from "../config.js";
import * as oidc from "../services/oidc.js";

/** Sign-in for end users on the public portal (feedback votes, comments, tickets). */
export const portalAuth = new Hono<AppEnv>();

const email = z.string().trim().toLowerCase().email();

/** With "SSO only" on, the portal's magic-link and password sign-in are switched off. */
async function assertNotSsoOnly() {
  const s = await oidc.getSso("portal");
  if (oidc.ssoReady(s) && s.ssoOnly) throw forbidden("Sign in with single sign-on instead");
}

/** Public: what the portal login page should offer. */
portalAuth.get("/sso", async (c) => {
  const s = await oidc.getSso("portal");
  const enabled = oidc.ssoReady(s);
  return c.json({ enabled, buttonLabel: s.buttonLabel || "Sign in with SSO", ssoOnly: enabled && s.ssoOnly });
});

/*
 * Custom domains: the IdP only knows APP_URL's callback, and session cookies are host-only. A sign-in started on
 * feedback.acme.com runs on APP_URL, then hands the session back with a one-time token (GET /handoff).
 */
const RETURN_COOKIE = "nk_oidc_return";

/** The custom-domain origin to hand the session back to, if this sign-in started on one. */
function pendingReturn(c: Context) {
  const origin = unsign(getCookie(c, RETURN_COOKIE));
  if (!origin) return null;
  try {
    return findDomain(new URL(origin).hostname) ? origin : null;
  } catch {
    return null;
  }
}

portalAuth.get("/oidc/start", async (c) => {
  const next = oidc.safeNext(c.req.query("next"), "/", "/");
  await ensureDomains();
  if (requestDomain(c)) {
    const back = encodeURIComponent(requestOrigin(c));
    return c.redirect(`${config.appUrl}/api/portal/auth/oidc/start?next=${encodeURIComponent(next)}&return_to=${back}`);
  }
  const returnTo = c.req.query("return_to");
  let returnOk = false;
  try {
    returnOk = Boolean(returnTo && findDomain(new URL(returnTo).hostname));
  } catch {}
  if (returnOk)
    setCookie(c, RETURN_COOKIE, sign(returnTo!), { httpOnly: true, sameSite: "Lax", secure: config.appUrl.startsWith("https://"), path: "/api", maxAge: 600 });
  else deleteCookie(c, RETURN_COOKIE, { path: "/api" });
  try {
    return c.redirect((await oidc.beginLogin(c, "portal", next)).href);
  } catch (e) {
    console.warn("[oidc:portal] start failed:", (e as Error).message);
    return c.redirect(`${returnOk ? returnTo : ""}/login?error=${oidc.errorCode(e) === "sso_disabled" ? "sso_disabled" : "sso_unreachable"}`);
  }
});

portalAuth.get("/oidc/callback", async (c) => {
  const fallbackNext = oidc.pendingNext(c, "portal");
  await ensureDomains();
  const returnTo = pendingReturn(c);
  deleteCookie(c, RETURN_COOKIE, { path: "/api" });
  try {
    const { profile: p, settings: s } = await oidc.completeLogin(c, "portal");
    let contact: typeof schema.contacts.$inferSelect | undefined;
    const link = await oidc.findIdentity("portal", p);
    if (link?.contactId) contact = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, link.contactId) });
    if (contact && p.email) oidc.checkDomain(p.email, s);
    if (!contact) {
      const mail = oidc.usableEmail(p, s);
      contact = await findOrCreateContactByEmail(mail, p.name);
    }
    if (contact.blocked) throw new oidc.SsoError("sso_blocked", "This account can't sign in");
    const patch: Partial<typeof schema.contacts.$inferInsert> = {};
    if (!contact.emailVerified && p.email && contact.email === p.email) patch.emailVerified = true;
    if (contact.kind !== "user") patch.kind = "user";
    if (!contact.name && p.name) patch.name = p.name;
    if (!contact.avatarUrl && p.picture) patch.avatarUrl = p.picture;
    if (Object.keys(patch).length) await db.update(schema.contacts).set(patch).where(eq(schema.contacts.id, contact.id));
    await oidc.linkIdentity("portal", p, { contactId: contact.id });
    await createSession(c, { contactId: contact.id });
    if (returnTo) {
      const token = randomToken();
      await db.insert(schema.tokens).values({
        id: sha256(token),
        kind: "portal_handoff",
        email: contact.email ?? "",
        payload: { contactId: contact.id, host: new URL(returnTo).hostname, next: p.next },
        expiresAt: new Date(Date.now() + 2 * 60_000),
      });
      return c.redirect(`${returnTo}/api/portal/auth/handoff?token=${token}`);
    }
    return c.redirect(p.next);
  } catch (e) {
    if (!(e instanceof oidc.SsoError)) console.error("[oidc:portal] callback failed:", e);
    const next = fallbackNext && fallbackNext !== "/" ? `&next=${encodeURIComponent(fallbackNext)}` : "";
    return c.redirect(`${returnTo ?? ""}/login?error=${oidc.errorCode(e)}${next}`);
  }
});

/** Completes an SSO sign-in on a custom domain: swaps the one-time token for a session cookie on this host. */
portalAuth.get("/handoff", async (c) => {
  const token = c.req.query("token") ?? "";
  const t = await db.query.tokens.findFirst({
    where: and(eq(schema.tokens.id, sha256(token)), isNull(schema.tokens.usedAt), gt(schema.tokens.expiresAt, new Date())),
  });
  if (!t || t.kind !== "portal_handoff" || t.payload.host !== stripPort(requestHost(c))) return c.redirect("/login?error=expired");
  await db.update(schema.tokens).set({ usedAt: new Date() }).where(eq(schema.tokens.id, t.id));
  await createSession(c, { contactId: t.payload.contactId as string });
  return c.redirect(oidc.safeNext(t.payload.next as string, "/", "/"));
});

portalAuth.post("/magic-link", async (c) => {
  await assertNotSsoOnly();
  const body = z.object({ email, name: z.string().trim().optional(), redirect: z.string().optional() }).parse(await c.req.json());
  const token = randomToken();
  await ensureDomains();
  await db.insert(schema.tokens).values({
    id: sha256(token),
    kind: "magic_link",
    email: body.email,
    payload: { name: body.name ?? null, redirect: body.redirect?.startsWith("/") ? body.redirect : "/" },
    expiresAt: new Date(Date.now() + 30 * 60_000),
  });
  const ws = await getSetting("workspace");
  await queueEmail({
    to: body.email,
    subject: `Sign in to ${ws.name}`,
    markdown: `Click below to sign in to **${ws.name}**.\n\n[Sign in](${requestOrigin(c)}/api/portal/auth/verify?token=${token})\n\nThis link expires in 30 minutes. If you didn't ask for it, you can ignore this email.`,
  });
  return c.json({ ok: true });
});

portalAuth.get("/verify", async (c) => {
  const token = c.req.query("token") ?? "";
  const t = await db.query.tokens.findFirst({
    where: and(eq(schema.tokens.id, sha256(token)), isNull(schema.tokens.usedAt), gt(schema.tokens.expiresAt, new Date())),
  });
  if (!t || t.kind !== "magic_link") return c.redirect("/login?error=expired");
  await db.update(schema.tokens).set({ usedAt: new Date() }).where(eq(schema.tokens.id, t.id));
  const contact = await findOrCreateContactByEmail(t.email, t.payload.name as string | null);
  if (!contact.emailVerified)
    await db.update(schema.contacts).set({ emailVerified: true, kind: "user" }).where(eq(schema.contacts.id, contact.id));
  await createSession(c, { contactId: contact.id });
  return c.redirect((t.payload.redirect as string) || "/");
});

portalAuth.post("/signup", async (c) => {
  await assertNotSsoOnly();
  const body = z.object({ email, name: z.string().trim().min(1), password: z.string().min(8) }).parse(await c.req.json());
  const existing = await db.query.contacts.findFirst({ where: eq(schema.contacts.email, body.email) });
  if (existing?.passwordHash) throw badRequest("An account with this email already exists. Sign in instead.");
  const contact = await findOrCreateContactByEmail(body.email, body.name);
  const [u] = await db
    .update(schema.contacts)
    .set({ passwordHash: await hashPassword(body.password), name: contact.name ?? body.name, kind: "user" })
    .where(eq(schema.contacts.id, contact.id))
    .returning();
  await createSession(c, { contactId: u.id });
  return c.json({ contact: meContact(u) });
});

portalAuth.post("/login", async (c) => {
  await assertNotSsoOnly();
  const body = z.object({ email, password: z.string() }).parse(await c.req.json());
  const contact = await db.query.contacts.findFirst({ where: eq(schema.contacts.email, body.email) });
  if (!contact || !(await verifyPassword(body.password, contact.passwordHash))) throw unauthorized("Wrong email or password");
  await createSession(c, { contactId: contact.id });
  return c.json({ contact: meContact(contact) });
});

/** For the portal's own messenger: who's signed in, as a short-lived signed token (see lib/auth). */
portalAuth.get("/messenger-identity", async (c) => {
  const contactId = await portalSessionContactId(c);
  if (!contactId) throw unauthorized("Not signed in");
  return c.json({ token: portalIdentityToken(contactId) });
});

portalAuth.post("/logout", async (c) => {
  await destroySession(c, "contact");
  return c.json({ ok: true });
});

portalAuth.patch("/me", requireContact, async (c) => {
  const body = z.object({ name: z.string().trim().min(1).optional() }).parse(await c.req.json());
  const [u] = await db.update(schema.contacts).set(body).where(eq(schema.contacts.id, c.get("contact")!.id)).returning();
  if (!u) throw notFound();
  return c.json({ contact: meContact(u) });
});
