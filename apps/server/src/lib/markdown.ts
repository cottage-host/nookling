import { Marked } from "marked";
import sanitizeHtml from "sanitize-html";

const marked = new Marked({ gfm: true, breaks: true });

const allowed: sanitizeHtml.IOptions = {
  allowedTags: [
    ...sanitizeHtml.defaults.allowedTags,
    "img", "h1", "h2", "h3", "h4", "h5", "h6", "del", "details", "summary", "video", "source", "iframe",
  ],
  allowedAttributes: {
    ...sanitizeHtml.defaults.allowedAttributes,
    a: ["href", "name", "target", "rel"],
    img: ["src", "alt", "title", "width", "height", "loading"],
    video: ["src", "controls", "width", "height", "poster"],
    source: ["src", "type"],
    iframe: ["src", "width", "height", "allow", "allowfullscreen", "frameborder"],
    code: ["class"],
    "*": ["id"],
  },
  // Only allow embeds from well-known video hosts.
  allowedIframeHostnames: ["www.youtube.com", "www.youtube-nocookie.com", "player.vimeo.com", "www.loom.com"],
  transformTags: {
    a: (tagName, attribs) => ({
      tagName,
      attribs: { ...attribs, target: "_blank", rel: "noopener noreferrer nofollow" },
    }),
  },
};

/** Render user/agent markdown to safe HTML. */
export function renderMarkdown(md: string): string {
  return sanitizeHtml(marked.parse(md ?? "", { async: false }) as string, allowed);
}

/** Plain-text excerpt for previews and notifications. */
export function excerpt(md: string, len = 140): string {
  // Images keep their alt text (a GIF reads as "GIF"), since the tags are stripped below.
  const withAlt = (md ?? "").replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt: string) => (alt.trim() || "Image"));
  const text = sanitizeHtml(marked.parse(withAlt, { async: false }) as string, { allowedTags: [], allowedAttributes: {} })
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > len ? text.slice(0, len - 1).trimEnd() + "…" : text;
}

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
