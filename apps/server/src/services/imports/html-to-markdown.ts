/**
 * Small HTML → Markdown converter for imported help articles and changelog entries.
 * Handles the HTML that help-center/changelog exports actually contain (headings, paragraphs,
 * emphasis, links, images, lists, code, blockquotes, rules); unknown tags are dropped, text kept.
 */

export const looksLikeHtml = (s: string) => /<\/?(p|div|br|h[1-6]|ul|ol|li|a|strong|b|em|i|img|pre|code|blockquote|span|table|hr)\b[^>]*>/i.test(s);

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", trade: "™" };

export function decodeEntities(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const attr = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? "") : "";
};

export function htmlToMarkdown(html: string): string {
  let s = html.replace(/\r\n?/g, "\n");
  // Drop invisible content.
  s = s.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, "").replace(/<!--[\s\S]*?-->/g, "");

  // Code blocks first, protected from further processing.
  const blocks: string[] = [];
  s = s.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner: string) => {
    const code = decodeEntities(inner.replace(/<\/?code\b[^>]*>/gi, "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""));
    blocks.push("\n\n```\n" + code.replace(/\n+$/, "") + "\n```\n\n");
    return `\u0000${blocks.length - 1}\u0000`;
  });

  // Whitespace in HTML source is insignificant.
  s = s.replace(/\s*\n\s*/g, " ");

  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n: string, t: string) => `\n\n${"#".repeat(Number(n))} ${t.trim()}\n\n`);
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, t: string) => (t.trim() ? `**${t.trim()}**` : ""));
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, t: string) => (t.trim() ? `_${t.trim()}_` : ""));
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, t: string) => `\`${t}\``);
  s = s.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = attr(tag, "src");
    return src ? `![${attr(tag, "alt")}](${src})` : "";
  });
  s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs: string, t: string) => {
    const href = attr(`<a ${attrs}>`, "href");
    const text = t.trim();
    return href ? `[${text || href}](${href})` : text;
  });

  // Lists (innermost first, so nested lists indent).
  for (let guard = 0; guard < 10 && /<(ul|ol)\b/i.test(s); guard++) {
    const before = s;
    s = s.replace(/<(ul|ol)\b[^>]*>((?:(?!<(?:ul|ol)\b)[\s\S])*?)<\/\1>/gi, (_, kind: string, inner: string) => {
      let i = 0;
      const items = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)(?:<\/li>|(?=<li\b)|$)/gi)].map((m) => {
        i++;
        const text = m[1].replace(/<\/?p\b[^>]*>/gi, " ").trim().replace(/\n/g, "\n   ");
        return `${kind.toLowerCase() === "ol" ? `${i}.` : "-"} ${text}`;
      });
      return `\n\n${items.join("\n")}\n\n`;
    });
    if (s === before) break;
  }

  s = s.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, t: string) =>
    `\n\n${t.replace(/<\/?p\b[^>]*>/gi, "\n").trim().split(/\n+/).map((l) => `> ${l.trim()}`).join("\n")}\n\n`,
  );
  s = s.replace(/<hr\b[^>]*>/gi, "\n\n---\n\n");
  s = s.replace(/<br\s*\/?>/gi, "  \n");
  s = s.replace(/<\/?(p|div|section|article|table|tr|header|footer|figure|figcaption)\b[^>]*>/gi, "\n\n");
  s = s.replace(/<\/?(td|th)\b[^>]*>/gi, " ");
  s = s.replace(/<[^>]+>/g, "");
  s = decodeEntities(s);
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => blocks[Number(i)]);
  return s
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/g, (m) => (m === "  " ? m : "")).replace(/^[ \t]+(?=\S)/, (m) => (/^ {3}$/.test(m) ? m : "")))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const toMarkdown = (s: string) => (looksLikeHtml(s) ? htmlToMarkdown(s) : s);
