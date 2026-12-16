import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, Outlet, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useInfiniteQuery, useQueryClient, type InfiniteData, type UseInfiniteQueryResult } from "@tanstack/react-query";
import {
  ArrowDownUp,
  AtSign,
  Check,
  CheckCircle2,
  Clock,
  Flag,
  Inbox as InboxIcon,
  Layers,
  Mail,
  MessageCircle,
  MessageSquarePlus,
  PenLine,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Tag as TagIcon,
  Ticket,
  Bug, TicketCheck,
  TicketPlus,
  UserCircle2,
  UserPlus,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { format } from "date-fns";
import { api, qs } from "@/lib/api";
import { useMe } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";
import { short } from "@/lib/format";
import { Avatar, Button, EmptyState, IconButton, Menu, MenuItem, MenuLabel, MenuSeparator, MenuSubmenu, PageLoader, Spinner, cx, toast } from "@/components/ui";
import {
  Callout,
  FilterBar,
  FilterChip,
  Kbd,
  ModuleLayout,
  Panel,
  PanelHeader,
  ResultsBar,
  SearchField,
  SubNav,
  SubNavGroup,
  SubNavItem,
  useModuleLayout,
} from "@/components/kit";
import { NotificationPrompt } from "./effects";
import { inboxKeys, snoozePresets, useCounts, useInvalidateInbox, useTags, useTeam, useTeams, useThrottled, useTicketTypes } from "./hooks";
import { setSoundEnabled, soundEnabled } from "./sound";
import { NewConversation } from "./NewConversation";
import { TicketBadge } from "./tickets";
import { NewTicket } from "./NewTicket";
import { TagPill } from "./actions";
import { CompanyFilterChip } from "../companies/CompanyFilterChip";
import { TICKET_STATES } from "./hooks";
import type { ConversationDetail, ListItem, ListPage, Message, Sort, Status, TicketState, View } from "./types";

const VIEWS: { id: View; label: string; icon: typeof InboxIcon }[] = [
  { id: "mine", label: "Your inbox", icon: UserCircle2 },
  { id: "mentions", label: "Mentions", icon: AtSign },
  { id: "created", label: "Created by you", icon: PenLine },
  { id: "all", label: "All", icon: Layers },
  { id: "unassigned", label: "Unassigned", icon: InboxIcon },
];

const SORTS: { id: Sort; label: string }[] = [
  { id: "newest", label: "Newest" },
  { id: "oldest", label: "Oldest" },
  { id: "waiting", label: "Waiting longest" },
  { id: "priority", label: "Priority first" },
];

const TICKET_VIEWS: { id: View; label: string; icon: typeof InboxIcon }[] = [
  { id: "tickets", label: "All tickets", icon: Ticket },
  { id: "my-tickets", label: "Your tickets", icon: TicketCheck },
  { id: "trackers", label: "Trackers", icon: Bug },
];
const SPAM_VIEW: { id: View; label: string; icon: typeof InboxIcon } = { id: "spam", label: "Spam", icon: ShieldAlert };
const ALL_VIEWS = [...VIEWS, ...TICKET_VIEWS, SPAM_VIEW];
export const isTicketView = (v: View) => v === "tickets" || v === "my-tickets" || v === "trackers";

const isView = (v: string | undefined): v is View => !!v && (v === "team" || ALL_VIEWS.some((x) => x.id === v));

export function useInboxParams() {
  const { view } = useParams();
  const [params] = useSearchParams();
  return {
    view: (isView(view) ? view : "all") as View,
    status: (params.get("status") as Status) || "open",
    sort: (params.get("sort") as Sort) || "newest",
    q: params.get("q") ?? "",
    tag: params.get("tag") ?? "",
    state: (params.get("state") as TicketState | null) ?? "",
    team: params.get("team") ?? "",
    /** Only conversations from people in this company. */
    company: params.get("company") ?? "",
  };
}

const isTyping = (el: Element | null) => !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || (el as HTMLElement).isContentEditable);

export function InboxPage() {
  const { view } = useParams();
  if (!isView(view)) return <Navigate to="/admin/inbox/mine" replace />;
  return <InboxShell />;
}

/** The inbox with the list swapped for the new-conversation composer. */
export function InboxComposePage({ ticket }: { ticket?: boolean }) {
  return (
    <ModuleLayout id="inbox" nav={<InboxNav />} navFrom="xl">
      <div className="flex min-w-0 flex-1 gap-2">
        {ticket ? <NewTicket /> : <NewConversation />}
      </div>
    </ModuleLayout>
  );
}

