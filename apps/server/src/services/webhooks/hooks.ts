import { onMessageCreated } from "../conversations.js";
import { conversationJSON, messageJSON } from "../api/serializers.js";
import { emitEvent } from "./events.js";

/**
 * Conversation messages → webhook events, through the shared conversation
 * pipeline hook. Imported once at startup (by the API router).
 * System events (assigned, closed …) have their own events; notes are separate.
 */
onMessageCreated((msg, conv) => {
  if (msg.authorType === "system") return;
  emitEvent(msg.isNote ? "conversation.note_created" : "conversation.message_created", async () => ({
    conversation: await conversationJSON(conv),
    message: await messageJSON(msg),
  }));
});
