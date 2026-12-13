import sanitizeHtml from "sanitize-html";

/**
 * Pure helpers for inbound email: loop/auto-reply detection, threading keys,
 * HTML → text conversion and quoted-reply/signature stripping.
 * No database or network access here so they can be unit tested.
 */

/* ───────────── Auto-reply / loop protection ───────────── */

export type HeaderLookup = (name: string) => string | undefined;

/** Turns a mailparser header map (or a plain object) into a case-insensitive lookup. */
export function headerLookup(headers: Map<string, unknown> | Record<string, unknown>): HeaderLookup {
  const map = new Map<string, unknown>();
  const entries = headers instanceof Map ? headers.entries() : Object.entries(headers);
  for (const [k, v] of entries) map.set(k.toLowerCase(), v);
  return (name) => {
    const v = map.get(name.toLowerCase());
    if (v == null) return undefined;
    if (typeof v === "string") return v;
    if (Array.isArray(v)) return v.map(String).join(", ");
    if (typeof v === "object" && "value" in (v as object)) return String((v as { value: unknown }).value);
    if (typeof v === "object" && "text" in (v as object)) return String((v as { text: unknown }).text);
    return String(v);
  };
}

const SYSTEM_SENDERS = /^(mailer-daemon|postmaster|mail-daemon|mailerdaemon)@/i;

/**
 * Why an inbound email must be ignored (auto-replies, bounces, bulk mail, our
 * own mail looping back), or null if it should be processed.
 */
export function ignoreReason(h: HeaderLookup, fromEmail: string | null | undefined, ownAddresses: string | string[]): string | null {
  if (!fromEmail) return "no sender";
  const from = fromEmail.trim().toLowerCase();
  const own = (Array.isArray(ownAddresses) ? ownAddresses : [ownAddresses]).map((a) => a.trim().toLowerCase());
  if (own.includes(from)) return "sent by us";
  if (SYSTEM_SENDERS.test(from)) return "bounce";
  const autoSubmitted = h("auto-submitted");
  if (autoSubmitted && autoSubmitted.trim().toLowerCase() !== "no") return "auto-submitted";
  if (h("x-autoreply") !== undefined || h("x-autorespond") !== undefined || h("x-autoresponder") !== undefined) return "auto-reply";
  const precedence = h("precedence")?.trim().toLowerCase();
  if (precedence && ["bulk", "junk", "auto_reply"].includes(precedence)) return `precedence ${precedence}`;
  if (h("x-auto-response-suppress") && /\b(all|oof|autoreply)\b/i.test(h("x-auto-response-suppress")!) && /^auto/i.test(h("subject") ?? ""))
    return "auto-reply";
  const ct = h("content-type")?.toLowerCase() ?? "";
  if (ct.includes("multipart/report")) return "delivery report";
  return null;
}

/* ───────────── Threading ───────────── */

/** Normalizes a Message-ID to `<id>` form. */
export function normalizeMessageId(id: string | null | undefined): string | null {
  if (!id) return null;
  const t = id.trim().replace(/^<|>$/g, "").trim();
  return t ? `<${t}>` : null;
}

/**
 * Candidate Message-IDs this email replies to, most specific first:
 * In-Reply-To, then References from newest to oldest.
 */
