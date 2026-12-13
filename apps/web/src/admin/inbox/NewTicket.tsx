import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Eye, EyeOff, Link2, Plus, Settings2, StickyNote, Ticket as TicketIcon, Users, Reply } from "lucide-react";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { Avatar, Button, ErrorText, Menu, MenuItem, MenuLabel, MenuSeparator, cx, focusWithinRing, toast } from "@/components/ui";
import { DetailRow, DetailSection, DetailsSidebar, Kbd, Panel, PanelHeader } from "@/components/kit";
import { RichEditor, type RichEditorHandle } from "@/components/editor/RichEditor";
import { inboxKeys, useInvalidateInbox, useTicketTypes } from "./hooks";
import { AssigneePicker, RecipientField, TeamPicker, type ContactHit, type Recipient } from "./NewConversation";
import { AttributeInput, missingRequired } from "./tickets";
import type { ConversationDetail, ConversationItem, TicketType } from "./types";

/**
 * Full-pane ticket form, after Intercom's "Create … ticket": customer, title and the type's
 * attributes in the pane, an optional opening note or reply docked at the bottom, and assignee
 * and team in the details sidebar.
 *
 * /admin/inbox/new-ticket?type=<id>[&contact=<id>][&linked=<conversation id>]
 * With `linked`, it makes a back-office ticket tied to that conversation (and its customer), or a
 * tracker with that conversation linked to it. Trackers have no customer of their own.
 */
