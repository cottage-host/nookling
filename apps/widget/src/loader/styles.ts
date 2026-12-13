import { owlCss, owlSvg } from "../shared/owl";

/** Styles for the launcher, messenger frame and notification snippets (inside a shadow root). */
export const css = /* css */ `
:host { all: initial; }
* { box-sizing: border-box; }
.root {
  --ing-color: #2563eb;
  --ing-fg: #fff;
  --ing-side: 20px;
  --ing-bottom: 20px;
  --ing-launcher: 52px;
  --ing-surface: #fff;
  --ing-ink: #1a1a1a;
  --ing-muted: #737376;
  --ing-fill: #f1f1f2;
  --ing-line: #e1e1e5;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 14px;
  line-height: 1.4;
  color: var(--ing-ink);
  -webkit-font-smoothing: antialiased;
}
.root.theme-dark {
  --ing-surface: #1e2125;
  --ing-ink: #f3f3f4;
  --ing-muted: #a0a2a7;
  --ing-fill: #2b2e34;
  --ing-line: #3d4148;
}
@media (prefers-color-scheme: dark) {
  .root.theme-system {
    --ing-surface: #1e2125;
    --ing-ink: #f3f3f4;
    --ing-muted: #a0a2a7;
    --ing-fill: #2b2e34;
    --ing-line: #3d4148;
  }
}

/* ───── launcher ───── */
.launcher {
  position: fixed;
  z-index: 2147483001;
  bottom: calc(var(--ing-bottom) + env(safe-area-inset-bottom));
  right: var(--ing-side);
  width: var(--ing-launcher);
  height: var(--ing-launcher);
  border: 0;
  padding: 0;
  border-radius: 50%;
  background: var(--ing-color);
  color: var(--ing-fg);
  cursor: pointer;
  box-shadow: 0 1px 6px rgba(0,0,0,.06), 0 2px 32px rgba(0,0,0,.16);
  transition: transform 250ms cubic-bezier(.33,0,0,1), opacity 200ms ease, box-shadow 200ms ease;
  transform: scale(0);
  opacity: 0;
  -webkit-tap-highlight-color: transparent;
}
.root.left .launcher { right: auto; left: var(--ing-side); }
.root.ready .launcher { transform: scale(1); opacity: 1; }
.root.ready .launcher:hover { transform: scale(1.1); }
.root.ready .launcher:active { transform: scale(.95); transition-duration: 120ms; }
.launcher:focus-visible { outline: 3px solid color-mix(in srgb, var(--ing-color) 45%, transparent); outline-offset: 3px; }
.root.no-launcher .launcher { display: none; }
.launcher .icon {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 160ms linear, opacity 80ms linear;
}
.launcher svg { display: block; }
.launcher .icon-open { width: 100%; }
.launcher .icon-close { transform: rotate(-60deg) scale(.5); opacity: 0; }
.root.open .launcher .icon-open { transform: rotate(30deg) scale(.5); opacity: 0; }
.root.open .launcher .icon-close { transform: rotate(0) scale(1); opacity: 1; }

.badge {
  position: absolute;
  top: -4px;
  right: -4px;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 10px;
  background: #e5484d;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  line-height: 20px;
  text-align: center;
  box-shadow: 0 0 0 2px #fff;
  transform: scale(0);
  transition: transform 200ms cubic-bezier(.33,0,0,1.4);
}
.badge.show { transform: scale(1); }
.root.open .badge { transform: scale(0); }

/* ───── messenger frame ───── */
.frame {
  position: fixed;
  z-index: 2147483000;
  right: var(--ing-side);
  bottom: calc(var(--ing-bottom) + var(--ing-launcher) + 16px);
  width: 400px;
  height: min(704px, calc(100% - var(--ing-bottom) - var(--ing-launcher) - 16px - 20px));
  min-height: 280px;
  max-height: 704px;
  border-radius: 24px;
  overflow: hidden;
  background: var(--ing-surface);
  box-shadow: 0 5px 40px rgba(0,0,0,.16);
  transform-origin: bottom right;
  transform: scale(0) ;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: width 200ms, height 200ms, max-height 200ms, transform 300ms cubic-bezier(0, 1.2, 1, 1), opacity 83ms ease-out, visibility 0s linear 300ms;
}
.root.left .frame { right: auto; left: var(--ing-side); transform-origin: bottom left; }
.root.no-launcher .frame { bottom: var(--ing-bottom); height: min(704px, calc(100% - 2 * var(--ing-bottom))); }
.root.open .frame {
  transform: scale(1);
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transition: width 200ms, height 200ms, max-height 200ms, transform 300ms cubic-bezier(0, 1.2, 1, 1), opacity 83ms ease-out, visibility 0s;
}
/* Reading an article or news entry: wider, and as tall as the window allows (Intercom does the same). */
.root.expanded .frame {
  width: min(688px, calc(100% - 2 * var(--ing-side)));
  height: calc(100% - var(--ing-bottom) - var(--ing-launcher) - 16px - 20px);
  max-height: none;
}
.root.expanded.no-launcher .frame { height: calc(100% - 2 * var(--ing-bottom)); }
.frame iframe { display: block; width: 100%; height: 100%; border: 0; color-scheme: normal; background: transparent; }

@media (max-width: 450px) {
  .frame {
    inset: 0 !important;
    width: 100% !important;
    height: 100% !important;
    max-height: none;
    border-radius: 0;
    /* Sites drawn edge to edge (viewport-fit=cover) leave the notch and home bar to us. */
    padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
    transform: translateY(24px);
    transition: transform 240ms cubic-bezier(.2,.8,.2,1), opacity 180ms ease, visibility 0s linear 240ms;
  }
  /* While the keyboard is up, fit the visible area (set from visualViewport in the loader) so the composer stays above it. */
  .root.open.vv .frame { top: var(--ing-vv-top) !important; bottom: auto !important; height: var(--ing-vv-height) !important; padding-bottom: 0; }
  .root.open .frame { transform: none; transition: transform 240ms cubic-bezier(.2,.8,.2,1), opacity 180ms ease, visibility 0s; }
  .root.open .launcher { display: none; }
}

/* ───── notification snippets ───── */
.notes {
  position: fixed;
  z-index: 2147483000;
  right: var(--ing-side);
  bottom: calc(var(--ing-bottom) + var(--ing-launcher) + 16px);
  width: 336px;
  max-width: calc(100vw - 2 * var(--ing-side));
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
}
.root.left .notes { right: auto; left: var(--ing-side); align-items: flex-start; }
.root.no-launcher .notes { bottom: var(--ing-bottom); }
.root.open .notes { display: none; }
.note {
  position: relative;
  width: 100%;
  pointer-events: auto;
  background: var(--ing-surface);
  border-radius: 16px;
  padding: 14px 16px 16px;
  box-shadow: 0 1px 4px rgba(0,0,0,.08), 0 6px 28px rgba(0,0,0,.14);
  cursor: pointer;
  text-align: left;
  border: 0;
  font: inherit;
  color: inherit;
  animation: note-in 320ms cubic-bezier(.2,.9,.3,1.15) both;
  transition: transform 200ms ease, box-shadow 200ms ease;
}
.note:hover { transform: translateY(-2px); box-shadow: 0 1px 4px rgba(0,0,0,.08), 0 10px 32px rgba(0,0,0,.18); }
.note:focus-visible { outline: 3px solid color-mix(in srgb, var(--ing-color) 45%, transparent); outline-offset: 2px; }
@keyframes note-in { from { opacity: 0; transform: translateY(12px) scale(.96); } to { opacity: 1; transform: none; } }
.note-head { display: flex; align-items: center; gap: 10px; padding-right: 22px; }
.note-avatar {
  flex: none;
  width: 32px; height: 32px;
  border-radius: 50%;
  background: var(--ing-color);
  color: var(--ing-fg);
  font-size: 13px; font-weight: 600;
  display: flex; align-items: center; justify-content: center;
  overflow: hidden;
}
.note-avatar img { width: 100%; height: 100%; object-fit: cover; }
.note-who { min-width: 0; font-size: 13px; color: var(--ing-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.note-who b { color: var(--ing-ink); font-weight: 600; }
.note-body {
  margin-top: 8px;
  font-size: 14px;
  color: var(--ing-ink);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.note.collapsed { padding: 10px 14px; }
.note.collapsed .note-body { -webkit-line-clamp: 1; margin-top: 4px; color: var(--ing-muted); font-size: 13px; }
.note.collapsed .note-avatar { width: 24px; height: 24px; font-size: 11px; }
.note-x {
  position: absolute;
  top: 8px; right: 8px;
  width: 24px; height: 24px;
  border: 0; border-radius: 50%;
  background: var(--ing-fill);
  color: var(--ing-muted);
  display: flex; align-items: center; justify-content: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 150ms ease;
  padding: 0;
}
.note:hover .note-x, .note:focus-within .note-x, .note-x:focus-visible { opacity: 1; }
@media (hover: none) { .note-x { opacity: 1; } }
.note-more {
  pointer-events: auto;
  border: 0;
  background: var(--ing-surface);
  box-shadow: 0 1px 4px rgba(0,0,0,.1);
  border-radius: 999px;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  color: var(--ing-muted);
  padding: 5px 12px;
  cursor: pointer;
}
.note-reply {
  display: flex; align-items: center; gap: 6px;
  margin-top: 12px;
  padding: 4px 4px 4px 12px;
  border: 1px solid var(--ing-line); border-radius: 12px;
  background: var(--ing-surface);
  cursor: text;
}
.note-reply:focus-within { border-color: color-mix(in srgb, var(--ing-color) 55%, #ccc); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ing-color) 14%, transparent); }
.note-reply input {
  flex: 1; min-width: 0;
  border: 0; outline: 0; background: transparent;
  font: inherit; font-size: 14px; color: var(--ing-ink);
  padding: 6px 0;
}
@media (pointer: coarse) { .note-reply input { font-size: 16px; } }
.note-reply input::placeholder { color: #a1a1a6; }
.note-send {
  flex: none; width: 30px; height: 30px;
  border: 0; border-radius: 50%; padding: 0;
  background: var(--ing-fill); color: var(--ing-muted);
  display: flex; align-items: center; justify-content: center;
  cursor: pointer;
  transition: background 150ms ease;
}
.note-send.ready { background: var(--ing-color); color: var(--ing-fg); }
.note-send:focus-visible { outline: 2px solid var(--ing-color); outline-offset: 2px; }

${owlCss(".launcher", { hover: ".root.ready .launcher:hover" })}
.launcher .owl { width: 36px; height: 36px; margin-top: 1px; }

@media (prefers-reduced-motion: reduce) {
  .launcher, .launcher .icon, .frame, .root.open .frame, .note, .badge { transition-duration: 1ms !important; animation-duration: 1ms !important; }
}
`;

export const icons = {
  // The Nookling owl in the launcher colour; its eyes and beak let the launcher colour show through.
  chat: owlSvg({ body: "currentColor", eyes: "var(--ing-color)", pupils: "currentColor" }, { size: 36 }),
  chevron: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 9.5l6 6 6-6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  send: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  x: `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M3 3l6 6M9 3L3 9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
};