export function threadingKeys(inReplyTo: string | string[] | null | undefined, references: string | string[] | null | undefined): string[] {
  const split = (v: string | string[] | null | undefined) => {
    const s = Array.isArray(v) ? v.join(" ") : (v ?? "");
    const found = s.match(/<[^<>\s]+>/g);
    if (found) return found;
    // Some clients omit angle brackets.
    return s.split(/[\s,]+/).filter((x) => x.includes("@"));
  };
  const out: string[] = [];
  for (const id of [...split(inReplyTo), ...split(references).reverse()]) {
    const n = normalizeMessageId(id);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

/** Conversation number from a `[#123]` subject token. */
export function subjectConversationNumber(subject: string | null | undefined): number | null {
  const m = subject?.match(/\[#(\d{1,9})\]/);
  return m ? Number(m[1]) : null;
}

/** Strips Re:/Fwd: prefixes and our `[#123]` token. */
export function cleanSubject(subject: string | null | undefined): string {
  let s = (subject ?? "").replace(/\s*\[#\d+\]\s*/g, " ").trim();
  while (/^(re|fwd?|aw|sv|antw|wg)\s*:\s*/i.test(s)) s = s.replace(/^(re|fwd?|aw|sv|antw|wg)\s*:\s*/i, "");
  return s.replace(/\s+/g, " ").trim();
}

/* ───────────── HTML → text ───────────── */

const decodeEntities = (s: string) =>
  s
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/gi, "&");

/** Markers where common clients start the quoted original in HTML mail. */
const HTML_QUOTE_MARKERS = [
  /<div[^>]+class=["'][^"']*gmail_quote/i,
  /<blockquote[^>]+type=["']?cite/i,
  /<div[^>]+id=["']?appendonsend/i,
  /<div[^>]+id=["']?divRplyFwdMsg/i,
  /<hr[^>]+id=["']?stopSpelling/i,
  /<div[^>]+class=["'][^"']*yahoo_quoted/i,
  /<div[^>]+class=["'][^"']*protonmail_quote/i,
  /<div[^>]+name=["']?messageReplySection/i,
];

/** Converts an HTML email body into readable markdown-ish text. */
export function htmlToText(html: string, opts: { dropQuotes?: boolean } = {}): string {
  let h = html.replace(/\r\n?/g, "\n");
  h = h.replace(/<(head|style|script|title)[^>]*>[\s\S]*?<\/\1>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
  if (opts.dropQuotes) {
    let cut = h.length;
    for (const re of HTML_QUOTE_MARKERS) {
      const m = re.exec(h);
      if (m && m.index < cut) cut = m.index;
    }
    if (cut < h.length && h.slice(0, cut).replace(/<[^>]+>/g, "").trim()) h = h.slice(0, cut);
  }
  h = h.replace(/\s*\n\s*/g, " "); // HTML whitespace collapses; structure comes from tags
  h = h
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, t) => `\n\n${"#".repeat(Number(n))} ${t.trim()}\n\n`)
    .replace(/<(strong|b)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi, (_, _t, _a, t) => (t.trim() ? `**${t.trim()}**` : t))
    .replace(/<(em|i)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi, (_, _t, _a, t) => (t.trim() ? `_${t.trim()}_` : t))
    .replace(/<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, t: string) => {
      const label = t.replace(/<[^>]+>/g, "").trim();
      if (!label) return "";
      if (/^mailto:/i.test(href) || label === href || href.startsWith("#")) return label;
      return `[${label}](${href})`;
    })
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|ul|ol|table|tr|blockquote|section|article|header|footer|h\d)>/gi, "\n\n")
    .replace(/<(p|div|ul|ol|table|tr|blockquote)(\s[^>]*)?>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " ")
    .replace(/<hr[^>]*>/gi, "\n\n---\n\n")
    .replace(/<img[^>]*>/gi, "");
  const text = decodeEntities(sanitizeHtml(h, { allowedTags: [], allowedAttributes: {} }));
  return text
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trimEnd().replace(/^ (?=\S)/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ───────────── Quote + signature stripping ───────────── */

/** Single-line attribution lines, e.g. "On Mon, Jan 1, 2024 at 10:00 AM Jane <j@x.com> wrote:". */
const ATTRIBUTION = [
  /^\s*On\s.+\bwrote:\s*$/i, // English (Gmail, Apple Mail, Thunderbird)
  /^\s*Am\s.+\bschrieb\b.*:\s*$/i, // German
  /^\s*Le\s.+\ba écrit\s*:\s*$/i, // French
  /^\s*El\s.+\bescribió:\s*$/i, // Spanish
  /^\s*Op\s.+\bschreef\b.*:\s*$/i, // Dutch
  /^\s*Il\s.+\bha scritto:\s*$/i, // Italian
  /^\s*Em\s.+\bescreveu:\s*$/i, // Portuguese
  /^\s*\d{4}[-/.]\d{1,2}[-/.]\d{1,2}.{0,80}<[^>]+@[^>]+>:?\s*$/, // "2024-01-01 10:00 GMT+01:00 Jane <j@x.com>:"
  /^\s*-{2,}\s*(Original Message|Ursprüngliche Nachricht|Message d'origine|Mensaje original|Forwarded message)\s*-{2,}/i,
  /^\s*_{20,}\s*$/, // Outlook's underscore separator
  /^\s*Begin forwarded message:\s*$/i,
];

const OUTLOOK_FROM = /^\s*\**\s*(From|Von|De|Van|Da)\s*:\**\s*\S/i;
const OUTLOOK_NEXT = /^\s*\**\s*(Sent|Date|Gesendet|Envoyé|Enviado|Verzonden|Inviato|To|An|À|Para|Subject|Betreff|Objet|Asunto)\s*:/i;

/** Mobile/app signatures that end the useful part of a reply. */
const SIGNATURE_LINES = [
  /^\s*--\s*$/, // RFC 3676 "-- " delimiter
  /^\s*Sent from my (iPhone|iPad|Android|BlackBerry|mobile|Galaxy|phone)/i,
  /^\s*Sent from (Mail|Outlook|Yahoo Mail|Gmail) for/i,
  /^\s*Get Outlook for (iOS|Android)/i,
  /^\s*Sent from Proton Mail/i,
  /^\s*Von meinem (iPhone|iPad) gesendet/i,
  /^\s*Envoyé de mon (iPhone|iPad)/i,
];

function findCut(lines: string[]): number {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (ATTRIBUTION.some((re) => re.test(line))) return i;
    // Attribution wrapped over 2–3 lines: "On Mon, ... Jane Doe <\njane@x.com> wrote:"
    if (/^\s*(On|Am|Le|El|Op|Il|Em)\s/.test(line) && !/[.!?]\s*$/.test(line) && line.length < 200) {
      for (let span = 2; span <= 3; span++) {
        const j = lines.slice(i, i + span).join(" ");
        if (/\b(wrote|schrieb|a écrit|escribió|schreef|ha scritto|escreveu)\s*:\s*$/i.test(j)) return i;
      }
    }
    // Outlook header block: From: … followed closely by Sent:/Date:/To:/Subject:
    if (OUTLOOK_FROM.test(line)) {
      const next = lines.slice(i + 1, i + 5).filter((l) => l.trim());
      if (next.length && next.slice(0, 3).some((l) => OUTLOOK_NEXT.test(l))) return i;
    }
    if (SIGNATURE_LINES.some((re) => re.test(line))) return i;
  }
  return -1;
}

/**
 * Removes the quoted previous message(s) and signature from a plain-text reply.
 * Returns the original (trimmed) if stripping would leave nothing.
 */
export function stripQuotedReply(text: string): string {
  const original = text.replace(/\r\n?/g, "\n").replace(/ /g, " ");
  let lines = original.split("\n");
  const cut = findCut(lines);
  if (cut >= 0) lines = lines.slice(0, cut);
  // Drop a trailing block of ">" quoted lines (and blank lines around it).
  let end = lines.length;
  while (end > 0 && (lines[end - 1].trim() === "" || /^\s*>/.test(lines[end - 1]))) end--;
  lines = lines.slice(0, end);
  const result = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return result || original.trim();
}
