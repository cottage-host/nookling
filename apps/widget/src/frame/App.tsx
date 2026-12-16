import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CSSProperties, JSX } from "preact";
import type { FrameView, HostSettings, SoundName } from "../shared/protocol";
import { playSound, unlockOnFirstGesture } from "../shared/sounds";
import { api, getToken, setToken } from "./api";
import { embedded, hostOrigin, onLoaderMessage, toLoader } from "./bridge";
import { loadRichText } from "./richtext-loader";
import { connectRealtime, type Realtime } from "./realtime";
import { darken, isLight, plainText } from "./format";
import { StoreContext, type Route, type Store, type Tab, type TypingInfo } from "./store";
import { createActivity } from "./activity";
import type { BootResponse, Contact, ConversationSummary, Message, RealtimeEvent } from "./types";
import { Icon, Spinner } from "./ui";
import { Home } from "./views/Home";
import { Messages } from "./views/Messages";
import { ConversationView } from "./views/Conversation";
import { Help, CollectionView, ArticleView } from "./views/Help";
import { News, EntryView } from "./views/News";
import { TicketDetail, TicketNew, Tickets } from "./views/Tickets";
import { wordmarkSvg } from "../shared/wordmark";

const KNOWN_KEYS = new Set([
  "user_id", "email", "name", "user_hash", "created_at", "hide_default_launcher", "alignment", "app_id",
  "horizontal_padding", "vertical_padding", "language_override", "api_base", "company", "companies", "portal_identity",
]);

/** Host settings → /boot payload. Unknown primitive keys become custom attributes. */
function bootPayload(token: string | null, s: HostSettings, url: string, referrer: string) {
  const attributes: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) {
    if (KNOWN_KEYS.has(k)) continue;
    if (v === null || ["string", "number", "boolean"].includes(typeof v)) attributes[k] = v;
  }
  return {
    token,
    portal_identity: typeof s.portal_identity === "string" ? s.portal_identity : null,
    user_id: s.user_id ?? null,
    email: s.email || null,
    name: s.name || null,
    user_hash: s.user_hash ?? null,
    created_at: s.created_at ?? null,
    attributes,
    // Identified users only; the server ignores these for anonymous visitors.
    ...(s.company && typeof s.company === "object" ? { company: s.company } : {}),
    ...(Array.isArray(s.companies) ? { companies: s.companies } : {}),
    url,
    referrer,
    origin: hostOrigin,
  };
}

const ROOT: Record<Tab, Route> = { home: { name: "home" }, messages: { name: "messages" }, tickets: { name: "tickets" }, help: { name: "help" }, news: { name: "news" } };
const STANDALONE_KEY = "nookling:standalone-token";
/** One per frame: events and page reports outlive re-boots. */
const activity = createActivity();
/** The staff app's settings preview: boots from unsaved settings, as a visitor who hasn't written yet. */
const preview = /[#&]preview=1(&|$)/.test(location.hash);

async function previewBoot(draft: Record<string, unknown>): Promise<BootResponse> {
  // Staff-only, so it sends the staff session cookie (the messenger's own calls never do).
  const res = await fetch("/api/widget/preview", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft) });
  const data = (await res.json().catch(() => null)) as (BootResponse & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? `Preview failed (${res.status})`);
  return data;
}

