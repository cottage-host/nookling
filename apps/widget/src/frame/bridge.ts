import type { Dist, ToFrame, ToLoader } from "../shared/protocol";

/**
 * The iframe side of the loader ↔ messenger protocol.
 * The host origin comes from `location.ancestorOrigins` when the browser has it
 * (can't be spoofed), else from the `#origin=` the loader put in our URL.
 */
export const embedded = window.parent !== window;

function resolveHostOrigin() {
  const anc = (location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
  if (anc && anc.length) return anc[0];
  return new URLSearchParams(location.hash.slice(1)).get("origin") ?? "";
}
export const hostOrigin = embedded ? resolveHostOrigin() : location.origin;

export function toLoader(msg: Dist<ToLoader>) {
  if (!embedded || !hostOrigin) return;
  window.parent.postMessage({ ing: 1, to: "loader", ...msg }, hostOrigin);
}

export function onLoaderMessage(fn: (msg: ToFrame) => void) {
  const handler = (e: MessageEvent) => {
    if (!embedded || e.source !== window.parent || e.origin !== hostOrigin) return;
    const m = e.data as ToFrame;
    if (m && m.ing === 1 && m.to === "frame") fn(m);
  };
  window.addEventListener("message", handler);
  return () => window.removeEventListener("message", handler);
}
