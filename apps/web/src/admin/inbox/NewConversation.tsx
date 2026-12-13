import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Loader2, Mail, MessageCircle, Paperclip, Send, UserPlus, Users, X } from "lucide-react";
import { api, qs } from "@/lib/api";
import { useMe } from "@/lib/session";
import { Avatar, Button, ErrorText, IconButton, Menu, MenuItem, MenuSeparator, cx, focusWithinRing, popSurface, toast } from "@/components/ui";
import { DetailRow, DetailSection, DetailsSidebar, Kbd, Panel, PanelHeader } from "@/components/kit";
import { RichEditor, type RichEditorHandle } from "@/components/editor/RichEditor";
import { useInvalidateInbox, useTeam, useTeams } from "./hooks";
import type { ConversationItem } from "./types";

export type ContactHit = { id: string; displayName: string; email: string | null; avatarUrl: string | null };
/** A chosen recipient: an existing contact, or a new email address. */
export type Recipient = { kind: "contact"; contact: ContactHit } | { kind: "email"; email: string };
type Channel = "email" | "chat";
type FileRef = { id: string; filename: string; contentType: string; size: number };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Full-pane composer for starting a conversation, after Intercom's: an empty thread with the
 * composer docked at the bottom (channel, From, To, Subject, message) and a details sidebar for
 * assignee and team. /admin/inbox/new?contact=<id> prefills the recipient.
 */
