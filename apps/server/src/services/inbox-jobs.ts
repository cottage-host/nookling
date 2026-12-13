import { and, eq, lte } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { updateConversation } from "./conversations.js";

const C = schema.conversations;
let timer: NodeJS.Timeout | undefined;
let running = false;

/** Reopen snoozed conversations whose snooze time has passed. */
export async function wakeSnoozedConversations() {
  if (running) return 0;
  running = true;
  try {
    const due = await db
      .select({ id: C.id })
      .from(C)
      .where(and(eq(C.status, "snoozed"), lte(C.snoozedUntil, new Date())))
      .limit(200);
    for (const { id } of due) {
      try {
        // No actor: the thread shows this as "Snooze ended".
        await updateConversation(id, { status: "open" });
      } catch (err) {
        console.error("failed to wake snoozed conversation", id, err);
      }
    }
    return due.length;
  } finally {
    running = false;
  }
}

export function startInboxJobs() {
  if (timer) return;
  const tick = () => void wakeSnoozedConversations().catch((err) => console.error("inbox jobs failed", err));
  setTimeout(tick, 5_000).unref?.();
  timer = setInterval(tick, 30_000);
  timer.unref?.();
}
