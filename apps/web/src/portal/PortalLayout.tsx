import { useEffect, useState, useSyncExternalStore } from "react";
import { Search } from "lucide-react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useMe, usePublicSettings } from "@/lib/session";
import { Avatar, Menu, MenuItem, PageLoader, cx } from "@/components/ui";
import { NotificationsBell } from "./feedback/NotificationsBell";
import { ThemeToggle, usePortalTheme } from "./feedback/theme";
import { homePath } from "@/lib/host";
import { onBrandColor } from "@/components/kit";
import { PortalSearch } from "./PortalSearch";
import { useBrandPalette } from "@/lib/accent";
import { PoweredBy } from "@/components/PoweredBy";
import { NotFound } from "@/components/NotFound";

type Messenger = ((cmd: string, ...args: unknown[]) => unknown) & { loaded?: boolean; booted?: boolean };
const messenger = () => (window as unknown as { Nookling?: Messenger }).Nookling;

const onMessengerChange = (cb: () => void) => {
  window.addEventListener("nookling:change", cb);
  return () => window.removeEventListener("nookling:change", cb);
};
/** Whether the messenger is running on this page, so "Send us a message" buttons only show when they work. */
export const useMessengerReady = () => useSyncExternalStore(onMessengerChange, () => !!messenger()?.booted);
/** Opens the messenger on a new conversation. */
export const openNewMessage = () => messenger()?.("showNewMessage");

let wantMessenger = false;
/** Which signed-in customer (or null for a guest) the messenger was last booted for. */
let bootedFor: string | null | undefined;

/** Host settings that tell the messenger who's signed in to the portal (see /api/portal/auth/messenger-identity). */
async function identitySettings(contactId: string | null): Promise<Record<string, unknown>> {
  if (!contactId) return {};
  try {
    const { token } = await api.get<{ token: string }>("/portal/auth/messenger-identity");
    return { portal_identity: token };
  } catch {
    return {};
  }
}

/**
 * Loads the messenger on the portal itself, like Intercom/Featurebase do, unless the workspace
 * shows it only to signed-in customers (or not at all). A signed-in customer chats as their
 * portal account; signing in or out re-identifies the messenger live.
 */
function usePortalMessenger(show: boolean | undefined, contactId: string | null) {
  useEffect(() => {
    if (show === undefined) return; // settings or session still loading
    wantMessenger = show;
    if (!show) {
      if (messenger()?.loaded) messenger()!("shutdown");
      bootedFor = undefined;
      return;
    }
    let cancelled = false;
    void identitySettings(contactId).then((settings) => {
      if (cancelled || !wantMessenger) return;
      const m = messenger();
      // The loader merges these into every boot, so a stale identity must never linger here.
      (window as unknown as { nooklingSettings?: Record<string, unknown> }).nooklingSettings = settings;
      if (!document.getElementById("nookling-widget-script")) {
        const s = document.createElement("script");
        s.id = "nookling-widget-script";
        s.async = true;
        s.src = "/widget.js";
        // Signed out while it was still downloading.
        s.onload = () => {
          if (!wantMessenger) messenger()?.("shutdown");
        };
        document.body.appendChild(s);
      } else if (m?.loaded) {
        const running = !!document.getElementById("nookling-messenger");
        if (running && bootedFor === contactId) return;
        // Someone signed in or out: start over as them (a guest gets a fresh anonymous session).
        if (running) m("shutdown");
        m("boot", settings);
      }
      bootedFor = contactId;
    });
    return () => {
      cancelled = true;
    };
  }, [show, contactId]);

  // Leaving the portal for the staff app (it's the same single-page app): take the messenger with us.
  useEffect(
    () => () => {
      wantMessenger = false;
      if (messenger()?.loaded) messenger()!("shutdown");
      bootedFor = undefined;
    },
    [],
  );
}