export function App() {
  const [boot, setBoot] = useState<BootResponse | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [nav, setNav] = useState<{ tab: Tab; stack: Route[] }>({ tab: "home", stack: [ROOT.home] });
  const [open, setOpen] = useState(!embedded);
  const [mobile, setMobile] = useState(!embedded && window.innerWidth < 450);
  const [typing, setTyping] = useState<Record<string, TypingInfo | undefined>>({});
  const [madeTicket, setMadeTicket] = useState(false);

  const listeners = useRef(new Set<(e: RealtimeEvent) => void>());
  const rt = useRef<Realtime | null>(null);
  const seenMessages = useRef(new Set<string>());
  const typingTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const hostCtx = useRef<{ settings: HostSettings; url: string; referrer: string }>({ settings: {}, url: "", referrer: "" });
  const previewDraft = useRef<Record<string, unknown>>({});
  const previewTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pendingNav = useRef<FrameView | null>(null);

  const route = nav.stack[nav.stack.length - 1];
  const state = useRef({ open, route, boot });
  state.current = { open, route, boot };

  const sound = useCallback((name: SoundName) => {
    if (state.current.boot?.settings.sounds === false) return;
    if (embedded) toLoader({ type: "sound", name });
    else playSound(name);
  }, []);

  const refreshConversations = useCallback(async () => {
    if (!getToken()) return;
    try {
      const res = await api.get<{ conversations: ConversationSummary[] }>("/api/widget/conversations");
      setConversations(res.conversations);
    } catch {
      /* keep the last good list */
    }
  }, []);

  const markRead = useCallback((id: string) => {
    setConversations((list) => list?.map((c) => (c.id === id ? { ...c, unreadCount: 0 } : c)) ?? list);
    api.post(`/api/widget/conversations/${id}/read`).catch(() => {});
  }, []);

  /* ───── realtime ───── */
  const handleEvent = useCallback(
    (e: RealtimeEvent) => {
      if (e.type === "message.created") {
        const m = e.message as Message;
        // The same message can arrive on both contact:<id> and conversation:<id>.
        if (seenMessages.current.has(m.id)) return;
        seenMessages.current.add(m.id);
        for (const l of listeners.current) l(e);
        if (m.isNote) return;
        refreshConversations();
        // Ticket state changes: a soft chime (the views refresh from the events).
        if (m.author.type === "system" && m.event?.kind === "ticket_state") return sound("incoming");
        if (m.author.type !== "agent" && m.author.type !== "bot") return;
        clearTyping(m.conversationId);
        const { open: isOpen, boot: b } = state.current;
        // Open (any view): soft chime; the conversation view marks it read, other views show the tab badge.
        if (isOpen) return sound("incoming");
        sound("notification");
        toLoader({
          type: "notify",
          notification: {
            conversationId: m.conversationId,
            messageId: m.id,
            authorName: m.author.name,
            authorAvatarUrl: m.author.avatarUrl,
            workspaceName: b?.settings.workspace.name ?? "",
            preview: plainText(m.body) || (m.attachments[0] ? `📎 ${m.attachments[0].filename}` : "New message"),
          },
        });
        return;
      }
      for (const l of listeners.current) l(e);
      if (e.type === "typing" && e.from === "agent" && typeof e.conversationId === "string") {
        const id = e.conversationId;
        if (e.typing === false) return clearTyping(id);
        setTyping((t) => ({ ...t, [id]: { name: String(e.name ?? "Team"), avatarUrl: (e.avatarUrl as string | null) ?? null, ai: e.ai === true } }));
        clearTimeout(typingTimers.current.get(id));
        typingTimers.current.set(id, setTimeout(() => clearTyping(id), 6000));
      }
      if (e.type === "conversation.updated") refreshConversations();
      if (e.type === "socket.open") refreshConversations();
      // A workflow started a conversation and wants it seen.
      if (e.type === "messenger.open" && typeof e.conversationId === "string") {
        refreshConversations();
        applyView({ view: "conversation", id: e.conversationId });
        toLoader({ type: "open" });
      }
    },
    [refreshConversations, sound],
  );

  function clearTyping(id: string) {
    clearTimeout(typingTimers.current.get(id));
    setTyping((t) => (t[id] ? { ...t, [id]: undefined } : t));
  }

  const connect = useCallback(
    (token: string) => {
      rt.current?.close();
      rt.current = connectRealtime(token, handleEvent);
    },
    [handleEvent],
  );

  /* ───── navigation ───── */
  const applyView = useCallback((v: FrameView) => {
    switch (v.view) {
      case "home":
        return setNav({ tab: "home", stack: [ROOT.home] });
      case "messages":
        return setNav({ tab: "messages", stack: [ROOT.messages] });
      case "help":
        return setNav({ tab: "help", stack: [ROOT.help] });
      case "news":
        return setNav({ tab: "news", stack: [ROOT.news] });
      case "tickets":
        return setNav({ tab: "tickets", stack: [ROOT.tickets] });
      case "article":
        return setNav({ tab: "help", stack: [ROOT.help, { name: "article", slug: v.slug }] });
      case "conversation":
        return setNav({ tab: "messages", stack: [ROOT.messages, { name: "conversation", id: v.id, prefill: v.prefill }] });
    }
  }, []);

  /* ───── boot ───── */
  const runBoot = useCallback(
    async (initial: boolean) => {
      const { settings, url, referrer } = hostCtx.current;
      const prevToken = getToken();
      try {
        if (preview) {
          const res = await previewBoot(previewDraft.current);
          setBoot(res);
          setBootError(null);
          setConversations([]);
          // Every change can move or restyle the launcher, so the loader hears about each one.
          toLoader({ type: "booted", info: bootInfo(res) });
          return;
        }
        const res = await api.post<BootResponse>("/api/widget/boot", bootPayload(prevToken, settings, url, referrer));
        const contactChanged = state.current.boot && state.current.boot.contact.id !== res.contact.id;
        setToken(res.token);
        if (!embedded) localStorage.setItem(STANDALONE_KEY, res.token);
        setBoot(res);
        setBootError(null);
        if (initial) {
          toLoader({ type: "booted", info: bootInfo(res) });
        } else if (res.token !== prevToken) {
          toLoader({ type: "token", token: res.token, contactId: res.contact.id });
        }
        if (initial || res.token !== prevToken) connect(res.token);
        if (contactChanged) {
          setConversations(null);
          setMadeTicket(false);
          setNav({ tab: "home", stack: [ROOT.home] });
        }
        refreshConversations();
        if (embedded) activity.page(url, res.pageDelays);
        if (pendingNav.current) applyView(pendingNav.current);
        pendingNav.current = null;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (initial) {
          setBootError(msg);
          toLoader({ type: "boot-failed", error: msg });
        } else console.warn("[Nookling] update failed:", msg);
      }
    },
    [applyView, connect, refreshConversations],
  );

  useEffect(() => {
    if (!embedded) {
      // Opened directly (development): boot ourselves.
      hostCtx.current = { settings: {}, url: location.href, referrer: document.referrer };
      setToken(localStorage.getItem(STANDALONE_KEY));
      unlockOnFirstGesture(document);
      runBoot(true);
      const onResize = () => setMobile(window.innerWidth < 450);
      window.addEventListener("resize", onResize);
      return () => window.removeEventListener("resize", onResize);
    }
    const off = onLoaderMessage((m) => {
      switch (m.type) {
        case "boot":
          hostCtx.current = { settings: m.settings, url: m.url, referrer: m.referrer };
          setToken(m.token);
          runBoot(true);
          break;
        case "update":
          hostCtx.current = { ...hostCtx.current, settings: m.settings, url: m.url };
          if (state.current.boot) runBoot(false);
          break;
        case "visibility":
          setOpen(m.open);
          setMobile(m.mobile);
          break;
        case "navigate":
          if (state.current.boot) applyView(m.target);
          else pendingNav.current = m.target;
          break;
        case "preview":
          if (!preview) break;
          previewDraft.current = m.settings;
          clearTimeout(previewTimer.current);
          previewTimer.current = setTimeout(() => runBoot(false), 150);
          break;
        case "track":
          if (!preview) activity.track({ name: m.name, metadata: m.metadata, url: m.url });
          break;
        case "reply":
          // Inline reply from a notification card: send it, then show the conversation (as Intercom does).
          api
            .post(`/api/widget/conversations/${encodeURIComponent(m.conversationId)}/messages`, { body: m.body })
            .then(() => {
              sound("sent");
              refreshConversations();
            })
            .catch((err: Error) => console.warn("[Nookling] reply failed:", err.message))
            .finally(() => applyView({ view: "conversation", id: m.conversationId }));
          break;
      }
    });
    toLoader({ type: "ready" });
    return off;
  }, [applyView, runBoot]);

  useEffect(() => () => rt.current?.close(), []);

  // Escape closes the messenger.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && embedded && !e.defaultPrevented) toLoader({ type: "close" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ───── theme ───── */
  const dark = useDark(boot?.settings.theme ?? "light");
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  // Fetch the message editor in the background once the messenger is up.
  useEffect(() => {
    if (!boot) return;
    const t = setTimeout(() => void loadRichText().catch(() => {}), 1500);
    return () => clearTimeout(t);
  }, [Boolean(boot)]);

  /* ───── wide reading view ───── */
  // Articles and news entries open wider, as in Intercom. Collapsing sticks for later ones too.
  const [wide, setWide] = useState(() => readPref(WIDE_KEY) !== "0");
  const expandable = (route.name === "article" || route.name === "entry") && !mobile;
  const expanded = expandable && wide;
  useEffect(() => {
    if (boot) toLoader({ type: "expand", expanded });
  }, [expanded, boot]);
  const toggleExpanded = useCallback(() => {
    setWide((w) => {
      writePref(WIDE_KEY, w ? "0" : "1");
      return !w;
    });
  }, []);

  /* ───── unread ───── */
  const viewingId = open && route.name === "conversation" ? route.id : undefined;
  const unread = conversations
    ? conversations.reduce((n, c) => n + (c.id === viewingId ? 0 : c.unreadCount), 0)
    : (boot?.unreadCount ?? 0);
  useEffect(() => {
    if (boot) toLoader({ type: "unread", count: unread });
  }, [unread, boot]);

  /* ───── tickets tab ───── */
  // Only once the contact has a ticket: counted at boot, created here, or opened by the team since.
  const ticketsTab = Boolean(
    boot?.tickets?.enabled && (boot.tickets.count > 0 || madeTicket || conversations?.some((c) => c.ticket)),
  );

  /* ───── store ───── */
  const store = useMemo<Store | null>(() => {
    if (!boot) return null;
    return {
      boot,
      contact: boot.contact,
      setContact: (c: Contact, token?: string) => {
        setBoot((b) => (b ? { ...b, contact: c, token: token ?? b.token } : b));
        if (token && token !== getToken()) {
          setToken(token);
          toLoader({ type: "token", token, contactId: c.id });
          connect(token);
        }
      },
      conversations,
      refreshConversations,
      markRead,
      tab: nav.tab,
      route,
      canGoBack: nav.stack.length > 1,
      previous: nav.stack.length > 1 ? nav.stack[nav.stack.length - 2] : null,
      push: (r) => setNav((n) => ({ ...n, stack: [...n.stack, r] })),
      replace: (r) => setNav((n) => ({ ...n, stack: [...n.stack.slice(0, -1), r] })),
      back: () => setNav((n) => (n.stack.length > 1 ? { ...n, stack: n.stack.slice(0, -1) } : n)),
      setTab: (t) => setNav({ tab: t, stack: [ROOT[t]] }),
      ticketsTab,
      ticketCreated: () => setMadeTicket(true),
      open,
      mobile,
      dark,
      close: () => toLoader({ type: "close" }),
      expandable,
      expanded,
      toggleExpanded,
      typing,
      onEvent: (fn) => {
        listeners.current.add(fn);
        return () => listeners.current.delete(fn);
      },
      realtime: () => rt.current,
      sound,
    };
  }, [boot, conversations, refreshConversations, markRead, nav, route, open, mobile, typing, connect, sound, expandable, expanded, toggleExpanded, dark, ticketsTab]);

  if (!boot || !store) {
    return (
      <div class="shell shell-loading">
        {bootError ? (
          <div class="boot-error">
            <p class="empty-title">The messenger couldn't start</p>
            <p class="empty-text">{bootError}</p>
          </div>
        ) : (
          <Spinner />
        )}
      </div>
    );
  }

  const color = boot.settings.color || "#2563eb";
  const light = isLight(color);
  const vars = {
    "--c": color,
    "--c-dark": darken(color, 0.35),
    "--c-fg": light ? "#1a1a1a" : "#ffffff",
    "--c-wash": `color-mix(in srgb, ${color} 10%, var(--surface))`,
    // Links and icons in the brand color; lifted toward white on the dark theme so they stay readable.
    "--c-text": dark ? `color-mix(in srgb, ${color} 55%, #fff)` : color,
  } as CSSProperties;

  const tabs: { id: Tab; label: string; icon: (p: { filled?: boolean }) => JSX.Element }[] = [
    { id: "home", label: "Home", icon: Icon.home },
    { id: "messages", label: "Messages", icon: Icon.messages },
    ...(ticketsTab ? [{ id: "tickets" as Tab, label: "Tickets", icon: Icon.ticket }] : []),
    ...(boot.settings.showHelp ? [{ id: "help" as Tab, label: "Help", icon: Icon.help }] : []),
    ...(boot.settings.showNews ? [{ id: "news" as Tab, label: "News", icon: Icon.news }] : []),
  ];
  const showTabs = nav.stack.length === 1;
  const messagesUnread = unread;

  return (
    <StoreContext.Provider value={store}>
      <div class={`shell${mobile ? " is-mobile" : ""}`} style={vars}>
        <main class="views" key={`${nav.tab}:${nav.stack.length}:${route.name}`}>
          <RouteView route={route} />
        </main>
        {showTabs && (
          <div class="tabbar">
          <nav class="tabs" aria-label="Messenger sections">
            {tabs.map((t) => {
              const active = nav.tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  class={`tab${active ? " active" : ""}`}
                  aria-current={active ? "page" : undefined}
                  onClick={() => store.setTab(t.id)}
                >
                  <span class="tab-icon">
                    <t.icon filled={active} />
                    {t.id === "messages" && messagesUnread > 0 && <span class="tab-badge">{messagesUnread > 9 ? "9+" : messagesUnread}</span>}
                  </span>
                  <span class="tab-label">{t.label}</span>
                </button>
              );
            })}
          </nav>
          <PoweredBy />
          </div>
        )}
      </div>
    </StoreContext.Provider>
  );
}

