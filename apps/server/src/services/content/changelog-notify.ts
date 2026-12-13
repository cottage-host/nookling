import { createNotifications } from "../feedback/notifications.js";
import { and, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { config } from "../../config.js";
import { sign, unsign } from "../../lib/crypto.js";
import { escapeHtml, excerpt, renderMarkdown } from "../../lib/markdown.js";
import { getSetting } from "../../lib/settings.js";
import { queueEmail } from "../email.js";
import { publicUrl } from "../../lib/domains.js";

const { changelogEntries: entries, subscribers } = schema;
type Entry = typeof entries.$inferSelect;

/* ── Unsubscribe tokens (stateless, signed) ── */

export const unsubscribeToken = (email: string) => sign(`unsub:changelog:${email.toLowerCase()}`);
export function emailFromUnsubscribeToken(token: string | undefined | null) {
  const p = unsign(token);
  return p?.startsWith("unsub:changelog:") ? p.slice("unsub:changelog:".length) : null;
}
export const unsubscribeUrl = (email: string) =>
  `${config.appUrl}/api/changelog/unsubscribe?token=${encodeURIComponent(unsubscribeToken(email))}`;

/** Opting out is stored as an unconfirmed subscriber row, so voters who unsubscribe stay unsubscribed. */
export async function unsubscribe(email: string) {
  await db
    .insert(subscribers)
    .values({ email: email.toLowerCase(), topic: "changelog", confirmed: false })
    .onConflictDoUpdate({ target: [subscribers.email, subscribers.topic], set: { confirmed: false } });
}

const CATEGORY_LABELS: Record<string, string> = { new: "New", improved: "Improved", fixed: "Fixed" };
export const categoryLabel = (c: string) => CATEGORY_LABELS[c] ?? c;

function unsubscribeHeaders(email: string) {
  const url = unsubscribeUrl(email);
  return { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}

function footer(email: string, reason: string) {
  return `${escapeHtml(reason)} <a href="${escapeHtml(unsubscribeUrl(email))}" style="color:#78716c">Unsubscribe</a>`;
}

export async function sendSubscribedEmail(email: string) {
  const ws = await getSetting("workspace");
  const link = publicUrl("changelog", "/changelog");
  await queueEmail({
    to: email,
    subject: `You're subscribed to ${ws.name} updates`,
    html: `<p style="margin:0 0 12px">Thanks for subscribing. We'll email you when we ship something new.</p>
<p style="margin:0">Catch up on recent releases in the <a href="${escapeHtml(link)}" style="color:${escapeHtml(ws.brandColor)}">changelog</a>.</p>`,
    text: `Thanks for subscribing. We'll email you when we ship something new.\n\nRecent releases: ${link}\n\nUnsubscribe: ${unsubscribeUrl(email)}`,
    headers: unsubscribeHeaders(email),
    footer: footer(email, "You subscribed to product updates."),
  });
}

/** Everyone who should hear about an entry: subscribers + voters/authors of linked feedback. */
async function recipients(entry: Entry) {
  const optedOut = new Set(
    (await db.select({ email: subscribers.email }).from(subscribers).where(and(eq(subscribers.topic, "changelog"), eq(subscribers.confirmed, false)))).map((r) =>
      r.email.toLowerCase(),
    ),
  );
  const out = new Map<string, { email: string; postIds: Set<string> }>();
  const add = (email: string | null, postId?: string) => {
    if (!email || !email.includes("@")) return;
    const key = email.trim().toLowerCase();
    if (optedOut.has(key)) return;
    const r = out.get(key) ?? { email: email.trim(), postIds: new Set<string>() };
    if (postId) r.postIds.add(postId);
    out.set(key, r);
  };
  const subs = await db
    .select({ email: subscribers.email })
    .from(subscribers)
    .where(and(eq(subscribers.topic, "changelog"), eq(subscribers.confirmed, true)));
  for (const s of subs) add(s.email);

  if (entry.linkedPostIds.length) {
    const { postVotes, posts, contacts } = schema;
    const voters = await db
      .select({ email: contacts.email, postId: postVotes.postId })
      .from(postVotes)
      .innerJoin(contacts, eq(contacts.id, postVotes.contactId))
      .where(and(inArray(postVotes.postId, entry.linkedPostIds), isNotNull(contacts.email), eq(contacts.blocked, false)));
    const authors = await db
      .select({ email: contacts.email, postId: posts.id })
      .from(posts)
      .innerJoin(contacts, eq(contacts.id, posts.authorContactId))
      .where(and(inArray(posts.id, entry.linkedPostIds), isNotNull(contacts.email), eq(contacts.blocked, false)));
    for (const v of [...voters, ...authors]) add(v.email, v.postId);
  }
  return [...out.values()];
}

/** Send the release email once. Claims the entry atomically so it can never double-send. */
export async function notifyEntry(entryId: string) {
  const [entry] = await db
    .update(entries)
    .set({ notifiedAt: new Date(), updatedAt: sql`${entries.updatedAt}` })
    .where(and(eq(entries.id, entryId), isNull(entries.notifiedAt), eq(entries.status, "published"), lte(entries.publishedAt, new Date())))
    .returning();
  if (!entry) return 0;

  const ws = await getSetting("workspace");
  const brand = escapeHtml(ws.brandColor);
  const link = publicUrl("changelog", `/changelog/${entry.slug}`);
  const linkedPosts = entry.linkedPostIds.length
    ? await db
        .select({ id: schema.posts.id, title: schema.posts.title, slug: schema.posts.slug })
        .from(schema.posts)
        .where(inArray(schema.posts.id, entry.linkedPostIds))
    : [];
  const cats = entry.categories.map(categoryLabel).join(" · ");
  const cover = entry.coverImageUrl
    ? `<img src="${escapeHtml(entry.coverImageUrl)}" alt="" style="display:block;width:100%;max-width:504px;border-radius:8px;margin:0 0 20px">`
    : "";
  const bodyHtml = renderMarkdown(entry.body);
  const list = await recipients(entry);

  for (const r of list) {
    const shipped = linkedPosts.filter((p) => r.postIds.has(p.id));
    const shippedNote = shipped.length
      ? `<p style="margin:0 0 16px;padding:10px 14px;background:#f3f6f4;border-radius:8px;font-size:14px">This update ships feedback you asked for: ${shipped
          .map((p) => `<a href="${escapeHtml(publicUrl("portal", `/p/${p.slug}`))}" style="color:${brand}">${escapeHtml(p.title)}</a>`)
          .join(", ")}</p>`
      : "";
    const html = `${cats ? `<p style="margin:0 0 6px;font-size:13px;color:#78716c">${escapeHtml(cats)}</p>` : ""}
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">${escapeHtml(entry.title)}</h1>
${shippedNote}${cover}<div>${bodyHtml}</div>
<p style="margin:24px 0 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:${brand};color:#fff;text-decoration:none;padding:9px 16px;border-radius:6px;font-weight:600;font-size:14px">Read the full update</a></p>`;
    const reason = shipped.length ? "You're receiving this because you voted on or posted this feedback." : "You subscribed to product updates.";
    await queueEmail({
      to: r.email,
      subject: entry.title,
      html,
      text: `${entry.title}\n\n${shipped.length ? `This update ships feedback you asked for: ${shipped.map((p) => p.title).join(", ")}\n\n` : ""}${entry.body}\n\nRead it online: ${link}\n\nUnsubscribe: ${unsubscribeUrl(r.email)}`,
      headers: unsubscribeHeaders(r.email),
      footer: footer(r.email, reason),
    });
  }

  // In-portal bell: voters and authors of each shipped request (no email needed).
  for (const p of linkedPosts) {
    const voters = await db.select({ id: schema.postVotes.contactId }).from(schema.postVotes).where(eq(schema.postVotes.postId, p.id));
    const [post] = await db.select({ author: schema.posts.authorContactId }).from(schema.posts).where(eq(schema.posts.id, p.id));
    const ids = [...voters.map((v) => v.id), ...(post?.author ? [post.author] : [])];
    await createNotifications(ids, { kind: "changelog", title: `Shipped: ${p.title}`, body: entry.title, url: `/changelog/${entry.slug}` });
  }
  return list.length;
}

/** Notify entries whose scheduled time has passed. */
export async function notifyDueEntries() {
  const due = await db
    .select({ id: entries.id })
    .from(entries)
    .where(and(eq(entries.status, "published"), eq(entries.notify, true), isNull(entries.notifiedAt), lte(entries.publishedAt, new Date())))
    .limit(20);
  for (const d of due) await notifyEntry(d.id);
}

let started = false;
/** Sends the notification for a scheduled release once its time passes. Started by startWorkers(), after migrations. */
export function startChangelogScheduler() {
  if (started || config.disableWorkers) return;
  started = true;
  const tick = () => void notifyDueEntries().catch((e) => console.error("changelog notify", e));
  setTimeout(tick, 5_000).unref();
  setInterval(tick, 30_000).unref();
}

export const entryPlainExcerpt = (e: Entry, len = 200) => excerpt(e.body, len);
