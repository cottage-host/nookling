import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { useMutation } from "@tanstack/react-query";
import { Check, ChevronDown, Link2, Ticket as TicketIcon } from "lucide-react";
import { api } from "@/lib/api";
import { Button, ErrorText, Field, Input, Menu, MenuItem, MenuNote, Modal, Select, Textarea, cx, toast } from "@/components/ui";
import { DetailRow, DetailSection } from "@/components/kit";
import { DetailSubheading } from "./ContactPanel";
import { TICKET_STATES, ticketStateInfo, useInvalidateInbox, useTicketTypes } from "./hooks";
import type { ConversationDetail, ConversationItem, TicketAttributeDef, TicketInfo, TicketState, TicketType } from "./types";

/* ───────────── Small pieces ───────────── */

export function TicketStateBadge({ state, label, className }: { state: TicketState; label?: string; className?: string }) {
  const s = ticketStateInfo(state);
  return (
    <span className={cx("inline-flex shrink-0 items-center gap-1 rounded px-1.5 text-[11px] leading-[18px] font-medium whitespace-nowrap", className)} style={{ background: `${s.color}17`, color: s.color }}>
      <span className="size-1.5 rounded-full" style={{ background: s.color }} />
      {label || s.label}
    </span>
  );
}

/** List-row meta for a ticket: its state, and whether it's back-office or a tracker. (The type icon sits with the title.) */
export function TicketBadge({ ticket }: { ticket: TicketInfo }) {
  const kind = ticket.category === "back_office" ? "Back-office" : ticket.category === "tracker" ? "Tracker" : null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <TicketStateBadge state={ticket.state} label={ticket.stateLabel} />
      {kind && <span className="rounded bg-ink/[0.06] px-1.5 text-[11px] leading-[18px] font-medium whitespace-nowrap text-muted">{kind}</span>}
    </span>
  );
}

/** A ticket type's wording for each state, falling back to the defaults. */
export function stateOptions(type: TicketType | null | undefined) {
  return TICKET_STATES.map((s) => ({
    ...s,
    label: type?.states?.[s.id]?.label || s.label,
    customerLabel: type?.states?.[s.id]?.customerLabel || s.customerLabel,
    notify: type?.states?.[s.id]?.notify ?? true,
  }));
}

export function useTicketPatch(conversationId: string) {
  const invalidate = useInvalidateInbox();
  return useMutation({
    mutationFn: (body: { state?: TicketState; title?: string; attributes?: Record<string, unknown> }) => api.patch(`/inbox/conversations/${conversationId}/ticket`, body),
    onSuccess: () => invalidate(conversationId),
    onError: (e) => toast.error((e as Error).message),
  });
}

export function TicketStatePicker({ d, compact }: { d: ConversationDetail; compact?: boolean }) {
  const t = d.conversation.ticket!;
  const patch = useTicketPatch(d.conversation.id);
  const options = stateOptions(d.ticketType);
  const cur = options.find((s) => s.id === t.state) ?? options[0];
  const customer = t.category === "customer";
  const tracker = t.category === "tracker";
  const [follow, setFollow] = useState<TicketState | null>(null);
  return (
    <>
      <Menu
        align={compact ? "left" : "right"}
        trigger={(toggle) => (
          <button
            onClick={toggle}
            aria-label={`Ticket state: ${cur.label}`}
            className={cx("inline-flex items-center rounded-full border font-medium whitespace-nowrap", compact ? "h-6 gap-1 px-2 text-xs" : "h-8 gap-1.5 px-3 text-[13px]")}
            style={{ borderColor: `${cur.color}55`, color: cur.color, background: `${cur.color}0d` }}
          >
            <span className="size-2 rounded-full" style={{ background: cur.color }} />
            {cur.label}
            <ChevronDown className="size-3.5 opacity-70" />
          </button>
        )}
      >
        {(close) => (
          <div className="w-64">
            {options.map((s) => (
              <MenuItem
                key={s.id}
                active={s.id === t.state}
                onClick={() => {
                  close();
                  if (s.id === t.state) return;
                  patch.mutate(
                    { state: s.id },
                    {
                      onSuccess: () => {
                        toast.ok(`${tracker ? "Tracker" : "Ticket"} moved to ${s.label}`);
                        if (tracker && d.trackerLinks.some((l) => l.ticket?.category === "customer" && l.ticket.state !== s.id)) setFollow(s.id);
                      },
                    },
                  );
                }}
              >
                <span className="size-2 rounded-full" style={{ background: s.color }} />
                <span className="flex-1">
                  {s.label}
                  {customer && s.customerLabel !== s.label && <span className="block text-xs text-muted">Customer sees “{s.customerLabel}”</span>}
                </span>
                {s.id === t.state && <Check className="size-3.5 text-pine" />}
              </MenuItem>
            ))}
            {customer && <MenuNote>The customer sees state changes in the messenger, and gets an email for states set to notify them.</MenuNote>}
            {tracker && <MenuNote>Linked conversations get a note when the tracker moves.</MenuNote>}
          </div>
        )}
      </Menu>
      {follow && (
        <FollowStateModal
          trackerId={d.conversation.id}
          state={follow}
          label={options.find((o) => o.id === follow)!.label}
          count={d.trackerLinks.filter((l) => l.ticket?.category === "customer" && l.ticket.state !== follow).length}
          onClose={() => setFollow(null)}
        />
      )}
    </>
  );
}