export function NewConversation() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const me = useMe();
  const invalidate = useInvalidateInbox();
  const prefillId = params.get("contact");

  const [channel, setChannel] = useState<Channel>("email");
  const [to, setTo] = useState<Recipient | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [files, setFiles] = useState<FileRef[]>([]);
  const [uploading, setUploading] = useState(0);
  const [assigneeId, setAssigneeId] = useState<string | null | undefined>(undefined); // undefined = me
  const [teamId, setTeamId] = useState<string | null>(null);
  const bodyRef = useRef<RichEditorHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const prefill = useQuery({
    queryKey: ["contacts", "detail", prefillId],
    queryFn: () => api.get<{ contact: ContactHit }>(`/contacts/${prefillId}`),
    enabled: !!prefillId,
  });
  useEffect(() => {
    const c = prefill.data?.contact;
    if (c) setTo({ kind: "contact", contact: { id: c.id, displayName: c.displayName, email: c.email, avatarUrl: c.avatarUrl } });
  }, [prefill.data]);

  const toEmail = to?.kind === "email" ? to.email : (to?.contact.email ?? null);
  const blocker = !to ? "Choose who to message" : channel === "email" && !toEmail ? "This contact has no email address. Switch to Messenger, or add one on their profile." : channel === "chat" && to.kind === "email" ? "Messenger needs an existing contact. Pick one, or send an email instead." : null;
  const ready = !blocker && body.trim().length > 0 && uploading === 0;

  const create = useMutation({
    mutationFn: () =>
      api.post<{ conversation: ConversationItem }>("/inbox/conversations", {
        channel,
        ...(to!.kind === "contact" ? { contactId: to!.contact.id } : { email: to!.email }),
        subject: subject.trim() || undefined,
        body: body.trim(),
        attachments: files,
        ...(assigneeId !== undefined ? { assigneeId } : {}),
        teamId,
      }),
    onSuccess: (r) => {
      invalidate();
      toast.ok(channel === "email" ? "Email sent" : "Message sent");
      const mine = assigneeId === undefined || assigneeId === me.data?.user?.id;
      navigate(`/admin/inbox/${mine ? "mine" : "created"}/${r.conversation.id}`);
    },
  });

  async function addFiles(list: File[]) {
    setUploading((n) => n + list.length);
    for (const f of list) {
      try {
        const up = await api.upload(f);
        setFiles((fs) => [...fs, { id: up.id, filename: up.filename, contentType: up.contentType, size: up.size }]);
      } catch (e) {
        toast.error(`Couldn't upload ${f.name}: ${(e as Error).message}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  const ChannelIcon = channel === "email" ? Mail : MessageCircle;
  const user = me.data?.user;

  return (
    <>
      <Panel aria-label="New conversation" className="flex-1">
        <PanelHeader navToggle={false} back={{ to: "/admin/inbox", label: "Back to the inbox" }} backBelow="xl" title="New conversation" subtitle={channel === "email" ? "Sent by email. Replies come back to this conversation." : "Appears in their messenger, and is emailed if they don't see it."} />

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4">
          <div className="flex flex-1 items-center justify-center py-8">
            {to ? (
              <div className="flex flex-col items-center gap-2 text-center">
                <Avatar name={to.kind === "contact" ? to.contact.displayName : to.email} src={to.kind === "contact" ? to.contact.avatarUrl : null} size={44} />
                <p className="text-sm font-medium text-ink">{to.kind === "contact" ? to.contact.displayName : to.email}</p>
                <p className="text-[13px] text-muted">{to.kind === "email" ? "A new contact will be created when you send." : (to.contact.email ?? "No email address")}</p>
              </div>
            ) : (
              <p className="text-[13px] text-muted">Start a conversation. It will show up here once you send it.</p>
            )}
          </div>

          <div
            className={cx("mx-auto w-full max-w-4xl rounded-2xl border border-line-2 bg-card shadow-[0_1px_0_rgba(23,32,27,0.04)]", focusWithinRing)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              const list = [...e.dataTransfer.files];
              if (list.length) {
                e.preventDefault();
                void addFiles(list);
              }
            }}
          >
            <div className="px-2 pt-2">
              <Menu
                trigger={(toggle) => (
                  <button type="button" onClick={toggle} aria-label={`Channel: ${channel === "email" ? "Email" : "Messenger"}`} className="inline-flex items-center gap-1.5 rounded-full bg-ink/6 px-3 py-1 text-[13px] font-medium text-ink hover:bg-ink/10">
                    <ChannelIcon className="size-3.5" />
                    {channel === "email" ? "Email" : "Messenger"}
                    <ChevronDown className="size-3.5 opacity-60" />
                  </button>
                )}
              >
                {(close) => (
                  <>
                    <MenuItem active={channel === "email"} onClick={() => { close(); setChannel("email"); }}>
                      <Mail /> <span className="flex-1">Email</span> {channel === "email" && <Check className="text-pine" />}
                    </MenuItem>
                    <MenuItem active={channel === "chat"} onClick={() => { close(); setChannel("chat"); }}>
                      <MessageCircle /> <span className="flex-1">Messenger</span> {channel === "chat" && <Check className="text-pine" />}
                    </MenuItem>
                  </>
                )}
              </Menu>
            </div>

            <div className="mx-3.5 divide-y divide-line/80 border-b border-line/80">
              <Row label="From">
                {user && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-ink/5 py-0.5 pr-2.5 pl-0.5 text-[13px] text-ink">
                    <Avatar name={user.name} src={user.avatarUrl} size={20} />
                    {user.name}
                  </span>
                )}
              </Row>
              <Row label="To">
                <RecipientField value={to} onChange={setTo} autoFocus={!prefillId} onDone={() => bodyRef.current?.focus()} />
              </Row>
              <Row label="Subject">
                <input
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder={channel === "email" ? "Optional" : "Optional, shown to your team"}
                  aria-label="Subject"
                  className="h-full w-full bg-transparent text-sm text-ink placeholder:text-faint focus:outline-none"
                />
              </Row>
            </div>

            <div className="max-h-[360px] overflow-y-auto">
              <RichEditor
                ref={bodyRef}
                id="new-conversation-body"
                ariaLabel="Message"
                value={body}
                onChange={setBody}
                autoFocus={!!prefillId}
                minHeight={120}
                onFiles={(list) => {
                  void addFiles(list);
                  return true;
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && ready) {
                    e.preventDefault();
                    create.mutate();
                    return true;
                  }
                  return false;
                }}
                placeholder={channel === "email" ? "Write your email…" : "Write a message…"}
                className="px-3.5 py-3 text-sm leading-relaxed text-ink"
              />
            </div>

            {(files.length > 0 || uploading > 0) && (
              <div className="flex flex-wrap gap-1.5 px-3.5 pb-2">
                {files.map((f) => (
                  <span key={f.id} className="inline-flex max-w-60 items-center gap-1.5 rounded-lg border border-line-2 bg-paper py-1 pr-1 pl-2 text-xs text-ink-2">
                    <Paperclip className="size-3 shrink-0" />
                    <span className="truncate">{f.filename}</span>
                    <button type="button" aria-label={`Remove ${f.filename}`} onClick={() => setFiles((fs) => fs.filter((x) => x.id !== f.id))} className="rounded p-0.5 text-muted hover:text-ink">
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
                {uploading > 0 && (
                  <span className="inline-flex items-center gap-1.5 px-1 text-xs text-muted">
                    <Loader2 className="size-3 animate-spin" /> Uploading…
                  </span>
                )}
              </div>
            )}

            <div className="flex items-center gap-2 border-t border-line/70 px-2 py-1.5">
              <IconButton label="Attach files" onClick={() => fileRef.current?.click()}>
                <Paperclip />
              </IconButton>
              <input ref={fileRef} type="file" multiple className="sr-only" onChange={(e) => { void addFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
              <span className={cx("min-w-0 flex-1 truncate text-[12px]", blocker && to ? "text-danger" : "text-muted")}>
                {blocker && to ? blocker : <><Kbd>⌘</Kbd> <Kbd>↵</Kbd> to send</>}
              </span>
              <Button variant="primary" size="sm" disabled={!ready} loading={create.isPending} onClick={() => create.mutate()}>
                <Send /> Send
              </Button>
            </div>
          </div>
          <div className="mx-auto w-full max-w-4xl">
            <ErrorText error={create.error} />
          </div>
        </div>
      </Panel>

      <DetailsSidebar title="Details">
        <DetailSection title="Ownership" icon={<Users />}>
          <div className="space-y-1">
            <DetailRow label="Assignee">
              <AssigneePicker value={assigneeId === undefined ? (user?.id ?? null) : assigneeId} onChange={setAssigneeId} />
            </DetailRow>
            <DetailRow label="Team inbox">
              <TeamPicker value={teamId} onChange={setTeamId} />
            </DetailRow>
          </div>
        </DetailSection>
      </DetailsSidebar>
    </>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center gap-3">
      <span className="w-16 shrink-0 text-[13px] text-muted">{label}</span>
      <div className="flex min-w-0 flex-1 items-center self-stretch">{children}</div>
    </div>
  );
}

/* ── To: chip or search box with suggestions ── */

export function RecipientField({ value, onChange, autoFocus, onDone, placeholder = "Search contacts, or type an email address", label = "To" }: { value: Recipient | null; onChange: (r: Recipient | null) => void; autoFocus?: boolean; onDone: () => void; placeholder?: string; label?: string }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const term = q.trim();
  const hits = useQuery({
    queryKey: ["contacts", "search", term],
    queryFn: () => api.get<{ contacts: ContactHit[] }>(`/contacts${qs({ q: term, limit: 6 })}`),
    enabled: !value && term.length > 1,
    placeholderData: (prev) => prev,
  });
  const contacts = term.length > 1 ? (hits.data?.contacts ?? []) : [];
  const isEmail = EMAIL.test(term);
  const exact = contacts.some((c) => c.email?.toLowerCase() === term.toLowerCase());
  const options: Recipient[] = [...contacts.map((c) => ({ kind: "contact" as const, contact: c })), ...(isEmail && !exact ? [{ kind: "email" as const, email: term }] : [])];

  useEffect(() => setActive(0), [term]);

  const pick = (r: Recipient) => {
    onChange(r);
    setQ("");
    setOpen(false);
    onDone();
  };

  if (value) {
    const name = value.kind === "contact" ? value.contact.displayName : value.email;
    return (
      <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-pine-wash py-0.5 pr-1 pl-0.5 text-[13px] text-ink">
        <Avatar name={name} src={value.kind === "contact" ? value.contact.avatarUrl : null} size={20} />
        <span className="truncate">{name}</span>
        {value.kind === "contact" && value.contact.email && <span className="truncate text-muted">{value.contact.email}</span>}
        <button
          type="button"
          aria-label={`Remove ${name}`}
          onClick={() => {
            onChange(null);
            setTimeout(() => input.current?.focus());
          }}
          className="rounded-full p-0.5 text-muted hover:bg-ink/10 hover:text-ink"
        >
          <X className="size-3" />
        </button>
      </span>
    );
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && options.length) {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(options.length - 1, a + 1));
    } else if (e.key === "ArrowUp" && options.length) {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if ((e.key === "Enter" || e.key === "Tab" || e.key === ",") && options[active] && term) {
      e.preventDefault();
      pick(options[active]!);
    } else if (e.key === "Escape" && open) {
      e.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <div className="relative flex h-full w-full items-center">
      <input
        ref={input}
        autoFocus={autoFocus}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded={open && term.length > 1}
        aria-controls="new-conversation-recipients"
        aria-label={label}
        placeholder={placeholder}
        className="h-full w-full bg-transparent text-sm text-ink placeholder:text-faint focus:outline-none"
      />
      {open && term.length > 1 && (
        <div id="new-conversation-recipients" role="listbox" className={cx("absolute top-full left-0 z-40 mt-1 w-full max-w-md", popSurface)}>
          {options.map((r, i) => {
            const name = r.kind === "contact" ? r.contact.displayName : r.email;
            return (
              <div
                key={r.kind === "contact" ? r.contact.id : `new:${r.email}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => setActive(i)}
                onClick={() => pick(r)}
                className={cx("flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm", i === active && "bg-ink/5")}
              >
                {r.kind === "contact" ? <Avatar name={name} src={r.contact.avatarUrl} size={24} /> : <span className="grid size-6 place-items-center rounded-full bg-pine-wash text-pine"><UserPlus className="size-3.5" /></span>}
                <span className="min-w-0 flex-1 truncate">
                  {r.kind === "contact" ? name : <>New contact <span className="font-medium">{r.email}</span></>}
                </span>
                {r.kind === "contact" && <span className="truncate text-xs text-muted">{r.contact.email ?? "No email"}</span>}
              </div>
            );
          })}
          {options.length === 0 && <p className="px-2.5 py-1.5 text-sm text-muted">{hits.isFetching ? "Searching…" : "No matching contacts. Type a full email address to add someone new."}</p>}
        </div>
      )}
    </div>
  );
}

