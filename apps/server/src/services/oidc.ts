/**
 * Generic OpenID Connect single sign-on (authorization code + PKCE + state + nonce).
 * Two independent configurations: `team` (admin login) and `portal` (customers on the public portal).
 */
import * as client from "openid-client";
import type { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { sign, unsign, sha256 } from "../lib/crypto.js";
import { defaults, getSetting, setSetting, type Settings } from "../lib/settings.js";

export type SsoKind = "team" | "portal";
export type TeamSso = Settings["sso"]["team"];
export type PortalSso = Settings["sso"]["portal"];
type AnySso = TeamSso | PortalSso;

/** `ALLOW_PASSWORD_LOGIN=true` re-enables password login for everyone (recovery from a broken IdP). */
export const passwordLoginOverride = () => process.env.ALLOW_PASSWORD_LOGIN === "true";
/** Plain-http issuers are allowed outside production, or with `OIDC_ALLOW_HTTP=true`. */
const allowHttp = () => !config.isProd || process.env.OIDC_ALLOW_HTTP === "true";

export const redirectUri = (kind: SsoKind) =>
  kind === "team" ? `${config.appUrl}/api/auth/oidc/callback` : `${config.appUrl}/api/portal/auth/oidc/callback`;

export class SsoError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

/* ── Settings ── */

export async function getSso<K extends SsoKind>(kind: K): Promise<Settings["sso"][K]> {
  const s = await getSetting("sso");
  return { ...defaults.sso[kind], ...(s[kind] ?? {}) } as Settings["sso"][K];
}

/** True when the configuration is complete enough to start a sign-in. */
export const ssoReady = (s: AnySso) => Boolean(s.enabled && s.issuer && s.clientId);

/** Effective "Require SSO" for teammates (owner is always exempt). */
export async function teamPasswordLoginBlocked(role: "owner" | "admin" | "agent") {
  if (role === "owner" || passwordLoginOverride()) return false;
  const s = await getSso("team");
  return ssoReady(s) && s.requireSso;
}

/** Shape returned to admins: secrets replaced by a flag. */
export const redactSso = (s: AnySso) => ({ ...s, clientSecret: "", clientSecretSet: Boolean(s.clientSecret) });

export async function saveSso(kind: SsoKind, patch: Record<string, unknown>) {
  const all = await getSetting("sso");
  const current = { ...defaults.sso[kind], ...(all[kind] ?? {}) } as AnySso;
  const next = { ...current, ...patch } as AnySso;
  // An empty/omitted secret keeps the stored one; `clearClientSecret` removes it.
  if (!patch.clientSecret) next.clientSecret = current.clientSecret;
  if (patch.clearClientSecret) next.clientSecret = "";
  delete (next as Record<string, unknown>).clearClientSecret;
  delete (next as Record<string, unknown>).clientSecretSet;
  next.issuer = next.issuer.trim().replace(/\/$/, "");
  next.allowedDomains = next.allowedDomains.map((d) => d.trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
  await setSetting("sso", { ...all, [kind]: next });
  invalidateDiscovery();
  return next;
}

/* ── Discovery (cached per issuer + client for 1 hour) ── */

const discoveryCache = new Map<string, { at: number; config: Promise<client.Configuration> }>();
const DISCOVERY_TTL = 3600_000;
export const invalidateDiscovery = () => discoveryCache.clear();

function issuerUrl(issuer: string) {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    throw new SsoError("sso_config", "The issuer URL isn't a valid URL");
  }
  if (url.protocol === "http:" && !allowHttp())
    throw new SsoError("sso_config", "The issuer must use https (set OIDC_ALLOW_HTTP=true to allow http)");
  return url;
}

export async function discover(s: Pick<AnySso, "issuer" | "clientId" | "clientSecret">): Promise<client.Configuration> {
  const url = issuerUrl(s.issuer);
  const key = `${s.issuer}|${s.clientId}|${sha256(s.clientSecret || "")}`;
  const hit = discoveryCache.get(key);
  if (hit && Date.now() - hit.at < DISCOVERY_TTL) return hit.config;
  const p = client.discovery(
    url,
    s.clientId || "nookling",
    s.clientSecret ? { client_secret: s.clientSecret } : undefined,
    s.clientSecret ? client.ClientSecretPost(s.clientSecret) : client.None(),
    { execute: url.protocol === "http:" ? [client.allowInsecureRequests] : [], timeout: 10 },
  );
  discoveryCache.set(key, { at: Date.now(), config: p });
  p.catch(() => discoveryCache.delete(key));
  return p;
}

/** Runs discovery for the settings page's "Test connection" button. */
export async function testDiscovery(issuer: string) {
  try {
    const cfg = await client.discovery(issuerUrl(issuer.trim().replace(/\/$/, "")), "nookling-test", undefined, client.None(), {
      execute: issuer.startsWith("http:") ? [client.allowInsecureRequests] : [],
      timeout: 10,
    });
    const m = cfg.serverMetadata();
    return {
      ok: true as const,
      issuer: m.issuer,
      authorizationEndpoint: m.authorization_endpoint ?? null,
      tokenEndpoint: m.token_endpoint ?? null,
      userinfoEndpoint: m.userinfo_endpoint ?? null,
      endSessionEndpoint: m.end_session_endpoint ?? null,
      supportsPkce: m.code_challenge_methods_supported ? m.supportsPKCE() : null,
      scopesSupported: m.scopes_supported ?? null,
    };
  } catch (e) {
    return { ok: false as const, error: describeError(e) };
  }
}

function describeError(e: unknown): string {
  if (e instanceof SsoError) return e.message;
  const err = e as Error & { code?: string; cause?: unknown };
  const c = err.cause as { message?: string; code?: string; errors?: { code?: string }[] } | undefined;
  const detail = c?.code || c?.errors?.[0]?.code || c?.message;
  const cause = detail ? ` (${detail})` : "";
  if (err.code === "OAUTH_RESPONSE_IS_NOT_CONFORM" || err.code === "OAUTH_RESPONSE_IS_NOT_JSON")
    return `The issuer didn't return a valid discovery document (${err.message})`;
  if (err.name === "TimeoutError" || err.name === "AbortError") return "The issuer didn't respond within 10 seconds";
  if (err.message === "fetch failed") return `Couldn't reach the issuer${cause}`;
  return `${err.message || "Discovery failed"}${cause}`;
}

/* ── Login state cookie (state, nonce, PKCE verifier, redirect target; 10 minutes) ── */

const STATE_TTL = 10 * 60_000;
const cookieName = (kind: SsoKind) => `nk_oidc_${kind}`;
type LoginState = { s: string; n: string; v: string; next: string; exp: number };

/** Returns the IdP authorization URL and sets the state cookie. */
export async function beginLogin(c: Context, kind: SsoKind, next: string) {
  const s = await getSso(kind);
  if (!ssoReady(s)) throw new SsoError("sso_disabled", "Single sign-on isn't set up");
  const cfg = await discover(s);
  const st: LoginState = {
    s: client.randomState(),
    n: client.randomNonce(),
    v: client.randomPKCECodeVerifier(),
    next,
    exp: Date.now() + STATE_TTL,
  };
  setCookie(c, cookieName(kind), sign(Buffer.from(JSON.stringify(st)).toString("base64url")), {
    httpOnly: true,
    sameSite: "Lax",
    secure: config.appUrl.startsWith("https://"),
    path: "/api",
    maxAge: STATE_TTL / 1000,
  });
  const scope = s.scopes.trim() || "openid email profile";
  return client.buildAuthorizationUrl(cfg, {
    redirect_uri: redirectUri(kind),
    scope: scope.split(/\s+/).includes("openid") ? scope : `openid ${scope}`,
    state: st.s,
    nonce: st.n,
    code_challenge: await client.calculatePKCECodeChallenge(st.v),
    code_challenge_method: "S256",
  });
}

function readState(c: Context, kind: SsoKind): LoginState | null {
  const raw = unsign(getCookie(c, cookieName(kind)));
  deleteCookie(c, cookieName(kind), { path: "/api" });
  if (!raw) return null;
  try {
    const st = JSON.parse(Buffer.from(raw, "base64url").toString()) as LoginState;
    return st.exp > Date.now() ? st : null;
  } catch {
    return null;
  }
}

/** Peek at the redirect target of the pending login (for error redirects). */
export function pendingNext(c: Context, kind: SsoKind) {
  const raw = unsign(getCookie(c, cookieName(kind)));
  try {
    return raw ? (JSON.parse(Buffer.from(raw, "base64url").toString()) as LoginState).next : null;
  } catch {
    return null;
  }
}

export type SsoProfile = {
  issuer: string;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
  claims: Record<string, unknown>;
  next: string;
};

/** Validates the callback (state, PKCE, ID token incl. nonce) and returns the user's profile. */
export async function completeLogin(c: Context, kind: SsoKind): Promise<{ profile: SsoProfile; settings: AnySso }> {
  const st = readState(c, kind);
  const q = c.req.query();
  if (q.error) {
    const desc = q.error_description ? `: ${q.error_description}` : "";
    throw new SsoError(q.error === "access_denied" ? "sso_denied" : "sso_idp", `The identity provider returned ${q.error}${desc}`);
  }
  if (!st) throw new SsoError("sso_state", "Your sign-in session expired. Try again.");
  const s = await getSso(kind);
  if (!ssoReady(s)) throw new SsoError("sso_disabled", "Single sign-on isn't set up");
  const cfg = await discover(s);
  const currentUrl = new URL(redirectUri(kind));
  currentUrl.search = new URL(c.req.url).search;

  let tokens: Awaited<ReturnType<typeof client.authorizationCodeGrant>>;
  try {
    tokens = await client.authorizationCodeGrant(cfg, currentUrl, {
      expectedState: st.s,
      expectedNonce: st.n,
      pkceCodeVerifier: st.v,
      idTokenExpected: true,
    });
  } catch (e) {
    const err = e as Error & { code?: string; error?: string; error_description?: string };
    console.warn(`[oidc:${kind}] code exchange failed:`, err.code ?? "", err.message, err.error ?? "", err.error_description ?? "");
    const cause = (err as { cause?: { message?: string; claim?: string } }).cause;
    if (cause) console.warn(`[oidc:${kind}] cause:`, cause.claim ?? "", cause.message ?? cause);
    // State / nonce / iss mismatches: the response doesn't belong to this browser's sign-in attempt.
    const stateish =
      /state|nonce/i.test(err.message) || err.code === "OAUTH_INVALID_RESPONSE" || err.code === "OAUTH_JWT_CLAIM_COMPARISON_FAILED";
    throw new SsoError(stateish ? "sso_state" : "sso_failed", err.error_description || err.message);
  }
  const idt = tokens.claims();
  if (!idt) throw new SsoError("sso_failed", "The identity provider didn't return an ID token");
  let claims: Record<string, unknown> = { ...idt };
  const m = cfg.serverMetadata();
  if ((!claims.email || !claims.name) && m.userinfo_endpoint && tokens.access_token) {
    try {
      const info = await client.fetchUserInfo(cfg, tokens.access_token, idt.sub);
      const merged: Record<string, unknown> = { ...info, ...claims };
      if (!claims.email && typeof info.email === "string") {
        merged.email = info.email;
        merged.email_verified = info.email_verified;
      }
      if (!claims.name && info.name) merged.name = info.name;
      claims = merged;
    } catch (e) {
      console.warn(`[oidc:${kind}] userinfo failed:`, (e as Error).message);
    }
  }
  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : null;
  const verified = claims.email_verified === true || claims.email_verified === "true";
  const name =
    (typeof claims.name === "string" && claims.name) ||
    [claims.given_name, claims.family_name].filter((x) => typeof x === "string" && x).join(" ") ||
    (typeof claims.preferred_username === "string" ? claims.preferred_username : null) ||
    null;
  return {
    settings: s,
    profile: {
      issuer: idt.iss,
      subject: idt.sub,
      email,
      emailVerified: verified,
      name,
      picture: typeof claims.picture === "string" ? claims.picture : null,
      claims,
      next: st.next,
    },
  };
}

/** Email usable for matching/creating accounts, enforcing verification + allowed domains. */
export function usableEmail(p: SsoProfile, s: AnySso): string {
  if (!p.email) throw new SsoError("sso_no_email", "Your identity provider didn't share an email address");
  if (!p.emailVerified && !s.trustUnverifiedEmail)
    throw new SsoError("sso_unverified", "Your email address isn't verified with the identity provider");
  checkDomain(p.email, s);
  return p.email;
}

export function checkDomain(email: string, s: AnySso) {
  if (!s.allowedDomains.length) return;
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  if (!s.allowedDomains.includes(domain)) throw new SsoError("sso_domain", `Accounts on ${domain || "that domain"} can't sign in here`);
}

/**
 * Whether the profile's groups claim contains the configured admin group.
 * null when group mapping is off, or when the token carries no groups claim at
 * all: that is usually a provider misconfiguration, so roles are left alone
 * rather than demoting every admin.
 */
export function inAdminGroup(p: SsoProfile, s: TeamSso): boolean | null {
  if (!s.adminGroupClaim || !s.adminGroupValue) return null;
  const v = p.claims[s.adminGroupClaim];
  if (v === undefined || v === null) {
    console.warn(`[oidc:team] token has no "${s.adminGroupClaim}" claim; role left unchanged`);
    return null;
  }
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\s,]+/) : [];
  return list.map(String).includes(s.adminGroupValue);
}

