import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useBreakpoint } from "@/lib/media";
import { useLocation, useParams, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, isSameDay } from "date-fns";
import {
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Flag,
  Lightbulb,
  Mail,
  MessageCircle,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Ban,
  Tag as TagIcon,
  UserPlus,
  UserMinus,
  Ticket,
  TicketPlus,
  Bug,
  Sparkles,
} from "lucide-react";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";
import { dayLabel } from "@/lib/format";
import { Avatar, Button, EmptyState, IconButton, Input, Markdown, Menu, MenuItem, MenuLabel, MenuSeparator, PageLoader, cx, toast } from "@/components/ui";
import { Callout, Panel, PanelHeader, useModuleLayout } from "@/components/kit";
import { TICKET_STATES, inboxKeys, setOpenConversation, snoozePresets, useInvalidateInbox } from "./hooks";
import { AssigneeMenu, TagMenu, TagPill, useConversationPatch } from "./actions";
import { Composer } from "./Composer";
import { ContactPanel, type SideTab } from "./ContactPanel";
import { AgentBanner, useSummarize } from "./ai";
import { useAiStatus } from "../ai/api";
import { AgentAvatar } from "../ai/AiAgentPage";
import { CreatePostModal } from "./modals";
import { ConvertToTicketModal, TicketStatePicker } from "./tickets";
import { LinkTrackerModal } from "./trackers";
import type { ConversationDetail, Message } from "./types";

const PANEL_KEY = "nookling.inbox.panel";

export function ConversationView() {
  const { conversationId } = useParams();
  const id = conversationId!;
  const me = useMe();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: inboxKeys.conversation(id), queryFn: () => api.get<ConversationDetail>(`/inbox/conversations/${id}`) });
  const [contactTyping, setContactTyping] = useState(false);
  const [agentTyping, setAgentTyping] = useState<string | null>(null);
  const [panel, setPanel] = useState(() => localStorage.getItem(PANEL_KEY) !== "closed");
  const [side, setSide] = useState<SideTab>("details");
  const ai = useAiStatus();
  const copilotOn = Boolean(ai.data?.features.copilot);
  const xl = useBreakpoint("xl");
  const { setSheetOpen } = useModuleLayout();
  const typingTimers = useRef<{ contact?: number; agent?: number }>({});

  useEffect(() => {
    setOpenConversation(id);
    setContactTyping(false);
    setAgentTyping(null);
    return () => setOpenConversation(null);
  }, [id]);

  // Mark read when opened and whenever a new contact message arrives while we're looking.
  const lastContactMsg = q.data?.messages.findLast((m) => m.author.type === "contact")?.id;
  useEffect(() => {
    if (!q.data) return;
    const mark = () => {
      if (document.visibilityState === "visible") void api.post(`/inbox/conversations/${id}/read`).catch(() => {});
    };
    mark();
    window.addEventListener("focus", mark);
    return () => window.removeEventListener("focus", mark);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, lastContactMsg, !!q.data]);

  // Typing indicators: the contact's arrive on the team topic, other agents' on the conversation topic.
  useRealtime((e) => {
    if (e.type === "typing" && e.conversationId === id) {
      if (e.from === "contact") {
        clearTimeout(typingTimers.current.contact);
        setContactTyping(e.typing !== false);
        if (e.typing !== false) typingTimers.current.contact = window.setTimeout(() => setContactTyping(false), 6000);
      } else if (e.from === "agent" && e.userId !== me.data?.user?.id) {
        clearTimeout(typingTimers.current.agent);
        setAgentTyping(e.typing !== false ? String(e.name) : null);
        if (e.typing !== false) typingTimers.current.agent = window.setTimeout(() => setAgentTyping(null), 6000);
      }
    }
    if (e.type === "message.created" && e.conversationId === id && (e.message as Message).author.type === "contact") setContactTyping(false);
  }, `conversation:${id}`);

  if (q.isLoading)
    return (
      <Panel className="flex-1">
        <PageLoader />
      </Panel>
    );
  if (q.isError || !q.data)
    return (
      <Panel className="flex-1 items-center justify-center">
        <EmptyState icon={<MessageCircle className="size-8" />} title="This conversation couldn't be loaded" body={(q.error as Error)?.message ?? "It may have been deleted."} />
      </Panel>
    );

  const d = q.data;
  const togglePanel = () => {
    localStorage.setItem(PANEL_KEY, panel ? "closed" : "open");
    setPanel(!panel);
  };
  const openCopilot = () => {
    if (side === "copilot" && panel && xl) {
      setSide("details");
      return;
    }
    setSide("copilot");
    if (xl && !panel) togglePanel();
    if (!xl) setSheetOpen(true);
  };
  const onSent = (msg: Message) =>
    qc.setQueryData<ConversationDetail>(inboxKeys.conversation(id), (old) => (old && !old.messages.some((m) => m.id === msg.id) ? { ...old, messages: [...old.messages, msg] } : old));

  return (
    <>
      <Panel aria-label="Conversation" className="flex-1">
        <Header d={d} panelOpen={panel} onTogglePanel={togglePanel} onCopilot={copilotOn ? openCopilot : undefined} copilotOpen={copilotOn && side === "copilot" && (panel || !xl)} />
        {d.conversation.spam && <SpamBanner d={d} />}
        <Thread d={d} contactTyping={contactTyping} />
        {agentTyping && <p className="px-6 pb-1 text-xs text-muted">{agentTyping} is typing a reply…</p>}
        <AgentBanner d={d} />
        <Composer key={id} conversation={d} onSent={onSent} />
      </Panel>
      {/* Beside the thread on wide screens; below xl a sheet opened from the header. */}
      {(panel || !xl) && <ContactPanel d={d} tab={copilotOn ? side : "details"} onTab={copilotOn ? setSide : undefined} />}
    </>
  );
}

