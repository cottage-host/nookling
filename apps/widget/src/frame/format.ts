import { Marked } from "marked";
import DOMPurify from "dompurify";
import type { ReplyTime } from "./types";

export function ago(iso: string | Date, short = false) {
  const t = new Date(iso).getTime();
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return short ? "now" : "Just now";
  const m = Math.floor(s / 60);
  if (m < 60) return short ? `${m}m` : `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return short ? `${h}h` : `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return short ? `${d}d` : `${d}d ago`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export const longDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });

export function replyTimeText(replyTime: ReplyTime, custom: string) {
  switch (replyTime) {
    case "hour":
      return "The team typically replies in under an hour";
    case "day":
      return "The team typically replies in a day";
    case "custom":
      return custom || "The team will reply as soon as they can";
    default:
      return "The team typically replies in a few minutes";
  }
}
export function replyTimeShort(replyTime: ReplyTime, custom: string) {
  switch (replyTime) {
    case "hour":
      return "We typically reply in under an hour";
    case "day":
      return "We typically reply in a day";
    case "custom":
      return custom || "We'll reply as soon as we can";
    default:
      return "We typically reply in a few minutes";
  }
}

export const fileSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("") || "?";

/* ───── safe HTML ───── */
const marked = new Marked({ gfm: true, breaks: true });
const EMBED_HOSTS = ["www.youtube.com", "www.youtube-nocookie.com", "player.vimeo.com", "www.loom.com"];

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A" && node.getAttribute("href")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer nofollow");
  }
  if (node.tagName === "IFRAME") {
    let ok = false;
    try {
      ok = EMBED_HOSTS.includes(new URL(node.getAttribute("src") ?? "").hostname);
    } catch {}
    if (!ok) node.remove();
  }
  if (node.tagName === "IMG") node.setAttribute("loading", "lazy");
});

export const sanitize = (html: string) =>
  DOMPurify.sanitize(html, { ADD_TAGS: ["iframe"], ADD_ATTR: ["target", "allowfullscreen", "frameborder", "allow"] });

/**
 * The help article or collection a link in an article points to, so the messenger can open it in place.
 * Matches internal paths (/help/a/<slug>) on this host, the portal or the help base, and a help domain's
 * own paths (/articles/<slug>).
 */
export function helpTarget(href: string, links: { portal: string; help?: string }): { kind: "article" | "collection"; slug: string } | null {
  let u: URL;
  try {
    u = new URL(href, location.href);
  } catch {
    return null;
  }
  const origins = new Set([location.origin, new URL(links.portal).origin]);
  let ownDomain = false;
  if (links.help) {
    const h = new URL(links.help);
    origins.add(h.origin);
    // On its own domain the help center sits at the root (links.help ends in "/"), not at /help.
    ownDomain = h.pathname === "/";
    if (ownDomain && u.origin === h.origin) {
      const m = /^\/(articles|collections)\/([^/]+)\/?$/.exec(u.pathname);
      if (m) return { kind: m[1] === "articles" ? "article" : "collection", slug: decodeURIComponent(m[2]) };
    }
  }
  if (!origins.has(u.origin)) return null;
  const m = /^\/help\/(a|c)\/([^/]+)\/?$/.exec(u.pathname);
  return m ? { kind: m[1] === "a" ? "article" : "collection", slug: decodeURIComponent(m[2]) } : null;
}

export const markdown = (md: string) => sanitize(marked.parse(md ?? "", { async: false }) as string);

export function plainText(md: string) {
  const el = document.createElement("div");
  el.innerHTML = markdown(md);
  el.querySelectorAll("img").forEach((img) => img.replaceWith(img.alt || "Image"));
  return (el.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** Perceived-lightness check to pick readable text on the brand color. */
export function isLight(hex: string) {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
  if (!m) return false;
  let h = m[1];
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45;
}

/** Mix the color toward black by `amount` (0–1), for the header gradient. */
export function darken(hex: string, amount: number) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v * (1 - amount)));
  return `#${ch.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}
