import { Fragment } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { useStore } from "../store";
import { useTick } from "../hooks";
import { ago, fileSize, markdown, replyTimeText } from "../format";
import type { Attachment, ConversationDetail, Message, RealtimeEvent, TicketInfo, TicketState } from "../types";
import { Avatar, AvatarStack, Icon, Spinner } from "../ui";
import { Composer } from "./Composer";
import { StateChip } from "./Tickets";
import { StatusNotice } from "./Status";
import { GIF_MESSAGE } from "./GifPicker";

type Item =
  | { kind: "group"; side: "me" | "them"; author: Message["author"]; messages: Message[] }
  | { kind: "event"; message: Message };

const GROUP_GAP_MS = 5 * 60_000;
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|️|‍|\s){1,16}$/u;
let tempSeq = 0;

function groupMessages(messages: Message[]): Item[] {
  const items: Item[] = [];
  for (const m of messages) {
    if (m.author.type === "system") {
      items.push({ kind: "event", message: m });
      continue;
    }
    const side = m.author.type === "contact" ? "me" : "them";
    const last = items[items.length - 1];
    if (
      last?.kind === "group" &&
      last.side === side &&
      (side === "me" || last.author.id === m.author.id) &&
      new Date(m.createdAt).getTime() - new Date(last.messages[last.messages.length - 1].createdAt).getTime() < GROUP_GAP_MS
    ) {
      last.messages.push(m);
    } else items.push({ kind: "group", side, author: m.author, messages: [m] });
  }
  return items;
}

const TICKET_EVENTS = new Set(["ticket_created", "ticket_state"]);
const visible = (m: Message) =>
  (!m.isNote && m.author.type !== "system") || (m.author.type === "system" && (m.event?.kind === "closed" || (!m.isNote && TICKET_EVENTS.has(String(m.event?.kind)))));

