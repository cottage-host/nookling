import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { useStore } from "../store";
import { useTick } from "../hooks";
import { ago } from "../format";
import type { ConversationSummary, Message, TicketField, TicketInfo, TicketState, TicketTypePublic } from "../types";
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
    <span class="state-chip" style={{ "--tone": color }}>
      <span class="state-dot" />
      {ticket.stateLabel}
    </span>
  );
}

/** The contact's customer tickets, kept fresh from realtime events. Pass `enabled: false` to skip the request. */
function useTickets(enabled = true) {
  const s = useStore();
  const [list, setList] = useState<ConversationSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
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
  }, [enabled]);
  return { list, error };
}

/** Tickets tab: the contact's customer tickets with their state. */
export function Tickets() {
  const s = useStore();
  useTick();
  const { list, error } = useTickets();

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
              <button type="button" class={`conv-row${c.unreadCount ? " unread" : ""}`} onClick={() => s.push({ name: "ticket", id: c.id })}>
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
      s.ticketCreated();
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
        // Before the contact's first ticket there's no Tickets tab yet: open the form over Home.
        if (s.ticketsTab) s.setTab("tickets");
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

/** Home card: up to three unresolved tickets, newest activity first. */
export function RecentTicketsCard() {
  const s = useStore();
  const { list } = useTickets(s.ticketsTab);
  const open = (list ?? []).filter((c) => c.ticket && c.ticket.state !== "resolved").slice(0, 3);
  if (!s.ticketsTab || !open.length) return null;
  return (
    <div class="card recent-tickets">
      <span class="card-label">Recent tickets</span>
      <ul class="link-list">
        {open.map((c) => {
          const t = c.ticket!;
          return (
            <li key={c.id}>
              <button type="button" class="link-row recent-ticket" onClick={() => s.push({ name: "ticket", id: c.id })}>
                <span class="ticket-icon sm" aria-hidden="true">{t.type?.icon ?? "🎫"}</span>
                <span class="recent-ticket-text">
                  <span class="recent-ticket-title">{t.title}</span>
                  <StateChip ticket={t} />
                </span>
                {c.unreadCount > 0 ? <span class="dot" aria-label={`${c.unreadCount} unread`} /> : <Icon.chevronRight />}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Compact bar at the top of a ticket's conversation; opens the ticket's details. */
export function TicketPill({ ticket, onOpen }: { ticket: TicketInfo; onOpen: () => void }) {
  return (
    <button type="button" class="ticket-pill" onClick={onOpen} aria-label={`Ticket details: ${ticket.title}, ${ticket.stateLabel}`}>
      <span class="ticket-pill-icon" aria-hidden="true">{ticket.type?.icon ?? "🎫"}</span>
      <span class="ticket-pill-title">{ticket.title}</span>
      <StateChip ticket={ticket} />
      <Icon.chevronRight size={16} />
    </button>
  );
}

/** A ticket's details: type, title, progress and the fields the customer may see, with a way into its conversation. */
export function TicketDetail({ id }: { id: string }) {
  const s = useStore();
  useTick();
  const [ticket, setTicket] = useState<TicketInfo | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [error, setError] = useState<string | null>(null);
  const unread = s.conversations?.find((c) => c.id === id)?.unreadCount ?? 0;

  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .get<{ messages: Message[]; ticket?: TicketInfo | null }>(`/api/widget/conversations/${encodeURIComponent(id)}`)
        .then((r) => {
          if (!alive) return;
          setTicket(r.ticket ?? null);
          setMessages(r.messages);
          setError(r.ticket ? null : "This ticket isn't available any more.");
        })
        .catch((e: Error) => alive && setError(e.message));
    load();
    const off = s.onEvent((e) => {
      if (e.type === "socket.open") return load();
      if (e.type === "conversation.updated" && (e.conversation as { id?: string } | undefined)?.id === id) return load();
      if (e.type === "message.created" && e.conversationId === id && (e.message as Message).event?.kind === "ticket_state") load();
    });
    return () => {
      alive = false;
      off();
    };
  }, [id]);

  function viewConversation() {
    // Came here from the conversation's ticket bar: step back rather than stacking it again.
    const prev = s.previous;
    if (prev?.name === "conversation" && prev.id === id) s.back();
    else s.push({ name: "conversation", id });
  }

  return (
    <div class="view">
      <ViewHeader title={ticket ? `Ticket #${ticket.number}` : "Ticket"} onBack={s.canGoBack ? s.back : () => s.setTab("tickets")} onClose={s.close} />
      <div class="scroll ticket-detail">
        {error && !ticket ? (
          <p class="inline-error" role="alert">{error}</p>
        ) : !ticket ? (
          <div class="center-pad"><Spinner /></div>
        ) : (
          <>
            <TicketCard ticket={ticket} messages={messages} />
            <button type="button" class="btn-primary block-btn" onClick={viewConversation}>
              <Icon.messages size={18} filled />
              View the conversation
              {unread > 0 && <span class="dot" aria-label={`${unread} unread`} />}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

const STEPS: { id: TicketState; label: string }[] = [
  { id: "submitted", label: "Submitted" },
  { id: "in_progress", label: "In progress" },
  { id: "resolved", label: "Resolved" },
];

/** Ticket summary: title, state timeline and the fields the customer may see. */
function TicketCard({ ticket, messages }: { ticket: TicketInfo; messages: Message[] }) {
  const reachedAt = new Map<string, string>();
  reachedAt.set("submitted", ticket.createdAt);
  // Ticket types can rename states: use the type's current names, falling back to what the events carried.
  const labels = new Map<string, string>(STEPS.map((x) => [x.id, x.label]));
  for (const m of messages) {
    if (m.event?.kind !== "ticket_state" || typeof m.event.to !== "string") continue;
    reachedAt.set(m.event.to, m.createdAt);
    if (typeof m.event.customerLabel === "string" && m.event.customerLabel) labels.set(m.event.to, m.event.customerLabel);
  }
  for (const [k, v] of Object.entries(ticket.stateLabels ?? {})) if (v) labels.set(k, v);
  labels.set(ticket.state, ticket.stateLabel);
  const ids: TicketState[] = ticket.state === "waiting_on_customer" ? ["submitted", "in_progress", "waiting_on_customer", "resolved"] : STEPS.map((x) => x.id);
  const current = ids.indexOf(ticket.state);
  return (
    <section class="ticket-card" aria-label="Ticket details">
      <div class="ticket-card-head">
        <span class="ticket-card-type">
          <span class="ticket-icon sm" aria-hidden="true">{ticket.type?.icon ?? "🎫"}</span>
          {ticket.type?.name ?? "Ticket"}
        </span>
        <span class="ticket-card-number">#{ticket.number}</span>
      </div>
      <h2 class="ticket-card-title">{ticket.title}</h2>
      <ol class="timeline" aria-label="Progress">
        {ids.map((st, i) => {
          const done = i <= current;
          const when = done ? reachedAt.get(st) : undefined;
          return (
            <li key={st} class={`step${done ? " done" : ""}${i === current ? " current" : ""}`} aria-current={i === current ? "step" : undefined}>
              <span class="step-dot">{done && <Icon.check size={10} />}</span>
              <span class="step-label">{labels.get(st)}</span>
              {when && <span class="step-when">{ago(when)}</span>}
            </li>
          );
        })}
      </ol>
      {ticket.attributes.length > 0 && (
        <dl class="ticket-attrs">
          {ticket.attributes.map((a) => (
            <div key={a.id} class="ticket-attr">
              <dt>{a.name}</dt>
              <dd>{a.type === "boolean" ? (a.value ? "Yes" : "No") : String(a.value)}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