/* ───────────── Header ───────────── */

function Header({ d, panelOpen, onTogglePanel, onCopilot, copilotOpen }: { d: ConversationDetail; panelOpen: boolean; onTogglePanel: () => void; onCopilot?: () => void; copilotOpen?: boolean }) {
  const c = d.conversation;
  const navigate = useNavigate();
  const location = useLocation();
  const { view } = useParams();
  const me = useMe();
  const block = useBlockSender(d);
  const [postOpen, setPostOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [trackerOpen, setTrackerOpen] = useState(false);
  const ticket = c.ticket;
  const tracker = ticket?.category === "tracker";
  const patch = useConversationPatch(c.id);
  const ai = useAiStatus();
  const summarize = useSummarize(d);
  const canSummarize = Boolean(ai.data?.features.summarize) && d.messages.some((m) => m.author.type !== "system");

  const snooze = (until: Date) => {
    patch.mutate({ status: "snoozed", snoozedUntil: until.toISOString() }, { onSuccess: () => toast.ok(`Snoozed until ${format(until, "EEE d MMM, H:mm")}`) });
  };
  const ChannelIcon = c.channel === "email" ? Mail : MessageCircle;
  const assigneeName = d.assignee ? (d.assignee.id === me.data?.user?.id ? "You" : d.assignee.name) : "Unassigned";
  const md = useBreakpoint("md");
  const { setSheetOpen } = useModuleLayout();

  // Convert, create, spam: the overflow menu on wide screens, the end of "Actions" on phones.
  const moreItems = (close: () => void) => (
    <>
      {canSummarize && (
        <MenuItem onClick={() => { close(); summarize.mutate(); }}>
          <Sparkles /> Summarize with AI
        </MenuItem>
      )}
      {!ticket && (
        <MenuItem onClick={() => { close(); setConvertOpen(true); }}>
          <Ticket /> Convert to ticket
        </MenuItem>
      )}
      {d.contact && ticket?.category !== "back_office" && (
        <>
          <MenuItem onClick={() => { close(); navigate(`/admin/inbox/new-ticket?linked=${c.id}`); }}>
            <TicketPlus /> Create back-office ticket
          </MenuItem>
          <MenuItem onClick={() => { close(); setTrackerOpen(true); }}>
            <Bug /> Link to tracker
          </MenuItem>
        </>
      )}
      {d.contact && (
        <MenuItem onClick={() => { close(); setPostOpen(true); }}>
          <Lightbulb /> Create feedback post
        </MenuItem>
      )}
      {tracker ? null : c.spam ? (
        <>
          <MenuItem onClick={() => { close(); patch.mutate({ spam: false }, { onSuccess: () => toast.ok("Moved back to the inbox") }); }}>
            <ShieldCheck /> Not spam
          </MenuItem>
          {d.contact && !d.contact.blocked && (
            <MenuItem danger onClick={() => { close(); block.mutate(); }}>
              <Ban /> Block sender
            </MenuItem>
          )}
        </>
      ) : (
        <MenuItem onClick={() => { close(); patch.mutate({ spam: true }, { onSuccess: () => toast.ok("Marked as spam") }); }}>
          <ShieldAlert /> Mark as spam
        </MenuItem>
      )}
    </>
  );

  const phoneActions = (
    <Menu
      align="right"
      panelClassName="w-64"
      trigger={(toggle) => (
        <Button size="sm" onClick={toggle} aria-haspopup="menu">
          Actions
        </Button>
      )}
    >
      {(close) => (
        <>
          {!c.spam &&
            (c.status === "closed" ? (
              <MenuItem onClick={() => { close(); patch.mutate({ status: "open" }); }}>
                <RotateCcw /> Reopen
              </MenuItem>
            ) : (
              <MenuItem onClick={() => { close(); patch.mutate({ status: "closed" }, { onSuccess: () => toast.ok("Conversation closed") }); }}>
                <CheckCircle2 /> Close
              </MenuItem>
            ))}
          {c.assigneeId !== me.data?.user?.id ? (
            <MenuItem onClick={() => { close(); patch.mutate({ assigneeId: me.data?.user?.id ?? null }, { onSuccess: () => toast.ok("Assigned to you") }); }}>
              <UserPlus /> Assign to me
            </MenuItem>
          ) : (
            <MenuItem onClick={() => { close(); patch.mutate({ assigneeId: null }); }}>
              <UserMinus /> Unassign
            </MenuItem>
          )}
          <MenuItem onClick={() => { close(); setSheetOpen(true); }}>
            <PanelRightOpen /> Assignee, tags and details
          </MenuItem>
          {onCopilot && (
            <MenuItem onClick={() => { close(); onCopilot(); }}>
              <Sparkles /> Ask Copilot
            </MenuItem>
          )}
          <MenuItem onClick={() => { close(); patch.mutate({ priority: !c.priority }); }}>
            <Flag className={cx(c.priority && "fill-brass text-brass")} /> {c.priority ? "Remove priority" : "Mark as priority"}
          </MenuItem>
          {c.status !== "closed" && (
            <>
              <MenuLabel separated>Snooze</MenuLabel>
              {snoozePresets().map((p) => (
                <MenuItem key={p.label} onClick={() => { close(); snooze(p.until); }}>
                  <Clock /> <span className="flex-1">{p.label}</span>
                  <span className="text-xs text-muted">{format(p.until, "EEE H:mm")}</span>
                </MenuItem>
              ))}
              {c.status === "snoozed" && <MenuItem onClick={() => { close(); patch.mutate({ status: "open" }); }}>Unsnooze now</MenuItem>}
            </>
          )}
          <MenuSeparator />
          {moreItems(close)}
        </>
      )}
    </Menu>
  );

  return (
    <>
      <PanelHeader
        navToggle={false}
        back={{ to: `/admin/inbox/${view ?? "mine"}${location.search}`, label: "Back to conversations" }}
        backBelow="lg"
        title={
          <span className="flex min-w-0 items-center gap-2">
            {ticket && <span aria-hidden>{ticket.type?.icon ?? "🎫"}</span>}
            <span className="truncate">{ticket ? ticket.title : d.contact?.displayName}</span>
            <span className="shrink-0 text-xs font-normal tracking-normal text-faint">#{c.number}</span>
            {c.priority && <Flag className="size-4 shrink-0 fill-brass text-brass" aria-label="Priority" />}
          </span>
        }
        subtitleClip={false}
        subtitle={
          <span className="flex min-w-0 items-center gap-1.5">
            {ticket && <TicketStatePicker d={d} compact />}
            <ChannelIcon className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">
              {(ticket
                ? [ticket.type?.name ?? "Ticket", ticket.category === "back_office" ? "Back-office" : tracker ? `Tracker · ${d.trackerLinks.length} linked` : null, d.contact?.displayName]
                : [c.subject || (c.channel === "email" ? "Email" : "Chat")]
              ).filter(Boolean).join(" · ")}
            </span>
            {d.tags.map((t) => (
              <TagPill key={t.id} tag={t} />
            ))}
          </span>
        }
        detailsToggle={md}
        actions={
          !md ? phoneActions : <>
            <div className="flex items-center gap-0.5">
              <AssigneeMenu
                d={d}
                trigger={(toggle) => (
                  <IconButton label={`Assignee: ${assigneeName}${d.team ? ` · ${d.team.name}` : ""}`} onClick={toggle}>
                    {d.assignee ? <Avatar name={d.assignee.name} src={d.assignee.avatarUrl} size={24} /> : <UserPlus />}
                  </IconButton>
                )}
              />

              <IconButton
                label={c.priority ? "Remove priority" : "Mark as priority"}
                aria-pressed={c.priority}
                onClick={() => patch.mutate({ priority: !c.priority })}
                className={cx(c.priority && "text-brass hover:text-brass")}
              >
                <Flag className={cx(c.priority && "fill-brass")} />
              </IconButton>

              <TagMenu
                d={d}
                trigger={(toggle) => (
                  <IconButton label="Tags" onClick={toggle}>
                    <TagIcon />
                  </IconButton>
                )}
              />

              {c.status !== "closed" && (
                <Menu
                  align="right"
                  trigger={(toggle) => (
                    <IconButton label={c.status === "snoozed" ? "Change snooze" : "Snooze"} onClick={toggle} className={cx(c.status === "snoozed" && "text-pine hover:text-pine")}>
                      <Clock />
                    </IconButton>
                  )}
                >
                  {(close) => (
                    <>
                      {c.status === "snoozed" && c.snoozedUntil && <p className="px-2.5 pt-1.5 pb-1 text-xs text-muted">Snoozed until {format(new Date(c.snoozedUntil), "EEE d MMM, H:mm")}</p>}
                      {snoozePresets().map((s) => (
                        <MenuItem key={s.label} onClick={() => { close(); snooze(s.until); }}>
                          <span className="flex-1">{s.label}</span>
                          <span className="text-xs text-muted">{format(s.until, "EEE H:mm")}</span>
                        </MenuItem>
                      ))}
                      <CustomSnooze onPick={(d) => { close(); snooze(d); }} />
                      {c.status === "snoozed" && <MenuItem onClick={() => { close(); patch.mutate({ status: "open" }); }}>Unsnooze now</MenuItem>}
                    </>
                  )}
                </Menu>
              )}

              <Menu
                align="right"
                trigger={(toggle) => (
                  <IconButton label="More actions" onClick={toggle}>
                    <MoreHorizontal />
                  </IconButton>
                )}
              >
                {(close) => moreItems(close)}
              </Menu>
            </div>

            {c.spam ? null : c.status === "closed" ? (
              <Button size="sm" onClick={() => patch.mutate({ status: "open" })} loading={patch.isPending}>
                <RotateCcw /> Reopen
              </Button>
            ) : (
              <Button size="sm" variant="primary" onClick={() => patch.mutate({ status: "closed" }, { onSuccess: () => toast.ok("Conversation closed") })} loading={patch.isPending}>
                <CheckCircle2 /> Close
              </Button>
            )}

            {onCopilot && (
              <IconButton label="Copilot" aria-pressed={copilotOpen} onClick={onCopilot} className={cx(copilotOpen && "bg-pine-wash text-pine hover:text-pine")}>
                <Sparkles />
              </IconButton>
            )}
            <IconButton label={panelOpen ? "Hide details" : "Show details"} onClick={onTogglePanel} className="hidden xl:inline-flex">
              {panelOpen ? <PanelRightClose /> : <PanelRightOpen />}
            </IconButton>
          </>
        }
      />

      <CreatePostModal open={postOpen} onClose={() => setPostOpen(false)} d={d} />
      <ConvertToTicketModal open={convertOpen} onClose={() => setConvertOpen(false)} d={d} />
      {trackerOpen && <LinkTrackerModal d={d} onClose={() => setTrackerOpen(false)} />}
    </>
  );
}

function useBlockSender(d: ConversationDetail) {
  const invalidate = useInvalidateInbox();
  return useMutation({
    mutationFn: () => api.patch(`/contacts/${d.contact?.id}`, { blocked: true }),
    onSuccess: () => {
      invalidate(d.conversation.id);
      toast.ok(`Blocked ${d.contact?.displayName ?? "the sender"}. Their messages and emails will be ignored.`);
    },
    onError: (e) => toast.error((e as Error).message),
  });
}

/** Shown on spam conversations: undo, or block the sender for good. */
function SpamBanner({ d }: { d: ConversationDetail }) {
  const invalidate = useInvalidateInbox();
  const block = useBlockSender(d);
  const notSpam = useMutation({
    mutationFn: () => api.patch(`/inbox/conversations/${d.conversation.id}`, { spam: false }),
    onSuccess: () => {
      invalidate(d.conversation.id);
      toast.ok("Moved back to the inbox");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <div className="shrink-0 px-4 pt-3">
      <Callout
        tone="danger"
        icon={<ShieldAlert />}
        action={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => notSpam.mutate()} loading={notSpam.isPending}>
              <ShieldCheck /> Not spam
            </Button>
            {d.contact && !d.contact.blocked && (
              <Button size="sm" variant="danger" onClick={() => block.mutate()} loading={block.isPending}>
                <Ban /> Block sender
              </Button>
            )}
          </div>
        }
      >
        Marked as spam. It's closed and hidden from your inbox{d.contact?.blocked ? `, and ${d.contact.displayName} is blocked` : ""}.
      </Callout>
    </div>
  );
}

/** Last item of the snooze menu: expands in place to a date-and-time field (Intercom keeps this in the dropdown too). */
function CustomSnooze({ onPick }: { onPick: (d: Date) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(() => format(new Date(Date.now() + 86400_000), "yyyy-MM-dd'T'09:00"));
  const date = value ? new Date(value) : null;
  const valid = !!date && !Number.isNaN(date.getTime()) && date.getTime() > Date.now();
  if (!open) return <MenuItem onClick={() => setOpen(true)}>Pick a date and time…</MenuItem>;
  return (
    <form
      className="space-y-2 px-2.5 pt-1.5 pb-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && date) onPick(date);
      }}
    >
      <label className="block text-xs font-medium text-muted">
        Snooze until
        <Input autoFocus type="datetime-local" className="mt-1 h-8 text-[13px]" value={value} min={format(new Date(), "yyyy-MM-dd'T'HH:mm")} onChange={(e) => setValue(e.target.value)} />
      </label>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] leading-snug text-muted">Back sooner if they reply.</span>
        <Button type="submit" size="sm" variant="primary" disabled={!valid}>Snooze</Button>
      </div>
    </form>
  );
}

