import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Bug, MessageCircle, Plus, Reply, Search, X } from "lucide-react";
import { api } from "@/lib/api";
import { Avatar, Button, ErrorText, IconButton, Input, Menu, MenuItem, MenuNote, Modal, Spinner, Textarea, cx, toast } from "@/components/ui";
import { DetailSection } from "@/components/kit";
import { DetailSubheading } from "./ContactPanel";
import { inboxKeys, useInvalidateInbox } from "./hooks";
import { TicketStateBadge, stateOptions } from "./tickets";
import type { ConversationDetail, ConversationItem } from "./types";

type TrackerHit = ConversationItem & { linkedCount: number };

const convTitle = (o: ConversationItem) => o.ticket?.title ?? o.subject ?? o.preview ?? `Conversation #${o.number}`;

/** Sidebar on a tracker: the conversations linked to it, with bulk actions for their customers. */
export function TrackerLinksPanel({ d }: { d: ConversationDetail }) {
  const links = d.trackerLinks;
  const tickets = links.filter((l) => l.ticket?.category === "customer");
  const [replying, setReplying] = useState(false);
  const invalidate = useInvalidateInbox();
  const move = useMutation({
    mutationFn: (state: string) => api.post<{ moved: number }>(`/inbox/trackers/${d.conversation.id}/linked/state`, { state }),
    onSuccess: (r) => {
      invalidate(d.conversation.id);
      toast.ok(r.moved ? `Moved ${r.moved} linked ${r.moved === 1 ? "ticket" : "tickets"}` : "Linked tickets were already there");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const unlink = useUnlink();
  const options = stateOptions(null);

  return (
    <DetailSection id="inbox:tracker-links" title={`Linked conversations${links.length ? ` (${links.length})` : ""}`} icon={<MessageCircle />}>
      {links.length ? (
        <ul className="-mx-2 space-y-0.5">
          {links.map((o) => (
            <li key={o.id} className="group/link flex items-start gap-1 rounded-lg hover:bg-ink/[0.04]">
              <Link to={`/admin/inbox/all/${o.id}?status=${o.status}`} className="flex min-w-0 flex-1 items-start gap-2 px-2 py-1.5">
                <Avatar name={o.contact?.displayName} src={o.contact?.avatarUrl} size={20} className="mt-0.5" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-ink">{o.contact?.displayName ?? "Unknown"}</span>
                  <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                    <span className="shrink-0">#{o.number}</span>
                    {o.ticket ? <TicketStateBadge state={o.ticket.state} label={o.ticket.stateLabel} /> : <span className="capitalize">{o.status}</span>}
                    <span className="truncate">{convTitle(o)}</span>
                  </span>
                </span>
              </Link>
              <IconButton
                size="sm"
                label={`Unlink #${o.number}`}
                className="mt-1 mr-1 opacity-0 group-hover/link:opacity-100 focus-visible:opacity-100 max-md:opacity-100"
                onClick={() => unlink.mutate({ conversationId: o.id, trackerId: d.conversation.id })}
              >
                <X />
              </IconButton>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-muted">Nothing linked yet. Open a customer conversation and choose “Link to tracker”, so you can update everyone at once.</p>
      )}
      {links.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-2 pb-1">
          <Button size="sm" variant="outline" onClick={() => setReplying(true)}>
            <Reply /> Reply to all
          </Button>
          {tickets.length > 0 && (
            <Menu
              align="right"
              trigger={(toggle) => (
                <Button size="sm" variant="outline" onClick={toggle} loading={move.isPending}>
                  Move tickets…
                </Button>
              )}
            >
              {(close) => (
                <div className="w-60">
                  {options.map((s) => (
                    <MenuItem key={s.id} onClick={() => { close(); move.mutate(s.id); }}>
                      <span className="size-2 rounded-full" style={{ background: s.color }} />
                      <span className="flex-1">{s.label}</span>
                    </MenuItem>
                  ))}
                  <MenuNote>Moves the {tickets.length} linked customer {tickets.length === 1 ? "ticket" : "tickets"}. Each customer sees it in their messenger.</MenuNote>
                </div>
              )}
            </Menu>
          )}
        </div>
      )}
      {replying && <ReplyToLinkedModal d={d} onClose={() => setReplying(false)} />}
    </DetailSection>
  );
}

function ReplyToLinkedModal({ d, onClose }: { d: ConversationDetail; onClose: () => void }) {
  const [body, setBody] = useState("");
  const [close, setClose] = useState(false);
  const invalidate = useInvalidateInbox();
  const count = d.trackerLinks.filter((l) => l.contact).length;
  const send = useMutation({
    mutationFn: () => api.post<{ sent: number }>(`/inbox/trackers/${d.conversation.id}/linked/reply`, { body: body.trim(), close }),
    onSuccess: (r) => {
      invalidate(d.conversation.id);
      toast.ok(`Replied in ${r.sent} ${r.sent === 1 ? "conversation" : "conversations"}`);
      onClose();
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Reply to all linked customers"
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!body.trim()} loading={send.isPending} onClick={() => send.mutate()}>
            Send to {count} {count === 1 ? "customer" : "customers"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[13px] text-muted">Each customer gets this as a reply in their own conversation, by email or in the messenger as usual.</p>
        <Textarea autoFocus rows={6} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Good news: this is fixed…" aria-label="Reply" />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={close} onChange={(e) => setClose(e.target.checked)} className="size-4 accent-[var(--color-pine)]" />
          Close the conversations after sending
        </label>
        <ErrorText error={send.error} />
      </div>
    </Modal>
  );
}

function useUnlink() {
  const invalidate = useInvalidateInbox();
  return useMutation({
    mutationFn: ({ conversationId, trackerId }: { conversationId: string; trackerId: string }) => api.delete(`/inbox/conversations/${conversationId}/trackers/${trackerId}`),
    onSuccess: (_r, v) => {
      invalidate(v.conversationId);
      invalidate(v.trackerId);
      toast.ok("Unlinked");
    },
    onError: (e) => toast.error((e as Error).message),
  });
}

/** In a customer conversation's Links section: the trackers it's linked to. */
export function TrackersPanel({ d }: { d: ConversationDetail }) {
  const [open, setOpen] = useState(false);
  const unlink = useUnlink();
  if (!d.contact || d.conversation.ticket?.category === "tracker" || d.conversation.ticket?.category === "back_office") return null;
  return (
    <div className="pb-2">
      <DetailSubheading
        action={
          <IconButton size="sm" label="Link to tracker" onClick={() => setOpen(true)}>
            <Plus />
          </IconButton>
        }
      >
        Trackers
      </DetailSubheading>
      {d.trackers.length ? (
        <ul className="-mx-2 space-y-0.5">
          {d.trackers.map((t) => (
            <li key={t.id} className="group/link flex items-start gap-1 rounded-lg hover:bg-ink/[0.04]">
              <Link to={`/admin/inbox/trackers/${t.id}`} className="flex min-w-0 flex-1 items-start gap-2 px-2 py-1.5">
                <span aria-hidden className="mt-px w-3.5 shrink-0 text-center text-[13px] leading-5">{t.ticket?.type?.icon ?? "🐞"}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-ink">{convTitle(t)}</span>
                  <span className="flex items-center gap-1.5 text-xs text-muted">
                    #{t.number} {t.ticket && <TicketStateBadge state={t.ticket.state} label={t.ticket.stateLabel} />}
                  </span>
                </span>
              </Link>
              <IconButton
                size="sm"
                label={`Unlink from #${t.number}`}
                className="mt-1 mr-1 opacity-0 group-hover/link:opacity-100 focus-visible:opacity-100 max-md:opacity-100"
                onClick={() => unlink.mutate({ conversationId: d.conversation.id, trackerId: t.id })}
              >
                <X />
              </IconButton>
            </li>
          ))}
        </ul>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className="text-[13px] text-muted hover:text-ink">
          Link to a tracker to follow a known issue
        </button>
      )}
      {open && <LinkTrackerModal d={d} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** Pick a tracker to link this conversation to, or start a new one. */
export function LinkTrackerModal({ d, onClose }: { d: ConversationDetail; onClose: () => void }) {
  const [q, setQ] = useState("");
  const navigate = useNavigate();
  const invalidate = useInvalidateInbox();
  const term = q.trim();
  const list = useQuery({
    queryKey: [...inboxKeys.list, "trackers-picker", term],
    queryFn: () => api.get<{ trackers: TrackerHit[] }>(`/inbox/trackers${term ? `?q=${encodeURIComponent(term)}` : ""}`),
    select: (r) => r.trackers,
  });
  const already = new Set(d.trackers.map((t) => t.id));
  const link = useMutation({
    mutationFn: (trackerId: string) => api.post(`/inbox/conversations/${d.conversation.id}/trackers`, { trackerId }),
    onSuccess: (_r, trackerId) => {
      invalidate(d.conversation.id);
      invalidate(trackerId);
      toast.ok("Linked to tracker");
      onClose();
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Link to tracker"
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="outline" onClick={() => navigate(`/admin/inbox/new-ticket?linked=${d.conversation.id}&kind=tracker`)}>
            <Plus /> New tracker
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[13px] text-muted">Group reports of the same issue. When the tracker moves, you can update every linked customer at once.</p>
        <label className="flex h-9 items-center gap-2 rounded-lg border border-line-2 px-3 focus-within:border-pine focus-within:ring-2 focus-within:ring-pine/20">
          <Search className="size-4 shrink-0 text-muted" />
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search trackers by title or number" aria-label="Search trackers" className="h-8 border-0 px-0 shadow-none focus:ring-0" />
        </label>
        <div className="max-h-80 overflow-y-auto">
          {list.isLoading ? (
            <div className="flex justify-center py-6"><Spinner /></div>
          ) : list.data?.length ? (
            <ul className="space-y-0.5">
              {list.data.map((t) => {
                const linked = already.has(t.id);
                return (
                  <li key={t.id}>
                    <button
                      type="button"
                      disabled={linked || link.isPending}
                      onClick={() => link.mutate(t.id)}
                      className={cx("flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left", linked ? "opacity-60" : "hover:bg-ink/[0.04]")}
                    >
                      <span aria-hidden className="text-base leading-5">{t.ticket?.type?.icon ?? "🐞"}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-ink">{convTitle(t)}</span>
                        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                          #{t.number}
                          {t.ticket && <TicketStateBadge state={t.ticket.state} label={t.ticket.stateLabel} />}
                          <span>{t.linkedCount} linked</span>
                          {linked && <span className="text-pine">· Already linked</span>}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="flex flex-col items-center gap-1 py-6 text-center text-[13px] text-muted">
              <Bug className="size-5 text-faint" />
              {term ? "No trackers match." : "No trackers yet."} Start one with “New tracker”.
            </div>
          )}
        </div>
        <ErrorText error={link.error} />
      </div>
    </Modal>
  );
}
