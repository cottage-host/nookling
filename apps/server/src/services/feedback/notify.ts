import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { config } from "../../config.js";
import { sign, unsign } from "../../lib/crypto.js";
import { escapeHtml, excerpt, renderMarkdown } from "../../lib/markdown.js";
import { flushOutbox, layout, newMessageId } from "../email.js";
import { publicUrl } from "../../lib/domains.js";

/** Signed, stateless unsubscribe token for one contact on one post. */
export const unsubscribeToken = (postId: string, contactId: string) => sign(`unsub:${postId}:${contactId}`);

export function readUnsubscribeToken(postId: string, token: string | undefined) {
  const payload = unsign(token);
  if (!payload?.startsWith(`unsub:${postId}:`)) return null;
  return payload.slice(`unsub:${postId}:`.length) || null;
}

export const postUrl = (slug: string) => publicUrl("portal", `/p/${slug}`);

type Notification = {
  postId: string;
  subject: string;
  markdown: string;
  /** Contact ids and email addresses that must not be emailed (the actor). */
  excludeContactId?: string | null;
  excludeEmail?: string | null;
};

const PLACEHOLDER = "__NOOKLING_UNSUBSCRIBE__";

/**
 * Email every subscriber of a post. Renders the layout once and batch-inserts
 * into the outbox; each recipient gets a personal unsubscribe link.
 */
async function sendToSubscribers(n: Notification) {
  const post = await db.query.posts.findFirst({ where: eq(schema.posts.id, n.postId) });
  if (!post) return;
  const conds = [eq(schema.postSubscriptions.postId, n.postId), isNotNull(schema.contacts.email)];
  if (n.excludeContactId) conds.push(ne(schema.contacts.id, n.excludeContactId));
  const recipients = await db
    .select({ id: schema.contacts.id, email: schema.contacts.email })
    .from(schema.postSubscriptions)
    .innerJoin(schema.contacts, eq(schema.contacts.id, schema.postSubscriptions.contactId))
    .where(and(...conds));
  const exclude = n.excludeEmail?.toLowerCase();
  const list = recipients.filter((r) => r.email && r.email.toLowerCase() !== exclude && !r.email.endsWith(".invalid"));
  if (!list.length) return;

  const footer = `You're receiving this because you follow this post. <a href="${PLACEHOLDER}" style="color:#78716c">Unsubscribe</a>`;
  const html = await layout(renderMarkdown(n.markdown), { preheader: excerpt(n.markdown, 90), footer });
  const unsubUrl = (contactId: string) =>
    `${config.appUrl}/api/feedback/posts/${post.id}/unsubscribe?token=${encodeURIComponent(unsubscribeToken(post.id, contactId))}`;

  const rows = list.map((r) => {
    const url = unsubUrl(r.id);
    return {
      to: r.email!,
      subject: n.subject,
      html: html.replace(PLACEHOLDER, escapeHtml(url)),
      text: `${n.markdown}\n\n--\nUnsubscribe from this post: ${url}`,
      headers: { "List-Unsubscribe": `<${url}>` },
      messageId: newMessageId(),
    };
  });
  for (let i = 0; i < rows.length; i += 500) await db.insert(schema.emailOutbox).values(rows.slice(i, i + 500));
  void flushOutbox().catch(() => {});
}

/** Fire-and-forget: never blocks or fails the request. */
export function notifySubscribers(n: Notification) {
  setImmediate(() => {
    sendToSubscribers(n).catch((err) => console.error("feedback notify failed", err));
  });
}

export async function subscribe(contactIds: string[], postId: string) {
  if (!contactIds.length) return;
  await db
    .insert(schema.postSubscriptions)
    .values(contactIds.map((contactId) => ({ postId, contactId })))
    .onConflictDoNothing();
}

export async function unsubscribe(contactId: string, postIds: string[]) {
  if (!postIds.length) return;
  await db
    .delete(schema.postSubscriptions)
    .where(and(eq(schema.postSubscriptions.contactId, contactId), inArray(schema.postSubscriptions.postId, postIds)));
}
