import nodemailer, { type Transporter } from "nodemailer";
import { and, asc, isNull, lte, lt, eq, sql } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { getSetting } from "../lib/settings.js";
import { escapeHtml, renderMarkdown, excerpt } from "../lib/markdown.js";
import { randomToken } from "../lib/crypto.js";
import { getMailbox, ownSmtp, transportFor, type Mailbox } from "./email/mailboxes.js";

let transporter: Transporter | null = null;
export const emailConfigured = () => Boolean(config.smtp.host);

function getTransporter() {
  if (!transporter && config.smtp.host) {
    transporter = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
    });
  }
  return transporter;
}

/** The bare address part of SMTP_FROM. */
export function fromAddress() {
  const m = config.smtp.from.match(/<([^>]+)>/);
  return (m ? m[1] : config.smtp.from).trim();
}

export async function fromHeader() {
  const { fromName } = await getSetting("email");
  const ws = await getSetting("workspace");
  const name = fromName || ws.name;
  return `"${name.replace(/"/g, "")}" <${fromAddress()}>`;
}

export function newMessageId(address = fromAddress()) {
  const domain = address.split("@")[1] ?? "nookling.local";
  return `<${randomToken(12)}@${domain}>`;
}

/** Wraps content in the branded email layout. */
export async function layout(bodyHtml: string, opts: { preheader?: string; footer?: string } = {}) {
  const ws = await getSetting("workspace");
  const color = ws.brandColor;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;padding:0;background:#f6f5f3;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1c1917">
<span style="display:none;max-height:0;overflow:hidden">${escapeHtml(opts.preheader ?? "")}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:12px;border:1px solid #e7e5e4">
<tr><td style="padding:20px 28px;border-bottom:3px solid ${color};font-weight:600;font-size:15px">${
    ws.logoUrl ? `<img src="${escapeHtml(ws.logoUrl)}" alt="${escapeHtml(ws.name)}" height="28">` : escapeHtml(ws.name)
  }</td></tr>
<tr><td style="padding:24px 28px;font-size:15px;line-height:1.6">${bodyHtml}</td></tr>
</table>
<p style="font-size:12px;color:#78716c;margin:16px 0 0">${opts.footer ?? ""}</p>
</td></tr></table></body></html>`;
}

export type QueueEmail = {
  to: string;
  subject: string;
  /** Markdown body (rendered + wrapped in layout). */
  markdown?: string;
  /** Raw html body (wrapped in layout). */
  html?: string;
  text?: string;
  headers?: Record<string, string>;
  messageId?: string;
  footer?: string;
  sendAfter?: Date;
  /** Display name for From (e.g. "Ann from Acme"). */
  fromName?: string;
  /** Conversation this email belongs to, so replies to it thread back (stored, not sent). */
  conversationId?: string;
  /**
   * Team mailbox to send as. Without one (staff notifications, sign-in links) mail comes from
   * SMTP_FROM through the system SMTP server.
   */
  mailbox?: Mailbox | null;
};

/** Outbox `headers` keys with this prefix are internal metadata and are not sent. */
export const INTERNAL_HEADER_PREFIX = "X-Nookling-";
export const FROM_NAME_HEADER = "X-Nookling-From-Name";
export const CONVERSATION_HEADER = "X-Nookling-Conversation";
/** Same metadata under the name Nookling had before (rows queued before the rename). */
export const LEGACY_HEADER_PREFIX = "X-Inglenook-";
export const internalHeader = (headers: Record<string, string> | null | undefined, name: string) =>
  headers?.[name] ?? headers?.[name.replace(INTERNAL_HEADER_PREFIX, LEGACY_HEADER_PREFIX)];

const quoteName = (name: string) => `"${name.replace(/["\\\r\n]/g, "").trim()}"`;