function InboxShell() {
  const p = useInboxParams();
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const invalidate = useInvalidateInbox();
  const refreshList = useThrottled(() => void qc.invalidateQueries({ queryKey: inboxKeys.list }), 500);

  const list = useInfiniteQuery({
    queryKey: [...inboxKeys.list, p],
    queryFn: ({ pageParam }) => api.get<ListPage>(`/inbox/conversations${qs({ ...p, cursor: pageParam })}`),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = useMemo(() => list.data?.pages.flatMap((pg) => pg.conversations) ?? [], [list.data]);

  // Realtime: keep the list + open thread in sync.
  useRealtime((e) => {
    if (e.type === "message.created") {
      const msg = e.message as Message;
      const id = e.conversationId as string;
      qc.setQueryData<ConversationDetail>(inboxKeys.conversation(id), (d) =>
        d && !d.messages.some((m) => m.id === msg.id) ? { ...d, messages: [...d.messages, msg] } : d,
      );
      if (msg.author.type === "system") void qc.invalidateQueries({ queryKey: inboxKeys.conversation(id) });
      refreshList();
    }
    if (e.type === "conversation.updated") {
      const conv = e.conversation as { id: string };
      void qc.invalidateQueries({ queryKey: inboxKeys.conversation(conv.id) });
      refreshList();
    }
    if (e.type === "conversation.read") {
      const id = e.conversationId as string;
      if (e.by === "contact") {
        qc.setQueryData<ConversationDetail>(inboxKeys.conversation(id), (d) => (d ? { ...d, contactLastReadAt: String(e.at), conversation: { ...d.conversation, contactLastReadAt: String(e.at) } } : d));
      } else {
        // Patch the unread dot instead of refetching every list.
        qc.setQueriesData<InfiniteData<ListPage>>({ queryKey: inboxKeys.list }, (data) =>
          data ? { ...data, pages: data.pages.map((pg) => ({ ...pg, conversations: pg.conversations.map((c) => (c.id === id ? { ...c, unread: false } : c)) })) } : data,
        );
      }
    }
    if (e.type === "connected") invalidate(conversationId);
  });

  // Keyboard: j/k move through the list, Esc leaves a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape" && isTyping(document.activeElement)) {
        (document.activeElement as HTMLElement).blur();
        return;
      }
      if (isTyping(document.activeElement) || document.querySelector("[role=dialog]")) return;
      if (e.key === "j" || e.key === "k") {
        if (!items.length) return;
        const idx = items.findIndex((c) => c.id === conversationId);
        const next = e.key === "j" ? Math.min(items.length - 1, idx + 1) : Math.max(0, idx < 0 ? 0 : idx - 1);
        const target = items[next];
        if (target && target.id !== conversationId) {
          e.preventDefault();
          navigate({ pathname: `/admin/inbox/${p.view}/${target.id}`, search: location.search });
          document.getElementById(`conv-${target.id}`)?.scrollIntoView({ block: "nearest" });
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, conversationId, navigate, p.view, location.search]);

  return (
    <ModuleLayout id="inbox" nav={<InboxNav />} navFrom="xl">
      <ConversationList list={list} items={items} />
      {/* Below lg there's room for one pane: the list, or the open conversation. */}
      <div className={cx("min-w-0 flex-1 gap-2", conversationId ? "flex" : "hidden lg:flex")}>
        <Outlet />
      </div>
    </ModuleLayout>
  );
}

/* ───────────── Left panel: views, teams, tickets, tags ───────────── */

const Dot = ({ color }: { color: string }) => <span aria-hidden className="mx-[3px] size-2.5 shrink-0 rounded-full" style={{ background: color }} />;
const TeamIcon = ({ icon }: { icon: string }) => <span aria-hidden className="w-4 shrink-0 text-center text-[13px] leading-none">{icon}</span>;

function InboxNav() {
  const counts = useCounts();
  const tags = useTags();
  const { view } = useParams();
  const params = useInboxParams();
  // On /admin/inbox/new no view is open, so nothing in the nav is highlighted.
  const p = view ? params : { ...params, view: "" as View, tag: "", team: "", state: "" };
  const [sound, setSound] = useState(soundEnabled);
  const navigate = useNavigate();
  const n = counts.data;
  const teams = useTeams();
  const me = useMe();
  const isAdmin = me.data?.user?.role !== "agent";
  const countFor = (v: View) =>
    v === "mine" ? n?.mine : v === "unassigned" ? n?.unassigned : v === "mentions" ? n?.mentions : v === "created" ? n?.created : v === "spam" ? n?.spam : n?.all;

  return (
    <SubNav
      title="Inbox"
      actions={<CreateMenu onConversation={() => navigate("/admin/inbox/new")} onTicket={(typeId) => navigate(`/admin/inbox/new-ticket${typeId ? `?type=${typeId}` : ""}`)} />}
      footer={
        <div className="space-y-2">
          <NotificationPrompt />
          <SubNavItem
            icon={sound ? <Volume2 /> : <VolumeX />}
            label={sound ? "Sounds on" : "Sounds off"}
            onClick={() => {
              setSoundEnabled(!sound);
              setSound(!sound);
            }}
          />
        </div>
      }
    >
      <div role="group" aria-label="Inbox views" className="space-y-0.5">
        {[...VIEWS, SPAM_VIEW].map(({ id, label, icon: Icon }) => (
          <SubNavItem key={id} to={`/admin/inbox/${id}`} active={p.view === id && !p.tag} icon={<Icon />} label={label} count={countFor(id) ?? null} />
        ))}
      </div>

      {(!!teams.data?.length || isAdmin) && (
        <SubNavGroup label="Team inboxes">
          {teams.data?.length ? (
            teams.data.map((t) => (
              <SubNavItem key={t.id} to={`/admin/inbox/team?team=${t.id}`} active={p.view === "team" && p.team === t.id} icon={<TeamIcon icon={t.icon} />} label={t.name} count={n?.teams[t.id] ?? null} />
            ))
          ) : (
            <SubNavHint to="/admin/settings/teams">Create teams to share an inbox</SubNavHint>
          )}
        </SubNavGroup>
      )}

      <SubNavGroup label="Tickets">
        {TICKET_VIEWS.map(({ id, label, icon: Icon }) => (
          <SubNavItem
            key={id}
            to={`/admin/inbox/${id}`}
            active={p.view === id && !p.state}
            icon={<Icon />}
            label={label}
            count={(id === "tickets" ? n?.tickets.all : id === "trackers" ? n?.tickets.trackers || null : n?.tickets.mine) ?? null}
          />
        ))}
        {TICKET_STATES.map((s) => (
          <SubNavItem
            key={s.id}
            to={`/admin/inbox/tickets?state=${s.id}`}
            active={p.view === "tickets" && p.state === s.id}
            icon={<Dot color={s.color} />}
            label={s.label}
            count={s.id !== "resolved" ? (n?.tickets.states[s.id] ?? null) : null}
          />
        ))}
      </SubNavGroup>

      <SubNavGroup label="Tags">
        {tags.data?.length ? (
          tags.data.map((t) => (
            <SubNavItem key={t.id} to={`/admin/inbox/all?tag=${t.id}`} active={p.tag === t.id} icon={<Dot color={t.color} />} label={t.name} count={n?.tags[t.id] || null} />
          ))
        ) : (
          <SubNavHint to="/admin/settings/tags">Create tags to sort conversations</SubNavHint>
        )}
      </SubNavGroup>

    </SubNav>
  );
}

/** The inbox's single create button: a conversation, or a ticket of any type (as in Intercom). */
function CreateMenu({ onConversation, onTicket }: { onConversation: () => void; onTicket: (typeId?: string) => void }) {
  const navigate = useNavigate();
  return (
    <Menu
      trigger={(toggle) => (
        <IconButton label="Create" onClick={toggle} size="sm" filled>
          <Plus />
        </IconButton>
      )}
    >
      {(close) => (
        <>
          <MenuItem onClick={() => { close(); onConversation(); }}>
            <MessageSquarePlus /> Conversation
          </MenuItem>
          <MenuSubmenu label="Ticket" icon={<TicketPlus />}>
            <TicketTypeChoices
              onPick={(id) => { close(); onTicket(id); }}
              onManage={() => { close(); navigate("/admin/settings/ticket-types"); }}
            />
          </MenuSubmenu>
        </>
      )}
    </Menu>
  );
}

/** Ticket types to create from, with a filter and a link to manage them. */
function TicketTypeChoices({ onPick, onManage }: { onPick: (typeId: string) => void; onManage: () => void }) {
  const types = useTicketTypes();
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const usable = (types.data ?? []).filter((t) => !t.archived && (!term || t.name.toLowerCase().includes(term)));
  const groups = [
    { label: "Customer tickets", items: usable.filter((t) => t.category === "customer") },
    { label: "Back-office tickets", items: usable.filter((t) => t.category === "back_office") },
    { label: "Tracker tickets", items: usable.filter((t) => t.category === "tracker") },
  ].filter((g) => g.items.length);
  return (
    <>
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        <Search className="size-4 shrink-0 text-muted" />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") e.stopPropagation();
            if (e.key === "Enter" && groups[0]?.items[0]) {
              e.preventDefault();
              onPick(groups[0].items[0].id);
            }
          }}
          placeholder="Search ticket types…"
          aria-label="Search ticket types"
          className="w-full bg-transparent text-sm text-ink placeholder:text-faint focus:outline-none"
        />
      </div>
      <MenuSeparator />
      {groups.map((g) => (
        <div key={g.label}>
          <MenuLabel>{g.label}</MenuLabel>
          {g.items.map((t) => (
            <MenuItem key={t.id} onClick={() => onPick(t.id)}>
              <span aria-hidden className="w-4 text-center">{t.icon}</span>
              <span className="truncate">{t.name}</span>
            </MenuItem>
          ))}
        </div>
      ))}
      {!groups.length && <p className="px-2.5 py-1.5 text-sm text-muted">{types.isLoading ? "Loading…" : term ? "No matching ticket types" : "No ticket types yet"}</p>}
      <MenuSeparator />
      <MenuItem onClick={onManage}>
        <Settings2 /> Manage ticket types
      </MenuItem>
    </>
  );
}