/** Whether to draw the dark theme: always, never, or following the visitor's system setting. */
function useDark(theme: "light" | "dark" | "system") {
  const query = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
  const [systemDark, setSystemDark] = useState(query?.matches ?? false);
  useEffect(() => {
    if (!query) return;
    const on = () => setSystemDark(query.matches);
    query.addEventListener("change", on);
    return () => query.removeEventListener("change", on);
  }, []);
  return theme === "dark" || (theme === "system" && systemDark);
}

function RouteView({ route }: { route: Route }) {
  switch (route.name) {
    case "home":
      return <Home />;
    case "messages":
      return <Messages />;
    case "tickets":
      return <Tickets />;
    case "ticket-new":
      return <TicketNew typeId={route.typeId} />;
    case "ticket":
      return <TicketDetail id={route.id} />;
    case "conversation":
      return <ConversationView id={route.id} prefill={route.prefill} />;
    case "help":
      return <Help focusSearch={route.focusSearch} />;
    case "collection":
      return <CollectionView slug={route.slug} title={route.title} />;
    case "article":
      return <ArticleView slug={route.slug} />;
    case "news":
      return <News />;
    case "entry":
      return <EntryView slug={route.slug} />;
  }
}

const WIDE_KEY = "ing:wide";
function readPref(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked (e.g. third-party iframe): the choice lasts this page view */
  }
}

// The wordmark in the muted text colour, the owl's eyes in the surface colour.
const POWERED_MARK = wordmarkSvg({ ink: "currentColor", cutout: "var(--surface)", height: 13 });

/** "Powered by" and the Nookling wordmark under the tab bar. */
function PoweredBy() {
  return (
    <a class="powered" href="https://nookling.cottage.host" target="_blank" rel="noopener" aria-label="Powered by Nookling">
      Powered by
      <span aria-hidden="true" class="powered-mark" dangerouslySetInnerHTML={{ __html: POWERED_MARK }} />
    </a>
  );
}

function bootInfo(res: BootResponse) {
  return {
    token: res.token,
    contactId: res.contact.id,
    color: res.settings.color,
    position: res.settings.position,
    theme: res.settings.theme ?? "light",
    hideLauncher: res.settings.hideLauncher,
    launcherIcon: res.settings.launcherIcon,
    sounds: res.settings.sounds,
    unreadCount: res.unreadCount,
    workspaceName: res.settings.workspace.name,
  };
}
