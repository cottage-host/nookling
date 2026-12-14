import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from "react-router";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Inbox, Lightbulb, Megaphone, Activity, Users, Settings, LogOut, ExternalLink, Moon, BarChart3, Check, Monitor, PowerOff, Sun, SunMoon, Workflow } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { api } from "@/lib/api";
import { type PublicSettings, useMe, usePublicSettings } from "@/lib/session";
import { Avatar, EmptyState, Menu, MenuItem, MenuSeparator, MenuSubmenu, PageLoader, cx } from "@/components/ui";
import { useThemePref, type ThemePref } from "@/lib/theme";
import { OwlMark } from "@/components/OwlMark";
import { InboxEffects, useInboxBadge } from "./inbox/effects";
import { GlobalSearch } from "./command/GlobalSearch";
import { disablePush, useAdminAppShell } from "@/lib/pwa";

type Feature = keyof PublicSettings["workspace"]["features"];

const nav: { to: string; label: string; icon: typeof Inbox; feature?: Feature }[] = [
  { to: "inbox", label: "Inbox", icon: Inbox },
  { to: "contacts", label: "Contacts", icon: Users },
  { to: "reports", label: "Reports", icon: BarChart3 },
  { to: "help", label: "Help center", icon: BookOpen, feature: "help" },
  { to: "feedback", label: "Feedback", icon: Lightbulb, feature: "feedback" },
  { to: "changelog", label: "Changelog", icon: Megaphone, feature: "changelog" },
  { to: "status", label: "Status", icon: Activity, feature: "status" },
  { to: "workflows", label: "Workflows", icon: Workflow },
];

/** Sign out of the admin; this device stops getting push notifications for the account. */
export async function signOut(qc: QueryClient) {
  await disablePush().catch(() => {});
  await api.post("/auth/logout");
  await qc.invalidateQueries({ queryKey: ["me"] });
}

/** The admin frame's root also pads below the status bar when installed on a phone. */
export function AdminLayout() {
  const me = useMe();
  const setup = useQuery({ queryKey: ["setup"], queryFn: () => api.get<{ needsSetup: boolean }>("/auth/setup") });
  const features = usePublicSettings().data?.workspace.features;
  const loc = useLocation();
  const badge = useInboxBadge();
  const qc = useQueryClient();
  const navigate = useNavigate();
  useAdminAppShell();
  // A tapped push notification asks the open app to go to its conversation.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type !== "navigate") return;
      const url = new URL(e.data.url, location.origin);
      navigate(url.pathname + url.search);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [navigate]);

  if (me.isLoading || setup.isLoading) return <PageLoader />;
  if (setup.data?.needsSetup) return <Navigate to="/admin/setup" replace />;
  const user = me.data?.user;
  if (!user) return <Navigate to={`/admin/login?next=${encodeURIComponent(location.pathname)}`} replace />;

  async function logout() {
    await signOut(qc);
    navigate("/admin/login");
  }
  // A turned-off module's pages stay out of reach (links and bookmarks included) until it's back on.
  const offModule = nav.find((n) => n.feature && features?.[n.feature] === false && loc.pathname.startsWith(`/admin/${n.to}`));

  async function toggleAway() {
    await api.patch("/auth/me", { away: !user!.away });
    await qc.invalidateQueries({ queryKey: ["me"] });
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-frame max-md:bg-card max-md:pt-[env(safe-area-inset-top)] md:flex-row">
      {/* Phones: a solid bar under the status bar. Without a fixed element at the top, iOS 26
          draws its own soft blur over the top of an installed web app, smearing the header. */}
      <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 z-50 h-[env(safe-area-inset-top)] bg-card md:hidden" />
      <InboxEffects />
      <GlobalSearch />
      <nav aria-label="Main" className="hidden w-[60px] shrink-0 flex-col items-center gap-1 py-3 md:flex">
        <NavLink to="/admin" className="group/rail relative mb-3 flex" aria-label="Home">
          <OwlMark size={34} className="text-pine [--owl-eyes:var(--color-frame)]" />
          <RailTip>Home</RailTip>
        </NavLink>
        {nav.filter((n) => !n.feature || features?.[n.feature] !== false).map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={`/admin/${to}`}
            aria-label={to === "inbox" && badge > 0 ? `${label}, ${badge} unread` : label}
            className={({ isActive }) =>
              cx("group/rail relative flex size-10 items-center justify-center rounded-xl transition-colors", isActive ? "bg-card text-ink shadow-[var(--shadow-panel)]" : "text-muted hover:bg-ink/[0.06] hover:text-ink")
            }
          >
            <Icon className="size-[19px]" strokeWidth={1.8} />
            <RailTip>
              {label}
              {to === "inbox" && badge > 0 && <span className="ml-1.5 text-paper/60">{badge} unread</span>}
            </RailTip>
            {to === "inbox" && badge > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-brass px-1 text-center text-[10px] leading-4 font-semibold text-white">{badge > 99 ? "99+" : badge}</span>
            )}
          </NavLink>
        ))}
        <div className="mt-auto flex flex-col items-center gap-1">
          <NavLink
            to="/admin/settings"
            aria-label="Settings"
            className={({ isActive }) => cx("group/rail relative flex size-10 items-center justify-center rounded-xl transition-colors", isActive ? "bg-card text-ink shadow-[var(--shadow-panel)]" : "text-muted hover:bg-ink/[0.06] hover:text-ink")}
          >
            <Settings className="size-[19px]" strokeWidth={1.8} />
            <RailTip>Settings</RailTip>
          </NavLink>
          <Menu
            side="right"
            panelClassName="w-56"
            trigger={(toggle) => (
              <button onClick={toggle} className="group/rail relative mt-1 rounded-full" aria-label="Account">
                <Avatar name={user.name} src={user.avatarUrl} size={32} />
                <RailTip>{user.name}</RailTip>
                <span className={cx("absolute right-0 bottom-0 size-2.5 rounded-full ring-2 ring-frame", user.away ? "bg-faint" : "bg-emerald-400")} />
              </button>
            )}
          >
            {(close) => (
              <>
                <div className="px-2.5 py-2">
                  <p className="text-sm font-medium">{user.name}</p>
                  <p className="text-xs text-muted">{user.email}</p>
                </div>
                <MenuItem onClick={() => { close(); void toggleAway(); }}>
                  <Moon className="size-4" /> {user.away ? "Set yourself active" : "Set yourself away"}
                </MenuItem>
                <MenuItem onClick={() => { close(); navigate("/admin/settings/profile"); }}>
                  <Settings className="size-4" /> Your profile
                </MenuItem>
                <ThemeSubmenu onPick={close} />
                <MenuItem onClick={() => { close(); window.open("/", "_blank"); }}>
                  <ExternalLink className="size-4" /> View public portal
                </MenuItem>
                <MenuSeparator />
                <MenuItem onClick={() => { close(); void logout(); }}>
                  <LogOut className="size-4" /> Sign out
                </MenuItem>
              </>
            )}
          </Menu>
        </div>
      </nav>
      <main className="min-h-0 min-w-0 flex-1 overflow-hidden md:py-2 md:pr-2">
        {offModule ? <ModuleOff label={offModule.label} canEnable={user.role !== "agent"} /> : <Outlet />}
      </main>
      <TabBar badge={badge} />
    </div>
  );
}