/** Muted one-line link shown in an empty SubNav group. */
function SubNavHint({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="block rounded-lg px-2.5 py-1.5 text-[13px] text-muted hover:bg-ink/[0.04] hover:text-ink">
      {children}
    </Link>
  );
}

/* ───────────── Middle panel: conversation list ───────────── */

type ListQuery = UseInfiniteQueryResult<InfiniteData<ListPage>, Error>;

function ConversationList({ list, items }: { list: ListQuery; items: ListItem[] }) {
  const p = useInboxParams();
  const [params, setParams] = useSearchParams();
  const { conversationId } = useParams();
  const { navOpen } = useModuleLayout();
  const tags = useTags();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState(p.q);
  // Search lives behind an icon in the header (as in Intercom); it stays open while it holds a query.
  const [searchOpen, setSearchOpen] = useState(!!p.q);
  const showSearch = searchOpen || !!search;
  // "/" opens (or focuses) the search field, unless you're typing somewhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || isTyping(document.activeElement) || document.querySelector("[role=dialog]")) return;
      e.preventDefault();
      setSearchOpen(true);
      document.querySelector<HTMLInputElement>("#inbox-search input")?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const sentinel = useRef<HTMLDivElement>(null);

  // Reset selection when the list changes shape.
  useEffect(() => setSelected(new Set()), [p.view, p.status, p.tag, p.q, p.team, p.company]);

  // Debounced search into the URL.
  useEffect(() => {
    if (search === p.q) return;
    const t = setTimeout(() => setParam("q", search), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  // Infinite scroll.
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [list]);

  function setParam(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  const tag = p.tag ? tags.data?.find((t) => t.id === p.tag) : null;
  const ticketView = isTicketView(p.view);
  const stateLabel = p.state ? TICKET_STATES.find((s) => s.id === p.state)?.label : null;
  const teams = useTeams();
  const team = p.view === "team" ? teams.data?.find((t) => t.id === p.team) : null;
  const spamView = p.view === "spam";
  const title = tag
    ? tag.name
    : stateLabel && ticketView
      ? `${stateLabel} tickets`
      : p.view === "team"
        ? (team?.name ?? "Team inbox")
        : ALL_VIEWS.find((v) => v.id === p.view)?.label;

  // Views menu for when the sub-nav is hidden (collapsed, or on narrow screens).
  const viewsMenu = (
    <Menu
      align="right"
      trigger={(toggle) => (
        <IconButton label="Switch view" filled onClick={toggle}>
          <Layers />
        </IconButton>
      )}
    >
      {(close) => (
        <>
          {ALL_VIEWS.map((v) => (
            <Link key={v.id} to={`/admin/inbox/${v.id}`} onClick={close} className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm hover:bg-ink/5">
              <v.icon className="size-4 text-muted" /> {v.label}
            </Link>
          ))}
          {teams.data?.map((t) => (
            <Link key={t.id} to={`/admin/inbox/team?team=${t.id}`} onClick={close} className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm hover:bg-ink/5">
              <TeamIcon icon={t.icon} /> {t.name}
            </Link>
          ))}
        </>
      )}
    </Menu>
  );

  const stateOptions = [{ id: "" as const, label: "All states" }, ...TICKET_STATES.map((s) => ({ id: s.id, label: s.label }))];

  return (
    <Panel aria-label="Conversations" className={cx("shrink-0 lg:w-[360px]", conversationId ? "hidden lg:flex" : "w-full")}>
      <PanelHeader
        icon={tag ? <Dot color={tag.color} /> : team ? <TeamIcon icon={team.icon} /> : undefined}
        title={title}
        actions={
          <>
            {tag && (
              <Button size="sm" variant="ghost" onClick={() => setParam("tag", "")}>
                Clear tag
              </Button>
            )}
            <IconButton
              label={showSearch ? "Close search" : "Search conversations (/)"}
              filled
              aria-pressed={showSearch}
              className={cx(showSearch && "bg-ink/10 text-ink")}
              onClick={() => {
                if (showSearch) setSearch("");
                setSearchOpen(!showSearch);
              }}
            >
              <Search />
            </IconButton>
            {/* Below xl the header's menu button opens the views; this covers a collapsed sub-nav. */}
            <div className={cx("hidden", !navOpen && "xl:block")}>{viewsMenu}</div>
          </>
        }
        border={false}
      />

      <FilterBar className="px-4! pt-0!">
        {showSearch && (
        <div id="inbox-search" className="relative w-full">
          <SearchField
            value={search}
            onChange={setSearch}
            autoFocus={searchOpen && !p.q}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.stopPropagation();
              if (search) setSearch("");
              else setSearchOpen(false);
            }}
            onBlur={() => !search && setSearchOpen(false)}
            placeholder="Search name, email, message or #number"
            className="w-full"
          />
          {search && (
            <button onClick={() => setSearch("")} aria-label="Clear search" className="absolute top-1 right-1.5 inline-flex size-6 items-center justify-center rounded-full text-muted hover:bg-ink/5 hover:text-ink">
              <X className="size-3.5" />
            </button>
          )}
        </div>
        )}
        {spamView ? (
          <p className="text-[13px] leading-snug text-muted">Spam is closed and hidden from every other view. Mark a conversation as not spam to move it back to the inbox.</p>
        ) : ticketView ? (
          <Menu
            trigger={(toggle) => (
              <FilterChip label="State" value={stateLabel ?? undefined} onClick={toggle} onClear={p.state ? () => setParam("state", "") : undefined} aria-label="Ticket state" />
            )}
          >
            {(close) =>
              stateOptions.map((s) => (
                <MenuItem key={s.id} active={p.state === s.id} onClick={() => { close(); setParam("state", s.id); }}>
                  {s.id ? <Dot color={TICKET_STATES.find((x) => x.id === s.id)!.color} /> : <Check className={cx(p.state && "invisible")} />}
                  <span className="flex-1">{s.label}</span>
                  {p.state === s.id && s.id && <Check className="text-pine" />}
                </MenuItem>
              ))
            }
          </Menu>
        ) : (
          <>
          {/* Phones: the three states as a segmented control, as in support apps. */}
          <div role="radiogroup" aria-label="Status" className="flex w-full rounded-full bg-ink/[0.055] p-0.5 md:hidden">
            {STATUSES.map((s) => (
              <button
                key={s.id}
                type="button"
                role="radio"
                aria-checked={p.status === s.id}
                onClick={() => setParam("status", s.id === "open" ? "" : s.id)}
                className={cx("h-8 flex-1 rounded-full text-[14px]", p.status === s.id ? "bg-card font-medium text-ink shadow-[0_1px_2px_rgba(23,32,27,0.12)]" : "text-muted")}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div className="max-md:hidden">
          <Menu
            trigger={(toggle) => (
              <FilterChip label={STATUSES.find((s) => s.id === p.status)?.label} onClick={toggle} aria-label={`Status: ${STATUSES.find((s) => s.id === p.status)?.label}`} />
            )}
          >
            {(close) =>
              STATUSES.map((s) => (
                <MenuItem key={s.id} active={p.status === s.id} onClick={() => { close(); setParam("status", s.id === "open" ? "" : s.id); }}>
                  <s.icon className="text-muted" /> <span className="flex-1">{s.label}</span> {p.status === s.id && <Check className="text-pine" />}
                </MenuItem>
              ))
            }
          </Menu>
          </div>
          </>
        )}
        {!spamView && !ticketView && !list.isLoading && (
          <span className="text-[13px] text-muted md:hidden">
            {items.length}
            {list.hasNextPage && "+"} {p.status} {items.length === 1 ? "conversation" : "conversations"}
          </span>
        )}
        {!spamView && (
          <div className="ml-auto">
            <Menu
              align="right"
              trigger={(toggle) => (
                <FilterChip label={SORTS.find((s) => s.id === p.sort)?.label} icon={<ArrowDownUp />} onClick={toggle} aria-label="Sort conversations" />
              )}
            >
              {(close) =>
                SORTS.map((s) => (
                  <MenuItem key={s.id} active={p.sort === s.id} onClick={() => { close(); setParam("sort", s.id === "newest" ? "" : s.id); }}>
                    <Check className={cx(p.sort !== s.id && "invisible")} /> {s.label}
                  </MenuItem>
                ))
              }
            </Menu>
          </div>
        )}
        {p.company && (
          <div className="-mt-2 w-full">
            <CompanyFilterChip companyId={p.company} onClear={() => setParam("company", "")} />
          </div>
        )}
      </FilterBar>

      {selected.size > 0 && <BulkBar ids={[...selected]} status={p.status} spamView={spamView} onDone={() => setSelected(new Set())} />}

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-line pt-2">
        {list.isLoading ? (
          <PageLoader />
        ) : list.isError ? (
          <div className="px-4 py-2">
            <Callout tone="danger" title="Couldn't load conversations">{list.error.message}</Callout>
          </div>
        ) : !items.length ? (
          <EmptyState
            icon={<CheckCircle2 className="size-7" />}
            title={p.q ? "No conversations match" : spamView ? "No spam" : ticketView ? (stateLabel ? `No ${stateLabel.toLowerCase()} tickets` : "No tickets yet") : p.status === "open" ? "You're all caught up" : `No ${p.status} conversations`}
            body={p.q ? "Try a different name, email or phrase." : spamView ? "Conversations you mark as spam, and email your mail server flags as spam, end up here." : ticketView ? "Convert a conversation to a ticket, or create one from the + at the top of the inbox." : p.status === "open" ? "New conversations will show up here as they arrive." : undefined}
          />
        ) : (
          <ul className="space-y-0.5 px-2">
            {items.map((c) => (
              <Row
                key={c.id}
                c={c}
                active={c.id === conversationId}
                checked={selected.has(c.id)}
                selecting={selected.size > 0}
                onCheck={(on) =>
                  setSelected((s) => {
                    const n = new Set(s);
                    if (on) n.add(c.id);
                    else n.delete(c.id);
                    return n;
                  })
                }
              />
            ))}
          </ul>
        )}
        <div ref={sentinel} className="h-6">
          {list.isFetchingNextPage && <div className="flex justify-center py-2"><Spinner className="size-4" /></div>}
        </div>
      </div>
      {items.length > 0 && (
        <div className="hidden shrink-0 items-center justify-between border-t border-line px-4 py-2 text-xs text-muted md:flex">
          <button className="rounded hover:text-ink" onClick={() => setSelected(selected.size === items.length ? new Set() : new Set(items.map((c) => c.id)))}>
            {selected.size === items.length ? "Clear selection" : "Select all"}
          </button>
          <span className="flex items-center gap-1 pointer-coarse:hidden">
            <Kbd>j</Kbd>
            <Kbd>k</Kbd> move · <Kbd>r</Kbd> reply · <Kbd>n</Kbd> note
          </span>
        </div>
      )}
    </Panel>
  );
}

function Row({ c, active, checked, selecting, onCheck }: { c: ListItem; active: boolean; checked: boolean; selecting: boolean; onCheck: (on: boolean) => void }) {
  const p = useInboxParams();
  const location = useLocation();
  const ChannelIcon = c.channel === "email" ? Mail : MessageCircle;
  const unread = c.unread && !active;
  // Only render the meta line when something in it will actually show.
  const showWaiting = c.status === "open" && !!c.waitingSince;
  const showSnooze = c.status === "snoozed" && !!c.snoozedUntil;
  const showAssignee = !!c.assignee && p.view !== "mine";
  const title = c.ticket ? c.ticket.title : c.subject;
  // A new ticket's preview is usually its own title; don't say it twice.
  const showPreview = !title || !c.preview || c.preview.trim() !== title.trim();
  // The meta line only earns its own row when it has more than the assignee; otherwise the
  // assignee avatar sits at the end of the last line of text.
  const hasMeta = !!c.ticket || showWaiting || showSnooze || c.tags.length > 0;
  const assigneeAvatar = showAssignee && c.assignee && (
    <span className="ml-auto shrink-0" title={`Assigned to ${c.assignee.name}`}>
      <Avatar name={c.assignee.name} src={c.assignee.avatarUrl} size={18} />
    </span>
  );
  const inlineAssignee = !hasMeta && assigneeAvatar;
  return (
    <li id={`conv-${c.id}`} className={cx("group relative rounded-xl", active ? "bg-pine-wash" : checked ? "bg-brass-wash/60" : "hover:bg-ink/[0.03]")}>
      <div className="absolute top-3 left-3 z-10">
        <label className={cx("flex size-8 cursor-pointer items-center justify-center rounded-full bg-card", checked || selecting ? "flex" : "hidden group-hover:flex")}>
          <span className="sr-only">{c.contact ? `Select conversation with ${c.contact.displayName}` : `Select ${c.ticket?.title ?? "tracker"}`}</span>
          <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} className="size-4 accent-[var(--color-pine)]" />
        </label>
      </div>
      <Link to={{ pathname: `/admin/inbox/${p.view}/${c.id}`, search: location.search }} className="flex gap-3 rounded-xl px-3 py-3 focus-visible:outline-offset-[-2px]">
        {c.contact ? (
          <Avatar name={c.contact.displayName} src={c.contact.avatarUrl} size={32} />
        ) : (
          <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ink/[0.06] text-base">{c.ticket?.type?.icon ?? "🎫"}</span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className={cx("truncate text-sm", unread ? "font-semibold text-ink" : "font-medium text-ink-2")}>{c.contact?.displayName ?? `${c.ticket?.type?.name ?? "Tracker"} tracker`}</span>
            {c.contact && <ChannelIcon className="size-3.5 shrink-0 text-faint" aria-label={c.channel === "email" ? "Email" : "Chat"} />}
            {c.priority && <Flag className="size-3.5 shrink-0 fill-brass text-brass" aria-label="Priority" />}
            {c.aiState === "active" && (
              <span title="The AI agent is answering" className="shrink-0 rounded bg-pine-wash px-1 text-[10px] leading-4 font-semibold tracking-wide text-pine">
                AI
              </span>
            )}
            <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted tabular-nums">
              {short(c.lastMessageAt)}
              {unread && <span className="size-2 rounded-full bg-brass" aria-label="Unread" />}
            </span>
          </div>
          {title && (
            <p className={cx("mt-0.5 flex min-w-0 items-center gap-1.5 text-[13px]", unread ? "font-medium text-ink" : "text-ink-2")}>
              {c.ticket && (
                <span className="shrink-0 leading-none" title={c.ticket.type?.name}>
                  <span aria-hidden>{c.ticket.type?.icon ?? "🎫"}</span>
                  <span className="sr-only">{c.ticket.category === "back_office" ? "Back-office ticket:" : c.ticket.category === "tracker" ? "Tracker ticket:" : "Ticket:"}</span>
                </span>
              )}
              <span className="truncate">{title}</span>
              {!showPreview && inlineAssignee}
            </p>
          )}
          {showPreview && (
            <div className="mt-0.5 flex items-end gap-2">
              <p className={cx("line-clamp-2 min-w-0 flex-1 text-[13px] leading-snug", unread ? "text-ink-2" : "text-muted")}>{c.preview || "No messages yet"}</p>
              {inlineAssignee}
            </div>
          )}
          {hasMeta && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {c.ticket && <TicketBadge ticket={c.ticket} />}
              {showWaiting && <Waiting since={c.waitingSince!} />}
              {showSnooze && (
                <span className="inline-flex items-center gap-1 text-xs text-muted">
                  <Clock className="size-3" /> Until {format(new Date(c.snoozedUntil!), "EEE H:mm")}
                </span>
              )}
              {c.tags.slice(0, 3).map((t) => (
                <TagPill key={t.id} tag={t} />
              ))}
              {assigneeAvatar}
            </div>
          )}
        </div>
      </Link>
    </li>
  );
}

const STATUSES = [
  { id: "open", label: "Open", icon: InboxIcon },
  { id: "snoozed", label: "Snoozed", icon: Clock },
  { id: "closed", label: "Closed", icon: CheckCircle2 },
] as const;

function Waiting({ since }: { since: string }) {
  const mins = (Date.now() - new Date(since).getTime()) / 60_000;
  const long = mins > 60;
  return (
    <span className={cx("inline-flex items-center gap-1 text-xs", long ? "font-medium text-brass" : "text-muted")} title="Waiting for a reply">
      <Clock className="size-3" /> {short(since) === "now" ? "Just now" : `Waiting ${short(since)}`}
    </span>
  );
}

function BulkBar({ ids, status, spamView, onDone }: { ids: string[]; status: Status; spamView: boolean; onDone: () => void }) {
  const team = useTeam();
  const teams = useTeams();
  const tags = useTags();
  const me = useMe();
  const invalidate = useInvalidateInbox();
  const [busy, setBusy] = useState(false);
  async function run(body: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      await api.post("/inbox/conversations/bulk", { ids, ...body });
      toast.ok(done);
      invalidate();
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const n = ids.length;
  const label = `${n} conversation${n === 1 ? "" : "s"}`;
  return (
    <div className="border-t border-line bg-paper pt-2">
      <ResultsBar
        count={n}
        noun={["selected", "selected"]}
        actions={
          spamView ? (
            <IconButton label="Not spam" filled size="sm" disabled={busy} onClick={() => run({ action: "not_spam" }, `Moved ${label} back to the inbox`)}>
              <ShieldCheck />
            </IconButton>
          ) : (
            <>
              {status === "closed" ? (
                <IconButton label="Reopen" filled size="sm" disabled={busy} onClick={() => run({ action: "open" }, `Reopened ${label}`)}>
                  <RotateCcw />
                </IconButton>
              ) : (
                <IconButton label="Close" filled size="sm" disabled={busy} onClick={() => run({ action: "close" }, `Closed ${label}`)}>
                  <CheckCircle2 />
                </IconButton>
              )}
              {status !== "snoozed" && (
                <Menu trigger={(t) => <IconButton label="Snooze" filled size="sm" disabled={busy} onClick={t}><Clock /></IconButton>}>
                  {(close) =>
                    snoozePresets().map((s) => (
                      <MenuItem key={s.label} onClick={() => { close(); void run({ action: "snooze", snoozedUntil: s.until.toISOString() }, `Snoozed ${label}`); }}>
                        <span className="flex-1">{s.label}</span>
                        <span className="text-xs text-muted">{format(s.until, "EEE H:mm")}</span>
                      </MenuItem>
                    ))
                  }
                </Menu>
              )}
              <Menu trigger={(t) => <IconButton label="Assign" filled size="sm" disabled={busy} onClick={t}><UserPlus /></IconButton>}>
                {(close) => (
                  <div className="max-h-72 overflow-y-auto">
                    {me.data?.user && (
                      <MenuItem onClick={() => { close(); void run({ action: "assign", assigneeId: me.data!.user!.id }, `Assigned ${label} to you`); }}>Assign to me</MenuItem>
                    )}
                    {team.data?.filter((u) => u.id !== me.data?.user?.id).map((u) => (
                      <MenuItem key={u.id} onClick={() => { close(); void run({ action: "assign", assigneeId: u.id }, `Assigned ${label} to ${u.name}`); }}>
                        <Avatar name={u.name} src={u.avatarUrl} size={18} /> {u.name}
                      </MenuItem>
                    ))}
                    <MenuItem onClick={() => { close(); void run({ action: "assign", assigneeId: null }, `Unassigned ${label}`); }}>Unassign</MenuItem>
                    {!!teams.data?.length && (
                      <>
                        <MenuLabel separated>Teams</MenuLabel>
                        {teams.data.map((t) => (
                          <MenuItem key={t.id} onClick={() => { close(); void run({ action: "assign_team", teamId: t.id }, `Assigned ${label} to ${t.name}`); }}>
                            <span aria-hidden className="w-[18px] text-center">{t.icon}</span> {t.name}
                          </MenuItem>
                        ))}
                        <MenuItem onClick={() => { close(); void run({ action: "assign_team", teamId: null }, `Removed ${label} from their team`); }}>Remove from team</MenuItem>
                      </>
                    )}
                  </div>
                )}
              </Menu>
              <Menu trigger={(t) => <IconButton label="Tag" filled size="sm" disabled={busy || !tags.data?.length} onClick={t}><TagIcon /></IconButton>}>
                {(close) =>
                  tags.data?.map((t) => (
                    <MenuItem key={t.id} onClick={() => { close(); void run({ action: "tag", tagId: t.id }, `Tagged ${label} “${t.name}”`); }}>
                      <span className="size-2.5 rounded-full" style={{ background: t.color }} /> {t.name}
                    </MenuItem>
                  ))
                }
              </Menu>
              <IconButton label="Mark as spam" filled size="sm" disabled={busy} onClick={() => run({ action: "spam" }, `Marked ${label} as spam`)}>
                <ShieldAlert />
              </IconButton>
            </>
          )
        }
        end={
          <IconButton label="Clear selection" size="sm" onClick={onDone}>
            <X />
          </IconButton>
        }
      />
    </div>
  );
}

export function NoConversationSelected() {
  return (
    <Panel className="flex-1 items-center justify-center">
      <EmptyState
        icon={<MessageCircle className="size-8" />}
        title="Pick a conversation"
        body="Choose one from the list to read and reply. Use j and k to move between conversations."
      />
    </Panel>
  );
}
