import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ExternalLink, Link2, Mail, MessageCircle, MessageSquareText, MessagesSquare, Plus, SlidersHorizontal, Sparkles, Tag as TagIcon, UserRound, Users, X } from "lucide-react";
import { api } from "@/lib/api";
import { ago, dateTime, short } from "@/lib/format";
import { useMe } from "@/lib/session";
import { Avatar, Badge, IconButton, Input, cx, toast } from "@/components/ui";
import { DetailRow, DetailSection, DetailsSidebar, StatusPill } from "@/components/kit";
import { AssigneeMenu, TagMenu, TagPill } from "./actions";
import { inboxKeys } from "./hooks";
import type { ContactFull, ConversationDetail } from "./types";
import { LinkedPanel, TicketPanel } from "./tickets";
import { TrackerLinksPanel, TrackersPanel } from "./trackers";
import { IssueLinks } from "../integrations/issues/IssueLinks";
import { ContactCompanies } from "../companies/ContactCompanies";
import { CopilotPanel } from "./ai";
import { RecentEvents } from "../contacts/ContactEvents";

/** Best-effort "Chrome 131 on macOS" from a user agent string. */
export function describeUserAgent(ua: string | null | undefined) {
  if (!ua) return null;
  const browser =
    /Edg\/(\d+)/.exec(ua)?.[1] ? `Edge ${/Edg\/(\d+)/.exec(ua)![1]}`
    : /OPR\/(\d+)/.exec(ua) ? `Opera ${/OPR\/(\d+)/.exec(ua)![1]}`
    : /Firefox\/(\d+)/.exec(ua) ? `Firefox ${/Firefox\/(\d+)/.exec(ua)![1]}`
    : /Chrome\/(\d+)/.exec(ua) ? `Chrome ${/Chrome\/(\d+)/.exec(ua)![1]}`
    : /Version\/(\d+)[\d.]* .*Safari/.exec(ua) ? `Safari ${/Version\/(\d+)/.exec(ua)![1]}`
    : "Unknown browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : null;
  return os ? `${browser} on ${os}` : browser;
}

