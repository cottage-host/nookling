import nodemailer, { type Transporter } from "nodemailer";
import { ImapFlow } from "imapflow";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { decryptSecret, encryptSecret } from "../../lib/crypto.js";

/**
 * Team mailboxes: each team can have its own address, received over IMAP and sent over its own
 * SMTP server (or the system one). See imap.ts for the receiving loops and email.ts for sending.
 */

export type Mailbox = typeof schema.teamMailboxes.$inferSelect;

/** Self-hosted mail servers often use self-signed certificates. */
const tlsOptions = () => (process.env.MAIL_TLS_INSECURE === "true" || process.env.IMAP_TLS_INSECURE === "true" ? { rejectUnauthorized: false } : undefined);

export const imapReady = (m: Mailbox) => m.imapEnabled && Boolean(m.imapHost && m.imapUser && m.imapPass);
export const ownSmtp = (m: Mailbox) => Boolean(m.smtpHost);

export async function listMailboxes() {
  return db.select().from(schema.teamMailboxes);
}

export async function getMailbox(id: string | null | undefined) {
  if (!id) return null;
  return (await db.query.teamMailboxes.findFirst({ where: eq(schema.teamMailboxes.id, id) })) ?? null;
}

/** The mailbox a conversation's email goes out from: the one it arrived at, else its team's. */
export async function mailboxForConversation(conv: { mailboxId: string | null; teamAssigneeId: string | null }) {
  if (conv.mailboxId) {
    const m = await getMailbox(conv.mailboxId);
    if (m) return m;
  }
  if (conv.teamAssigneeId) return (await db.query.teamMailboxes.findFirst({ where: eq(schema.teamMailboxes.teamId, conv.teamAssigneeId) })) ?? null;
  return null;
}

/* ───────────── Connections ───────────── */

export type ImapSettings = { host: string; port: number; secure: boolean; user: string; pass: string; folder: string };
export type SmtpSettings = { host: string; port: number; secure: boolean; user: string | null; pass: string | null };

export const imapSettings = (m: Mailbox): ImapSettings | null =>
  imapReady(m) ? { host: m.imapHost!, port: m.imapPort, secure: m.imapSecure, user: m.imapUser!, pass: decryptSecret(m.imapPass) ?? "", folder: m.imapFolder } : null;

export const smtpSettings = (m: Mailbox): SmtpSettings | null =>
  m.smtpHost ? { host: m.smtpHost, port: m.smtpPort, secure: m.smtpSecure, user: m.smtpUser, pass: decryptSecret(m.smtpPass) } : null;

export function imapClient(s: ImapSettings) {
  return new ImapFlow({ host: s.host, port: s.port, secure: s.secure, auth: { user: s.user, pass: s.pass }, logger: false, tls: tlsOptions() });
}

export function smtpTransport(s: SmtpSettings) {
  return nodemailer.createTransport({
    host: s.host,
    port: s.port,
    secure: s.secure,
    auth: s.user ? { user: s.user, pass: s.pass ?? "" } : undefined,
    tls: tlsOptions(),
  });
}

/** Cached per mailbox; a re-saved mailbox (new configuredAt) gets a fresh transport. */
const transports = new Map<string, { key: number; t: Transporter }>();
export function transportFor(m: Mailbox): Transporter | null {
  const s = smtpSettings(m);
  if (!s) return null;
  const key = m.configuredAt.getTime();
  const hit = transports.get(m.id);
  if (hit?.key === key) return hit.t;
  hit?.t.close();
  const t = smtpTransport(s);
  transports.set(m.id, { key, t });
  return t;
}

const friendly = (err: unknown) => {
  const e = err as { message?: string; responseText?: string; code?: string; authenticationFailed?: boolean };
  if (e.authenticationFailed) return "The server rejected the username or password.";
  // nodemailer wraps socket errors (code ESOCKET); the cause is in the message.
  const code = `${e.code ?? ""} ${e.message ?? ""}`.match(/\b(ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ETIMEOUT|EAUTH)\b/)?.[1];
  if (code === "ENOTFOUND") return "Couldn't find that server. Check the host name.";
  if (code === "ECONNREFUSED") return "The server refused the connection. Check the port.";
  if (code === "ETIMEDOUT" || code === "ETIMEOUT") return "The server didn't answer in time. Check the host and port.";
  if (code === "EAUTH") return "The server rejected the username or password.";
  return e.responseText || e.message || String(err);
};

/** Log in, open the folder and log out. Returns an error message, or null when it works. */
export async function testImap(s: ImapSettings): Promise<string | null> {
  const client = imapClient(s);
  client.on("error", () => {});
  try {
    await client.connect();
    await client.mailboxOpen(s.folder);
    return null;
  } catch (err) {
    const msg = friendly(err);
    return /mailbox|folder|nonexistent/i.test(msg) ? `Couldn't open the folder “${s.folder}”.` : msg;
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export async function testSmtp(s: SmtpSettings): Promise<string | null> {
  const t = smtpTransport(s);
  try {
    await t.verify();
    return null;
  } catch (err) {
    return friendly(err);
  } finally {
    t.close();
  }
}

/* ───────────── Admin ───────────── */

/** What the admin sees: never the passwords, only whether one is saved. */
export function mailboxDTO(m: Mailbox) {
  return {
    id: m.id,
    teamId: m.teamId,
    address: m.address,
    fromName: m.fromName,
    imap: {
      enabled: m.imapEnabled,
      host: m.imapHost,
      port: m.imapPort,
      secure: m.imapSecure,
      user: m.imapUser,
      hasPassword: Boolean(m.imapPass),
      folder: m.imapFolder,
      checkedAt: m.imapCheckedAt,
      error: m.imapError,
    },
    smtp: {
      own: ownSmtp(m),
      host: m.smtpHost,
      port: m.smtpPort,
      secure: m.smtpSecure,
      user: m.smtpUser,
      hasPassword: Boolean(m.smtpPass),
      error: m.smtpError,
    },
  };
}

export type MailboxInput = {
  address: string;
  fromName: string | null;
  imap: { enabled: boolean; host: string | null; port: number; secure: boolean; user: string | null; password?: string | null; folder: string };
  smtp: { own: boolean; host: string | null; port: number; secure: boolean; user: string | null; password?: string | null };
};

/**
 * Column values from admin input. A password left out keeps the saved one; an empty string
 * clears it. Turning own SMTP off forgets that server.
 */
export function mailboxColumns(input: MailboxInput) {
  const cols: Partial<typeof schema.teamMailboxes.$inferInsert> = {
    address: input.address.trim().toLowerCase(),
    fromName: input.fromName?.trim() || null,
    imapEnabled: input.imap.enabled,
    imapHost: input.imap.host?.trim() || null,
    imapPort: input.imap.port,
    imapSecure: input.imap.secure,
    imapUser: input.imap.user?.trim() || null,
    imapFolder: input.imap.folder.trim() || "INBOX",
    // New settings: the old status no longer applies.
    imapError: null,
    imapCheckedAt: null,
    smtpError: null,
    smtpHost: input.smtp.own ? input.smtp.host?.trim() || null : null,
    smtpPort: input.smtp.port,
    smtpSecure: input.smtp.secure,
    smtpUser: input.smtp.own ? input.smtp.user?.trim() || null : null,
    configuredAt: new Date(),
  };
  if (input.imap.password !== undefined) cols.imapPass = input.imap.password ? encryptSecret(input.imap.password) : null;
  if (!input.smtp.own) cols.smtpPass = null;
  else if (input.smtp.password !== undefined) cols.smtpPass = input.smtp.password ? encryptSecret(input.smtp.password) : null;
  return cols;
}
