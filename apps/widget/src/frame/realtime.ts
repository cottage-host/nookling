import type { RealtimeEvent } from "./types";

/**
 * WebSocket to /ws?token=… The contact topic is subscribed automatically by the
 * server; extra topics (conversation:<id>) are re-subscribed after reconnects.
 */
export function connectRealtime(token: string, onEvent: (e: RealtimeEvent) => void) {
  let ws: WebSocket | null = null;
  let closed = false;
  let retry = 0;
  let ping: ReturnType<typeof setInterval> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const topics = new Set<string>();

  const send = (msg: unknown) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };

  function open() {
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?token=${encodeURIComponent(token)}`;
    ws = new WebSocket(url);
    ws.onopen = () => {
      retry = 0;
      for (const t of topics) send({ type: "subscribe", topic: t });
      ping = setInterval(() => send({ type: "ping" }), 25_000);
      onEvent({ type: "socket.open" });
    };
    ws.onmessage = (e) => {
      try {
        onEvent(JSON.parse(String(e.data)));
      } catch {}
    };
    ws.onclose = (e) => {
      clearInterval(ping);
      if (closed || e.code === 4401) return;
      const delay = Math.min(30_000, 1000 * 2 ** retry++) + Math.random() * 500;
      timer = setTimeout(open, delay);
    };
  }
  open();

  return {
    send,
    subscribe(topic: string) {
      topics.add(topic);
      send({ type: "subscribe", topic });
    },
    unsubscribe(topic: string) {
      topics.delete(topic);
      send({ type: "unsubscribe", topic });
    },
    close() {
      closed = true;
      clearTimeout(timer);
      clearInterval(ping);
      ws?.close();
    },
  };
}
export type Realtime = ReturnType<typeof connectRealtime>;
