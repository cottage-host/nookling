import type { ImapFlow } from "imapflow";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { processInboundEmail } from "./inbound.js";
import { imapClient, imapSettings, listMailboxes, type Mailbox } from "./mailboxes.js";

/**
 * One IMAP loop per team mailbox. `syncImapWorkers()` starts loops for new mailboxes, restarts
 * the ones whose settings changed and stops the ones removed; call it after editing mailboxes.
 */

const POLL_MS = Number(process.env.IMAP_POLL_SECONDS ?? 30) * 1000;
/** Waits `ms`, or less when the loop is stopped (stopWorker calls `wake`). */
const sleep = (ms: number, signal: { wake?: () => void }) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.wake = undefined;
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.wake = done;
  });

/** Fetch unread messages, turn each into a conversation message, mark them \Seen. */
async function pollOnce(client: ImapFlow, mailbox: Mailbox, folder: string) {
  const lock = await client.getMailboxLock(folder);
  try {
    const found = await client.search({ seen: false }, { uid: true });
    const uids = (found || []).slice(0, 50);
    if (!uids.length) return;
    const sources: { uid: number; source: Buffer }[] = [];
    for await (const msg of client.fetch(uids, { uid: true, source: true }, { uid: true })) {
      if (msg.source) sources.push({ uid: msg.uid, source: msg.source });
    }
    const done: number[] = [];
    for (const { uid, source } of sources) {
      try {
        const r = await processInboundEmail(source, { mailbox });
        if (r.status === "ignored") console.log(`imap ${mailbox.address}: ignored message ${uid} (${r.reason})`);
        done.push(uid);
      } catch (err) {
        // Left unseen so it is retried on the next poll.
        console.error(`imap ${mailbox.address}: failed to process message ${uid}:`, (err as Error).message);
      }
    }
    if (done.length) await client.messageFlagsAdd(done, ["\\Seen"], { uid: true });
    if (done.length) console.log(`imap ${mailbox.address}: processed ${done.length} message(s)`);
  } finally {
    lock.release();
  }
}

/** Resolves after `ms`, or earlier when the server reports new mail (IDLE), the connection closes or the loop stops. */
function waitForMail(client: ImapFlow, ms: number, signal: { stopped: boolean; wake?: () => void }) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      client.off("exists", done);
      client.off("close", done);
      signal.wake = undefined;
      resolve();
    };
    const timer = setTimeout(done, ms);
    client.on("exists", done);
    client.on("close", done);
    signal.wake = done;
  });
}

/** Status shown in the admin; written when it changes, and at most once a minute while healthy. */
async function recordStatus(m: Mailbox, error: string | null, last: { error: string | null; at: number }) {
  if (error === last.error && Date.now() - last.at < 60_000) return;
  last.error = error;
  last.at = Date.now();
  await db
    .update(schema.teamMailboxes)
    .set({ imapError: error, imapCheckedAt: new Date() })
    .where(eq(schema.teamMailboxes.id, m.id))
    .catch(() => {});
}

type Worker = { key: number; signal: { stopped: boolean; wake?: () => void; client?: ImapFlow } };
const workers = new Map<string, Worker>();

function runWorker(m: Mailbox, signal: Worker["signal"]) {
  const s = imapSettings(m)!;
  const last = { error: null as string | null, at: 0 };
  void (async () => {
    let backoff = 5_000;
    while (!signal.stopped) {
      const client = imapClient(s);
      signal.client = client;
      client.on("error", (err: Error) => console.error(`imap ${m.address}:`, err.message));
      try {
        await client.connect();
        await client.mailboxOpen(s.folder);
        console.log(`imap: connected to ${s.host} for ${m.address} (${s.folder})`);
        backoff = 5_000;
        while (client.usable && !signal.stopped) {
          await pollOnce(client, m, s.folder);
          await recordStatus(m, null, last);
          await waitForMail(client, Math.max(5_000, POLL_MS), signal);
        }
      } catch (err) {
        if (signal.stopped) break;
        const e = err as { authenticationFailed?: boolean; message?: string };
        const msg = e.authenticationFailed ? "The server rejected the username or password." : (e.message ?? String(err));
        console.error(`imap ${m.address}: ${msg}; retrying in ${Math.round(backoff / 1000)}s`);
        await recordStatus(m, msg, last);
      } finally {
        await client.logout().catch(() => client.close());
      }
      if (signal.stopped) break;
      await sleep(backoff, signal);
      backoff = Math.min(backoff * 2, 5 * 60_000);
    }
  })();
}

function stopWorker(id: string) {
  const w = workers.get(id);
  if (!w) return;
  w.signal.stopped = true;
  w.signal.wake?.();
  void w.signal.client?.logout().catch(() => w.signal.client?.close());
  workers.delete(id);
}

let enabled = false;

/** Bring the running loops in line with the mailboxes in the database. */
export async function syncImapWorkers() {
  if (!enabled) return;
  const mailboxes = await listMailboxes();
  const wanted = new Map(mailboxes.filter((m) => imapSettings(m)).map((m) => [m.id, m]));
  for (const id of [...workers.keys()]) {
    const m = wanted.get(id);
    if (!m || workers.get(id)!.key !== m.configuredAt.getTime()) stopWorker(id);
  }
  for (const m of wanted.values()) {
    if (workers.has(m.id)) continue;
    const signal = { stopped: false };
    workers.set(m.id, { key: m.configuredAt.getTime(), signal });
    runWorker(m, signal);
  }
}

export function startImapWorkers() {
  if (enabled) return;
  enabled = true;
  if (process.env.IMAP_HOST)
    console.warn("IMAP_* environment variables are no longer used: give each team its own mailbox in Settings → Teams instead.");
  void syncImapWorkers().catch((e) => console.error("imap", e));
}