/** Queue an email. Delivered by the outbox worker with retries. */
export async function queueEmail(e: QueueEmail) {
  const inner = e.html ?? renderMarkdown(e.markdown ?? "");
  const html = await layout(inner, { preheader: excerpt(e.markdown ?? e.text ?? "", 90), footer: e.footer });
  const text = e.text ?? e.markdown ?? excerpt(inner, 10_000);
  const [row] = await db
    .insert(schema.emailOutbox)
    .values({
      to: e.to,
      subject: e.subject,
      html,
      text,
      headers: {
        ...(e.headers ?? {}),
        ...(e.fromName ? { [FROM_NAME_HEADER]: e.fromName } : {}),
        ...(e.conversationId ? { [CONVERSATION_HEADER]: e.conversationId } : {}),
      },
      messageId: e.messageId ?? newMessageId(e.mailbox?.address),
      mailboxId: e.mailbox?.id ?? null,
      sendAfter: e.sendAfter ?? new Date(),
    })
    .returning();
  queueMicrotask(() => void flushOutbox().catch(() => {}));
  return row;
}

let flushing = false;
/**
 * Send everything due. Exponential backoff, gives up after 8 attempts. Mail for a team mailbox
 * goes through that team's SMTP server; without one, through the system server as SMTP_FROM with
 * Reply-To set to the team address (sending as an address the server isn't allowed to use would
 * land in spam), so replies still reach the team.
 */
export async function flushOutbox() {
  if (flushing) return;
  flushing = true;
  try {
    const due = await db
      .select()
      .from(schema.emailOutbox)
      .where(and(isNull(schema.emailOutbox.sentAt), lte(schema.emailOutbox.sendAfter, new Date()), lt(schema.emailOutbox.attempts, 8)))
      .orderBy(asc(schema.emailOutbox.createdAt))
      .limit(50);
    if (!due.length) return;
    const from = await fromHeader();
    const mailboxes = new Map<string, Mailbox | null>();
    for (const m of due) {
      let mailbox: Mailbox | null = null;
      if (m.mailboxId) {
        if (!mailboxes.has(m.mailboxId)) mailboxes.set(m.mailboxId, await getMailbox(m.mailboxId));
        mailbox = mailboxes.get(m.mailboxId) ?? null;
      }
      const own = mailbox && ownSmtp(mailbox) ? transportFor(mailbox) : null;
      const t = own ?? getTransporter();
      if (!t) continue; // nothing configured to send it with yet: stays queued
      try {
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(m.headers ?? {})) if (!k.startsWith(INTERNAL_HEADER_PREFIX) && !k.startsWith(LEGACY_HEADER_PREFIX)) headers[k] = v;
        const fromName = internalHeader(m.headers, FROM_NAME_HEADER) ?? (mailbox ? await mailboxSenderName(mailbox) : null);
        const address = own ? mailbox!.address : fromAddress();
        await t.sendMail({
          from: fromName ? `${quoteName(fromName)} <${address}>` : from,
          ...(mailbox && !own ? { replyTo: mailbox.address } : {}),
          to: m.to,
          subject: m.subject,
          html: m.html,
          text: m.text,
          messageId: m.messageId ?? undefined,
          headers,
        });
        await db.update(schema.emailOutbox).set({ sentAt: new Date(), lastError: null }).where(eq(schema.emailOutbox.id, m.id));
        if (own && mailbox!.smtpError) await setSmtpError(mailbox!, null);
      } catch (err) {
        const message = String((err as Error).message ?? err);
        const backoff = Math.min(2 ** m.attempts * 30_000, 6 * 3600_000);
        await db
          .update(schema.emailOutbox)
          .set({ attempts: sql`${schema.emailOutbox.attempts} + 1`, lastError: message, sendAfter: new Date(Date.now() + backoff) })
          .where(eq(schema.emailOutbox.id, m.id));
        if (own) await setSmtpError(mailbox!, message);
      }
    }
  } finally {
    flushing = false;
  }
}

/** "Billing at Acme" style names come from the mailbox, else the workspace sender name. */
async function mailboxSenderName(m: Mailbox) {
  if (m.fromName) return m.fromName;
  const [{ fromName }, ws] = await Promise.all([getSetting("email"), getSetting("workspace")]);
  return fromName || ws.name;
}

async function setSmtpError(m: Mailbox, error: string | null) {
  m.smtpError = error;
  await db.update(schema.teamMailboxes).set({ smtpError: error }).where(eq(schema.teamMailboxes.id, m.id));
}

export function startOutboxWorker() {
  if (!emailConfigured()) console.warn("System SMTP not configured: email from teams without their own SMTP server, and staff notifications, stay queued.");
  setInterval(() => void flushOutbox().catch((e) => console.error("outbox", e)), 15_000);
}
