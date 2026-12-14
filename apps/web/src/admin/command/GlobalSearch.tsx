import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { usePublicSettings } from "@/lib/session";
import {
  Activity,
  AtSign,
  BarChart3,
  BookOpen,
  FileText,
  Inbox,
  Layers,
  Lightbulb,
  Mail,
  Map as MapIcon,
  Megaphone,
  MessageCircle,
  PenLine,
  Settings,
  ShieldAlert,
  Ticket,
  User,
  UserCircle2,
  Users,
  Bug,
  Workflow,
} from "lucide-react";
import { api, qs } from "@/lib/api";
import { Avatar } from "@/components/ui";
import { useTeams } from "../inbox/hooks";
import { Palette, PaletteHints, fuzzyFilter, modKey, useDebounced, type Command, type PalettePage } from "./Palette";

type SearchResults = {
  q: string;
  conversations: {
    id: string;
    number: number;
    title: string | null;
    status: "open" | "snoozed" | "closed";
    spam: boolean;
    channel: string;
    snippet: string | null;
    contact: { id: string; displayName: string; email: string | null; avatarUrl: string | null } | null;
  }[];
  contacts: { id: string; displayName: string; email: string | null; avatarUrl: string | null; kind: string }[];
  articles: { id: string; slug: string; title: string; description: string | null; status: string }[];
  posts: { id: string; slug: string; title: string; voteCount: number; status: string | null; statusColor: string | null }[];
  changelog: { id: string; slug: string; title: string; status: string }[];
};

/** Dispatch on `window` to open search (e.g. from a button). */
export const OPEN_SEARCH_EVENT = "nookling:open-search";

/**
 * ⌘K anywhere in /admin: search conversations, contacts, articles, posts and
 * changelog entries, or jump to a page. The inbox composer has its own ⌘K
 * palette, which wins while the composer has focus.
 */
