/** Text conversion between Nookling markdown and Slack mrkdwn, plus Block Kit helpers. */

export type Block = Record<string, unknown>;

/** Slack's three control characters. */
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Markdown → mrkdwn (the common parts: bold, italics, links, images, headings, strike). */
export function toMrkdwn(md: string, max = 2800) {
  let s = esc(md.replace(/\r\n/g, "\n").trim());
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_m, alt, url) => `<${url}|${alt || "image"}>`);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (_m, text, url) => `<${url}|${text}>`);
  s = s.replace(/\*\*(.+?)\*\*/g, "\u0001$1\u0001").replace(/__(.+?)__/g, "\u0001$1\u0001");
  s = s.replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)\*(?!\w)/g, "$1_$2_");
  s = s.replace(/\u0001/g, "*");
  s = s.replace(/~~(.+?)~~/g, "~$1~");
  s = s.replace(/^#{1,6}\s+(.+)$/gm, "*$1*");
  return clip(s, max);
}

/** User ids mentioned as <@U…> in a Slack message. */
export const mentionedUserIds = (text: string) => [...new Set([...text.matchAll(/<@([UW][A-Z0-9_]+)>/g)].map((m) => m[1]!))];

/** Slack message text → markdown for an Nookling reply. */
export function fromMrkdwn(text: string, names: Map<string, string> = new Map()) {
  let s = text;
  s = s.replace(/<@([UW][A-Z0-9_]+)(?:\|([^>]+))?>/g, (_m, id, label) => `@${label ?? names.get(id) ?? "someone"}`);
  s = s.replace(/<#C[A-Z0-9]+\|([^>]*)>/g, "#$1");
  s = s.replace(/<!(here|channel|everyone)[^>]*>/g, "@$1");
  s = s.replace(/<(https?:[^|>]+)\|([^>]+)>/g, "[$2]($1)");
  s = s.replace(/<(mailto:)?([^|>]+)\|([^>]+)>/g, "$3");
  s = s.replace(/<(https?:[^>]+)>/g, "$1");
  s = s.replace(/<mailto:([^>]+)>/g, "$1");
  // *bold* → **bold** (mrkdwn bold is single asterisks)
  s = s.replace(/(^|[\s(])\*(?!\s)([^*\n]+?)\*(?=$|[\s).,!?:;])/g, "$1**$2**");
  s = s.replace(/(^|[\s(])~(?!\s)([^~\n]+?)~(?=$|[\s).,!?:;])/g, "$1~~$2~~");
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
}

export const section = (text: string): Block => ({ type: "section", text: { type: "mrkdwn", text: clip(text, 3000) } });
export const context = (...parts: string[]): Block => ({
  type: "context",
  elements: parts.filter(Boolean).slice(0, 10).map((t) => ({ type: "mrkdwn", text: clip(t, 2000) })),
});
export const linkButton = (text: string, url: string, actionId = "open_link"): Block => ({
  type: "button",
  text: { type: "plain_text", text, emoji: true },
  url,
  action_id: actionId,
});
export const actionButton = (text: string, actionId: string, value: string, style?: "primary" | "danger"): Block => ({
  type: "button",
  text: { type: "plain_text", text, emoji: true },
  action_id: actionId,
  value,
  ...(style ? { style } : {}),
});
export const actions = (...elements: Block[]): Block => ({ type: "actions", elements });

/** Quote every line of a block of mrkdwn. */
export const quote = (s: string) => s.split("\n").map((l) => `>${l}`).join("\n");
