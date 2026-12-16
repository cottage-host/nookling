/**
 * Nookling messenger loader (dist/widget.js).
 *
 * Runs on the customer's website. It stays tiny and framework-free:
 *  - renders the launcher + notification snippets in a Shadow DOM,
 *  - creates the messenger iframe (/widget/frame.html), which stays loaded
 *    while closed so its WebSocket keeps receiving messages,
 *  - persists the contact token on the host page (localStorage + cookie),
 *  - plays the synthesized sounds (the host page holds the user gesture),
 *  - exposes `window.Nookling(command, ...args)`.
 */
import { css, icons } from "./styles";
import { isLauncherIcon, launcherIconSvg, type LauncherIcon } from "../shared/launcher-icons";
import { playSound, unlockAudio, unlockOnFirstGesture } from "../shared/sounds";
import type { BootInfo, Dist, FrameView, HostSettings, NotifyPayload, ToFrame, ToLoader } from "../shared/protocol";

type Callback = (...args: unknown[]) => void;
type NooklingFn = ((command: string, ...args: unknown[]) => unknown) & { q?: IArguments[] | unknown[][]; loaded?: boolean; booted?: boolean };

declare global {
  interface Window {
    Nookling?: NooklingFn;
    nooklingSettings?: HostSettings;
    /** The names from before the rename to Nookling; still honoured so existing snippets keep working. */
    Inglenook?: NooklingFn;
    inglenookSettings?: HostSettings;
  }
}

