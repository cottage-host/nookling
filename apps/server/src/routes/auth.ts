import { Hono } from "hono";
import { z } from "zod";
import { and, eq, gt, isNull, count, sql } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, createSession, destroySession, meContact, meUser, requireAdmin, requireUser } from "../lib/auth.js";
import { hashPassword, randomToken, sha256, verifyPassword } from "../lib/crypto.js";
import { badRequest, forbidden, notFound, unauthorized } from "../lib/errors.js";
import { getSetting, setSetting } from "../lib/settings.js";
import { queueEmail } from "../services/email.js";
import { config } from "../config.js";
import { seedDefaults } from "../services/seed.js";
import * as oidc from "../services/oidc.js";

export const auth = new Hono<AppEnv>();

const email = z.string().trim().toLowerCase().email();
const password = z.string().min(8, "Password must be at least 8 characters").max(200);

/** Whether first-run setup is needed (no team members yet). */
auth.get("/setup", async (c) => {
  const [{ n }] = await db.select({ n: count() }).from(schema.users);
  return c.json({ needsSetup: n === 0 });
});

auth.post("/setup", async (c) => {
  const body = z
    .object({ workspaceName: z.string().trim().min(1).max(80), name: z.string().trim().min(1), email, password })
    .parse(await c.req.json());
  const passwordHash = await hashPassword(body.password);
  // The lock makes two simultaneous setup requests take turns, so only the first creates an owner.
  const user = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('nookling:setup'))`);
    const [{ n }] = await tx.select({ n: count() }).from(schema.users);
    if (n > 0) throw forbidden("Setup already completed");
    const [created] = await tx
      .insert(schema.users)
      .values({ email: body.email, name: body.name, passwordHash, role: "owner" })
      .returning();
    return created!;
  });
  await setSetting("workspace", { name: body.workspaceName, setupComplete: true });
  await seedDefaults();
  await createSession(c, { userId: user.id });
  return c.json({ user: meUser(user) });
});

auth.post("/login", async (c) => {
  const body = z.object({ email, password: z.string() }).parse(await c.req.json());
  const user = await db.query.users.findFirst({ where: eq(schema.users.email, body.email) });
  if (!user || !(await verifyPassword(body.password, user.passwordHash))) throw unauthorized("Wrong email or password");
  if (await oidc.teamPasswordLoginBlocked(user.role)) throw forbidden("Your workspace requires single sign-on. Use the SSO button to sign in.");
  await createSession(c, { userId: user.id });
  return c.json({ user: meUser(user) });
});

auth.post("/logout", async (c) => {
  await destroySession(c, "user");
  return c.json({ ok: true });
});

auth.get("/me", (c) => {
  const user = c.get("user");
  const contact = c.get("contact");
  return c.json({ user: user ? meUser(user) : null, contact: contact ? meContact(contact) : null });
});

auth.patch("/me", requireUser, async (c) => {
  const body = z
    .object({
      name: z.string().trim().min(1).optional(),
      avatarUrl: z.string().url().nullable().optional(),
      away: z.boolean().optional(),
      currentPassword: z.string().optional(),
      newPassword: password.optional(),
    })
    .parse(await c.req.json());
  const user = c.get("user")!;
  const patch: Partial<typeof schema.users.$inferInsert> = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.avatarUrl !== undefined) patch.avatarUrl = body.avatarUrl;
  if (body.away !== undefined) patch.away = body.away;
  if (body.newPassword) {
    if (!(await verifyPassword(body.currentPassword ?? "", user.passwordHash))) throw badRequest("Current password is wrong");
    patch.passwordHash = await hashPassword(body.newPassword);
  }
  const [u] = await db.update(schema.users).set(patch).where(eq(schema.users.id, user.id)).returning();
  return c.json({ user: meUser(u) });
});

/* ── Team management ── */

auth.get("/team", requireUser, async (c) => {
  const users = await db.query.users.findMany({ orderBy: (u, { asc }) => asc(u.createdAt) });
  const invites = await db.query.tokens.findMany({
    where: and(eq(schema.tokens.kind, "invite"), isNull(schema.tokens.usedAt), gt(schema.tokens.expiresAt, new Date())),
  });
  return c.json({
    users: users.map(meUser),
    invites: invites.map((i) => ({ id: i.id, email: i.email, role: i.payload.role, expiresAt: i.expiresAt })),
  });
});

auth.post("/team/invite", requireAdmin, async (c) => {
  const body = z.object({ email, role: z.enum(["admin", "agent"]).default("agent") }).parse(await c.req.json());
  if (await db.query.users.findFirst({ where: eq(schema.users.email, body.email) })) throw badRequest("Already a member");
  const token = randomToken();
  await db.insert(schema.tokens).values({
    id: sha256(token),
    kind: "invite",
    email: body.email,
    payload: { role: body.role, invitedBy: c.get("user")!.id },
    expiresAt: new Date(Date.now() + 7 * 86400_000),
  });
  const ws = await getSetting("workspace");
  const link = `${config.appUrl}/admin/accept-invite?token=${token}`;
  await queueEmail({
    to: body.email,
    subject: `You're invited to join ${ws.name} on Nookling`,
    markdown: `${c.get("user")!.name} invited you to help run **${ws.name}**.\n\n[Accept the invite](${link})\n\nThis link expires in 7 days.`,
  });
  return c.json({ ok: true, link });
});