/** After a tracker moves: offer to move its linked customer tickets too. */
function FollowStateModal({ trackerId, state, label, count, onClose }: { trackerId: string; state: TicketState; label: string; count: number; onClose: () => void }) {
  const invalidate = useInvalidateInbox();
  const move = useMutation({
    mutationFn: () => api.post<{ moved: number }>(`/inbox/trackers/${trackerId}/linked/state`, { state }),
    onSuccess: (r) => {
      invalidate(trackerId);
      toast.ok(`Moved ${r.moved} linked ${r.moved === 1 ? "ticket" : "tickets"}`);
      onClose();
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Move linked tickets too?"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Not now</Button>
          <Button variant="primary" loading={move.isPending} onClick={() => move.mutate()}>Move {count} {count === 1 ? "ticket" : "tickets"}</Button>
        </>
      }
    >
      <p className="text-sm text-ink-2">
        {count} customer {count === 1 ? "ticket is" : "tickets are"} linked to this tracker. Move {count === 1 ? "it" : "them"} to “{label}” as well? Each customer is told in the usual way.
      </p>
      <ErrorText error={move.error} />
    </Modal>
  );
}

/* ───────────── Attribute inputs ───────────── */

export function AttributeInput({ def, value, onChange, id }: { def: TicketAttributeDef; value: unknown; onChange: (v: unknown) => void; id?: string }) {
  const str = value === undefined || value === null ? "" : String(value);
  switch (def.type) {
    case "long_text":
      return <Textarea id={id} rows={3} value={str} onChange={(e) => onChange(e.target.value)} />;
    case "number":
      return <Input id={id} type="number" value={str} onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)} />;
    case "date":
      return <Input id={id} type="date" value={str} onChange={(e) => onChange(e.target.value || null)} />;
    case "boolean":
      return (
        <label className="inline-flex items-center gap-2 text-sm">
          <input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-[var(--color-pine)]" />
          Yes
        </label>
      );
    case "list":
      return (
        <Select id={id} value={str} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">Choose…</option>
          {def.options?.map((o) => (
            <option key={o} value={o}>{o}</option>
          ))}
        </Select>
      );
    default:
      return <Input id={id} value={str} onChange={(e) => onChange(e.target.value)} />;
  }
}

function AttributeFields({ type, values, onChange }: { type: TicketType; values: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void }) {
  if (!type.attributes.length) return null;
  return (
    <div className="space-y-3">
      {type.attributes.map((a) => (
        <Field key={a.id} label={<>{a.name}{a.required && <span className="text-danger"> *</span>}</>} hint={a.visibleToCustomer && type.category === "customer" ? "Visible to the customer" : undefined}>
          <AttributeInput def={a} value={values[a.id]} onChange={(v) => onChange({ ...values, [a.id]: v })} />
        </Field>
      ))}
    </div>
  );
}

export const missingRequired = (type: TicketType | undefined, values: Record<string, unknown>) =>
  type?.attributes.find((a) => a.required && a.type !== "boolean" && (values[a.id] === undefined || values[a.id] === null || String(values[a.id]).trim() === ""));