/* ── Sidebar pickers ── */

function PickerButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="-ml-1.5 inline-flex max-w-full items-center gap-1.5 rounded-lg px-1.5 py-1 text-left text-[13px] text-ink hover:bg-ink/5">
      {children}
    </button>
  );
}

export function AssigneePicker({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const team = useTeam();
  const me = useMe();
  const current = team.data?.find((u) => u.id === value);
  return (
    <Menu
      align="right"
      trigger={(toggle) => (
        <PickerButton onClick={toggle}>
          {current ? <Avatar name={current.name} src={current.avatarUrl} size={18} /> : <UserPlus className="size-4 text-muted" />}
          <span className="truncate">{current?.name ?? "Unassigned"}</span>
        </PickerButton>
      )}
    >
      {(close) => (
        <div className="max-h-72 overflow-y-auto">
          <MenuItem active={!value} onClick={() => { close(); onChange(null); }}>
            <UserPlus /> <span className="flex-1">Unassigned</span> {!value && <Check className="text-pine" />}
          </MenuItem>
          <MenuSeparator />
          {team.data?.map((u) => (
            <MenuItem key={u.id} active={u.id === value} onClick={() => { close(); onChange(u.id); }}>
              <Avatar name={u.name} src={u.avatarUrl} size={18} />
              <span className="flex-1 truncate">{u.name}{u.id === me.data?.user?.id ? " (you)" : ""}</span>
              {u.id === value && <Check className="text-pine" />}
            </MenuItem>
          ))}
        </div>
      )}
    </Menu>
  );
}

export function TeamPicker({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const teams = useTeams();
  const current = teams.data?.find((t) => t.id === value);
  if (!teams.data?.length) return <span className="text-[13px] text-muted">No teams yet</span>;
  return (
    <Menu
      align="right"
      trigger={(toggle) => (
        <PickerButton onClick={toggle}>
          {current ? <span aria-hidden className="w-4 text-center">{current.icon}</span> : <Users className="size-4 text-muted" />}
          <span className="truncate">{current?.name ?? "None"}</span>
        </PickerButton>
      )}
    >
      {(close) => (
        <>
          <MenuItem active={!value} onClick={() => { close(); onChange(null); }}>
            <Users /> <span className="flex-1">None</span> {!value && <Check className="text-pine" />}
          </MenuItem>
          <MenuSeparator />
          {teams.data.map((t) => (
            <MenuItem key={t.id} active={t.id === value} onClick={() => { close(); onChange(t.id); }}>
              <span aria-hidden className="w-4 text-center">{t.icon}</span>
              <span className="flex-1 truncate">{t.name}</span>
              {t.id === value && <Check className="text-pine" />}
            </MenuItem>
          ))}
        </>
      )}
    </Menu>
  );
}