/** Label that slides out to the right of a rail icon on hover or keyboard focus. */
function RailTip({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute top-1/2 left-full z-50 ml-3 -translate-x-1 -translate-y-1/2 rounded-lg bg-ink px-2.5 py-1.5 text-[12.5px] font-medium whitespace-nowrap text-paper opacity-0 shadow-[var(--shadow-pop)] transition duration-100 group-hover/rail:translate-x-0 group-hover/rail:opacity-100 group-hover/rail:delay-200 group-focus-visible/rail:translate-x-0 group-focus-visible/rail:opacity-100"
    >
      {children}
    </span>
  );
}

const themeOptions: { value: ThemePref; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "Match system", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

/** Account menu: the staff app's own light/dark preference (the portal keeps its own). */
function ThemeSubmenu({ onPick }: { onPick: () => void }) {
  const theme = useThemePref("admin");
  return (
    <MenuSubmenu label="Theme" icon={<SunMoon />}>
      {themeOptions.map((o) => (
        <MenuItem
          key={o.value}
          active={theme.pref === o.value}
          onClick={() => {
            theme.setPref(o.value);
            onPick();
          }}
        >
          <o.icon className="size-4" /> <span className="flex-1">{o.label}</span> {theme.pref === o.value && <Check className="size-4 text-pine" />}
        </MenuItem>
      ))}
    </MenuSubmenu>
  );
}

/* ── Phones: a bottom tab bar instead of the rail ── */

/**
 * The phone app keeps to what's done on the go, as Intercom's mobile app does: people, the
 * inbox, and your own settings. Everything else is still reachable by link, but has no tab.
 */
const tabs = [
  { to: "/admin/contacts", label: "People", icon: Users, match: ["/admin/contacts", "/admin/companies"] },
  { to: "/admin/inbox", label: "Inbox", icon: Inbox, match: ["/admin/inbox"] },
  { to: "/admin/account", label: "Settings", icon: Settings, match: ["/admin/account", "/admin/settings"] },
];

function TabBar({ badge }: { badge: number }) {
  const location = useLocation();
  // Inside a conversation (or writing a new one) the composer needs the room, as in
  // messaging apps; the header's back button leads out.
  const focused = /^\/admin\/inbox\/[^/]+\/[^/]+/.test(location.pathname) || /^\/admin\/inbox\/new/.test(location.pathname);
  return (
    <nav aria-label="Main" className={cx(focused ? "hidden" : "flex", "h-[calc(56px+env(safe-area-inset-bottom))] shrink-0 items-stretch border-t border-line bg-card pb-[env(safe-area-inset-bottom)] md:hidden")}>
      {tabs.map(({ to, label, icon: Icon, match }) => {
        const active = match.some((m) => location.pathname.startsWith(m));
        const inbox = to === "/admin/inbox";
        return (
          <Link
            key={to}
            to={to}
            aria-current={active ? "page" : undefined}
            aria-label={inbox && badge > 0 ? `${label}, ${badge} unread` : undefined}
            className={cx("relative flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium", active ? "text-ink" : "text-muted")}
          >
            <span className="relative">
              <Icon className="size-[22px]" strokeWidth={active ? 2.1 : 1.8} />
              {inbox && badge > 0 && (
                <span className="absolute -top-1.5 left-3 min-w-4 rounded-full bg-brass px-1 text-center text-[10px] leading-4 font-semibold text-white">{badge > 99 ? "99+" : badge}</span>
              )}
            </span>
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

function ModuleOff({ label, canEnable }: { label: string; canEnable: boolean }) {
  return (
    <div className="flex h-full items-center justify-center rounded-xl bg-card">
      <EmptyState
        icon={<PowerOff className="size-8" />}
        title={`${label} is turned off`}
        body={canEnable ? "Turn it back on in Settings → General. Everything in it is kept." : "An admin can turn it back on in Settings. Everything in it is kept."}
        action={canEnable && <Link to="/admin/settings/general" className="text-sm font-medium text-pine underline underline-offset-2">Open settings</Link>}
      />
    </div>
  );
}