/* ───────────── Thread ───────────── */

function Thread({ d, contactTyping }: { d: ConversationDetail; contactTyping: boolean }) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const msgs = d.messages;

  // Last agent reply the contact can see, for the "Seen" receipt.
  const lastAgentReply = useMemo(() => msgs.findLast((m) => (m.author.type === "agent" || m.author.type === "bot") && !m.isNote), [msgs]);
  const seen = lastAgentReply && d.contactLastReadAt && new Date(d.contactLastReadAt) >= new Date(lastAgentReply.createdAt);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [msgs.length, contactTyping]);
  useLayoutEffect(() => {
    stick.current = true;
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [d.conversation.id]);

  return (
    <div
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      className="min-h-0 flex-1 overflow-y-auto px-6 py-5"
      aria-live="polite"
    >
      <div className="mx-auto max-w-4xl space-y-3">
        {msgs.map((m, i) => {
          const prev = msgs[i - 1];
          const newDay = !prev || !isSameDay(new Date(prev.createdAt), new Date(m.createdAt));
          const grouped = !newDay && prev && prev.author.type === m.author.type && prev.author.id === m.author.id && prev.isNote === m.isNote && new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < 5 * 60_000;
          return (
            <Fragment key={m.id}>
              {newDay && (
                <div className="flex items-center gap-3 py-2 text-xs text-muted">
                  <span className="h-px flex-1 bg-line" />
                  {dayLabel(m.createdAt)}
                  <span className="h-px flex-1 bg-line" />
                </div>
              )}
              <MessageItem m={m} grouped={!!grouped} />
              {m.id === lastAgentReply?.id && seen && <p className="-mt-2 pr-10 text-right text-[11px] text-muted">Seen</p>}
            </Fragment>
          );
        })}
        {contactTyping && d.contact && (
          <div className="flex items-end gap-2.5">
            <Avatar name={d.contact.displayName} src={d.contact.avatarUrl} size={28} />
            <div className="rounded-2xl rounded-bl-md border border-line bg-card px-3.5 py-3" aria-label={`${d.contact.displayName} is typing`}>
              <span className="flex gap-1">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="size-1.5 animate-bounce rounded-full bg-faint" style={{ animationDelay: `${i * 140}ms` }} />
                ))}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function systemText(m: Message) {
  const e = m.event ?? {};
  const actor = e.actorName ?? null;
  const when = (v: unknown) => (v ? format(new Date(String(v)), "EEE d MMM, H:mm") : "later");
  switch (e.kind) {
    case "assigned":
      if (e.roundRobin) return `Round-robin assigned this to ${e.assigneeName ?? "a teammate"}${e.teamName ? ` in ${String(e.teamName)}` : ""}`;
      return actor && actor === e.assigneeName ? `${actor} assigned this to themselves` : `${actor ?? "Someone"} assigned this to ${e.assigneeName ?? "a teammate"}`;
    case "team_assigned":
      return `${actor ?? "Someone"} assigned this to ${String(e.teamName ?? "a team")}`;
    case "team_unassigned":
      return `${actor ?? "Someone"} removed this from ${String(e.teamName ?? "its team")}`;
    case "marked_spam":
      return `${actor ?? "Someone"} marked this as spam`;
    case "unmarked_spam":
      return `${actor ?? "Someone"} marked this as not spam`;
    case "unassigned":
      return `${actor ?? "Someone"} unassigned this conversation`;
    case "closed":
      return actor ? `Closed by ${actor}` : "Conversation closed";
    case "reopened":
      return actor ? `Reopened by ${actor}` : "Snooze ended — conversation reopened";
    case "snoozed":
      return `${actor ? `${actor} snoozed this` : "Snoozed"} until ${when(e.until)}`;
    case "prioritized":
      return `${actor ?? "Someone"} marked this as priority`;
    case "deprioritized":
      return `${actor ?? "Someone"} removed priority`;
    case "ticket_created":
      return `${actor ? `${actor} ${e.converted ? "converted this to" : "created"}` : "Customer created"} a ${String(e.typeName ?? "ticket")} ticket: ${String(e.title ?? "")}`;
    case "ticket_state": {
      const to = e.label ? String(e.label) : (TICKET_STATES.find((x) => x.id === e.to)?.label ?? String(e.to));
      return actor ? `${actor} moved the ticket to ${to}` : `Ticket moved to ${to} after the customer replied`;
    }
    case "ticket_linked":
      return `${actor ?? "Someone"} created back-office ticket #${String(e.number)}: ${String(e.title ?? "")}`;
    case "tracker_linked":
      return `${actor ?? "Someone"} linked this to tracker #${String(e.number)}: ${String(e.title ?? "")}`;
    case "tracker_unlinked":
      return `${actor ?? "Someone"} unlinked this from tracker #${String(e.number)}`;
    case "tracker_link_added":
      return `${actor ?? "Someone"} linked conversation #${String(e.number)}${e.contactName ? ` with ${String(e.contactName)}` : ""}`;
    case "tracker_link_removed":
      return `${actor ?? "Someone"} unlinked conversation #${String(e.number)}`;
    case "tracker_state":
      return `Tracker #${String(e.number)} moved to ${String(e.label ?? e.to)}${e.title ? `: ${String(e.title)}` : ""}`;
    default:
      return m.body || String(e.kind ?? "Update");
  }
}

function MessageItem({ m, grouped }: { m: Message; grouped: boolean }) {
  const time = format(new Date(m.createdAt), "H:mm");
  if (m.author.type === "system") {
    return (
      <p className="py-1 text-center text-xs text-muted">
        {systemText(m)} <span className="text-faint">· {time}</span>
      </p>
    );
  }
  const fromContact = m.author.type === "contact";
  const note = m.isNote;
  return (
    <div className={cx("flex items-end gap-2.5", !fromContact && "flex-row-reverse", grouped && "-mt-1.5")}>
      <div className="w-7 shrink-0">{!grouped && (m.author.ai ? <AgentAvatar name={m.author.name} src={m.author.avatarUrl} size={28} /> : <Avatar name={m.author.name} src={m.author.avatarUrl} size={28} />)}</div>
      <div className={cx("flex max-w-[78%] min-w-0 flex-col", fromContact ? "items-start" : "items-end")}>
        {!grouped && (
          <p className="mb-1 px-1 text-[11px] text-muted">
            {note ? <span className="font-medium text-note-ink">{m.author.name} added a note</span> : m.author.name}
            {m.author.ai && <span className="ml-1 rounded bg-pine-wash px-1 py-px text-[10px] font-semibold tracking-wide text-pine">AI</span>}
            <span className="text-faint"> · {time}</span>
            {m.channel === "email" && <span className="text-faint"> · via email</span>}
          </p>
        )}
        <div
          className={cx(
            "min-w-0 rounded-2xl px-3.5 py-2.5 text-sm",
            note
              ? "rounded-br-md border border-note-line bg-note text-ink"
              : fromContact
                ? "rounded-bl-md border border-line bg-card text-ink"
                : "rounded-br-md bg-pine text-on-pine [&_.prose-ink_a]:text-on-pine [&_.prose-ink_code]:bg-white/15 [&_.prose-ink_blockquote]:border-white/40 [&_.prose-ink_blockquote]:text-white/85",
          )}
        >
          {m.body && <Markdown source={highlightMentions(m.body, note)} />}
          {m.attachments.length > 0 && <Attachments items={m.attachments} dark={!fromContact && !note} spaced={!!m.body} />}
        </div>
        {m.quickReplies && m.quickReplies.length > 0 && (
          <div className="mt-1.5 flex flex-wrap justify-end gap-1.5" aria-label="Reply buttons sent">
            {m.quickReplies.map((q) => (
              <span key={q} className="rounded-full border border-pine/40 bg-card px-2.5 py-0.5 text-xs text-pine">{q}</span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Bold @Name mentions in notes. */
const highlightMentions = (body: string, note: boolean) => (note ? body.replace(/(^|\s)@([\p{L}][\p{L}'-]*(?: [\p{Lu}][\p{L}'-]*)?)/gu, "$1**@$2**") : body);

function Attachments({ items, dark, spaced }: { items: Message["attachments"]; dark: boolean; spaced: boolean }) {
  const images = items.filter((a) => a.contentType.startsWith("image/") && a.contentType !== "image/svg+xml");
  const files = items.filter((a) => !images.includes(a));
  return (
    <div className={cx("space-y-2", spaced && "mt-2")}>
      {images.map((a) => (
        <a key={a.id} href={a.url} target="_blank" rel="noreferrer" className="block">
          <img src={a.url} alt={a.filename} className="max-h-72 max-w-full rounded-lg object-contain" loading="lazy" />
        </a>
      ))}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {files.map((a) => (
            <a
              key={a.id}
              href={a.url}
              target="_blank"
              rel="noreferrer"
              className={cx("inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs", dark ? "bg-white/15 text-white hover:bg-white/25" : "border border-line bg-paper text-ink-2 hover:bg-card")}
            >
              <FileText className="size-3.5 shrink-0" />
              <span className="truncate">{a.filename}</span>
              <span className="shrink-0 opacity-70">{formatSize(a.size)}</span>
              <Download className="size-3 shrink-0 opacity-70" />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export const formatSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
