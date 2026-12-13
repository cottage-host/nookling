/*!
 * Nookling feedback widget loader. Served at /feedback-widget.js (no build step).
 *
 *   <script src="https://support.example.com/feedback-widget.js" data-board="feature-requests" async></script>
 *
 * Options (data-* on the script tag):
 *   data-board      board slug to post to (optional; defaults to the first public board)
 *   data-tab        "false" hides the floating "Feedback" tab (use your own buttons instead)
 *   data-position   "right" (default) or "left"
 *   data-label      tab text, default "Feedback"
 *   data-color      tab color, default the workspace brand color
 *   data-theme      "light" | "dark" | "system" (default) for the form
 * Any element with a data-nookling-feedback attribute opens the form on click; its
 * value (if any) overrides the board. JS API: NooklingFeedback.open({ board }), .close().
 */
(function () {
  if (window.NooklingFeedback) return;
  // data-inglenook-feedback and InglenookFeedback are the names from before the rename; both still work.
  var script = document.currentScript;
  var origin = script ? new URL(script.src, location.href).origin : location.origin;
  var ds = (script && script.dataset) || {};
  var color = ds.color || "__NOOKLING_BRAND__";
  var side = ds.position === "left" ? "left" : "right";
  var overlay = null;
  var lastFocus = null;

  function css(el, styles) {
    for (var k in styles) el.style.setProperty(k, styles[k]);
    return el;
  }

  function onMessage(e) {
    if (e.origin !== origin || !e.data || typeof e.data !== "object") return;
    if (e.data.type === "nookling:feedback-close") close();
  }

  function onKey(e) {
    if (e.key === "Escape") close();
  }

  function open(opts) {
    if (overlay) return;
    opts = opts || {};
    lastFocus = document.activeElement;
    var params = new URLSearchParams();
    var board = opts.board || ds.board;
    if (board) params.set("board", board);
    if (ds.theme) params.set("theme", ds.theme);
    params.set("origin", location.origin);

    overlay = css(document.createElement("div"), {
      position: "fixed", inset: "0", "z-index": "2147483000", background: "rgba(15,20,17,0.45)",
      display: "flex", "align-items": "center", "justify-content": "center", padding: "16px",
    });
    overlay.setAttribute("data-nookling-feedback-overlay", "");
    overlay.addEventListener("mousedown", function (e) {
      if (e.target === overlay) close();
    });

    var frame = css(document.createElement("iframe"), {
      width: "min(560px, 100%)", height: "min(680px, calc(100dvh - 32px))", border: "0",
      "border-radius": "14px", background: "transparent", "box-shadow": "0 24px 60px -12px rgba(0,0,0,0.45)",
      "color-scheme": "normal",
    });
    frame.title = "Send feedback";
    frame.src = origin + "/embed/feedback?" + params.toString();
    frame.setAttribute("allow", "clipboard-write");
    overlay.appendChild(frame);
    document.body.appendChild(overlay);
    window.addEventListener("message", onMessage);
    document.addEventListener("keydown", onKey);
    frame.focus();
  }

  function close() {
    if (!overlay) return;
    overlay.remove();
    overlay = null;
    window.removeEventListener("message", onMessage);
    document.removeEventListener("keydown", onKey);
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function addTab() {
    var btn = css(document.createElement("button"), {
      position: "fixed", top: "50%", "z-index": "2147482999", background: color, color: "#fff",
      border: "0", padding: "14px 10px", font: "600 14px/1 system-ui, -apple-system, sans-serif",
      cursor: "pointer", "letter-spacing": "0.01em", "box-shadow": "0 4px 14px rgba(0,0,0,0.18)",
      "writing-mode": "vertical-rl", "border-radius": "0 8px 8px 0",
      transform: side === "right" ? "translateY(-50%) rotate(180deg)" : "translateY(-50%)",
    });
    btn.style.setProperty(side, "0");
    btn.type = "button";
    btn.textContent = ds.label || "Feedback";
    btn.setAttribute("aria-haspopup", "dialog");
    btn.addEventListener("click", function () {
      open();
    });
    document.body.appendChild(btn);
  }

  // Delegated so elements added later work too.
  document.addEventListener("click", function (e) {
    var el = e.target && e.target.closest ? e.target.closest("[data-nookling-feedback], [data-inglenook-feedback]") : null;
    if (!el) return;
    e.preventDefault();
    open({ board: el.getAttribute("data-nookling-feedback") || el.getAttribute("data-inglenook-feedback") || undefined });
  });

  function init() {
    if (ds.tab !== "false") addTab();
  }
  if (document.body) init();
  else document.addEventListener("DOMContentLoaded", init);

  window.NooklingFeedback = window.InglenookFeedback = { open: open, close: close };
})();