export function NewTicket() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const me = useMe();
  const invalidate = useInvalidateInbox();
  const types = useTicketTypes();
  const linkedId = params.get("linked");
  const contactId = params.get("contact");

  const usable = useMemo(() => (types.data ?? []).filter((t) => !t.archived && (!linkedId || t.category !== "customer")), [types.data, linkedId]);
  const wanted = params.get("kind") === "tracker" ? "tracker" : "customer";
  const type = usable.find((t) => t.id === params.get("type")) ?? usable.find((t) => t.category === wanted) ?? usable[0];

  const linked = useQuery({
    queryKey: inboxKeys.conversation(linkedId ?? ""),
    queryFn: () => api.get<ConversationDetail>(`/inbox/conversations/${linkedId}`),
    enabled: !!linkedId,
  });
  const prefill = useQuery({
    queryKey: ["contacts", "detail", contactId],
    queryFn: () => api.get<{ contact: ContactHit }>(`/contacts/${contactId}`),
    enabled: !!contactId && !linkedId,
  });

  const [to, setTo] = useState<Recipient | null>(null);
  const [pickingCustomer, setPickingCustomer] = useState(false);
  const [title, setTitle] = useState("");
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [body, setBody] = useState("");
  const [mode, setMode] = useState<"note" | "reply">("note");
  const [assigneeId, setAssigneeId] = useState<string | null | undefined>(undefined); // undefined = me
  const [teamId, setTeamId] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<RichEditorHandle>(null);

  useEffect(() => {
    const c = prefill.data?.contact;
    if (c) setTo({ kind: "contact", contact: { id: c.id, displayName: c.displayName, email: c.email, avatarUrl: c.avatarUrl } });
  }, [prefill.data]);
  useEffect(() => {
    const c = linked.data?.conversation;
    if (c) setTitle((t) => t || (c.ticket?.title ?? c.subject ?? ""));
  }, [linked.data]);
  // Attribute values belong to a type; start over when it changes.
  useEffect(() => setValues({}), [type?.id]);

  const tracker = type?.category === "tracker";
  const backOffice = type?.category === "back_office" || tracker;
  const note = backOffice || mode === "note";
  const missing = missingRequired(type, values);
  const blocker = !type ? "Create a ticket type first" : !linkedId && !tracker && !to ? "Add a customer" : missing ? `Fill in “${missing.name}”` : null;

  const create = useMutation({
    mutationFn: () =>
      api.post<{ conversation: ConversationItem }>("/inbox/tickets", {
        typeId: type!.id,
        ...(tracker ? (linkedId ? { linkTo: linkedId } : {}) : linkedId ? { linkedConversationId: linkedId } : to!.kind === "contact" ? { contactId: to!.contact.id } : { email: to!.email }),
        title: title.trim() || undefined,
        attributes: values,
        body: body.trim() || undefined,
        note,
        ...(assigneeId !== undefined ? { assigneeId } : {}),
        teamId,
      }),
    onSuccess: (r) => {
      invalidate(linkedId ?? undefined);
      toast.ok(tracker ? "Tracker created" : backOffice ? "Back-office ticket created" : "Ticket created");
      navigate(`/admin/inbox/${tracker ? "trackers" : "tickets"}/${r.conversation.id}`);
    },
  });
  const submit = () => {
    if (!blocker && !create.isPending) create.mutate();
  };
  const cancel = () => (linkedId ? navigate(-1) : navigate("/admin/inbox"));

  const user = me.data?.user;
  const linkedConv = linked.data;

  return (
    <>
      <Panel aria-label="New ticket" className="flex-1">
        <PanelHeader
          navToggle={false}
          title={type ? `Create ${type.name.toLowerCase().endsWith("ticket") ? type.name : `${type.name} ticket`}` : "Create ticket"}
          icon={type ? <span aria-hidden className="text-base leading-none">{type.icon}</span> : <TicketIcon />}
          subtitle={tracker ? "Tracker ticket. Link customer conversations to it, and they follow along." : backOffice ? "Back-office ticket. Only your team sees it." : "Customer ticket. They can follow it in the messenger."}
          actions={
            <>
              <Button variant="ghost" size="sm" onClick={cancel}>Cancel</Button>
              <Button variant="primary" size="sm" disabled={!!blocker} loading={create.isPending} onClick={submit}>Create ticket</Button>
            </>
          }
        />

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4">
          <div className="mx-auto w-full max-w-4xl flex-1 px-1 pt-5">
            {/* Who it's for */}
            <div className="flex min-h-8 items-center">
              {linkedId ? (
                linkedConv ? (
                  <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-ink/5 py-0.5 pr-3 pl-0.5 text-[13px] text-ink">
                    <Avatar name={linkedConv.contact?.displayName} src={linkedConv.contact?.avatarUrl} size={20} />
                    <span className="truncate">{linkedConv.contact?.displayName}</span>
                    <span className="inline-flex items-center gap-1 text-muted">
                      <Link2 className="size-3" /> #{linkedConv.conversation.number}
                    </span>
                  </span>
                ) : (
                  <span className="text-[13px] text-muted">Loading conversation…</span>
                )
              ) : tracker ? (
                <span className="text-[13px] text-muted">No customer. Link conversations from the tracker or from each conversation.</span>
              ) : to || pickingCustomer ? (
                <div className={cx("flex h-8 items-center", !to && "w-full max-w-md rounded-full border border-line-2 px-3", !to && focusWithinRing)}>
                  <RecipientField
                    value={to}
                    onChange={(r) => {
                      setTo(r);
                      if (!r) setPickingCustomer(true);
                    }}
                    autoFocus
                    placeholder="Search customers, or type an email address"
                    label="Customer"
                    onDone={() => {
                      setPickingCustomer(false);
                      titleRef.current?.focus();
                    }}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setPickingCustomer(true)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-ink/6 px-3 py-1.5 text-[13px] font-medium text-ink hover:bg-ink/10"
                >
                  <Plus className="size-3.5" /> Add customer <ChevronDown className="size-3.5 opacity-60" />
                </button>
              )}
            </div>

            {/* Title */}
            <label htmlFor="new-ticket-title" className="sr-only">Title</label>
            <input
              id="new-ticket-title"
              ref={titleRef}
              value={title}
              autoFocus={!!linkedId || !!contactId}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
              }}
              maxLength={300}
              placeholder="Add title…"
              className="mt-5 w-full rounded-lg bg-transparent py-1 text-xl font-semibold text-ink placeholder:font-normal placeholder:text-faint focus:outline-none"
            />
            <p className="text-xs text-faint">Leave empty to use the first text field.</p>

            {/* Properties */}
            <dl className="mt-6 space-y-1">
              <PropRow label="Ticket type">
                <TypeSwitcher types={usable} value={type} onChange={(id) => setParams((p) => { p.set("type", id); return p; }, { replace: true })} />
              </PropRow>
              {type?.attributes.map((a) => (
                <PropRow
                  key={a.id}
                  htmlFor={`new-ticket-attr-${a.id}`}
                  label={
                    <>
                      {a.name}
                      {a.required && <span className="text-danger"> *</span>}
                    </>
                  }
                  hint={!backOffice && a.visibleToCustomer ? "Visible to the customer" : undefined}
                  top={a.type === "long_text"}
                >
                  <div className="w-full max-w-md [&_input]:h-8 [&_input]:text-[13px] [&_textarea]:text-[13px] [&_button]:h-8 [&_button]:text-[13px]">
                    <AttributeInput id={`new-ticket-attr-${a.id}`} def={a} value={values[a.id]} onChange={(v) => setValues((vs) => ({ ...vs, [a.id]: v }))} />
                  </div>
                </PropRow>
              ))}
              <PropRow label="Sharing">
                <span className="inline-flex items-center gap-1.5 text-[13px] text-ink">
                  {backOffice ? <><EyeOff className="size-4 text-muted" /> Internal only</> : <><Eye className="size-4 text-muted" /> Shared with the customer</>}
                </span>
              </PropRow>
            </dl>
          </div>

          {/* Opening note or reply */}
          <div
            className={cx(
              "mx-auto mt-8 w-full max-w-4xl rounded-2xl border shadow-[0_1px_0_rgba(23,32,27,0.04)] transition-colors focus-within:ring-2",
              note ? "border-note-line bg-note focus-within:ring-note-line/40" : cx("border-line-2 bg-card", focusWithinRing),
            )}
          >
            <div className="flex items-center gap-1 px-2 pt-2">
              {backOffice ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-note-chip px-3 py-1 text-[13px] font-medium text-note-ink">
                  <StickyNote className="size-3.5" /> Note
                </span>
              ) : (
                <Menu
                  trigger={(toggle) => (
                    <button
                      type="button"
                      onClick={toggle}
                      aria-label={`Opening message: ${note ? "Note" : "Reply"}`}
                      className={cx("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-medium", note ? "bg-note-chip text-note-ink hover:bg-note-chip-hover" : "bg-ink/6 text-ink hover:bg-ink/10")}
                    >
                      {note ? <StickyNote className="size-3.5" /> : <Reply className="size-3.5" />}
                      {note ? "Note" : "Reply"}
                      <ChevronDown className="size-3.5 opacity-60" />
                    </button>
                  )}
                >
                  {(close) => (
                    <>
                      <MenuItem active={mode === "note"} onClick={() => { close(); setMode("note"); bodyRef.current?.focus(); }}>
                        <StickyNote /> <span className="flex-1">Note</span> {mode === "note" && <Check className="text-pine" />}
                      </MenuItem>
                      <MenuItem active={mode === "reply"} onClick={() => { close(); setMode("reply"); bodyRef.current?.focus(); }}>
                        <Reply /> <span className="flex-1">Reply</span> {mode === "reply" && <Check className="text-pine" />}
                      </MenuItem>
                    </>
                  )}
                </Menu>
              )}
              <span className="ml-auto pr-1 text-[11px] text-muted">{note ? "Optional. Only your team sees notes." : "Optional. Shown to the customer in their messenger."}</span>
            </div>
            <div className="max-h-80 overflow-y-auto">
              <RichEditor
                ref={bodyRef}
                id="new-ticket-body"
                ariaLabel={note ? "Internal note" : "Reply to the customer"}
                value={body}
                onChange={setBody}
                minHeight={72}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    submit();
                    return true;
                  }
                  return false;
                }}
                placeholder={note ? "Add a note for your team…" : "Write to the customer…"}
                className="px-3.5 py-3 text-sm leading-relaxed text-ink"
              />
            </div>
            <div className={cx("flex items-center gap-2 border-t px-3.5 py-2 text-[12px]", note ? "border-note-line/70" : "border-line/70")}>
              <span className="min-w-0 flex-1 truncate text-muted">
                {blocker ? `${blocker} to create the ticket.` : <><Kbd>⌘</Kbd> <Kbd>↵</Kbd> to create</>}
              </span>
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
        {linkedConv && (
          <DetailSection title="Linked conversation" icon={<Link2 />}>
            <Link to={`/admin/inbox/all/${linkedConv.conversation.id}`} className="block truncate text-[13px] text-pine hover:underline">
              #{linkedConv.conversation.number} {linkedConv.conversation.subject || linkedConv.conversation.preview || linkedConv.contact?.displayName}
            </Link>
          </DetailSection>
        )}
      </DetailsSidebar>
    </>
  );
}