/* ───────────── Sidebar panel ───────────── */

export function TicketPanel({ d }: { d: ConversationDetail }) {
  const t = d.conversation.ticket;
  const type = d.ticketType;
  const patch = useTicketPatch(d.conversation.id);
  if (!t) return null;
  const save = (attributes: Record<string, unknown>) => patch.mutateAsync({ attributes });
  return (
    <DetailSection id="inbox:ticket" title={t.category === "back_office" ? "Back-office ticket" : t.category === "tracker" ? "Tracker ticket" : "Ticket"} icon={<TicketIcon />}>
      <dl>
        <DetailRow label="Type">{type ? `${type.icon} ${type.name}` : "Deleted type"}</DetailRow>
      </dl>
      <div className="space-y-2 pt-1">
      <InlineTextRow label="Title" value={t.title} onSave={(title) => patch.mutateAsync({ title })} />
      {type?.attributes.map((a) => (
        <AttributeRow key={a.id} def={a} value={t.attributes[a.id]} customerTicket={t.category === "customer"} onSave={(v) => save({ [a.id]: v })} />
      ))}
      {t.category === "back_office" && <p className="text-xs text-muted">Internal only. The customer never sees this ticket.</p>}
      {t.category === "tracker" && <p className="text-xs text-muted">Internal only. Link customer conversations to keep them in step.</p>}
      </div>
    </DetailSection>
  );
}

function InlineTextRow({ label, value, onSave }: { label: string; value: string; onSave: (v: string) => Promise<unknown> }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <label className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-center gap-3 text-[13px]">
      <span className="text-muted">{label}</span>
      <Input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft.trim() && draft.trim() !== value && void onSave(draft.trim()).catch(() => setDraft(value))}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        className="h-7 text-[13px]"
      />
    </label>
  );
}

/** One editable attribute. Text-like fields save on blur, choices save immediately. */
function AttributeRow({ def, value, customerTicket, onSave }: { def: TicketAttributeDef; value: unknown; customerTicket: boolean; onSave: (v: unknown) => Promise<unknown> }) {
  const [draft, setDraft] = useState<unknown>(value);
  useEffect(() => setDraft(value), [value]);
  const id = `ticket-attr-${def.id}`;
  const immediate = def.type === "list" || def.type === "boolean" || def.type === "date";
  const commit = (v: unknown) => {
    if ((v ?? "") === (value ?? "")) return;
    void onSave(v).catch(() => setDraft(value));
  };
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-start gap-3 text-[13px]">
      <label htmlFor={id} className="pt-1 text-muted" title={customerTicket && def.visibleToCustomer ? "Visible to the customer" : undefined}>
        {def.name}
        {def.required && <span className="text-danger"> *</span>}
      </label>
      <div
        className="[&_input]:h-7 [&_input]:text-[13px] [&_select]:h-7 [&_select]:text-[13px] [&_textarea]:text-[13px]"
        onBlur={() => !immediate && commit(draft)}
      >
        <AttributeInput
          id={id}
          def={def}
          value={draft}
          onChange={(v) => {
            setDraft(v);
            if (immediate) commit(v);
          }}
        />
      </div>
    </div>
  );
}

/** Links between a back-office ticket and the customer conversation, shown in both (inside the sidebar's Links section). */
export function LinkedPanel({ d }: { d: ConversationDetail }) {
  if (!d.linkedConversation && !d.linkedTickets.length) return null;
  const item = (o: ConversationItem, label: string) => (
    <li key={o.id}>
      <Link to={`/admin/inbox/all/${o.id}?status=${o.status}`} className="flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-ink/[0.04]">
        <Link2 className="mt-0.5 size-3.5 shrink-0 text-faint" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] text-ink">
            {o.ticket?.type?.icon} {o.ticket?.title ?? o.subject ?? o.preview ?? `Conversation #${o.number}`}
          </span>
          <span className="flex items-center gap-1.5 text-xs text-muted">
            {label} #{o.number} {o.ticket && <TicketStateBadge state={o.ticket.state} label={o.ticket.stateLabel} />}
          </span>
        </span>
      </Link>
    </li>
  );
  return (
    <div className="pb-2">
      <DetailSubheading>Linked tickets</DetailSubheading>
      <ul className="-mx-2 space-y-0.5">
        {d.linkedConversation && item(d.linkedConversation, d.linkedConversation.ticket ? "Customer ticket" : "Customer conversation")}
        {d.linkedTickets.map((o) => item(o, "Back-office ticket"))}
      </ul>
    </div>
  );
}