export function PortalLayout() {
  const settings = usePublicSettings();
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const messengerMode = settings.data?.workspace ? (settings.data.widget.portal ?? "everyone") : undefined;
  usePortalMessenger(
    messengerMode === undefined || me.isLoading ? undefined : messengerMode === "everyone" || (messengerMode === "signed-in" && !!me.data?.contact),
    me.data?.contact?.id ?? null,
  );
  const theme = usePortalTheme();
  const [searching, setSearching] = useState(false);

  // "/" opens search, like the staff app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || t.closest("input, textarea, select, [contenteditable=true]")) return;
      e.preventDefault();
      setSearching(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Accent and grey tint from the brand colour, as in the staff app.
  useBrandPalette();
  useEffect(() => {
    const color = settings.data?.workspace.brandColor;
    if (color) {
      document.documentElement.style.setProperty("--brand", color);
      document.documentElement.style.setProperty("--brand-fg", onBrandColor(color));
    }
    if (settings.data) document.title = settings.data.workspace.name;
  }, [settings.data]);

  // On narrow screens the tabs scroll sideways: keep the active one in view.
  useEffect(() => {
    document.querySelector('nav[aria-label="Portal"] [aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pathname, settings.data]);

  if (!settings.data) return <div className="portal min-h-dvh bg-paper"><PageLoader /></div>;
  const { workspace } = settings.data;
  const m = workspace.modules;
  // A page that's turned off (or whose module is) is gone for visitors, links and bookmarks included.
  const pageOff = (["feedback", "roadmap", "changelog", "help", "status"] as const).some((k) => !m[k] && (pathname === `/${k}` || pathname.startsWith(`/${k}/`)));
  const tabs = [
    m.feedback && { to: "/feedback", label: "Feedback" },
    m.roadmap && { to: "/roadmap", label: "Roadmap" },
    m.changelog && { to: "/changelog", label: "Changelog" },
    m.help && { to: "/help", label: "Help center" },
    m.status && { to: "/status", label: "Status" },
  ].filter(Boolean) as { to: string; label: string }[];
  const contact = me.data?.contact;
  const user = me.data?.user;
  const quiet = "text-muted hover:bg-ink/5 hover:text-ink";

  return (
    <div className="portal flex min-h-dvh flex-col bg-paper text-ink">
      <header className="sticky top-0 z-30 border-b border-line bg-paper/90 backdrop-blur supports-[backdrop-filter]:bg-paper/80">
        <div className="mx-auto flex max-w-[88rem] flex-wrap items-center gap-x-5 px-5 sm:h-14 sm:flex-nowrap">
          <Link to={homePath()} className="flex h-14 min-w-0 shrink items-center gap-2.5 rounded-md font-semibold tracking-[-0.01em]">
            {workspace.logoUrl ? <img src={workspace.logoUrl} alt={workspace.name} className="h-7 max-w-40 object-contain" /> : <span className="truncate text-[15px]">{workspace.name}</span>}
          </Link>
          <span aria-hidden className="hidden h-5 w-px bg-line-2 sm:block" />
          <nav
            className="order-last -mx-5 flex w-[calc(100%+2.5rem)] items-stretch gap-1 overflow-x-auto border-t border-line px-3 [scrollbar-width:none] sm:order-none sm:mx-0 sm:w-auto sm:self-stretch sm:border-0 sm:px-0"
            aria-label="Portal"
          >
            {tabs.map((t) => (
              <NavLink
                key={t.to}
                to={t.to}
                className={({ isActive: routeActive }) => {
                  // Post pages (/p/:slug) belong to the Feedback tab.
                  const isActive = routeActive || (t.to === "/feedback" && pathname.startsWith("/p/"));
                  return cx(
                    "relative inline-flex h-11 items-center px-2.5 text-[15px] whitespace-nowrap transition-colors sm:h-auto",
                    "after:absolute after:inset-x-1.5 after:-bottom-px after:h-0.5 after:rounded-full",
                    isActive ? "font-medium text-ink after:bg-ink" : "text-muted hover:text-ink",
                  );
                }}
              >
                {t.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex h-14 shrink-0 items-center gap-1">
            {(workspace.modules.feedback || workspace.modules.help) && (
              <button onClick={() => setSearching(true)} aria-label="Search" title="Search ( / )" className={cx("inline-flex size-9 items-center justify-center rounded-lg", quiet)}>
                <Search className="size-[18px]" />
              </button>
            )}
            <ThemeToggle pref={theme.pref} resolved={theme.resolved} className={quiet} />
            {contact && <NotificationsBell className={quiet} />}
            {user && (
              <Link to="/admin" className={cx("hidden h-9 items-center rounded-lg px-3 text-sm sm:inline-flex", quiet)}>Admin</Link>
            )}
            {contact ? (
              <Menu
                align="right"
                trigger={(t) => (
                  <button onClick={t} aria-label="Account" className="ml-1.5 rounded-full">
                    <Avatar name={contact.name ?? contact.email} src={contact.avatarUrl} size={30} />
                  </button>
                )}
              >
                {(close) => (
                  <>
                    <div className="px-2.5 py-2">
                      <p className="text-sm font-medium">{contact.name ?? "Signed in"}</p>
                      <p className="text-xs text-muted">{contact.email}</p>
                    </div>
                    <MenuItem
                      onClick={async () => {
                        close();
                        await api.post("/portal/auth/logout");
                        await qc.invalidateQueries();
                        navigate("/");
                      }}
                    >
                      Sign out
                    </MenuItem>
                  </>
                )}
              </Menu>
            ) : pathname === "/login" ? null : (
              <Link to={`/login?next=${encodeURIComponent(pathname)}`} className="ml-1 inline-flex h-9 items-center rounded-lg px-3 text-[15px] font-medium text-ink hover:bg-ink/5">
                Sign in
              </Link>
            )}
          </div>
        </div>
      </header>
      <PortalSearch open={searching} onClose={() => setSearching(false)} />
      <main className="flex-1">
        {pageOff ? <NotFound /> : <Outlet />}
      </main>
      <footer className="mx-auto flex w-full max-w-6xl justify-center px-5 pt-4 pb-10">
        <PoweredBy />
      </footer>
    </div>
  );
}