function PropRow({ label, hint, htmlFor, top, children }: { label: ReactNode; hint?: string; htmlFor?: string; top?: boolean; children: ReactNode }) {
  return (
    <div className={cx("grid grid-cols-[7rem_minmax(0,1fr)] gap-3 py-1 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4", top ? "items-start" : "items-center")}>
      <dt className={cx("text-[13px] text-muted", top && "pt-1.5")}>
        <label htmlFor={htmlFor} title={hint} className="inline-flex items-center gap-1">
          {label}
          {hint && <Eye aria-label={hint} className="size-3 text-faint" />}
        </label>
      </dt>
      <dd className="flex min-h-8 min-w-0 items-center">{children}</dd>
    </div>
  );
}

function TypeSwitcher({ types, value, onChange }: { types: TicketType[]; value?: TicketType; onChange: (id: string) => void }) {
  const navigate = useNavigate();
  const groups = [
    { label: "Customer tickets", items: types.filter((t) => t.category === "customer") },
    { label: "Back-office tickets", items: types.filter((t) => t.category === "back_office") },
    { label: "Tracker tickets", items: types.filter((t) => t.category === "tracker") },
  ].filter((g) => g.items.length);
  if (!types.length)
    return (
      <Link to="/admin/settings/ticket-types" className="text-[13px] text-pine underline">
        Create a ticket type in Settings
      </Link>
    );
  return (
    <Menu
      trigger={(toggle) => (
        <button type="button" onClick={toggle} className="-ml-1.5 inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-[13px] text-ink hover:bg-ink/5">
          <span aria-hidden>{value?.icon}</span>
          {value?.name}
          <ChevronDown className="size-3.5 text-muted" />
        </button>
      )}
    >
      {(close) => (
        <>
          {groups.map((g, i) => (
            <div key={g.label}>
              <MenuLabel separated={i > 0}>{g.label}</MenuLabel>
              {g.items.map((t) => (
                <MenuItem key={t.id} active={t.id === value?.id} onClick={() => { close(); onChange(t.id); }}>
                  <span aria-hidden className="w-4 text-center">{t.icon}</span>
                  <span className="flex-1 truncate">{t.name}</span>
                  {t.id === value?.id && <Check className="text-pine" />}
                </MenuItem>
              ))}
            </div>
          ))}
          <MenuSeparator />
          <MenuItem onClick={() => { close(); navigate("/admin/settings/ticket-types"); }}>
            <Settings2 /> Manage ticket types
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