auth.delete("/team/invite/:id", requireAdmin, async (c) => {
  await db.delete(schema.tokens).where(and(eq(schema.tokens.id, c.req.param("id")), eq(schema.tokens.kind, "invite")));
  return c.json({ ok: true });
});

auth.get("/invite/:token", async (c) => {
  const t = await db.query.tokens.findFirst({
    where: and(eq(schema.tokens.id, sha256(c.req.param("token"))), isNull(schema.tokens.usedAt), gt(schema.tokens.expiresAt, new Date())),
  });
  if (!t || t.kind !== "invite") throw notFound("This invite is invalid or expired");
  return c.json({ email: t.email });
});

auth.post("/invite/accept", async (c) => {
  const body = z.object({ token: z.string(), name: z.string().trim().min(1), password }).parse(await c.req.json());
  const t = await db.query.tokens.findFirst({
    where: and(eq(schema.tokens.id, sha256(body.token)), isNull(schema.tokens.usedAt), gt(schema.tokens.expiresAt, new Date())),
  });
  if (!t || t.kind !== "invite") throw notFound("This invite is invalid or expired");
  const [user] = await db
    .insert(schema.users)
    .values({ email: t.email, name: body.name, passwordHash: await hashPassword(body.password), role: (t.payload.role as "admin" | "agent") ?? "agent" })
    .returning();
  await db.update(schema.tokens).set({ usedAt: new Date() }).where(eq(schema.tokens.id, t.id));
  // With "Require SSO" on, the new teammate signs in through the identity provider (matched by email).
  if (await oidc.teamPasswordLoginBlocked(user.role)) return c.json({ user: meUser(user), ssoRequired: true });
  await createSession(c, { userId: user.id });
  return c.json({ user: meUser(user) });
});

auth.patch("/team/:id", requireAdmin, async (c) => {
  const body = z.object({ role: z.enum(["admin", "agent"]) }).parse(await c.req.json());
  const target = await db.query.users.findFirst({ where: eq(schema.users.id, c.req.param("id")) });
  if (!target) throw notFound();
  if (target.role === "owner") throw forbidden("The owner's role can't be changed");
  const [u] = await db.update(schema.users).set({ role: body.role }).where(eq(schema.users.id, target.id)).returning();
  return c.json({ user: meUser(u) });
});

auth.delete("/team/:id", requireAdmin, async (c) => {
  const target = await db.query.users.findFirst({ where: eq(schema.users.id, c.req.param("id")) });
  if (!target) throw notFound();
  if (target.role === "owner") throw forbidden("The owner can't be removed");
  await db.delete(schema.users).where(eq(schema.users.id, target.id));
  return c.json({ ok: true });
});

/* ── Password reset (team) ── */

auth.post("/password/forgot", async (c) => {
  const body = z.object({ email }).parse(await c.req.json());
  const user = await db.query.users.findFirst({ where: eq(schema.users.email, body.email) });
  if (user) {
    const token = randomToken();
    await db.insert(schema.tokens).values({
      id: sha256(token),
      kind: "password_reset",
      email: user.email,
      expiresAt: new Date(Date.now() + 3600_000),
    });
    await queueEmail({
      to: user.email,
      subject: "Reset your password",
      markdown: `Someone asked to reset your password.\n\n[Choose a new password](${config.appUrl}/admin/reset-password?token=${token})\n\nIf it wasn't you, ignore this email. The link expires in 1 hour.`,
    });
  }
  return c.json({ ok: true });
});

auth.post("/password/reset", async (c) => {
  const body = z.object({ token: z.string(), password }).parse(await c.req.json());
  const t = await db.query.tokens.findFirst({
    where: and(eq(schema.tokens.id, sha256(body.token)), isNull(schema.tokens.usedAt), gt(schema.tokens.expiresAt, new Date())),
  });
  if (!t || t.kind !== "password_reset") throw notFound("This link is invalid or expired");
  const [user] = await db
    .update(schema.users)
    .set({ passwordHash: await hashPassword(body.password) })
    .where(eq(schema.users.email, t.email))
    .returning();
  await db.update(schema.tokens).set({ usedAt: new Date() }).where(eq(schema.tokens.id, t.id));
  if (user && !(await oidc.teamPasswordLoginBlocked(user.role))) await createSession(c, { userId: user.id });
  return c.json({ ok: true });
});

/* ── Single sign-on (OIDC) ── */

