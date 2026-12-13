/**
 * Custom domains: customer-facing hostnames that serve one public area of the workspace.
 *
 *   help.acme.com      → help center   (internal /help/…,      external /, /articles/…, /collections/…)
 *   feedback.acme.com  → feedback portal (boards and posts; paths unchanged)
 *   status.acme.com    → status page   (internal /status/…,    external /, /history, /incidents/…)
 *   changes.acme.com   → changelog     (internal /changelog/…, external /, /<entry>)
 *   roadmap.acme.com   → roadmap       (internal /roadmap,     external /)
 *
 * An area without a domain of its own is served by the feedback portal's domain, if there is one.
 *
 * "Internal" paths are the ones the web app's router and the rest of the server use (`/status/incidents/1`).
 * "External" paths are what a visitor sees on a custom domain (`/incidents/1`). The same mapping lives in
 * apps/web/src/lib/host.ts; keep the two in sync.
 */
import type { Context } from "hono";
import { asc } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";

export type Area = "help" | "portal" | "status" | "changelog" | "roadmap";
export const AREAS: Area[] = ["help", "portal", "status", "changelog", "roadmap"];
/** Each area's home page, as an internal path. */
export const AREA_ROOT: Record<Area, string> = { help: "/help", portal: "/", status: "/status", changelog: "/changelog", roadmap: "/roadmap" };
export type CustomDomain = typeof schema.customDomains.$inferSelect;

/* ── Path mapping ── */

/** [external prefix, internal prefix], most specific first. */
const RULES: Record<Area, [string, string][]> = {
  help: [
    ["/articles", "/help/a"],
    ["/collections", "/help/c"],
    ["/search", "/help/search"],
    ["", "/help"],
  ],
  status: [["", "/status"]],
  changelog: [["", "/changelog"]],
  roadmap: [["", "/roadmap"]],
  portal: [["", ""]],
};
/** Pages every area serves as-is (sign-in, embeds). */
const SHARED = ["/login", "/embed"];

const under = (p: string, prefix: string) => prefix === "" || p === prefix || p.startsWith(prefix + "/");

export function areaOfPath(p: string): Area | "admin" | "shared" {
  if (under(p, "/admin")) return "admin";
  if (under(p, "/help")) return "help";
  if (under(p, "/status")) return "status";
  if (under(p, "/changelog")) return "changelog";
  if (under(p, "/roadmap")) return "roadmap";
  if (SHARED.some((s) => under(p, s))) return "shared";
  return "portal";
}

/** External path on a host of `area` → internal router path. Internal-form paths pass through unchanged. */
export function toInternal(area: Area, ext: string): string {
  if (SHARED.some((s) => under(ext, s))) return ext;
  if (area !== "portal" && areaOfPath(ext) !== "portal") return ext;
  for (const [e, i] of RULES[area]) {
    if (!under(ext, e)) continue;
    let rest = ext.slice(e.length);
    if (rest === "/") rest = "";
    return i + rest || "/";
  }
  return ext;
}

/** Internal path of `area` → external path on that area's own domain. */
export function toExternal(area: Area, int: string): string {
  if (SHARED.some((s) => under(int, s))) return int;
  for (const [e, i] of RULES[area]) {
    if (!under(int, i)) continue;
    return e + int.slice(i.length) || "/";
  }
  return int;
}

/* ── Domain cache (small table, read on every page request) ── */

let domains: CustomDomain[] = [];
let loaded: Promise<void> | null = null;
let timer: NodeJS.Timeout | null = null;

export async function refreshDomains() {
  domains = await db.select().from(schema.customDomains).orderBy(asc(schema.customDomains.createdAt));
}

/** Loads the cache once and refreshes it every 30s (picks up changes made by other instances). */
export function ensureDomains() {
  if (!loaded) {
    loaded = refreshDomains().catch((e) => {
      loaded = null;
      console.warn("[domains] could not load custom domains:", (e as Error).message);
    });
    if (!timer) {
      timer = setInterval(() => void refreshDomains().catch(() => {}), 30_000);
      timer.unref();
    }
  }
  return loaded;
}

export const listDomains = () => domains;
export const appHost = () => new URL(config.appUrl).hostname.toLowerCase();

export function findDomain(hostname: string | null | undefined) {
  if (!hostname) return undefined;
  const h = hostname.toLowerCase();
  return domains.find((d) => d.hostname === h);
}

/** Origin for a custom hostname: APP_URL's scheme, plus APP_URL's explicit port if it has one (local dev). */
export function domainOrigin(hostname: string) {
  const u = new URL(config.appUrl);
  return `${u.protocol}//${hostname}${u.port ? `:${u.port}` : ""}`;
}

type Base = { origin: string; area: Area | null };

/** Canonical base for an area: its verified domain, else a verified portal domain, else APP_URL. */
export function publicBase(area: Area): Base {
  const own = domains.find((d) => d.area === area && d.status === "verified");
  if (own) return { origin: domainOrigin(own.hostname), area };
  if (area !== "portal") {
    const portal = domains.find((d) => d.area === "portal" && d.status === "verified");
    if (portal) return { origin: domainOrigin(portal.hostname), area: "portal" };
  }
  return { origin: config.appUrl, area: null };
}

/** Canonical public URL for an internal path, e.g. publicUrl("status", "/status/incidents/1"). */
export function publicUrl(area: Area, internalPath: string) {
  const [path, query = ""] = splitQuery(internalPath);
  const base = publicBase(area);
  const ext = base.area === area ? toExternal(area, path) : path;
  return base.origin + ext + query;
}

/** The bases the web app needs to build cross-area links (on a custom domain, or on APP_URL once any exist). */
export const allBases = () => Object.fromEntries(AREAS.map((a) => [a, publicBase(a)])) as Record<Area, Base>;

function splitQuery(p: string): [string, string] {
  const i = p.search(/[?#]/);
  return i === -1 ? [p, ""] : [p.slice(0, i), p.slice(i)];
}

/* ── Request helpers ── */

const trustProxy = () => process.env.TRUST_PROXY === "true";

/** Host as the visitor typed it (with port). Honors X-Forwarded-Host only with TRUST_PROXY=true. */
export function requestHost(c: Context) {
  const fwd = trustProxy() ? c.req.header("x-forwarded-host")?.split(",")[0]?.trim() : undefined;
  return (fwd || c.req.header("host") || new URL(c.req.url).host).toLowerCase();
}

export function requestProto(c: Context) {
  const fwd = trustProxy() ? c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() : undefined;
  return fwd === "https" || fwd === "http" ? fwd : new URL(c.req.url).protocol.replace(":", "");
}

export const stripPort = (host: string) => host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");

/** The custom domain this request arrived on, if any. */
export function requestDomain(c: Context) {
  return findDomain(stripPort(requestHost(c)));
}

/**
 * Origin to put in links that must come back to the same host (magic links: the session cookie is host-only).
 * Only known hosts are echoed back; anything else falls back to APP_URL.
 */
export function requestOrigin(c: Context) {
  if (!requestDomain(c)) return config.appUrl;
  return `${requestProto(c)}://${requestHost(c)}`;
}
