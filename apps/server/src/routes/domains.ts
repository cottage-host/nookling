import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { eq } from "drizzle-orm";
import net from "node:net";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { type AppEnv, requireAdmin } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import {
  type Area,
  allBases,
  appHost,
  areaOfPath,
  ensureDomains,
  findDomain,
  publicBase,
  publicUrl,
  refreshDomains,
  requestDomain,
  requestHost,
  stripPort,
  toExternal,
  toInternal,
} from "../lib/domains.js";
import { checkDomain, healthProof } from "../services/domain-check.js";

/** Admin: Settings → Custom domains. Also hosts the public TLS `ask` endpoint for Caddy. */
export const domainsRoutes = new Hono<AppEnv>();

const hostnameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((s) => s.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, ""))
  .refine((s) => !net.isIP(stripPort(s)) && !/:\d+$/.test(s), "Enter a hostname without a port or IP address, like help.acme.com")
  .refine(
    (s) => s.length <= 253 && /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(s),
    "Enter a hostname like help.acme.com",
  );

const dto = (d: typeof schema.customDomains.$inferSelect) => ({
  id: d.id,
  hostname: d.hostname,
  area: d.area,
  status: d.status,
  lastCheck: d.lastCheck,
  lastCheckedAt: d.lastCheckedAt,
  verifiedAt: d.verifiedAt,
  createdAt: d.createdAt,
  url: publicUrl(d.area, d.area === "help" ? "/help" : d.area === "status" ? "/status" : "/"),
});

/**
 * Caddy's on-demand TLS `ask` endpoint: 200 only for APP_URL's host and verified custom domains,
 * so certificates are never requested for hostnames this install doesn't serve.
 */
domainsRoutes.get("/tls-check", async (c) => {
  await ensureDomains();
  const domain = (c.req.query("domain") ?? "").toLowerCase().replace(/\.$/, "");
  if (domain && (domain === appHost() || findDomain(domain)?.status === "verified")) return c.text("ok");
  return c.text("unknown domain", 404);
});

domainsRoutes.get("/", requireAdmin, async (c) => {
  await refreshDomains();
  const rows = await db.select().from(schema.customDomains).orderBy(schema.customDomains.createdAt);
  return c.json({
    domains: rows.map(dto),
    target: { hostname: appHost(), appUrl: config.appUrl },
    trustProxy: process.env.TRUST_PROXY === "true",
  });
});

domainsRoutes.post("/", requireAdmin, async (c) => {
  const body = z.object({ hostname: hostnameSchema, area: z.enum(["help", "portal", "status"]) }).parse(await c.req.json());
  if (body.hostname === appHost()) throw badRequest(`${body.hostname} is this install's main address (APP_URL)`);
  const existing = await db.query.customDomains.findFirst({ where: eq(schema.customDomains.hostname, body.hostname) });
  if (existing) throw badRequest(`${body.hostname} is already added`);
  const [row] = await db.insert(schema.customDomains).values(body).returning();
  await refreshDomains();
  return c.json({ domain: dto(row) }, 201);
});

domainsRoutes.post("/:id/check", requireAdmin, async (c) => {
  const d = await db.query.customDomains.findFirst({ where: eq(schema.customDomains.id, c.req.param("id")) });
  if (!d) throw notFound("Domain not found");
  return c.json({ domain: dto(await checkDomain(d)) });
});

domainsRoutes.delete("/:id", requireAdmin, async (c) => {
  const [row] = await db.delete(schema.customDomains).where(eq(schema.customDomains.id, c.req.param("id"))).returning();
  if (!row) throw notFound("Domain not found");
  await refreshDomains();
  return c.json({ ok: true });
});

/** GET /api/health — liveness, plus the proof the domain checker looks for (`?token=`). */
export const health: MiddlewareHandler<AppEnv> = async (c) => {
  const token = c.req.query("token");
  return c.json({ ok: true, ...(token && token.length <= 128 ? { proof: healthProof(token) } : {}) });
};

/* ── Page requests on custom hosts ── */

type Link = { local: true; path: string } | { local: false; url: string };

/** Where an internal path lives when the visitor is on a host serving `hostArea`. */
function linkFor(hostArea: Area, hostname: string, internal: string): Link {
  const pa = areaOfPath(internal);
  if (pa === "shared") return { local: true, path: internal };
  if (pa === "admin") return { local: false, url: config.appUrl + internal };
  if (pa === hostArea) return { local: true, path: toExternal(hostArea, internal) };
  const base = publicBase(pa);
  // A portal domain also serves help/status when those areas have no verified domain of their own.
  if (base.area !== pa && hostArea === "portal") return { local: true, path: internal };
  if (stripPort(new URL(base.origin).host) === hostname) return { local: true, path: base.area === pa ? toExternal(pa, internal) : internal };
  return { local: false, url: publicUrl(pa, internal) };
}

const isAssetPath = (p: string) =>
  p === "/api" || p.startsWith("/api/") || p.startsWith("/assets/") || p === "/widget.js" || p.startsWith("/widget/") || p === "/ws" || /\/[^/]+\.[a-z0-9]{1,8}$/i.test(p);

/**
 * On a custom domain: redirects /admin to APP_URL, sends other areas' pages to their canonical host,
 * canonicalizes internal paths (/status/history → /history) and serves index.html with
 * `window.__NOOKLING_HOST__` so the web app maps paths the same way. Other hosts fall through.
 */
export function customHostPages(readIndex: () => string | null): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();
    const url = new URL(c.req.url);
    if (isAssetPath(url.pathname)) return next();
    await ensureDomains();
    const d = requestDomain(c);
    if (!d) return next();

    const hostname = stripPort(requestHost(c));
    const link = linkFor(d.area, hostname, toInternal(d.area, url.pathname));
    if (!link.local) return c.redirect(link.url + url.search, 302);
    if (link.path !== url.pathname) return c.redirect(link.path + url.search, 302);

    const html = readIndex();
    if (!html) return next();
    const host = { area: d.area, hostname, appUrl: config.appUrl, bases: allBases() };
    const script = `<script>window.__NOOKLING_HOST__=${JSON.stringify(host).replace(/</g, "\\u003c")}</script>`;
    return c.html(html.includes("</head>") ? html.replace("</head>", `${script}</head>`) : script + html);
  };
}
