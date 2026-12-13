import { onConversationUpdated, onMessageCreated } from "./conversations.js";
import { deliverEmailReply, notifyAssignment, sendOfflineFollowUps } from "./email/outbound.js";
import { startImapWorkers } from "./email/imap.js";

/**
 * Email as a support channel (Intercom / Help Scout style):
 *  - inbound email (IMAP polling or the /api/email/inbound webhook) becomes conversations
 *  - agent replies in email conversations go out as threaded email
 *  - messenger replies the contact hasn't seen are emailed after N minutes
 *  - assignees who aren't online get an email
 */
export { processInboundEmail } from "./email/inbound.js";

// Hooks are registered at module load so replies are delivered even when the
// background workers are disabled (mail is queued in the outbox either way).
onMessageCreated(deliverEmailReply);
onConversationUpdated(notifyAssignment);

let started = false;
export function startEmailWorkers() {
  if (started) return;
  started = true;
  startImapWorkers();
  setInterval(() => void sendOfflineFollowUps().catch((e) => console.error("email follow-up", e)), 30_000);
}