/** The role group mapping says a teammate should have, or null to leave it as is. The owner is never changed. */
export function mappedRole(current: "owner" | "admin" | "agent", p: SsoProfile, s: TeamSso): "admin" | "agent" | null {
  if (current === "owner") return null;
  const member = inAdminGroup(p, s);
  if (member === null) return null;
  const role = member ? "admin" : "agent";
  return role === current ? null : role;
}

/* ── Identity links ── */

export async function findIdentity(kind: SsoKind, p: SsoProfile) {
  return db.query.identities.findFirst({
    where: and(eq(schema.identities.provider, kind), eq(schema.identities.issuer, p.issuer), eq(schema.identities.subject, p.subject)),
  });
}

export async function linkIdentity(kind: SsoKind, p: SsoProfile, who: { userId?: string; contactId?: string }) {
  await db
    .insert(schema.identities)
    .values({ provider: kind, issuer: p.issuer, subject: p.subject, email: p.email, lastLoginAt: new Date(), ...who })
    .onConflictDoUpdate({
      target: [schema.identities.provider, schema.identities.issuer, schema.identities.subject],
      set: { email: p.email, lastLoginAt: new Date(), userId: who.userId ?? null, contactId: who.contactId ?? null },
    });
}

/** Login-page friendly error code from any thrown error. */
export const errorCode = (e: unknown) => (e instanceof SsoError ? e.code : "sso_failed");
export const safeNext = (next: string | undefined | null, prefix: string, fallback: string) =>
  next && next.startsWith(prefix) && !next.startsWith("//") && !next.includes("\\") ? next : fallback;