export function ConversationView(props: { id?: string; prefill?: string }) {
  const s = useStore();
  useTick();
  const [id, setId] = useState(props.id);
  const [conv, setConv] = useState<ConversationDetail | null>(null);
  const [ticket, setTicket] = useState<TicketInfo | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(Boolean(props.id));
  const [loadError, setLoadError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const createdHere = useRef(false);

  /* load */
  useEffect(() => {
    if (!id || createdHere.current) return;
    let alive = true;
    setLoading(true);
    api
      .get<{ conversation: ConversationDetail; messages: Message[]; ticket?: TicketInfo | null }>(`/api/widget/conversations/${id}`)
      .then((r) => {
        if (!alive) return;
        setConv(r.conversation);
        setTicket(r.ticket ?? null);
        setMessages(r.messages);
        setLoadError(null);
      })
      .catch((e: Error) => alive && setLoadError(e.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [id]);

  /* realtime: per-conversation topic (agent typing, read receipts) */
  useEffect(() => {
    if (!id) return;
    const rt = s.realtime();
    rt?.subscribe(`conversation:${id}`);
    return () => rt?.unsubscribe(`conversation:${id}`);
  }, [id]);

  useEffect(
    () =>
      s.onEvent((e: RealtimeEvent) => {
        if (!id) return;
        if (e.type === "message.created" && e.conversationId === id) {
          const m = e.message as Message;
          if (!visible(m)) return;
          setMessages((list) => {
            if (list.some((x) => x.id === m.id)) return list;
            // Our own message echoed back before the POST resolved: swap the optimistic copy.
            const i = m.author.type === "contact" ? list.findIndex((x) => x.pending === "sending" && x.body === m.body) : -1;
            if (i >= 0) return [...list.slice(0, i), m, ...list.slice(i + 1)];
            return [...list, m];
          });
          if (m.author.type === "agent") setConv((c) => (c ? { ...c, agentLastReadAt: m.createdAt, assignee: c.assignee ?? null } : c));
        }
        if (e.type === "conversation.read" && e.by === "agent" && e.conversationId === id)
          setConv((c) => (c ? { ...c, agentLastReadAt: String(e.at) } : c));
        if (e.type === "conversation.updated") {
          const u = e.conversation as { id: string; status: ConversationDetail["status"]; ticketState?: TicketState; ticketTitle?: string };
          if (u?.id === id) {
            setConv((c) => (c ? { ...c, status: u.status, closedAt: u.status === "closed" ? new Date().toISOString() : c.closedAt } : c));
            // Ticket state/title changed (or the conversation just became a ticket): refresh the ticket card.
            if (u.ticketState)
              api
                .get<{ ticket?: TicketInfo | null }>(`/api/widget/conversations/${id}`)
                .then((r) => setTicket(r.ticket ?? null))
                .catch(() => {});
          }
        }
      }),
    [id],
  );

  /* read receipts: mark read while the messenger is open on this conversation */
  const lastAgentId = useMemo(() => [...messages].reverse().find((m) => m.author.type !== "contact")?.id, [messages]);
  useEffect(() => {
    if (!id || !s.open || !lastAgentId) return;
    if (document.visibilityState === "visible") s.markRead(id);
  }, [id, s.open, lastAgentId]);
  useEffect(() => {
    const onVis = () => id && s.open && document.visibilityState === "visible" && s.markRead(id);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [id, s.open]);

  /* auto-scroll */
  const typing = id ? s.typing[id] : undefined;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, typing, loading, conv?.status, ticket?.state]);

  /* send */
  async function send(body: string, attachments: Attachment[], retryOf?: string) {
    const temp: Message = {
      id: `tmp-${++tempSeq}`,
      conversationId: id ?? "",
      body,
      isNote: false,
      attachments,
      event: null,
      createdAt: new Date().toISOString(),
      author: { type: "contact", id: s.contact.id, name: s.contact.name ?? "You", avatarUrl: s.contact.avatarUrl },
      pending: "sending",
    };
    setMessages((l) => [...l.filter((x) => x.id !== retryOf), temp]);
    stick.current = true;
    const payload = { body, attachments: attachments.map((a) => ({ id: a.id })) };
    try {
      let msg: Message;
      if (!id) {
        const r = await api.post<{ conversation: { id: string; status: ConversationDetail["status"] }; message: Message }>(
          "/api/widget/conversations",
          payload,
        );
        createdHere.current = true;
        setId(r.conversation.id);
        setConv({
          id: r.conversation.id,
          status: r.conversation.status,
          channel: "chat",
          agentLastReadAt: null,
          contactLastReadAt: null,
          rating: null,
          ratingRemark: null,
          closedAt: null,
          createdAt: new Date().toISOString(),
          assignee: null,
        });
        s.replace({ name: "conversation", id: r.conversation.id });
        msg = r.message;
      } else {
        const r = await api.post<{ message: Message; conversation: { status: ConversationDetail["status"] } }>(
          `/api/widget/conversations/${id}/messages`,
          payload,
        );
        msg = r.message;
        setConv((c) => (c ? { ...c, status: r.conversation.status } : c));
      }
      setMessages((l) => (l.some((x) => x.id === msg.id) ? l.filter((x) => x.id !== temp.id) : l.map((x) => (x.id === temp.id ? msg : x))));
      s.sound("sent");
      s.refreshConversations();
    } catch (e) {
      setMessages((l) => l.map((x) => (x.id === temp.id ? { ...x, pending: "failed", event: { error: (e as Error).message } } : x)));
    }
  }

  function onTyping(t: boolean) {
    if (id) s.realtime()?.send({ type: "typing", conversationId: id, typing: t });
  }

  const items = useMemo(() => groupMessages(messages), [messages]);
  // Reply buttons stay until the contact answers (by tapping one or typing).
  const lastNonEvent = [...messages].reverse().find((m) => m.author.type !== "system");
  const lastThem = lastNonEvent && lastNonEvent.author.type !== "contact" && lastNonEvent.quickReplies?.length ? lastNonEvent : undefined;
  const lastMine = [...messages].reverse().find((m) => m.author.type === "contact" && !m.pending);
  const seen = Boolean(lastMine && conv?.agentLastReadAt && new Date(conv.agentLastReadAt) >= new Date(lastMine.createdAt));
  const firstMineGroup = items.findIndex((i) => i.kind === "group" && i.side === "me" && i.messages.some((m) => !m.pending));
  const { settings, team } = s.boot;
  const askEmail = settings.askEmail && s.contact.kind === "lead";
  const assignee = conv?.assignee ?? null;

  return (
    <div class="view conversation">
      <header class="vh conv-head">
        <div class="vh-row">
          <button type="button" class="icon-btn" onClick={s.canGoBack ? s.back : () => s.setTab("messages")} aria-label="Back">
            <Icon.back />
          </button>
          <div class="conv-head-who">
            {ticket ? (
              <span class="ticket-head-icon" aria-hidden="true">{ticket.type?.icon ?? "🎫"}</span>
            ) : assignee ? <Avatar name={assignee.name} url={assignee.avatarUrl} size={36} /> : <AvatarStack team={team} size={36} />}
            {ticket ? (
              <span class="conv-head-text">
                <span class="conv-head-name">{ticket.title}</span>
                <span class="conv-head-sub">
                  Ticket #{ticket.number} · {ticket.stateLabel}
                </span>
              </span>
            ) : (
              <span class="conv-head-text">
                <span class="conv-head-name">{assignee?.name ?? settings.workspace.name}</span>
                <span class="conv-head-sub">{assignee ? "The team can also help" : replyTimeText(settings.replyTime, settings.replyTimeCustom)}</span>
              </span>
            )}
          </div>
          <button type="button" class="icon-btn" onClick={s.close} aria-label="Close messenger">
            <Icon.close />
          </button>
        </div>
      </header>

      {!id && !ticket && messages.length === 0 && <StatusNotice />}

      <div
        class="scroll thread"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget as HTMLDivElement;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        aria-live="polite"
      >
        {ticket ? (
          <TicketCard ticket={ticket} messages={messages} />
        ) : (
          messages.length === 0 && !loading && <p class="thread-intro">Ask us anything, or share your feedback.</p>
        )}

        {loading && (
          <div class="center-pad">
            <Spinner />
          </div>
        )}
        {loadError && (
          <p class="inline-error" role="alert">
            {loadError}
          </p>
        )}

        {items.map((item, idx) => (
          <Fragment key={item.kind === "group" ? item.messages[0].id : item.message.id}>
            {item.kind === "event" ? (
              ticket && item.message.event?.kind === "closed" ? null : (
                <div class={`thread-event${item.message.event?.kind === "ticket_state" ? " ticket-event" : ""}`}>
                  <span>{eventText(item.message)} · {ago(item.message.createdAt)}</span>
                </div>
              )
            ) : (
              <MessageGroup
                item={item}
                isLastMine={item.side === "me" && item.messages.includes(lastMine as Message)}
                seen={seen}
                onRetry={(m) => send(m.body, m.attachments, m.id)}
                quickReplies={item.side === "them" && item.messages.includes(lastThem as Message) ? (lastThem?.quickReplies ?? null) : null}
                onQuickReply={(q) => send(q, [])}
              />
            )}
            {askEmail && idx === firstMineGroup && <EmailCapture />}
          </Fragment>
        ))}

        {typing && (
          <div class="msg-group them typing-row">
            <span class="msg-avatar">
              <Avatar name={typing.name} url={typing.avatarUrl} size={28} />
            </span>
            <div class="bubble typing" aria-label={`${typing.name} is typing`}>
              <span />
              <span />
              <span />
            </div>
          </div>
        )}

        {conv?.status === "closed" && conv.channel === "chat" && id && !ticket && <RatingCard conv={conv} onRated={(r, remark) => setConv({ ...conv, rating: r, ratingRemark: remark })} />}
      </div>

      <Composer onSend={(b, a) => send(b, a)} onTyping={onTyping} prefill={props.prefill} autoFocus={!s.mobile || !id} />
    </div>
  );
}

function MessageGroup({
  item,
  isLastMine,
  seen,
  onRetry,
  quickReplies,
  onQuickReply,
}: {
  item: Extract<Item, { kind: "group" }>;
  isLastMine: boolean;
  seen: boolean;
  onRetry: (m: Message) => void;
  quickReplies?: string[] | null;
  onQuickReply?: (q: string) => void;
}) {
  const last = item.messages[item.messages.length - 1];
  const failed = last.pending === "failed";
  const sending = last.pending === "sending";
  return (
    <div class={`msg-group ${item.side}`}>
      {item.side === "them" && (
        <span class="msg-avatar">
          <Avatar name={item.author.name} url={item.author.avatarUrl} size={28} />
        </span>
      )}
      <div class="msg-col">
        {item.messages.map((m, i) => {
          const pos = item.messages.length === 1 ? "single" : i === 0 ? "first" : i === item.messages.length - 1 ? "last" : "middle";
          const images = m.attachments.filter((a) => a.contentType.startsWith("image/") && a.contentType !== "image/svg+xml");
          const files = m.attachments.filter((a) => !images.includes(a));
          const emojiOnly = m.body.length <= 16 && EMOJI_ONLY.test(m.body) && !m.attachments.length;
          const gif = GIF_MESSAGE.exec(m.body.trim())?.[1];
          return (
            <div key={m.id} class={`msg${m.pending ? ` ${m.pending}` : ""}`}>
              {gif ? (
                <a class="msg-gif" href={gif} target="_blank" rel="noopener noreferrer">
                  <img src={gif} alt="GIF" loading="lazy" />
                </a>
              ) : m.body && (
                <div class={emojiOnly ? "emoji-only" : `bubble ${pos}`}>
                  {emojiOnly ? m.body : <div class="md" dangerouslySetInnerHTML={{ __html: markdown(m.body) }} />}
                </div>
              )}
              {images.map((a) => (
                <a key={a.id} class="msg-img" href={a.url} target="_blank" rel="noopener noreferrer">
                  <img src={a.url} alt={a.filename} loading="lazy" />
                </a>
              ))}
              {files.map((a) => (
                <a key={a.id} class="msg-file" href={a.url} target="_blank" rel="noopener noreferrer" download={a.filename}>
                  <Icon.file size={18} />
                  <span class="msg-file-name">{a.filename}</span>
                  <span class="msg-file-size">{fileSize(a.size)}</span>
                </a>
              ))}
            </div>
          );
        })}
        {quickReplies && quickReplies.length > 0 && (
          <div class="quick-replies" role="group" aria-label="Quick replies">
            {quickReplies.map((q) => (
              <button key={q} type="button" class="quick-reply" onClick={() => onQuickReply?.(q)}>
                {q}
              </button>
            ))}
          </div>
        )}
        <span class="msg-meta">
          {failed ? (
            <button type="button" class="retry" onClick={() => onRetry(last)}>
              <Icon.retry /> Not sent. Try again
            </button>
          ) : sending ? (
            "Sending…"
          ) : isLastMine && seen ? (
            `Seen · ${ago(last.createdAt)}`
          ) : item.side === "them" ? (
            `${item.author.name} · ${ago(last.createdAt)}`
          ) : (
            ago(last.createdAt)
          )}
        </span>
      </div>
    </div>
  );
}

/**
 * Intercom-style "Get notified by email" card for anonymous visitors.
 * If the email belongs to an existing contact, the server emails a 6-digit code;
 * entering it merges this visitor into that contact (their earlier conversations appear).
 */
function EmailCapture() {
  const s = useStore();
  const [email, setEmail] = useState("");
  const [step, setStep] = useState<"email" | "code" | "done">(s.contact.email ? "done" : "email");
  const [pending, setPending] = useState("");
  const [code, setCode] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submitEmail(e?: Event) {
    e?.preventDefault();
    const v = (step === "code" ? pending : email).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return setError("Enter a valid email address, like name@example.com");
    setSaving(true);
    setError(null);
    try {
      const r = await api.patch<{ contact: typeof s.contact; token: string; verificationRequired?: boolean }>("/api/widget/me", { email: v });
      if (r.verificationRequired) {
        setPending(v);
        setCode("");
        setStep("code");
        if (step === "code") setNotice("We sent a new code.");
      } else {
        s.setContact(r.contact, r.token);
        setStep("done");
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function submitCode(e: Event) {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.trim())) return setError("Enter the 6-digit code from the email");
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api.post<{ contact: typeof s.contact; token: string; merged?: boolean }>("/api/widget/me/verify-email", { email: pending, code: code.trim() });
      s.setContact(r.contact, r.token);
      setStep("done");
      if (r.merged) void s.refreshConversations();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div class="msg-group them bot-card">
      <span class="msg-avatar">
        <Avatar name={s.boot.settings.workspace.name} url={s.boot.settings.workspace.logoUrl} size={28} />
      </span>
      <div class="msg-col">
        <div class="capture">
          {step === "email" && (
            <form onSubmit={submitEmail}>
              <p class="capture-title">Get notified by email</p>
              <p class="capture-text">We'll reply here, and also email you so you don't miss it.</p>
              <div class="capture-field">
                <input
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  placeholder="email@example.com"
                  aria-label="Your email"
                  value={email}
                  onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
                />
                <button type="submit" class="capture-go" disabled={saving} aria-label="Save email">
                  {saving ? <Spinner /> : <Icon.arrowUp />}
                </button>
              </div>
            </form>
          )}
          {step === "code" && (
            <form onSubmit={submitCode}>
              <p class="capture-title">
                <Icon.mail size={16} /> Check your email
              </p>
              <p class="capture-text">
                You've talked with us before as <b>{pending}</b>. Enter the 6-digit code we sent there to pick up where you left off.
              </p>
              <div class="capture-field">
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="123456"
                  aria-label="Verification code"
                  class="capture-code"
                  value={code}
                  onInput={(e) => setCode((e.target as HTMLInputElement).value.replace(/\D/g, ""))}
                />
                <button type="submit" class="capture-go" disabled={saving} aria-label="Verify code">
                  {saving ? <Spinner /> : <Icon.arrowUp />}
                </button>
              </div>
              <p class="capture-text capture-actions">
                <button type="button" class="link-btn" disabled={saving} onClick={() => void submitEmail()}>
                  Send a new code
                </button>
                {" · "}
                <button
                  type="button"
                  class="link-btn"
                  onClick={() => {
                    setStep("email");
                    setEmail(pending);
                    setError(null);
                    setNotice(null);
                  }}
                >
                  Use a different email
                </button>
              </p>
            </form>
          )}
          {step === "done" && (
            <div>
              <p class="capture-title">
                <Icon.mail size={16} /> You'll be notified by email
              </p>
              <p class="capture-text">
                We'll email <b>{s.contact.email}</b> when the team replies.{" "}
                <button
                  type="button"
                  class="link-btn"
                  onClick={() => {
                    setEmail(s.contact.email ?? "");
                    setStep("email");
                  }}
                >
                  Change
                </button>
              </p>
            </div>
          )}
          {notice && !error && <p class="capture-text" role="status">{notice}</p>}
          {error && (
            <p class="capture-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

const FACES: { value: number; emoji: string; label: string }[] = [
  { value: 1, emoji: "😠", label: "Terrible" },
  { value: 2, emoji: "🙁", label: "Bad" },
  { value: 3, emoji: "😐", label: "OK" },
  { value: 4, emoji: "🙂", label: "Good" },
  { value: 5, emoji: "🤩", label: "Amazing" },
];

function RatingCard({ conv, onRated }: { conv: ConversationDetail; onRated: (rating: number, remark: string | null) => void }) {
  const [remark, setRemark] = useState(conv.ratingRemark ?? "");
  const [stage, setStage] = useState<"rate" | "remark" | "done">(conv.rating ? (conv.ratingRemark ? "done" : "remark") : "rate");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(rating: number, text: string | null) {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/widget/conversations/${conv.id}/rating`, { rating, remark: text });
      onRated(rating, text);
      setStage(text ? "done" : "remark");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const chosen = FACES.find((f) => f.value === conv.rating);
  return (
    <div class="rating">
      {stage === "rate" ? (
        <>
          <p class="rating-title">Rate your conversation</p>
          <div class="faces" role="radiogroup" aria-label="Rating">
            {FACES.map((f) => (
              <button key={f.value} type="button" class="face" role="radio" aria-checked={false} aria-label={f.label} title={f.label} disabled={busy} onClick={() => submit(f.value, null)}>
                {f.emoji}
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <p class="rating-title">
            {chosen && <span class="rating-chosen">{chosen.emoji}</span>} Thanks for your feedback
          </p>
          {stage === "remark" ? (
            <form
              class="remark"
              onSubmit={(e) => {
                e.preventDefault();
                if (remark.trim() && conv.rating) submit(conv.rating, remark.trim());
              }}
            >
              <textarea
                rows={2}
                placeholder="Tell us more (optional)"
                aria-label="Tell us more"
                value={remark}
                onInput={(e) => setRemark((e.target as HTMLTextAreaElement).value)}
              />
              <button type="submit" class="btn-primary sm" disabled={busy || !remark.trim()}>
                Send feedback
              </button>
            </form>
          ) : (
            conv.ratingRemark && <p class="rating-remark">“{conv.ratingRemark}”</p>
          )}
        </>
      )}
      {error && (
        <p class="capture-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

const CUSTOMER_STATE_LABELS: Record<TicketState, string> = {
  submitted: "Submitted",
  in_progress: "In progress",
  waiting_on_customer: "Waiting on you",
  resolved: "Resolved",
};

function eventText(m: Message) {
  const kind = m.event?.kind;
  if (kind === "ticket_created") return "Ticket submitted";
  if (kind === "ticket_state") return `Ticket moved to ${CUSTOMER_STATE_LABELS[String(m.event?.to) as TicketState] ?? "a new state"}`;
  return "Conversation closed";
}

const STEPS: { id: TicketState; label: string }[] = [
  { id: "submitted", label: "Submitted" },
  { id: "in_progress", label: "In progress" },
  { id: "resolved", label: "Resolved" },
];

/** Ticket summary at the top of the thread: title, state timeline and the fields the customer may see. */
function TicketCard({ ticket, messages }: { ticket: TicketInfo; messages: Message[] }) {
  const reachedAt = new Map<string, string>();
  reachedAt.set("submitted", ticket.createdAt);
  for (const m of messages) if (m.event?.kind === "ticket_state" && typeof m.event.to === "string") reachedAt.set(m.event.to, m.createdAt);
  const steps = ticket.state === "waiting_on_customer" ? [STEPS[0], STEPS[1], { id: "waiting_on_customer" as TicketState, label: ticket.stateLabel }, STEPS[2]] : STEPS;
  const current = steps.findIndex((x) => x.id === ticket.state);
  return (
    <section class="ticket-card" aria-label="Ticket details">
      <div class="ticket-card-head">
        <span class="ticket-card-type">
          {ticket.type?.icon ?? "🎫"} {ticket.type?.name ?? "Ticket"} · #{ticket.number}
        </span>
        <StateChip ticket={ticket} />
      </div>
      <h2 class="ticket-card-title">{ticket.title}</h2>
      <ol class="timeline" aria-label="Progress">
        {steps.map((st, i) => {
          const done = i <= current;
          const when = done ? reachedAt.get(st.id) : undefined;
          return (
            <li key={st.id} class={`step${done ? " done" : ""}${i === current ? " current" : ""}`} aria-current={i === current ? "step" : undefined}>
              <span class="step-dot">{done && <Icon.check size={10} />}</span>
              <span class="step-label">{st.label}</span>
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