export const attrValue = (v: unknown) => (v === null || v === undefined ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Small heading inside a DetailSection that groups a few rows (e.g. "Issues" under Links). */
export function DetailSubheading({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-7 items-center justify-between gap-2">
      <span className="text-[13px] text-muted">{children}</span>
      {action}
    </div>
  );
}

/** Clickable value in a DetailRow that opens a menu (assignee, team). */
function ValueButton({ onClick, children, label }: { onClick: () => void; children: ReactNode; label: string }) {
  return (
    <button onClick={onClick} aria-label={label} className="-mx-1.5 -my-0.5 inline-flex max-w-[10.5rem] items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left hover:bg-ink/5">
      {children}
      <ChevronDown className="size-3.5 shrink-0 text-muted" />
    </button>
  );
}

function useSaveContact(d: ConversationDetail) {
  const qc = useQueryClient();
  return async (patch: Partial<Pick<ContactFull, "name" | "email" | "attributes">>) => {
    if (!d.contact) return;
    try {
      await api.patch(`/contacts/${d.contact.id}`, patch);
      void qc.invalidateQueries({ queryKey: inboxKeys.conversation(d.conversation.id) });
      void qc.invalidateQueries({ queryKey: inboxKeys.list });
      void qc.invalidateQueries({ queryKey: ["contacts"] });
    } catch (e) {
      toast.error((e as Error).message);
      throw e;
    }
  };
}

export type SideTab = "details" | "copilot";

/** "Details | Copilot" switch at the top of the side panel. */
function SideTabs({ value, onChange }: { value: SideTab; onChange: (t: SideTab) => void }) {
  return (
    <span role="tablist" className="-ml-1 flex items-center gap-1">
      {(["details", "copilot"] as const).map((t) => (
        <button
          key={t}
          role="tab"
          aria-selected={value === t}
          onClick={() => onChange(t)}
          className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[14px]", value === t ? "bg-ink/6 font-semibold text-ink" : "font-medium text-muted hover:text-ink")}
        >
          {t === "copilot" && <Sparkles className="size-3.5" />}
          {t === "details" ? "Details" : "Copilot"}
        </button>
      ))}
    </span>
  );
}

export function ContactPanel({ d, tab = "details", onTab }: { d: ConversationDetail; tab?: SideTab; onTab?: (t: SideTab) => void }) {
  const me = useMe();
  const ct = d.contact;
  const c = d.conversation;

  const save = useSaveContact(d);
  const title = onTab ? <SideTabs value={tab} onChange={onTab} /> : "Details";

  if (tab === "copilot")
    return (
      <DetailsSidebar title={title} className="h-full">
        <CopilotPanel d={d} />
      </DetailsSidebar>
    );

  return (
    <DetailsSidebar
      title={title}
      className="h-full"
      actions={
        ct && <Link to={`/admin/contacts/${ct.id}`} aria-label="Open contact profile" title="Open contact profile" className="inline-flex size-8 items-center justify-center rounded-full text-muted hover:bg-ink/5 hover:text-ink">
          <ExternalLink className="size-4" />
        </Link>
      }
    >
      {ct && <div aria-label="Contact" className="px-5 py-4">
        <div className="flex items-center gap-3">
          <Avatar name={ct.displayName} src={ct.avatarUrl} size={40} />
          <div className="min-w-0 flex-1">
            <EditableText value={ct.name ?? ""} placeholder="Add a name" label="Name" onSave={(v) => save({ name: v || null })} className="text-[15px] font-semibold" />
            <EditableText value={ct.email ?? ""} placeholder="Add an email" label="Email" type="email" onSave={(v) => save({ email: v || null })} className="text-[13px] text-muted" />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <Badge>{ct.kind === "user" ? "User" : "Lead"}</Badge>
          {ct.blocked && <StatusPill tone="danger">Blocked</StatusPill>}
          {ct.emailVerified && <StatusPill tone="success">Verified email</StatusPill>}
        </div>
      </div>}

      <dl className="px-5 py-3">
        <DetailRow label="Assignee">
          <AssigneeMenu
            d={d}
            show="people"
            align="right"
            trigger={(toggle) => (
              <ValueButton onClick={toggle} label="Change assignee">
                {d.assignee ? <Avatar name={d.assignee.name} src={d.assignee.avatarUrl} size={18} /> : <UserRound className="size-4 shrink-0 text-muted" />}
                <span className="truncate">{d.assignee ? (d.assignee.id === me.data?.user?.id ? "You" : d.assignee.name) : "Unassigned"}</span>
              </ValueButton>
            )}
          />
        </DetailRow>
        <DetailRow label="Team inbox">
          <AssigneeMenu
            d={d}
            show="teams"
            align="right"
            trigger={(toggle) => (
              <ValueButton onClick={toggle} label="Change team">
                {d.team ? <span aria-hidden className="w-4 shrink-0 text-center">{d.team.icon}</span> : <Users className="size-4 shrink-0 text-muted" />}
                <span className="truncate">{d.team?.name ?? "Unassigned"}</span>
              </ValueButton>
            )}
          />
        </DetailRow>
      </dl>

      <TicketPanel d={d} />

      {c.ticket?.category === "tracker" && <TrackerLinksPanel d={d} />}

      <DetailSection id="inbox:links" title="Links" icon={<Link2 />}>
        <LinkedPanel d={d} />
        <TrackersPanel d={d} />
        <IssueLinks target={{ conversationId: c.id }} variant="panel" />
      </DetailSection>

      <DetailSection id="inbox:conversation" title="Conversation attributes" icon={<MessageSquareText />}>
        <dl>
          <DetailRow label="Number">#{c.number}</DetailRow>
          <DetailRow label="Channel">{c.channel === "email" ? "Email" : c.channel === "portal" ? "Portal" : "Messenger"}</DetailRow>
          <DetailRow label="Started">{dateTime(c.createdAt)}</DetailRow>
          {c.firstResponseAt && <DetailRow label="First reply">{responseTime(c.createdAt, c.firstResponseAt)}</DetailRow>}
          {c.rating && (
            <DetailRow label="Rating">
              {"★".repeat(c.rating)}
              <span className="text-faint">{"★".repeat(5 - c.rating)}</span>
              {c.ratingRemark && <span className="block text-xs text-muted">“{c.ratingRemark}”</span>}
            </DetailRow>
          )}
        </dl>
      </DetailSection>

      {ct && <>
      <ContactCompanies contactId={ct.id} contactName={ct.displayName} />

      <DetailSection id="inbox:user" title="User data" icon={<UserRound />}>
        <dl>
          <DetailRow label="Last seen">{ct.lastSeenAt ? <span title={dateTime(ct.lastSeenAt)}>{ago(ct.lastSeenAt)}</span> : "Never"}</DetailRow>
          {ct.lastSeenUrl && (
            <DetailRow label="Page">
              <a href={ct.lastSeenUrl} target="_blank" rel="noreferrer" className="block truncate text-pine underline-offset-2 hover:underline" title={ct.lastSeenUrl}>
                {ct.lastSeenUrl.replace(/^https?:\/\//, "")}
              </a>
            </DetailRow>
          )}
          {ct.userAgent && <DetailRow label="Browser"><span title={ct.userAgent}>{describeUserAgent(ct.userAgent)}</span></DetailRow>}
          {ct.externalId && <DetailRow label="User ID"><span className="font-mono text-xs">{ct.externalId}</span></DetailRow>}
          <DetailRow label="First seen">{short(ct.createdAt) === "now" ? "Just now" : dateTime(ct.createdAt)}</DetailRow>
        </dl>
      </DetailSection>

      <DetailSection id="inbox:attributes" title="Custom attributes" icon={<SlidersHorizontal />}>
        <div className="space-y-2 pt-1">
          <Attributes attributes={ct.attributes} onSave={(attributes) => save({ attributes })} />
        </div>
      </DetailSection>

      <RecentEvents contactId={ct.id} />

      <DetailSection id="inbox:recent" title={`Recent conversations${d.otherConversations.length ? ` (${d.otherConversations.length})` : ""}`} icon={<MessagesSquare />}>
        {d.otherConversations.length ? (
          <ul className="-mx-2 space-y-0.5">
            {d.otherConversations.map((o) => (
              <li key={o.id}>
                <Link to={`/admin/inbox/all/${o.id}?status=${o.status}`} className="flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-ink/[0.04]">
                  {o.channel === "email" ? <Mail className="mt-0.5 size-3.5 shrink-0 text-faint" /> : <MessageCircle className="mt-0.5 size-3.5 shrink-0 text-faint" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-ink">{o.subject || o.preview || `Conversation #${o.number}`}</span>
                    <span className="text-xs text-muted capitalize">
                      {o.status} · {short(o.lastMessageAt)}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-muted">This is their first conversation.</p>
        )}
      </DetailSection>
      </>}

      <DetailSection
        id="inbox:tags"
        title="Tags"
        icon={<TagIcon />}
        action={
          <TagMenu
            d={d}
            trigger={(toggle) => (
              <IconButton label="Edit tags" size="sm" onClick={toggle}>
                <Plus />
              </IconButton>
            )}
          />
        }
      >
        {d.tags.length ? (
          <div className="flex flex-wrap gap-1.5">
            {d.tags.map((t) => (
              <TagPill key={t.id} tag={t} />
            ))}
          </div>
        ) : (
          <p className="text-[13px] text-muted">No tags yet.</p>
        )}
      </DetailSection>
    </DetailsSidebar>
  );
}

function responseTime(start: string, end: string) {
  const mins = Math.max(0, Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000));
  if (mins < 1) return "Under a minute";
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  return h < 48 ? `${h} h ${mins % 60} min` : `${Math.round(h / 24)} days`;
}

/** Click-to-edit single line text. */
export function EditableText({
  value,
  placeholder,
  label,
  onSave,
  className,
  inputClassName,
  type = "text",
  inputMode,
}: {
  value: string;
  placeholder: string;
  label: string;
  onSave: (v: string) => Promise<unknown>;
  className?: string;
  inputClassName?: string;
  type?: string;
  inputMode?: "text" | "numeric" | "decimal" | "url";
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  if (!editing)
    return (
      <button
        onClick={() => {
          setDraft(value);
          setEditing(true);
        }}
        className={cx("-mx-1 block max-w-full truncate rounded px-1 text-left hover:bg-ink/5", !value && "text-faint", className)}
        title={`Edit ${label.toLowerCase()}`}
      >
        {value || placeholder}
      </button>
    );
  const commit = async () => {
    if (draft.trim() === value) return setEditing(false);
    setSaving(true);
    try {
      await onSave(draft.trim());
      setEditing(false);
    } catch {
      /* toast shown by caller */
    } finally {
      setSaving(false);
    }
  };
  return (
    <Input
      autoFocus
      type={type}
      aria-label={label}
      value={draft}
      disabled={saving}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === "Enter") void commit();
        if (e.key === "Escape") {
          e.stopPropagation();
          setEditing(false);
        }
      }}
      inputMode={inputMode}
      className={cx("h-7 text-[13px]", inputClassName)}
    />
  );
}

/** Custom attributes: view, add, edit, remove. Values that look like numbers/booleans are stored as such. */
export function Attributes({ attributes, onSave }: { attributes: Record<string, unknown>; onSave: (a: Record<string, unknown>) => Promise<unknown> }) {
  const [adding, setAdding] = useState(false);
  const [key, setKey] = useState("");
  const [val, setVal] = useState("");
  const entries = Object.entries(attributes ?? {});
  const parse = (v: string): unknown => (v === "true" ? true : v === "false" ? false : v.trim() !== "" && !Number.isNaN(Number(v)) ? Number(v) : v);

  return (
    <>
      {entries.length === 0 && !adding && <p className="text-[13px] text-muted">No custom attributes yet.</p>}
      {entries.map(([k, v]) => (
        <div key={k} className="group grid grid-cols-[88px_1fr_auto] items-start gap-2 text-[13px]">
          <span className="truncate text-muted" title={k}>{k}</span>
          <EditableText value={attrValue(v)} placeholder="—" label={k} onSave={(nv) => onSave({ ...attributes, [k]: parse(nv) })} className="text-[13px]" />
          <button aria-label={`Remove ${k}`} className="invisible rounded p-0.5 text-faint group-hover:visible hover:text-danger" onClick={() => { const next = { ...attributes }; delete next[k]; void onSave(next); }}>
            <X className="size-3.5" />
          </button>
        </div>
      ))}
      {adding ? (
        <form
          className="flex gap-1.5"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!key.trim()) return;
            await onSave({ ...attributes, [key.trim()]: parse(val) }).catch(() => {});
            setKey("");
            setVal("");
            setAdding(false);
          }}
        >
          <Input autoFocus aria-label="Attribute name" placeholder="Name" value={key} onChange={(e) => setKey(e.target.value)} className="h-7 w-24 text-[13px]" />
          <Input aria-label="Attribute value" placeholder="Value" value={val} onChange={(e) => setVal(e.target.value)} className="h-7 min-w-0 flex-1 text-[13px]" />
          <button type="submit" className="rounded-md bg-pine px-2 text-xs font-medium text-on-pine">Add</button>
        </form>
      ) : (
        <button onClick={() => setAdding(true)} className="inline-flex items-center gap-1 text-[13px] text-muted hover:text-ink">
          <Plus className="size-3.5" /> Add attribute
        </button>
      )}
    </>
  );
}