/** Public: what the login page should offer. */
auth.get("/sso", async (c) => {
  const s = await oidc.getSso("team");
  const enabled = oidc.ssoReady(s);
  return c.json({
    enabled,
    buttonLabel: s.buttonLabel || "Sign in with SSO",
    requireSso: enabled && s.requireSso && !oidc.passwordLoginOverride(),
  });
});

auth.get("/oidc/start", async (c) => {
  const next = oidc.safeNext(c.req.query("next"), "/admin", "/admin/inbox");
  try {
    return c.redirect((await oidc.beginLogin(c, "team", next)).href);
  } catch (e) {
    console.warn("[oidc:team] start failed:", (e as Error).message);
    return c.redirect(`/admin/login?error=${oidc.errorCode(e) === "sso_disabled" ? "sso_disabled" : "sso_unreachable"}`);
  }
});

auth.get("/oidc/callback", async (c) => {
  try {
    const { profile: p, settings } = await oidc.completeLogin(c, "team");
    const s = settings as oidc.TeamSso;
    let user: typeof schema.users.$inferSelect | undefined;
    const link = await oidc.findIdentity("team", p);
    if (link?.userId) {
      user = await db.query.users.findFirst({ where: eq(schema.users.id, link.userId) });
      if (user && p.email) oidc.checkDomain(p.email, s);
    }
    if (!user) {
      const mail = oidc.usableEmail(p, s);
      user = await db.query.users.findFirst({ where: eq(schema.users.email, mail) });
      if (!user) {
        if (!s.jitProvisioning) throw new oidc.SsoError("sso_no_account", "No teammate account uses this email");
        [user] = await db
          .insert(schema.users)
          .values({
            email: mail,
            name: p.name || mail.split("@")[0],
            avatarUrl: p.picture,
            role: (oidc.inAdminGroup(p, s) ?? s.defaultRole === "admin") ? "admin" : "agent",
          })
          .returning();
      }
    }
    // Group mapping is re-checked on every sign-in, so leaving the admin group demotes.
    const role = oidc.mappedRole(user.role, p, s);
    if (role) [user] = await db.update(schema.users).set({ role }).where(eq(schema.users.id, user.id)).returning();
    await oidc.linkIdentity("team", p, { userId: user.id });
    await createSession(c, { userId: user.id });
    return c.redirect(p.next);
  } catch (e) {
    if (!(e instanceof oidc.SsoError)) console.error("[oidc:team] callback failed:", e);
    return c.redirect(`/admin/login?error=${oidc.errorCode(e)}`);
  }
});

/* SSO configuration (admins only; secrets are write-only). */

auth.get("/sso/config", requireAdmin, async (c) => {
  const [team, portal] = await Promise.all([oidc.getSso("team"), oidc.getSso("portal")]);
  return c.json({
    team: oidc.redactSso(team),
    portal: oidc.redactSso(portal),
    redirectUris: { team: oidc.redirectUri("team"), portal: oidc.redirectUri("portal") },
    passwordLoginOverride: oidc.passwordLoginOverride(),
  });
});

const ssoBase = {
  enabled: z.boolean(),
  issuer: z.string().trim().max(500),
  clientId: z.string().trim().max(500),
  clientSecret: z.string().max(2000).optional(),
  clearClientSecret: z.boolean().optional(),
  scopes: z.string().trim().max(500),
  buttonLabel: z.string().trim().max(60),
  allowedDomains: z.array(z.string().trim().max(200)).max(100),
  trustUnverifiedEmail: z.boolean(),
};
const ssoSchemas = {
  team: z
    .object({
      ...ssoBase,
      jitProvisioning: z.boolean(),
      defaultRole: z.enum(["admin", "agent"]),
      adminGroupClaim: z.string().trim().max(100),
      adminGroupValue: z.string().trim().max(200),
      requireSso: z.boolean(),
    })
    .partial(),
  portal: z.object({ ...ssoBase, ssoOnly: z.boolean() }).partial(),
};

auth.put("/sso/config/:kind", requireAdmin, async (c) => {
  const kind = c.req.param("kind") as oidc.SsoKind;
  if (kind !== "team" && kind !== "portal") throw notFound();
  const patch = ssoSchemas[kind].parse(await c.req.json());
  const next = { ...(await oidc.getSso(kind)), ...patch } as oidc.TeamSso & oidc.PortalSso;
  if (next.enabled && (!next.issuer.trim() || !next.clientId.trim())) throw badRequest("Add the issuer URL and client ID before turning SSO on");
  if (next.issuer.trim()) {
    try {
      new URL(next.issuer.trim());
    } catch {
      throw badRequest("The issuer URL isn't a valid URL");
    }
  }
  return c.json({ value: oidc.redactSso(await oidc.saveSso(kind, patch)) });
});

auth.post("/sso/test", requireAdmin, async (c) => {
  const body = z.object({ issuer: z.string().trim().min(1, "Enter the issuer URL first") }).parse(await c.req.json());
  return c.json(await oidc.testDiscovery(body.issuer));
});
