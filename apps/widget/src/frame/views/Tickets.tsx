import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { useStore } from "../store";
import { useTick } from "../hooks";
import { ago } from "../format";
import type { ConversationSummary, TicketField, TicketInfo, TicketState, TicketTypePublic } from "../types";
import { Empty, Icon, Spinner, ViewHeader } from "../ui";

/** State chip, colored by state (the same palette as the team inbox). */
const STATE_COLORS: Record<TicketState, string> = {
  submitted: "#2f6fb3",
  in_progress: "#b8860b",
  waiting_on_customer: "#7a3e9d",
  resolved: "#1f7a4d",
};

export function StateChip({ ticket }: { ticket: Pick<TicketInfo, "state" | "stateLabel"> }) {
  const color = STATE_COLORS[ticket.state] ?? "#737376";
  return (
    <span class="state-chip" style={{ color, background: `${color}14` }}>
      <span class="state-dot" style={{ background: color }} />
      {ticket.stateLabel}
    </span>
  );
}

/** Tickets tab: the contact's customer tickets with their state. */
export function Tickets() {
  const s = useStore();
  useTick();
  const [list, setList] = useState<ConversationSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .get<{ conversations: ConversationSummary[] }>("/api/widget/tickets")
        .then((r) => alive && (setList(r.conversations), setError(null)))
        .catch((e: Error) => alive && setError(e.message));
    load();
    const off = s.onEvent((e) => {
      if (e.type === "conversation.updated" || e.type === "message.created" || e.type === "socket.open") load();
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  const creatable = s.boot.tickets?.types ?? [];
  const open = list?.filter((c) => c.ticket && c.ticket.state !== "resolved") ?? [];
  const resolved = list?.filter((c) => c.ticket?.state === "resolved") ?? [];

  return (
    <div class="view">
      <ViewHeader center title="Tickets" onClose={s.close} />
      <div class="scroll">
        {error && !list ? (
          <p class="inline-error" role="alert">{error}</p>
        ) : !list ? (
          <div class="center-pad"><Spinner /></div>
        ) : list.length === 0 ? (
          <Empty icon={<Icon.ticket size={32} />} title="No tickets" text="When the team opens a ticket for you, you can follow its progress here." />
        ) : (
          <>
            {open.length > 0 && <TicketList title="Open" items={open} />}
            {resolved.length > 0 && <TicketList title="Resolved" items={resolved} />}
          </>
        )}
      </div>
      {creatable.length > 0 && (
        <div class="floating-action">
          <button type="button" class="btn-primary" onClick={() => s.push({ name: "ticket-new", typeId: creatable[0].id })}>
            Create a ticket
            <Icon.ticket size={18} />
          </button>
        </div>
      )}
    </div>
  );
}

function TicketList({ title, items }: { title: string; items: ConversationSummary[] }) {
  const s = useStore();
  return (
    <>
      <p class="section-label">{title}</p>
      <ul class="conv-list ticket-list">
        {items.map((c) => {
          const t = c.ticket!;
          return (
            <li key={c.id}>
              <button type="button" class={`conv-row${c.unreadCount ? " unread" : ""}`} onClick={() => s.push({ name: "conversation", id: c.id })}>
                <span class="ticket-icon" aria-hidden="true">{t.type?.icon ?? "🎫"}</span>
                <span class="conv-text">
                  <span class="conv-preview">{t.title}</span>
                  <span class="conv-meta ticket-meta">
                    <StateChip ticket={t} />
                    <span>#{t.number} · {ago(c.lastMessageAt)}</span>
                  </span>
                </span>
                {c.unreadCount > 0 ? <span class="dot" aria-label={`${c.unreadCount} unread`} /> : <Icon.chevronRight />}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** "Create a ticket" form with the fields the customer can fill in. */
export function TicketNew({ typeId }: { typeId: string }) {
  const s = useStore();
  const types = (s.boot.tickets?.types ?? []).filter((t) => t.customerCanCreate);
  const [currentId, setCurrentId] = useState(typeId);
  const type = types.find((t) => t.id === currentId) ?? types[0];
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!type)
    return (
      <div class="view">
        <ViewHeader title="Create a ticket" onBack={s.back} />
        <Empty title="Tickets aren't available" text="Send us a message instead and we'll help you there." />
      </div>
    );

  const fields = type.attributes.filter((a) => a.customerCanEdit);

  async function submit(e: Event) {
    e.preventDefault();
    const missing = fields.find((f) => f.required && f.type !== "boolean" && (values[f.id] === undefined || String(values[f.id]).trim() === ""));
    if (missing) return setError(`Fill in “${missing.name}”`);
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ conversation: { id: string } }>("/api/widget/tickets", { typeId: type!.id, attributes: values });
      s.sound("sent");
      s.refreshConversations();
      s.replace({ name: "conversation", id: r.conversation.id });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="view">
      <ViewHeader title="Create a ticket" onBack={s.back} onClose={s.close} />
      <form class="scroll ticket-form" onSubmit={submit}>
        {types.length > 1 && (
          <label class="field">
            <span class="field-label">What do you need help with?</span>
            <select value={type.id} onChange={(e) => { setCurrentId((e.target as HTMLSelectElement).value); setValues({}); }}>
              {types.map((t) => <option key={t.id} value={t.id}>{t.icon} {t.name}</option>)}
            </select>
          </label>
        )}
        <div class="ticket-form-head">
          <span class="ticket-form-icon" aria-hidden="true">{type.icon}</span>
          <div>
            <p class="card-title">{type.name}</p>
            {type.description && <p class="card-sub">{type.description}</p>}
          </div>
        </div>
        {fields.map((f) => (
          <FieldInput key={f.id} field={f} value={values[f.id]} onChange={(v) => setValues((x) => ({ ...x, [f.id]: v }))} />
        ))}
        {error && <p class="capture-error" role="alert">{error}</p>}
        <button type="submit" class="btn-primary block-btn" disabled={busy}>
          {busy ? <Spinner /> : "Submit ticket"}
        </button>
        <p class="ticket-form-note">We'll keep you posted here and by email as it moves along.</p>
      </form>
    </div>
  );
}

function FieldInput({ field: f, value, onChange }: { field: TicketField; value: unknown; onChange: (v: unknown) => void }) {
  const id = `tf-${f.id}`;
  const str = value === undefined || value === null ? "" : String(value);
  const label = (
    <label class="field-label" for={id}>
      {f.name}
      {f.required ? "" : <span class="field-optional"> (optional)</span>}
    </label>
  );
  const val = (e: Event) => (e.target as HTMLInputElement).value;
  let input;
  switch (f.type) {
    case "long_text":
      input = <textarea id={id} rows={4} value={str} onInput={(e) => onChange(val(e))} />;
      break;
    case "number":
      input = <input id={id} type="number" value={str} onInput={(e) => onChange(val(e))} />;
      break;
    case "date":
      input = <input id={id} type="date" value={str} onInput={(e) => onChange(val(e))} />;
      break;
    case "list":
      input = (
        <select id={id} value={str} onChange={(e) => onChange(val(e))}>
          <option value="">Choose…</option>
          {f.options?.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      );
      break;
    case "boolean":
      return (
        <label class="field field-check">
          <input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
          <span>{f.name}</span>
        </label>
      );
    default:
      input = <input id={id} type="text" value={str} maxLength={500} onInput={(e) => onChange(val(e))} />;
  }
  return (
    <div class="field">
      {label}
      {input}
    </div>
  );
}

/** Home card: "Create a ticket" (when a customer-creatable type exists). */
export function CreateTicketCard({ types }: { types: TicketTypePublic[] }) {
  const s = useStore();
  if (!types.length) return null;
  const first = types[0];
  return (
    <button
      type="button"
      class="card card-link send-card"
      onClick={() => {
        s.setTab("tickets");
        s.push({ name: "ticket-new", typeId: first.id });
      }}
    >
      <span class="send-card-text">
        <span class="card-title">Create a ticket</span>
        <span class="card-sub">{types.length === 1 ? first.description || first.name : "Report a problem or request something, and track it here"}</span>
      </span>
      <span class="send-card-icon">
        <Icon.ticket size={22} />
      </span>
    </button>
  );
}
