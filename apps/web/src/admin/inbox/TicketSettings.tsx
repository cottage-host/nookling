import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, MoreHorizontal, Pencil, Plus, RotateCcw, Ticket, Trash2, X } from "lucide-react";
import { api } from "@/lib/api";
import { List, ListRow, SettingsPage, SettingsSection, StatusPill } from "@/components/kit";
import { Badge, Button, EmptyState, ErrorText, Field, IconButton, Input, Menu, MenuItem, Modal, PageLoader, Select, Textarea, Toggle, cx, toast } from "@/components/ui";
import { TICKET_STATES, inboxKeys, useTicketTypes } from "./hooks";
import type { TicketAttributeDef, TicketAttributeType, TicketCategory, TicketState, TicketStateLabel, TicketType } from "./types";

const CATEGORIES: { id: TicketCategory; label: string; hint: string }[] = [
  { id: "customer", label: "Customer", hint: "Shared with the customer. They follow it in the messenger and by email." },
  { id: "back_office", label: "Back-office", hint: "Internal work for another team, linked to a customer conversation." },
  { id: "tracker", label: "Tracker", hint: "One issue affecting many customers, like a bug or an outage." },
];
const categoryLabel = (c: TicketCategory) => CATEGORIES.find((x) => x.id === c)?.label ?? "Customer";

const FIELD_TYPES: { id: TicketAttributeType; label: string }[] = [
  { id: "text", label: "Text" },
  { id: "long_text", label: "Long text" },
  { id: "number", label: "Number" },
  { id: "list", label: "List" },
  { id: "boolean", label: "Yes / no" },
  { id: "date", label: "Date" },
];
const ICONS = ["🎫", "🐛", "🐞", "🚨", "💳", "📦", "🔧", "❓", "🔒", "🚚", "📈", "💡"];