(() => {
  if (window.Nookling?.loaded) return;
  // Snippets written before the rename queue calls on window.Inglenook and set inglenookSettings.
  if (!window.Nookling && window.Inglenook) window.Nookling = window.Inglenook;
  if (!window.nooklingSettings && window.inglenookSettings) window.nooklingSettings = window.inglenookSettings;

  /* ───────────── where are we served from? ───────────── */
  const script =
    (document.currentScript as HTMLScriptElement | null) ??
    Array.from(document.querySelectorAll<HTMLScriptElement>("script[src]")).find((s) => /\/widget\.js(\?|#|$)/.test(s.src)) ??
    null;
  const appOrigin = script?.src ? new URL(script.src, location.href).origin : location.origin;

  /**
   * Preview mode (the staff app's messenger settings): no visitor, nothing stored, opens on its own,
   * and Nookling("preview", draftSettings) restyles it live.
   */
  const preview = (window.nooklingSettings as { preview?: unknown } | undefined)?.preview === true;

  /* ───────────── token persistence (host page, first party) ───────────── */
  const storageKey = `nookling:${appOrigin}:token`;
  const cookieName = `nk_wt_${hash(appOrigin)}`;
  const legacyCookie = `ing_wt_${hash(appOrigin)}`; // name before the rename; still read
  function hash(s: string) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }
  function readToken(): string | null {
    if (preview) return null;
    try {
      // Carry a visitor over from before the rename, so they keep their conversations.
      const legacyKey = `inglenook:${appOrigin}:token`;
      const legacy = localStorage.getItem(legacyKey);
      if (legacy && !localStorage.getItem(storageKey)) localStorage.setItem(storageKey, legacy);
      if (legacy) localStorage.removeItem(legacyKey);
      const v = localStorage.getItem(storageKey);
      if (v) return v;
    } catch {}
    const m = document.cookie.match(new RegExp(`(?:^|; )${cookieName}=([^;]*)`)) ?? document.cookie.match(new RegExp(`(?:^|; )${legacyCookie}=([^;]*)`));
    return m ? decodeURIComponent(m[1]) : null;
  }
  function writeToken(token: string) {
    if (preview) return;
    try {
      localStorage.setItem(storageKey, token);
    } catch {}
    const secure = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${cookieName}=${encodeURIComponent(token)}; Max-Age=${270 * 86400}; Path=/; SameSite=Lax${secure}`;
  }
  function clearToken() {
    if (preview) return;
    try {
      localStorage.removeItem(storageKey);
    } catch {}
    document.cookie = `${cookieName}=; Max-Age=0; Path=/; SameSite=Lax`;
    document.cookie = `${legacyCookie}=; Max-Age=0; Path=/; SameSite=Lax`;
  }

  /* ───────────── state ───────────── */
  let settings: HostSettings = {};
  let info: BootInfo | null = null;
  let isOpen = false;
  let frameReady = false;
  let unread = 0;
  let pendingNav: FrameView | null = null;
  let pendingOpen = false;
  const outbox: Dist<ToFrame>[] = [];
  const listeners: Record<"show" | "hide" | "unread", Callback[]> = { show: [], hide: [], unread: [] };
  let notes: NotifyPayload[] = [];
  let notesExpanded = false;
  /** Inline reply drafts per conversation, kept across re-renders of the cards. */
  const replyDrafts = new Map<string, string>();

  let host: HTMLDivElement | null = null;
  let root: HTMLDivElement;
  let launcher: HTMLButtonElement;
  let shownIcon: LauncherIcon | null = null;
  let badge: HTMLSpanElement;
  let frameWrap: HTMLDivElement;
  let iframe: HTMLIFrameElement;
  let notesEl: HTMLDivElement;
  const mobileQuery = window.matchMedia("(max-width: 450px)");
  let savedOverflow: string | null = null;

  /* ───────────── DOM ───────────── */
  function mount() {
    host = document.createElement("div");
    host.id = "nookling-messenger";
    host.setAttribute("style", "position:fixed;z-index:2147483000;width:0;height:0;bottom:0;right:0;");
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = css;
    root = document.createElement("div");
    root.className = "root";

    launcher = document.createElement("button");
    launcher.type = "button";
    launcher.className = "launcher";
    launcher.setAttribute("aria-label", "Open messenger");
    launcher.setAttribute("aria-expanded", "false");
    launcher.innerHTML = `<span class="icon icon-open">${launcherIconSvg("owl")}</span><span class="icon icon-close">${icons.chevron}</span>`;
    shownIcon = "owl";
    badge = document.createElement("span");
    badge.className = "badge";
    badge.setAttribute("aria-hidden", "true");
    launcher.appendChild(badge);
    launcher.addEventListener("click", () => {
      unlockAudio();
      if (isOpen) hide();
      else show();
    });

    frameWrap = document.createElement("div");
    frameWrap.className = "frame";
    iframe = document.createElement("iframe");
    iframe.title = "Messenger";
    iframe.setAttribute("allow", "clipboard-write; autoplay");
    iframe.src = `${appOrigin}/widget/frame.html#origin=${encodeURIComponent(location.origin)}${preview ? "&preview=1" : ""}`;
    frameWrap.appendChild(iframe);

    notesEl = document.createElement("div");
    notesEl.className = "notes";
    notesEl.setAttribute("role", "log");
    notesEl.setAttribute("aria-live", "polite");

    root.append(notesEl, frameWrap, launcher);
    shadow.append(style, root);
    document.body.appendChild(host);
    applyLayout();
  }

  function applyLayout() {
    if (!host) return;
    const alignment = settings.alignment ?? info?.position ?? "right";
    root.classList.toggle("left", alignment === "left");
    root.classList.toggle("no-launcher", Boolean(settings.hide_default_launcher ?? info?.hideLauncher));
    root.classList.toggle("theme-dark", info?.theme === "dark");
    root.classList.toggle("theme-system", info?.theme === "system");
    if (info) {
      // The launcher only shows once booted, so swapping the icon here never flashes the default.
      const icon = isLauncherIcon(info.launcherIcon) ? info.launcherIcon : "owl";
      if (icon !== shownIcon) {
        const slot = launcher.querySelector(".icon-open");
        if (slot) slot.innerHTML = launcherIconSvg(icon);
        shownIcon = icon;
      }
      root.style.setProperty("--ing-color", info.color);
      root.style.setProperty("--ing-fg", contrastText(info.color));
    }
  }

  function contrastText(hex: string) {
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
    if (!m) return "#fff";
    let h = m[1];
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    const [r, g, b] = [0, 2, 4].map((i) => {
      const v = parseInt(h.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? "#1a1a1a" : "#fff";
  }

  /* ───────────── frame messaging ───────────── */
  function post(msg: Dist<ToFrame>) {
    if (!frameReady || !iframe.contentWindow) {
      outbox.push(msg);
      return;
    }
    iframe.contentWindow.postMessage({ ing: 1, to: "frame", ...msg }, appOrigin);
  }

  function bootFrame() {
    post({ type: "boot", token: readToken(), settings, url: location.href, referrer: document.referrer });
  }

  window.addEventListener("message", (e: MessageEvent) => {
    if (!host || e.origin !== appOrigin || e.source !== iframe?.contentWindow) return;
    const msg = e.data as ToLoader;
    if (!msg || msg.ing !== 1 || msg.to !== "loader") return;
    switch (msg.type) {
      case "ready":
        frameReady = true;
        bootFrame();
        for (const m of outbox.splice(0)) post(m);
        post({ type: "visibility", open: isOpen, mobile: mobileQuery.matches });
        break;
      case "booted":
        info = msg.info;
        writeToken(info.token);
        applyLayout();
        root.classList.add("ready");
        setUnread(info.unreadCount);
        if (pendingNav) post({ type: "navigate", target: pendingNav });
        pendingNav = null;
        if (pendingOpen || (preview && !window.Nookling?.booted)) show();
        pendingOpen = false;
        setBooted(true);
        break;
      case "boot-failed":
        console.warn(`[Nookling] Messenger could not start: ${msg.error}`);
        setBooted(false);
        break;
      case "token":
        writeToken(msg.token);
        if (info) {
          info.token = msg.token;
          if (msg.contactId) info.contactId = msg.contactId;
        }
        break;
      case "close":
        hide();
        break;
      case "open":
        show();
        break;
      case "expand":
        root.classList.toggle("expanded", msg.expanded);
        break;
      case "unread":
        setUnread(msg.count);
        break;
      case "sound":
        if (info?.sounds !== false) playSound(msg.name);
        break;
      case "notify":
        if (!isOpen) addNote(msg.notification);
        break;
    }
  });

  /* ───────────── phones: follow the on-screen keyboard ───────────── */
  // A full-screen messenger is position:fixed to the layout viewport, which iOS doesn't shrink
  // for the keyboard, so the composer would sit behind it. Size the frame to the visual viewport.
  function fitViewport() {
    const vv = window.visualViewport;
    if (!vv || !host) return;
    const covered = window.innerHeight - vv.height > 1 || vv.offsetTop > 0;
    root.classList.toggle("vv", covered);
    if (covered) {
      root.style.setProperty("--ing-vv-top", `${vv.offsetTop}px`);
      root.style.setProperty("--ing-vv-height", `${vv.height}px`);
    }
  }
  function trackViewport(on: boolean) {
    const vv = window.visualViewport;
    if (!vv) return;
    const fn = on ? "addEventListener" : "removeEventListener";
    vv[fn]("resize", fitViewport);
    vv[fn]("scroll", fitViewport);
    if (on) fitViewport();
    else root?.classList.remove("vv");
  }

  /* ───────────── open / close ───────────── */
  function show() {
    if (!host || !info) {
      pendingOpen = true;
      return;
    }
    if (isOpen) return;
    isOpen = true;
    root.classList.add("open");
    launcher.setAttribute("aria-expanded", "true");
    launcher.setAttribute("aria-label", "Close messenger");
    clearNotes();
    if (mobileQuery.matches) {
      savedOverflow = document.documentElement.style.overflow;
      document.documentElement.style.overflow = "hidden";
    }
    trackViewport(true);
    post({ type: "visibility", open: true, mobile: mobileQuery.matches });
    setTimeout(() => iframe.focus(), 50);
    for (const cb of listeners.show) safe(cb);
  }

  function hide() {
    if (!host || !isOpen) return;
    isOpen = false;
    root.classList.remove("open");
    launcher.setAttribute("aria-expanded", "false");
    launcher.setAttribute("aria-label", "Open messenger");
    if (savedOverflow !== null) {
      document.documentElement.style.overflow = savedOverflow;
      savedOverflow = null;
    }
    trackViewport(false);
    post({ type: "visibility", open: false, mobile: mobileQuery.matches });
    if (root.contains(document.activeElement) || document.activeElement === host) launcher.focus();
    for (const cb of listeners.hide) safe(cb);
  }

  function navigate(target: FrameView, open = true) {
    if (host && info) post({ type: "navigate", target });
    else pendingNav = target;
    if (open) show();
  }

  function setUnread(n: number) {
    const changed = n !== unread;
    // A new message while closed: the owl hops with a happy squint.
    if (n > unread && !isOpen) delight();
    unread = n;
    if (!host) return;
    badge.textContent = n > 99 ? "99+" : String(n);
    badge.classList.toggle("show", n > 0);
    launcher.setAttribute("aria-label", `${isOpen ? "Close" : "Open"} messenger${n ? ` (${n} unread)` : ""}`);
    if (changed) for (const cb of listeners.unread) safe(cb, n);
  }

  function safe(cb: Callback, ...args: unknown[]) {
    try {
      cb(...args);
    } catch (err) {
      console.error("[Nookling] callback failed", err);
    }
  }

  /* ───────────── notification snippets ───────────── */
  function addNote(n: NotifyPayload) {
    notes = notes.filter((x) => x.conversationId !== n.conversationId);
    notes.push(n);
    if (notes.length > 5) notes = notes.slice(-5);
    renderNotes();
  }
  function clearNotes() {
    notes = [];
    notesExpanded = false;
    renderNotes();
  }
  function renderNotes() {
    if (!host) return;
    notesEl.textContent = "";
    const visible = notesExpanded ? notes : notes.slice(-3);
    if (notes.length > 1) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "note-more";
      more.textContent = notesExpanded || notes.length <= 3 ? "Clear all" : `Show ${notes.length - 3} more`;
      more.addEventListener("click", () => {
        if (!notesExpanded && notes.length > 3) notesExpanded = true;
        else clearNotes();
        renderNotes();
      });
      notesEl.appendChild(more);
    }
    visible.forEach((n, i) => {
      const latest = i === visible.length - 1;
      const card = document.createElement("div");
      card.className = `note${latest ? "" : " collapsed"}`;
      card.setAttribute("role", "button");
      card.tabIndex = 0;
      card.setAttribute("aria-label", `New message from ${n.authorName}: ${n.preview}`);

      const head = document.createElement("div");
      head.className = "note-head";
      const av = document.createElement("span");
      av.className = "note-avatar";
      if (n.authorAvatarUrl) {
        const img = document.createElement("img");
        img.src = n.authorAvatarUrl.startsWith("/") ? appOrigin + n.authorAvatarUrl : n.authorAvatarUrl;
        img.alt = "";
        av.appendChild(img);
      } else av.textContent = initials(n.authorName);
      const who = document.createElement("span");
      who.className = "note-who";
      const b = document.createElement("b");
      b.textContent = n.authorName;
      who.append(b, document.createTextNode(` from ${n.workspaceName}`));
      head.append(av, who);

      const body = document.createElement("div");
      body.className = "note-body";
      body.textContent = n.preview;

      const x = document.createElement("button");
      x.type = "button";
      x.className = "note-x";
      x.setAttribute("aria-label", "Dismiss");
      x.innerHTML = icons.x;
      x.addEventListener("click", (e) => {
        e.stopPropagation();
        notes = notes.filter((m) => m !== n);
        renderNotes();
      });

      const open = () => {
        unlockAudio();
        navigate({ view: "conversation", id: n.conversationId });
      };
      card.addEventListener("click", open);
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      });
      card.append(head, body, x);
      if (latest) card.appendChild(replyForm(n));
      notesEl.appendChild(card);
    });
  }
  /** Intercom-style "Write a reply…" field on the newest card: sends, then opens the conversation. */
  function replyForm(n: NotifyPayload) {
    const form = document.createElement("form");
    form.className = "note-reply";
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = "Write a reply…";
    input.setAttribute("aria-label", `Reply to ${n.authorName}`);
    input.maxLength = 10000;
    input.value = replyDrafts.get(n.conversationId) ?? "";
    const send = document.createElement("button");
    send.type = "submit";
    send.className = "note-send";
    send.setAttribute("aria-label", "Send reply");
    send.innerHTML = icons.send;
    const sync = () => send.classList.toggle("ready", input.value.trim().length > 0);
    sync();
    input.addEventListener("input", () => {
      replyDrafts.set(n.conversationId, input.value);
      sync();
    });
    // Typing in the field must not trigger the card's open-on-click/Enter.
    for (const ev of ["click", "keydown", "mousedown"]) form.addEventListener(ev, (e) => e.stopPropagation());
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const body = input.value.trim();
      if (!body) return;
      unlockAudio();
      replyDrafts.delete(n.conversationId);
      post({ type: "reply", conversationId: n.conversationId, body });
      show();
    });
    form.append(input, send);
    return form;
  }

  const initials = (name: string) =>
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]!.toUpperCase())
      .join("") || "?";

  let delightTimer = 0;
  function delight() {
    const owl = launcher?.querySelector(".owl");
    if (!owl) return;
    owl.classList.remove("owl-delight");
    void owl.getBoundingClientRect(); // restart the animation
    owl.classList.add("owl-delight");
    clearTimeout(delightTimer);
    delightTimer = window.setTimeout(() => owl.classList.remove("owl-delight"), 720);
  }

  /* ───────────── lifecycle ───────────── */
  function boot(s?: HostSettings) {
    settings = { ...(window.nooklingSettings ?? {}), ...(s ?? {}) };
    if (host) {
      post({ type: "update", settings, url: location.href });
      applyLayout();
      return;
    }
    const start = () => {
      mount();
      unlockOnFirstGesture(document);
    };
    if (document.body) start();
    else document.addEventListener("DOMContentLoaded", start, { once: true });
  }

  /** `Nookling.booted` says whether the messenger is running; "nookling:change" fires when that changes. */
  function setBooted(on: boolean) {
    const fn = window.Nookling;
    if (!fn || fn.booted === on) return;
    fn.booted = on;
    window.dispatchEvent(new Event("nookling:change"));
  }

  function shutdown() {
    setBooted(false);
    clearToken();
    if (savedOverflow !== null) document.documentElement.style.overflow = savedOverflow;
    savedOverflow = null;
    if (isOpen) trackViewport(false);
    host?.remove();
    host = null;
    info = null;
    isOpen = false;
    frameReady = false;
    outbox.length = 0;
    notes = [];
    pendingNav = null;
    pendingOpen = false;
    setUnread(0);
  }

  let lastUrl = location.href;
  // Single-page apps: tell the server about navigation so "last seen URL" stays fresh.
  setInterval(() => {
    if (host && info && location.href !== lastUrl) {
      lastUrl = location.href;
      post({ type: "update", settings, url: lastUrl });
    }
  }, 2000);

  /* ───────────── public API ───────────── */
  const api: Record<string, (...args: unknown[]) => unknown> = {
    boot: (s) => boot(s as HostSettings),
    update: (attrs) => {
      if (attrs && typeof attrs === "object") settings = { ...settings, ...(attrs as HostSettings) };
      if (!host) return;
      applyLayout();
      post({ type: "update", settings, url: location.href });
    },
    show: () => show(),
    hide: () => hide(),
    showMessages: () => navigate({ view: "messages" }),
    showNewMessage: (prefill) => navigate({ view: "conversation", prefill: typeof prefill === "string" ? prefill : undefined }),
    showArticle: (slug) => navigate({ view: "article", slug: String(slug) }),
    showSpace: (space) => {
      const v = String(space);
      navigate(v === "messages" ? { view: "messages" } : v === "help" ? { view: "help" } : v === "news" ? { view: "news" } : { view: "home" });
    },
    shutdown: () => shutdown(),
    onShow: (cb) => typeof cb === "function" && void listeners.show.push(cb as Callback),
    onHide: (cb) => typeof cb === "function" && void listeners.hide.push(cb as Callback),
    onUnreadCountChange: (cb) => {
      if (typeof cb !== "function") return;
      listeners.unread.push(cb as Callback);
    },
    /** Something the visitor did, for workflows and the contact page: `trackEvent("export_failed", { format: "csv" })`. */
    trackEvent: (name, metadata) => {
      if (typeof name !== "string" || !name.trim()) return console.warn("[Nookling] trackEvent needs an event name");
      if (metadata != null && (typeof metadata !== "object" || Array.isArray(metadata))) return console.warn("[Nookling] trackEvent metadata must be an object");
      if (!host) return console.warn("[Nookling] trackEvent: the messenger isn't booted");
      post({ type: "track", name: name.trim(), metadata: (metadata as Record<string, unknown> | undefined) ?? null, url: location.href });
    },
    getVisitorId: () => info?.contactId ?? null,
    /** Preview mode only: messenger settings to show instead of the saved ones. */
    preview: (draft) => {
      if (preview && draft && typeof draft === "object") post({ type: "preview", settings: draft as Record<string, unknown> });
    },
  };

  const queued = Array.from((window.Nookling?.q ?? []) as ArrayLike<unknown>[]).map((a) => Array.from(a));
  const Nookling: NooklingFn = (command: string, ...args: unknown[]) => {
    const fn = api[command];
    if (!fn) {
      console.warn(`[Nookling] Unknown command "${command}"`);
      return;
    }
    return fn(...args);
  };
  Nookling.loaded = true;
  window.Nookling = Nookling;
  window.Inglenook = Nookling;

  // Auto-boot unless the page queued its own boot call.
  if (!queued.some((a) => a[0] === "boot")) boot();
  for (const [command, ...args] of queued) Nookling(String(command), ...args);
})();
