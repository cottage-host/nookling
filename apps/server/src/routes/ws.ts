import type { Hono } from "hono";
import type { UpgradeWebSocket, WSContext } from "hono/ws";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, contactIdFromToken } from "../lib/auth.js";
import { agentConnected, agentDisconnected, publish, setOnScreen, subscribe } from "../lib/realtime.js";

/**
 * Realtime socket at /ws.
 *  - Team members authenticate with their session cookie and receive `team` events.
 *  - Widget contacts pass `?token=<contact token>` and receive `contact:<id>` events.
 * Client → server messages:
 *  { type: "subscribe", topic: "conversation:<id>" }
 *  { type: "unsubscribe", topic }
 *  { type: "typing", conversationId }          (relayed to the other side)
 *  { type: "visibility", visible }             (team: is this page on screen; see isOnScreen)
 *  { type: "ping" }
 */
export function mountWs(app: Hono<AppEnv>, upgradeWebSocket: UpgradeWebSocket) {
  app.get(
    "/ws",
    upgradeWebSocket(async (c) => {
      // A contact token means this is the messenger, even when the browser also sends a teammate's
      // session cookie (staff signed in to the admin on the same site): it must only get that
      // contact's events, never the team feed.
      const qt = c.req.query("token");
      const tokenContactId = qt ? contactIdFromToken(qt) : null;
      const user = tokenContactId ? undefined : c.get("user");
      const contactId = tokenContactId ?? c.get("contact")?.id ?? null;
      const unsubs = new Map<string, () => void>();
      const conn = {}; // identity of this socket for on-screen tracking
      let ws: WSContext | null = null;
      const send = (e: unknown) => {
        try {
          ws?.send(JSON.stringify(e));
        } catch {}
      };
      const sub = (topic: string) => {
        if (!unsubs.has(topic)) unsubs.set(topic, subscribe(topic, send));
      };

      return {
        onOpen(_evt, socket) {
          ws = socket;
          if (user) {
            sub("team");
            agentConnected(user.id);
            publish("team", { type: "presence", userId: user.id, online: true });
          } else if (contactId) {
            sub(`contact:${contactId}`);
          } else {
            socket.close(4401, "unauthorized");
            return;
          }
          send({ type: "hello", as: user ? "user" : "contact" });
        },
        async onMessage(evt) {
          let msg: { type?: string; topic?: string; conversationId?: string; typing?: boolean; visible?: boolean };
          try {
            msg = JSON.parse(String(evt.data));
          } catch {
            return;
          }
          if (msg.type === "ping") return send({ type: "pong" });
          if (msg.type === "visibility" && user) return setOnScreen(user.id, conn, msg.visible === true);
          if (msg.type === "subscribe" && msg.topic?.startsWith("conversation:")) {
            const convId = msg.topic.slice("conversation:".length);
            if (!user) {
              const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, convId) });
              if (!conv || conv.contactId !== contactId || conv.ticketCategory === "back_office") return;
            }
            sub(msg.topic);
          }
          if (msg.type === "unsubscribe" && msg.topic) {
            unsubs.get(msg.topic)?.();
            unsubs.delete(msg.topic);
          }
          if (msg.type === "typing" && msg.conversationId) {
            const convId = msg.conversationId;
            if (user) {
              publish(`conversation:${convId}`, { type: "typing", conversationId: convId, from: "agent", userId: user.id, name: user.name, avatarUrl: user.avatarUrl, typing: msg.typing !== false });
              const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, convId) });
              if (conv && conv.ticketCategory !== "back_office") publish(`contact:${conv.contactId}`, { type: "typing", conversationId: convId, from: "agent", name: user.name, avatarUrl: user.avatarUrl, typing: msg.typing !== false });
            } else if (contactId) {
              const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, convId) });
              if (!conv || conv.contactId !== contactId || conv.ticketCategory === "back_office") return;
              publish("team", { type: "typing", conversationId: convId, from: "contact", typing: msg.typing !== false });
            }
          }
        },
        onClose() {
          for (const u of unsubs.values()) u();
          unsubs.clear();
          if (user) {
            setOnScreen(user.id, conn, false);
            agentDisconnected(user.id);
            publish("team", { type: "presence", userId: user.id, online: false });
          }
        },
      };
    }),
  );
}