/** Settings → Ticket types (Intercom-style ticket types with custom fields). */
export function TicketTypesSettings() {
  const types = useTicketTypes();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<TicketType | "new" | null>(null);
  const del = useMutation({
    mutationFn: (t: TicketType) => api.delete<{ archived: boolean }>(`/inbox/ticket-types/${t.id}`),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: inboxKeys.ticketTypes });
      toast.ok(r.archived ? "Ticket type archived. Its tickets keep their fields." : "Ticket type deleted");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const restore = useMutation({
    mutationFn: (t: TicketType) => api.patch(`/inbox/ticket-types/${t.id}`, { archived: false }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: inboxKeys.ticketTypes }),
  });

  const newType = () => setEditing("new");
  return (
    <SettingsPage title="Ticket types" actions={<Button variant="primary" onClick={newType}><Plus /> New ticket type</Button>}>
      <SettingsSection
        layout="stack"
        title="Types"
        description="Tickets track requests that take longer than one reply. Customer tickets show up in the customer's messenger with their state; back-office tickets stay with your team; trackers group many customers' reports of one issue."
      >
        {!types.data ? (
          <PageLoader />
        ) : types.data.length === 0 ? (
          <EmptyState icon={<Ticket className="size-8" />} title="No ticket types yet" body="Create a type like “Bug report” or “Refund request” with the fields you need." action={<Button variant="primary" onClick={newType}><Plus /> New ticket type</Button>} />
        ) : (
          <List inset={false}>
            {types.data.map((t) => (
              <ListRow key={t.id} className={cx(t.archived && "opacity-60")}>
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-paper text-lg" aria-hidden>{t.icon}</span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {t.name}
                    <Badge>{categoryLabel(t.category)}</Badge>
                    {t.customerCanCreate && <Badge>Customers can create</Badge>}
                    {t.archived && <StatusPill>Archived</StatusPill>}
                  </p>
                  <p className="mt-0.5 truncate text-[13px] text-muted">
                    {t.attributes.length ? t.attributes.map((a) => a.name).join(", ") : "No fields"} · {t.ticketCount ?? 0} ticket{t.ticketCount === 1 ? "" : "s"}
                  </p>
                </div>
                {t.archived ? (
                  <Button size="sm" variant="outline" onClick={() => restore.mutate(t)}>Restore</Button>
                ) : (
                  <Menu
                    align="right"
                    trigger={(o) => (
                      <IconButton label={`Options for ${t.name}`} onClick={o}>
                        <MoreHorizontal />
                      </IconButton>
                    )}
                  >
                    {(close) => (
                      <>
                        <MenuItem onClick={() => { close(); setEditing(t); }}><Pencil /> Edit</MenuItem>
                        <MenuItem
                          danger
                          onClick={() => {
                            close();
                            const msg = t.ticketCount ? `“${t.name}” has tickets, so it will be archived: no new tickets of this type, existing ones stay.` : `Delete the ticket type “${t.name}”?`;
                            if (confirm(msg)) del.mutate(t);
                          }}
                        >
                          <Trash2 /> {t.ticketCount ? "Archive" : "Delete"}
                        </MenuItem>
                      </>
                    )}
                  </Menu>
                )}
              </ListRow>
            ))}
          </List>
        )}
      </SettingsSection>

      <SettingsSection layout="stack" title="Ticket states" description="Every ticket moves through these states. Customers see the label on the right, and can get an email when it changes. Each ticket type can rename these and choose which states send an email.">
        <List inset={false}>
          {TICKET_STATES.map((s) => (
            <ListRow key={s.id}>
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
              <span className="flex-1 font-medium">{s.label}</span>
              <span className="text-[13px] text-muted">Customer sees “{s.customerLabel}”</span>
            </ListRow>
          ))}
        </List>
      </SettingsSection>
      {editing && <TicketTypeModal type={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </SettingsPage>
  );
}

type DraftField = TicketAttributeDef & { key: string; optionsText: string };
const toDraft = (a: TicketAttributeDef): DraftField => ({ ...a, key: a.id, optionsText: (a.options ?? []).join("\n") });
let fieldSeq = 0;

type StatesDraft = Record<TicketState, TicketStateLabel>;
const DEFAULT_STATES = Object.fromEntries(TICKET_STATES.map((s) => [s.id, { label: "", customerLabel: "", notify: true }])) as StatesDraft;
// Wording that matches the default is shown blank so the placeholder carries it, and a later change to the defaults still applies.
const toStatesDraft = (states: TicketType["states"] | undefined): StatesDraft =>
  Object.fromEntries(
    TICKET_STATES.map((s) => {
      const v = states?.[s.id];
      return [s.id, { label: v && v.label !== s.label ? v.label : "", customerLabel: v && v.customerLabel !== s.customerLabel ? v.customerLabel : "", notify: v?.notify ?? true }];
    }),
  ) as StatesDraft;
const isDefaultStates = (d: StatesDraft) => TICKET_STATES.every((s) => !d[s.id].label.trim() && !d[s.id].customerLabel.trim() && d[s.id].notify);

function TicketTypeModal({ type, onClose }: { type: TicketType | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(type?.name ?? "");
  const [icon, setIcon] = useState(type?.icon ?? "🎫");
  const [description, setDescription] = useState(type?.description ?? "");
  const [category, setCategory] = useState<TicketCategory>(type?.category ?? "customer");
  const [customerCanCreate, setCustomerCanCreate] = useState(type?.customerCanCreate ?? false);
  const [fields, setFields] = useState<DraftField[]>(() => (type?.attributes ?? []).map(toDraft));
  const [states, setStates] = useState<StatesDraft>(() => toStatesDraft(type?.states));
  const locked = !!type?.ticketCount;

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name,
        icon,
        description: description.trim() || null,
        category,
        customerCanCreate: category === "customer" && customerCanCreate,
        attributes: fields.map((f) => ({
          ...(f.id ? { id: f.id } : {}),
          name: f.name,
          type: f.type,
          options: f.type === "list" ? f.optionsText.split("\n").map((o) => o.trim()).filter(Boolean) : undefined,
          required: f.required,
          visibleToCustomer: category === "customer" && f.visibleToCustomer,
          customerCanEdit: category === "customer" && f.customerCanEdit,
        })),
        // null clears any custom wording so the type follows the defaults.
        states: isDefaultStates(states)
          ? null
          : Object.fromEntries(TICKET_STATES.map((s) => [s.id, { label: states[s.id].label.trim(), customerLabel: states[s.id].customerLabel.trim(), notify: states[s.id].notify }])),
      };
      return type ? api.patch(`/inbox/ticket-types/${type.id}`, body) : api.post("/inbox/ticket-types", body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: inboxKeys.ticketTypes });
      toast.ok(type ? "Ticket type saved" : "Ticket type created");
      onClose();
    },
  });

  const update = (key: string, patch: Partial<DraftField>) => setFields((fs) => fs.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  const move = (i: number, d: -1 | 1) =>
    setFields((fs) => {
      const next = [...fs];
      const [x] = next.splice(i, 1);
      next.splice(i + d, 0, x);
      return next;
    });
  const customer = category === "customer";

  return (
    <Modal
      open
      onClose={onClose}
      title={type ? "Edit ticket type" : "New ticket type"}
      width={680}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!name.trim() || fields.some((f) => !f.name.trim())} loading={save.isPending} onClick={() => save.mutate()}>
            {type ? "Save ticket type" : "Create ticket type"}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="grid grid-cols-[auto_1fr] gap-3">
          <Field label="Icon">
            <Select value={icon} onChange={(e) => setIcon(e.target.value)} aria-label="Icon" className="w-20 text-lg">
              {[...new Set([icon, ...ICONS])].map((i) => <option key={i} value={i}>{i}</option>)}
            </Select>
          </Field>
          <Field label="Name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Bug report" maxLength={80} /></Field>
        </div>
        <Field label="Description" hint={customer ? "Shown to customers when they create this ticket." : "For your team."}>
          <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
        </Field>
        <Field label="Category" hint={locked ? "This type has tickets, so its category can't change." : undefined}>
          <div className="grid gap-2 sm:grid-cols-3">
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                disabled={locked}
                aria-pressed={category === c.id}
                onClick={() => setCategory(c.id)}
                className={cx("rounded-lg border px-3 py-2 text-left disabled:cursor-not-allowed", category === c.id ? "border-pine bg-pine-wash" : "border-line-2 hover:bg-paper", locked && category !== c.id && "opacity-50")}
              >
                <span className="block text-sm font-medium">{c.label}</span>
                <span className="block text-xs text-muted">{c.hint}</span>
              </button>
            ))}
          </div>
        </Field>
        {customer && (
          <Toggle label="Customers can create this ticket" description="Adds a “Create a ticket” card to the messenger home, with the fields customers can fill in." checked={customerCanCreate} onChange={setCustomerCanCreate} />
        )}

        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[13px] font-medium text-ink-2">Fields</span>
            <Button size="sm" onClick={() => setFields((fs) => [...fs, { key: `new-${++fieldSeq}`, id: "", name: "", type: "text", required: false, visibleToCustomer: customer, customerCanEdit: false, optionsText: "" }])}>
              <Plus /> Add field
            </Button>
          </div>
          {fields.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line-2 px-4 py-5 text-center text-[13px] text-muted">No fields yet. Tickets still get a title and a conversation.</p>
          ) : (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {fields.map((f, i) => (
                <li key={f.key} className="space-y-2 px-3 py-3">
                  <div className="flex items-center gap-2">
                    <Input aria-label="Field name" placeholder="Field name" value={f.name} onChange={(e) => update(f.key, { name: e.target.value })} className="h-8 flex-1 text-[13px]" maxLength={80} />
                    <Select aria-label="Field type" value={f.type} onChange={(e) => update(f.key, { type: e.target.value as TicketAttributeType })} className="h-8 w-32 text-[13px]">
                      {FIELD_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                    </Select>
                    <IconButton label="Move up" disabled={i === 0} onClick={() => move(i, -1)} size="sm"><ArrowUp /></IconButton>
                    <IconButton label="Move down" disabled={i === fields.length - 1} onClick={() => move(i, 1)} size="sm"><ArrowDown /></IconButton>
                    <IconButton label={`Remove ${f.name || "field"}`} onClick={() => setFields((fs) => fs.filter((x) => x.key !== f.key))} size="sm" className="hover:text-danger"><X /></IconButton>
                  </div>
                  {f.type === "list" && (
                    <Textarea aria-label="Options" rows={3} placeholder={"One option per line\nLow\nHigh"} value={f.optionsText} onChange={(e) => update(f.key, { optionsText: e.target.value })} className="text-[13px]" />
                  )}
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-2">
                    <Check label="Required" checked={f.required} onChange={(v) => update(f.key, { required: v })} />
                    {customer && <Check label="Visible to customer" checked={f.visibleToCustomer || f.customerCanEdit} disabled={f.customerCanEdit} onChange={(v) => update(f.key, { visibleToCustomer: v })} />}
                    {customer && <Check label="Customer can fill in" checked={f.customerCanEdit} onChange={(v) => update(f.key, { customerCanEdit: v, ...(v ? { visibleToCustomer: true } : {}) })} />}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        <StatesEditor states={states} onChange={setStates} customer={customer} />
        <ErrorText error={save.error} />
      </div>
    </Modal>
  );
}

function Check({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={cx("inline-flex items-center gap-1.5", disabled && "opacity-60")}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="size-3.5 accent-[var(--color-pine)]" />
      {label}
    </label>
  );
}

/** Per-type wording for each state; blank inputs keep the default shown as the placeholder. */
function StatesEditor({ states, onChange, customer }: { states: StatesDraft; onChange: (s: StatesDraft) => void; customer: boolean }) {
  const set = (id: TicketState, patch: Partial<TicketStateLabel>) => onChange({ ...states, [id]: { ...states[id], ...patch } });
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-ink-2">States</span>
        {!isDefaultStates(states) && (
          <Button size="sm" variant="ghost" onClick={() => onChange(DEFAULT_STATES)}>
            <RotateCcw /> Reset to defaults
          </Button>
        )}
      </div>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {customer && (
          <li aria-hidden className="hidden grid-cols-[1fr_1fr_auto] gap-2 px-3 pt-2 pb-1.5 text-xs text-muted sm:grid">
            <span className="pl-4.5">Your team sees</span>
            <span>Customer sees</span>
            <span className="invisible">Email the customer</span>
          </li>
        )}
        {TICKET_STATES.map((s) => (
          <li key={s.id} className={cx("grid gap-2 px-3 py-2.5", customer && "sm:grid-cols-[1fr_1fr_auto] sm:items-center")}>
            <label className="flex min-w-0 items-center gap-2">
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden />
              {customer && <span className="w-16 shrink-0 text-xs text-muted sm:hidden">Team</span>}
              <Input aria-label={`${s.label}: label for your team`} placeholder={s.label} value={states[s.id].label} onChange={(e) => set(s.id, { label: e.target.value })} maxLength={40} className="h-8 min-w-0 flex-1 text-[13px]" />
            </label>
            {customer && (
              <>
                <label className="flex min-w-0 items-center gap-2 pl-4.5 sm:pl-0">
                  <span className="w-16 shrink-0 text-xs text-muted sm:hidden">Customer</span>
                  <Input aria-label={`${s.label}: label for the customer`} placeholder={s.customerLabel} value={states[s.id].customerLabel} onChange={(e) => set(s.id, { customerLabel: e.target.value })} maxLength={40} className="h-8 min-w-0 flex-1 text-[13px]" />
                </label>
                <span className="pl-4.5 text-[13px] text-ink-2 sm:pl-0">
                  <Check label="Email the customer" checked={states[s.id].notify} onChange={(v) => set(s.id, { notify: v })} />
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-xs text-muted">{customer ? "Rename states for this type. Customers see their label in the messenger and in emails." : "Rename states for this type. Only your team sees them."}</p>
    </div>
  );
}