export function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const teams = useTeams();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      // The composer handles ⌘K itself (and calls preventDefault).
      if (e.defaultPrevented || document.activeElement?.closest("[data-composer]")) return;
      // Don't stack on top of another dialog (but let ⌘K toggle this one).
      if (!open && document.querySelector("[role=dialog]")) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    // Touch screens have no ⌘K: the mobile "More" menu asks for search with this event.
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_SEARCH_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_SEARCH_EVENT, onOpen);
    };
  }, [open]);

  // Turned-off modules (Settings → General) leave the palette too.
  const features = usePublicSettings().data?.workspace.features;
  const isOff = (to: string) =>
    (["help", "feedback", "changelog", "status"] as const).some((f) => features?.[f] === false && to.startsWith(`/admin/${f}`));
  const goTo = useMemo<Command[]>(() => {
    const g = "Go to";
    const nav = (id: string, label: string, to: string, icon: React.ReactNode, keywords?: string) => ({ id: `go-${id}`, label, icon, keywords, group: g, to, run: () => navigate(to) });
    return [
      nav("mine", "Your inbox", "/admin/inbox/mine", <UserCircle2 className="size-4" />, "inbox assigned me"),
      nav("unassigned", "Unassigned", "/admin/inbox/unassigned", <Inbox className="size-4" />, "inbox"),
      nav("all", "All conversations", "/admin/inbox/all", <Layers className="size-4" />, "inbox"),
      nav("mentions", "Mentions", "/admin/inbox/mentions", <AtSign className="size-4" />, "inbox"),
      nav("created", "Created by you", "/admin/inbox/created", <PenLine className="size-4" />, "inbox outbound"),
      nav("tickets", "Tickets", "/admin/inbox/tickets", <Ticket className="size-4" />, "inbox"),
      ...(teams.data ?? []).map((t) => nav(`team-${t.id}`, `${t.name} inbox`, `/admin/inbox/team?team=${t.id}`, <span aria-hidden>{t.icon}</span>, "team inbox")),
      nav("spam", "Spam", "/admin/inbox/spam", <ShieldAlert className="size-4" />, "inbox junk"),
      nav("contacts", "Contacts", "/admin/contacts", <Users className="size-4" />, "people customers users leads"),
      nav("reports", "Reports", "/admin/reports", <BarChart3 className="size-4" />, "analytics stats csat"),
      nav("help", "Help center", "/admin/help", <BookOpen className="size-4" />, "articles docs"),
      nav("help-new", "New help article", "/admin/help/articles/new", <FileText className="size-4" />, "write create"),
      nav("feedback", "Feedback", "/admin/feedback", <Lightbulb className="size-4" />, "posts ideas boards"),
      nav("roadmap", "Roadmap", "/admin/feedback/roadmap", <MapIcon className="size-4" />),
      nav("changelog", "Changelog", "/admin/changelog", <Megaphone className="size-4" />, "releases news"),
      nav("changelog-new", "New changelog entry", "/admin/changelog/new", <Megaphone className="size-4" />, "write release"),
      nav("status", "Status page", "/admin/status", <Activity className="size-4" />, "incidents uptime"),
      nav("workflows", "Workflows", "/admin/workflows", <Workflow className="size-4" />, "automation rules bots"),
      nav("workflows-new", "New workflow", "/admin/workflows?new=1", <Workflow className="size-4" />, "automation create"),
      nav("settings", "Settings", "/admin/settings/general", <Settings className="size-4" />, "workspace"),
      nav("settings-team", "Settings · Teammates", "/admin/settings/team", <Users className="size-4" />, "invite people"),
      nav("settings-teams", "Settings · Teams", "/admin/settings/teams", <Users className="size-4" />, "team inboxes"),
      nav("settings-messenger", "Settings · Messenger", "/admin/settings/messenger", <MessageCircle className="size-4" />, "widget"),
      nav("settings-email", "Settings · Email", "/admin/settings/email", <Mail className="size-4" />),
      nav("settings-replies", "Settings · Saved replies", "/admin/settings/saved-replies", <FileText className="size-4" />, "macros"),
      nav("settings-tags", "Settings · Tags", "/admin/settings/tags", <FileText className="size-4" />),
      nav("profile", "Your profile", "/admin/settings/profile", <User className="size-4" />, "account password"),
    ].filter((c) => !isOff(c.to));
  }, [navigate, teams.data, features]);

  const root = useMemo<PalettePage>(
    () => ({
      id: "global",
      placeholder: "Search conversations, contacts, articles, posts… or go to a page",
      filter: false,
      useItems: function useGlobalItems(query: string) {
        const q = useDebounced(query.trim(), 160);
        const search = useQuery({
          queryKey: ["global-search", q],
          queryFn: () => api.get<SearchResults>(`/search${qs({ q })}`),
          enabled: q.length > 0,
          placeholderData: keepPreviousData,
          staleTime: 15_000,
        });
        const r = q ? search.data : undefined;
        const items: Command[] = [];
        if (r && query.trim()) {
          for (const c of r.conversations)
            items.push({
              id: `c-${c.id}`,
              group: "Conversations",
              label: c.contact ? `${c.contact.displayName}${c.title ? ` · ${c.title}` : ""}` : `Tracker · ${c.title ?? `#${c.number}`}`,
              detail: c.snippet ?? undefined,
              icon: c.contact ? <Avatar name={c.contact.displayName} src={c.contact.avatarUrl} size={20} /> : <Bug className="size-4 text-muted" />,
              hint: `#${c.number}${c.spam ? " · Spam" : c.status !== "open" ? ` · ${c.status === "closed" ? "Closed" : "Snoozed"}` : ""}`,
              run: () => navigate(`/admin/inbox/${c.spam ? "spam" : "all"}/${c.id}${c.spam || c.status === "open" ? "" : `?status=${c.status}`}`),
            });
          for (const c of r.contacts)
            items.push({
              id: `p-${c.id}`,
              group: "Contacts",
              label: c.displayName,
              detail: c.email ?? undefined,
              icon: <Avatar name={c.displayName} src={c.avatarUrl} size={20} />,
              hint: c.kind === "user" ? "User" : "Lead",
              run: () => navigate(`/admin/contacts/${c.id}`),
            });
          for (const a of features?.help === false ? [] : r.articles)
            items.push({
              id: `a-${a.id}`,
              group: "Help articles",
              label: a.title,
              detail: a.description ?? undefined,
              icon: <BookOpen className="size-4" />,
              hint: a.status === "draft" ? "Draft" : undefined,
              run: () => navigate(`/admin/help/articles/${a.id}`),
            });
          for (const p of features?.feedback === false ? [] : r.posts)
            items.push({
              id: `f-${p.id}`,
              group: "Feedback",
              label: p.title,
              icon: <Lightbulb className="size-4" />,
              hint: `${p.voteCount} vote${p.voteCount === 1 ? "" : "s"}${p.status ? ` · ${p.status}` : ""}`,
              run: () => navigate(`/admin/feedback?post=${encodeURIComponent(p.slug)}`),
            });
          for (const e of features?.changelog === false ? [] : r.changelog)
            items.push({
              id: `l-${e.id}`,
              group: "Changelog",
              label: e.title,
              icon: <Megaphone className="size-4" />,
              hint: e.status === "draft" ? "Draft" : undefined,
              run: () => navigate(`/admin/changelog/${e.id}`),
            });
        }
        const nav = fuzzyFilter(goTo, query);
        return {
          items: query.trim() ? [...items, ...nav.slice(0, 6)] : nav,
          loading: search.isFetching,
          empty: search.isError ? "Search isn't available right now." : `Nothing matches “${query.trim()}”`,
        };
      },
    }),
    [goTo, navigate, features],
  );

  return <Palette open={open} onClose={() => setOpen(false)} root={root} label="Search and go to" footer={<PaletteHints>{modKey}K to open anywhere</PaletteHints>} />;
}
