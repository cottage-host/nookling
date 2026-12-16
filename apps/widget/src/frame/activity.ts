import { api } from "./api";

/**
 * What the visitor does on the host page, for workflows: custom events (`trackEvent`) and pages.
 * A page is reported when it opens and again after each delay a "visits a page" workflow waits
 * for, counting only time with the tab in view. Nothing is sent when no workflow listens.
 */
export function createActivity() {
  let url = "";
  let delays: number[] = [];
  let seen = 0;
  let ready = false;
  const queued: { name: string; metadata: Record<string, unknown> | null; url: string }[] = [];

  const report = (seconds: number) => api.post("/api/widget/page", { url, seconds }).catch(() => {});
  const send = (e: (typeof queued)[number]) => api.post("/api/widget/events", e).catch((err: Error) => console.warn(`[Nookling] trackEvent "${e.name}" failed: ${err.message}`));

  setInterval(() => {
    if (!url || !delays.length || document.hidden) return;
    seen += 1;
    if (delays.includes(seen)) report(seen);
  }, 1000);

  return {
    /** After each (re)boot: the page the visitor is on, and the delays workflows want. */
    page(next: string, nextDelays: number[] | undefined) {
      delays = (nextDelays ?? []).filter((d) => Number.isInteger(d) && d >= 0);
      ready = true;
      for (const e of queued.splice(0)) send(e);
      if (next === url) return;
      url = next;
      seen = 0;
      if (delays.includes(0)) report(0);
    },
    track(e: (typeof queued)[number]) {
      if (ready) send(e);
      else if (queued.length < 50) queued.push(e);
    },
  };
}
