/**
 * Custom domains. On help.acme.com / feedback.acme.com / status.acme.com / … the server injects
 * `window.__NOOKLING_HOST__`, and the router runs on *internal* paths (/status/incidents/1) while the
 * address bar shows *external* ones (/incidents/1). On APP_URL's own host it injects the same info with
 * `area: null` once any custom domain is verified, so links to those areas leave for their domain.
 * Mirrors apps/server/src/lib/domains.ts.
 */
import type { createBrowserRouter } from "react-router";

export type Area = "help" | "portal" | "status" | "changelog" | "roadmap";
type Base = { origin: string; area: Area | null };
/** `area` is null on APP_URL's host. */
export type HostInfo = { area: Area | null; hostname: string; appUrl: string; bases: Record<Area, Base> };
type CustomHost = HostInfo & { area: Area };

declare global {
  interface Window {
    __NOOKLING_HOST__?: HostInfo;
  }
}

export const hostInfo: HostInfo | null = typeof window !== "undefined" ? (window.__NOOKLING_HOST__ ?? null) : null;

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
const SHARED = ["/login", "/embed"];
const under = (p: string, prefix: string) => prefix === "" || p === prefix || p.startsWith(prefix + "/");

function areaOfPath(p: string): Area | "admin" | "shared" {
  if (under(p, "/admin")) return "admin";
  if (under(p, "/help")) return "help";
  if (under(p, "/status")) return "status";
  if (under(p, "/changelog")) return "changelog";
  if (under(p, "/roadmap")) return "roadmap";
  if (SHARED.some((s) => under(p, s))) return "shared";
  return "portal";
}

function toInternal(area: Area, ext: string) {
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

function toExternal(area: Area, int: string) {
  if (SHARED.some((s) => under(int, s))) return int;
  for (const [e, i] of RULES[area]) if (under(int, i)) return e + int.slice(i.length) || "/";
  return int;
}

type Link = { local: true; path: string } | { local: false; url: string };

/** Where an internal path lives from this host: here (external path) or on another host (full URL). */
function linkFor(h: HostInfo, int: string): Link {
  const pa = areaOfPath(int);
  if (pa === "shared") return { local: true, path: int };
  if (h.area === null) {
    // APP_URL's host: everything is local unless its area has a custom domain.
    if (pa === "admin") return { local: true, path: int };
    const base = h.bases[pa];
    return base.area ? { local: false, url: base.origin + (base.area === pa ? toExternal(pa, int) : int) } : { local: true, path: int };
  }
  if (pa === "admin") return { local: false, url: h.appUrl + int };
  if (pa === h.area) return { local: true, path: toExternal(h.area, int) };
  const base = h.bases[pa];
  // A portal domain also serves help/status when those areas have no verified domain of their own.
  if (base.area !== pa && h.area === "portal") return { local: true, path: int };
  const path = base.area === pa ? toExternal(pa, int) : int;
  if (new URL(base.origin).hostname === h.hostname) return { local: true, path };
  return { local: false, url: base.origin + path };
}

const AREA_ROOT: Record<Area, string> = { help: "/help", portal: "/", status: "/status", changelog: "/changelog", roadmap: "/roadmap" };

/** Root of the area this host serves, as an internal path (for the portal logo link). */
export const homePath = () => (hostInfo?.area ? AREA_ROOT[hostInfo.area] : "/");

/* ── Router plumbing ── */

const splitUrl = (u: URL) => ({ path: u.pathname, rest: u.search + u.hash });

/**
 * A window whose `location` reports internal paths and whose `history.pushState/replaceState` write external
 * ones (or leave for another host). Handed to createBrowserRouter.
 */
function remappedWindow(h: CustomHost): Window {
  const real = window;
  const location = new Proxy(real.location, {
    get(target, prop) {
      if (prop === "pathname") return toInternal(h.area, target.pathname);
      if (prop === "href") return target.origin + toInternal(h.area, target.pathname) + target.search + target.hash;
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  const write = (method: "pushState" | "replaceState") => (state: unknown, unused: string, url?: string | URL | null) => {
    if (url == null) return real.history[method](state, unused);
    const u = new URL(url, real.location.href);
    const { path, rest } = splitUrl(u);
    const link = linkFor(h, path);
    if (!link.local) {
      real.location.assign(link.url + rest);
      return;
    }
    real.history[method](state, unused, link.path + rest);
  };
  const history = new Proxy(real.history, {
    get(target, prop) {
      if (prop === "pushState") return write("pushState");
      if (prop === "replaceState") return write("replaceState");
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value, target);
    },
  });
  return new Proxy(real, {
    get(target, prop) {
      if (prop === "location") return location;
      if (prop === "history") return history;
      const v = Reflect.get(target, prop, target);
      // Bind methods (addEventListener, scrollTo, …), not constructors (URL, Proxy, …).
      return typeof v === "function" && typeof prop === "string" && /^[a-z]/.test(prop) ? v.bind(target) : v;
    },
  });
}

/** Options for createBrowserRouter on a custom domain (undefined elsewhere). */
export const hostRouterOptions = () => (hostInfo?.area ? { window: remappedWindow(hostInfo as CustomHost) } : undefined);

type DataRouter = ReturnType<typeof createBrowserRouter>;

/**
 * Makes <Link href>s show external paths on a custom domain (middle-click, copy link). Links to other hosts keep
 * their internal path: react-router refuses cross-origin hrefs, and the server redirects them anyway.
 * Clicks on links to another host leave right away, instead of loading the page here first.
 */
export function withHostLinks(router: DataRouter): DataRouter {
  const h = hostInfo;
  if (!h) return router;
  const navigate = router.navigate.bind(router);
  router.navigate = ((to: Parameters<DataRouter["navigate"]>[0], ...rest: unknown[]) => {
    const target = typeof to === "string" ? to : to && typeof to === "object" ? `${to.pathname ?? ""}${to.search ?? ""}${to.hash ?? ""}` : null;
    if (target?.startsWith("/")) {
      const u = new URL(target, window.location.origin);
      const link = linkFor(h, u.pathname);
      if (!link.local) {
        window.location.assign(link.url + u.search + u.hash);
        return Promise.resolve();
      }
    }
    return (navigate as (...a: unknown[]) => Promise<void>)(to, ...rest);
  }) as DataRouter["navigate"];
  const createHref = router.createHref.bind(router);
  router.createHref = (to) => {
    const href = createHref(to);
    if (!href.startsWith("/")) return href;
    const u = new URL(href, window.location.origin);
    const link = linkFor(h, u.pathname);
    return link.local ? link.path + u.search + u.hash : href;
  };
  return router;
}