/* ───────────── Modals ───────────── */

function TypePicker({ types, value, onChange }: { types: TicketType[]; value: string; onChange: (id: string) => void }) {
  if (!types.length)
    return (
      <p className="text-[13px] text-muted">
        No ticket types of this kind yet. <Link to="/admin/settings/ticket-types" className="text-pine underline">Create one in Settings</Link>.
      </p>
    );
  return (
    <div className="grid gap-1.5 sm:grid-cols-2">
      {types.map((t) => (
        <button
          key={t.id}
          type="button"
          aria-pressed={value === t.id}
          onClick={() => onChange(t.id)}
          className={cx("flex items-start gap-2 rounded-lg border px-3 py-2 text-left", value === t.id ? "border-pine bg-pine-wash" : "border-line-2 hover:bg-paper")}
        >
          <span className="text-lg leading-6">{t.icon}</span>
          <span className="min-w-0">
            <span className="block text-sm font-medium">{t.name}</span>
            {t.description && <span className="line-clamp-2 block text-xs text-muted">{t.description}</span>}
          </span>
        </button>
      ))}
    </div>
  );
}

/** Convert a conversation into a customer ticket. */
export function ConvertToTicketModal({ open, onClose, d }: { open: boolean; onClose: () => void; d: ConversationDetail }) {
  const types = useTicketTypes();
  const invalidate = useInvalidateInbox();
  const usable = useMemo(() => (types.data ?? []).filter((t) => !t.archived && t.category === "customer"), [types.data]);
  const [typeId, setTypeId] = useState("");
  const [title, setTitle] = useState("");
  const [values, setValues] = useState<Record<string, unknown>>({});
  const type = usable.find((t) => t.id === typeId);

  useEffect(() => {
    if (!open) return;
    const first = d.messages.find((m) => m.author.type === "contact" && m.body.trim());
    setTitle((d.conversation.subject || first?.body.split("\n")[0] || "").slice(0, 120));
    setValues({});
  }, [open, d]);
  useEffect(() => {
    if (open && !typeId && usable[0]) setTypeId(usable[0].id);
  }, [open, usable, typeId]);
  // Prefill the first text field with the title and the first long text with the opening message.
  useEffect(() => {
    if (!type) return;
    const first = d.messages.find((m) => m.author.type === "contact" && m.body.trim());
    const text = type.attributes.find((a) => a.type === "text");
    const long = type.attributes.find((a) => a.type === "long_text");
    setValues((v) => ({ ...(text && v[text.id] === undefined ? { [text.id]: title } : {}), ...(long && v[long.id] === undefined && first ? { [long.id]: first.body } : {}), ...v }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type?.id]);

  const convert = useMutation({
    mutationFn: () => api.post(`/inbox/conversations/${d.conversation.id}/convert`, { typeId, title: title.trim() || undefined, attributes: values }),
    onSuccess: () => {
      invalidate(d.conversation.id);
      toast.ok("Converted to a ticket");
      onClose();
    },
  });
  const missing = missingRequired(type, values);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Convert to ticket"
      width={600}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!type || !!missing} loading={convert.isPending} onClick={() => convert.mutate()}>Convert to ticket</Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-[13px] text-muted">
          The conversation becomes a ticket {d.contact?.displayName ?? "the customer"} can follow in the messenger. Replies, notes and assignment stay as they are.
        </p>
        <Field label="Ticket type">
          <TypePicker types={usable} value={typeId} onChange={(id) => { setTypeId(id); setValues({}); }} />
        </Field>
        {type && (
          <>
            <Field label="Title"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} /></Field>
            <AttributeFields type={type} values={values} onChange={setValues} />
          </>
        )}
        {missing && <p className="text-xs text-muted">Fill in “{missing.name}” to continue.</p>}
        <ErrorText error={convert.error} />
      </div>
    </Modal>
  );
}
