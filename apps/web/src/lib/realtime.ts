import { useEffect, useRef } from "react";

type Event = { type: string; [k: string]: unknown };
type Listener = (e: Event) => void;

/**
 * One shared WebSocket for the tab. Reconnects with backoff and re-sends
 * topic subscriptions. Team members are authenticated by cookie.
 */
class Realtime {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private topics = new Map<string, number>();
  private retry = 0;
  private started = false;
  private pingTimer: number | undefined;

  start() {
    if (this.started) return;
    this.started = true;
    this.connect();
    // Tell the server whether this tab is on screen, so it can skip push notifications to it.
    document.addEventListener("visibilitychange", () => this.sendVisibility());
  }

  private connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      for (const t of this.topics.keys()) ws.send(JSON.stringify({ type: "subscribe", topic: t }));
      this.sendVisibility();
      this.emit({ type: "connected" });
      clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => this.send({ type: "ping" }), 25_000);
    };
    ws.onmessage = (m) => {
      try {
        this.emit(JSON.parse(m.data));
      } catch {}
    };
    ws.onclose = (e) => {
      clearInterval(this.pingTimer);
      this.ws = null;
      if (e.code === 4401) {
        this.started = false;
        return;
      }
      const delay = Math.min(1000 * 2 ** this.retry++, 15_000);
      setTimeout(() => this.connect(), delay);
    };
  }

  private emit(e: Event) {
    for (const l of this.listeners) l(e);
  }

  private sendVisibility() {
    this.send({ type: "visibility", visible: document.visibilityState === "visible" });
  }

  send(msg: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  on(fn: Listener) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  subscribe(topic: string) {
    this.topics.set(topic, (this.topics.get(topic) ?? 0) + 1);
    if (this.topics.get(topic) === 1) this.send({ type: "subscribe", topic });
    return () => {
      const n = (this.topics.get(topic) ?? 1) - 1;
      if (n <= 0) {
        this.topics.delete(topic);
        this.send({ type: "unsubscribe", topic });
      } else this.topics.set(topic, n);
    };
  }
}

export const realtime = new Realtime();

/** Listen to realtime events while mounted. Handler may change between renders. */
export function useRealtime(handler: Listener, topic?: string) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    realtime.start();
    const off = realtime.on((e) => ref.current(e));
    const unsub = topic ? realtime.subscribe(topic) : undefined;
    return () => {
      off();
      unsub?.();
    };
  }, [topic]);
}
