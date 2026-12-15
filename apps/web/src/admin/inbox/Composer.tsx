import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AtSign, BookOpen, Hash, Loader2, Paperclip, Plus, SquareMousePointer, X } from "lucide-react";
import { api, qs } from "@/lib/api";
import { realtime } from "@/lib/realtime";
import { useMe, usePublicSettings } from "@/lib/session";
import { Avatar, Button, cx, focusRing, focusWithinRing, toast } from "@/components/ui";
import { useInvalidateInbox, useSavedReplies, useTeam } from "./hooks";
import type { Attachment, ConversationDetail, Message } from "./types";
import { ComposerPalette } from "./ComposerCommands";
import { modKey } from "../command/Palette";
import { GifPicker, gifMarkdown } from "./GifPicker";
import { COMPOSER_INSERT, ComposerAiButton, type ComposerInsert } from "./ai";
import { RichEditor, type RichEditorHandle } from "@/components/editor/RichEditor";

type Mode = "reply" | "note";
type Draft = { reply: string; note: string; mode: Mode; files: Attachment[]; quick: string[] | null };
type PickerKind = "saved" | "article" | "mention";
type Picker = { kind: PickerKind; inline: boolean; query: string };
type Option = { id: string; label: string; detail?: string; avatar?: { name: string; src: string | null }; insert: string };

// Drafts survive switching between conversations (per tab).
const drafts = new Map<string, Draft>();
const emptyDraft = (): Draft => ({ reply: "", note: "", mode: "reply", files: [], quick: null });
const MAX_QUICK = 4;

const isTyping = (el: Element | null) => !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || (el as HTMLElement).isContentEditable);

type Article = { slug: string; title: string; description?: string | null };

export function Composer({ conversation: d, onSent }: { conversation: ConversationDetail; onSent: (m: Message) => void }) {
  const id = d.conversation.id;
  const me = useMe();
  const team = useTeam();
  const saved = useSavedReplies();
  const invalidate = useInvalidateInbox();
  const [draft, setDraftState] = useState<Draft>(() => drafts.get(id) ?? emptyDraft());
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [active, setActive] = useState(0);
  const [palette, setPalette] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  const pub = usePublicSettings();
  const gifKey = pub.data?.widget.gifs === true && typeof pub.data.widget.klipyAppKey === "string" ? pub.data.widget.klipyAppKey.trim() : "";
  const ed = useRef<RichEditorHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const typingState = useRef({ last: 0, idle: undefined as number | undefined, on: false });

  // Back-office tickets are internal: only notes.
  const internalOnly = !d.contact || d.conversation.ticket?.category === "back_office" || d.conversation.ticket?.category === "tracker";
  const mode: Mode = internalOnly ? "note" : draft.mode;
  const quick = mode === "reply" ? draft.quick : null;
  const quickReplies = (quick ?? []).map((q) => q.trim()).filter(Boolean);
  const text = mode === "note" ? draft.note : draft.reply;
  const setDraft = (fn: (d: Draft) => Draft) =>
    setDraftState((cur) => {
      const next = fn(cur);
      drafts.set(id, next);
      return next;
    });
  const setText = (v: string) => setDraft((dr) => (internalOnly || dr.mode === "note" ? { ...dr, note: v } : { ...dr, reply: v }));
  const setMode = (m: Mode) => setDraft((dr) => ({ ...dr, mode: m }));

  /* ── typing broadcast (replies only; throttled) ── */
  const stopTyping = () => {
    const t = typingState.current;
    clearTimeout(t.idle);
    if (t.on) realtime.send({ type: "typing", conversationId: id, typing: false });
    t.on = false;
    t.last = 0;
  };
  const pingTyping = () => {
    if (mode !== "reply") return;
    const t = typingState.current;
    const now = Date.now();
    if (now - t.last > 3000) {
      realtime.send({ type: "typing", conversationId: id, typing: true });
      t.last = now;
      t.on = true;
    }
    clearTimeout(t.idle);
    t.idle = window.setTimeout(stopTyping, 4000);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => stopTyping(), []);

  /* ── Copilot's "Insert into reply" ── */
  useEffect(() => {
    const onInsert = (e: Event) => {
      const { conversationId, markdown } = (e as CustomEvent<ComposerInsert>).detail;
      if (conversationId !== id) return;
      setMode("reply");
      requestAnimationFrame(() => {
        ed.current?.focus("end");
        ed.current?.insertMarkdown(markdown, { block: true });
      });
    };
    window.addEventListener(COMPOSER_INSERT, onInsert);
    return () => window.removeEventListener(COMPOSER_INSERT, onInsert);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  /* ── keyboard: r = reply, n = note ── */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(document.activeElement) || document.querySelector("[role=dialog]")) return;
      if (e.key === "r" || e.key === "n") {
        e.preventDefault();
        setMode(e.key === "r" ? "reply" : "note");
        requestAnimationFrame(() => ed.current?.focus());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── uploads ── */
  async function addFiles(files: File[]) {
    if (!files.length) return;
    setUploading((n) => n + files.length);
    for (const f of files) {
      try {
        const up = await api.upload(f);
        setDraft((dr) => ({ ...dr, files: [...dr.files, { id: up.id, filename: up.filename, contentType: up.contentType, size: up.size, url: up.url }] }));
      } catch (e) {
        toast.error(`Couldn't upload ${f.name}: ${(e as Error).message}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  /* ── pickers: saved replies (#), help articles, @mentions ── */
  const articleQuery = picker?.kind === "article" ? picker.query : null;
  const articles = useQuery({
    queryKey: ["help", "search", articleQuery],
    queryFn: async () => {
      const r = await api.get<Article[] | { articles?: Article[]; results?: Article[] }>(`/help/search${qs({ q: articleQuery })}`);
      return Array.isArray(r) ? r : (r.articles ?? r.results ?? []);
    },
    enabled: articleQuery !== null,
    retry: false,
    staleTime: 30_000,
  });

  const options: Option[] = useMemo(() => {
    if (!picker) return [];
    const q = picker.query.toLowerCase();
    if (picker.kind === "saved")
      return (saved.data ?? [])
        .filter((r) => !q || r.title.toLowerCase().includes(q) || r.body.toLowerCase().includes(q))
        .slice(0, 8)
        .map((r) => ({ id: r.id, label: r.title, detail: r.body.replace(/\s+/g, " ").slice(0, 90), insert: r.body }));
    if (picker.kind === "mention")
      return (team.data ?? [])
        .filter((u) => u.id !== me.data?.user?.id && (!q || u.name.toLowerCase().includes(q)))
        .slice(0, 8)
        .map((u) => ({ id: u.id, label: u.name, avatar: { name: u.name, src: u.avatarUrl }, insert: `@${u.name} ` }));
    return (articles.data ?? []).slice(0, 8).map((a) => ({
      id: a.slug,
      label: a.title,
      detail: a.description ?? undefined,
      insert: `[${a.title}](${location.origin}/help/a/${a.slug})`,
    }));
  }, [picker, saved.data, team.data, articles.data, me.data]);

  useEffect(() => setActive(0), [picker?.kind, picker?.query]);

  function openPicker(kind: PickerKind) {
    setGifOpen(false);
    setPicker({ kind, inline: false, query: "" });
  }

  function choose(o: Option | undefined) {
    if (!o || !picker) return;
    const editor = ed.current;
    const plain = picker.kind === "mention";
    if (picker.inline) {
      // Replace the "#query" / "@query" typed before the caret.
      editor?.replaceBeforeCaret(picker.query.length + 1, o.insert, { plain });
    } else if (picker.kind === "saved") {
      editor?.insertMarkdown(o.insert, { block: true });
    } else {
      const before = editor?.textBeforeCaret() ?? "";
      const pad = before && !/\s$/.test(before) ? " " : "";
      if (plain) editor?.insertText(pad + o.insert);
      else editor?.insertMarkdown(pad + o.insert);
    }
    setPicker(null);
  }

  /** Detect "#query" (saved replies) and, in notes, "@query" (teammates) right before the caret. */
  function detectInline() {
    const before = ed.current?.textBeforeCaret() ?? "";
    const m = /(^|\s)([#@])([^\s#@]{0,30}(?: [^\s#@]{0,30})?)$/.exec(before);
    if (m && (m[2] === "#" || mode === "note")) {
      setPicker({ kind: m[2] === "#" ? "saved" : "mention", inline: true, query: m[3] });
    } else setPicker((p) => (p?.inline ? null : p));
  }

  /* ── ⌘K palette ── */
  function openPalette() {
    setPicker(null);
    setPalette(true);
  }
  function closePalette() {
    setPalette(false);
    requestAnimationFrame(() => ed.current?.focus());
  }
  /** Insert Markdown at the caret (saved replies go on their own line). */
  function insertText(insert: string, opts: { block?: boolean } = {}) {
    ed.current?.insertMarkdown(insert, opts);
  }

  /* ── send ── */
  async function send(close = false) {
    const body = text.trim();
    if ((!body && !draft.files.length) || sending || uploading) return;
    setSending(true);
    try {
      const r = await api.post<{ message: Message }>(`/inbox/conversations/${id}/messages`, {
        body,
        isNote: mode === "note",
        attachments: draft.files.map(({ id, filename, contentType, size }) => ({ id, filename, contentType, size })),
        ...(quickReplies.length ? { quickReplies } : {}),
        ...(close ? { keepClosed: true } : {}),
      });
      onSent(r.message);
      stopTyping();
      setDraft((dr) => ({ ...dr, [mode]: "", files: [], mode: dr.mode, quick: mode === "reply" ? null : dr.quick }));
      if (close) {
        await api.patch(`/inbox/conversations/${id}`, { status: "closed" });
        toast.ok("Sent and closed");
      }
      invalidate(close ? id : undefined);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  const note = mode === "note";
  const canSend = (!!text.trim() || draft.files.length > 0) && !sending && uploading === 0;
  const contactCanBeEmailed = d.conversation.channel !== "email" || !!d.contact?.email;

  return (
    <div className="px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:px-5 md:pb-4">
      <div
        data-composer
        onKeyDown={(e) => {
          // The editor uses ⌘K for links while text is selected (it marks the event handled).
          if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.defaultPrevented) {
            // Takes precedence over the global ⌘K search while the composer has focus.
            e.preventDefault();
            e.stopPropagation();
            if (palette) closePalette();
            else openPalette();
          }
        }}
        className={cx(
          "relative mx-auto max-w-4xl rounded-2xl border shadow-[0_1px_0_rgba(23,32,27,0.04)] transition-colors focus-within:ring-2",
          note ? "border-note-line bg-note focus-within:ring-note-line/40" : cx("border-line-2 bg-card", focusWithinRing),
        )}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files];
          if (files.length) {
            e.preventDefault();
            void addFiles(files);
          }
        }}
      >
        <div className="flex items-center gap-1 px-2 pt-2">
          {(internalOnly ? (["note"] as const) : (["reply", "note"] as const)).map((m) => (
            <button
              key={m}
              onClick={() => {
                setMode(m);
                ed.current?.focus();
              }}
              aria-pressed={mode === m}
              className={cx(
                "rounded-full px-3 py-1 text-[13px]",
                mode === m ? (m === "note" ? "bg-note-chip font-medium text-note-ink" : "bg-ink/6 font-medium text-ink") : "text-muted hover:text-ink",
              )}
            >
              {m === "reply" ? "Reply" : "Note"}
            </button>
          ))}
          <span className="ml-auto pr-1 text-[11px] text-muted">
            {internalOnly ? `${d.conversation.ticket?.category === "tracker" ? "Tracker" : "Back-office"} ticket · only your team sees this` : note ? "Only your team sees notes · @ to mention" : d.conversation.channel === "email" ? `Replying by email to ${d.contact?.email ?? "the customer"}` : "Replying in the messenger"}
          </span>
        </div>

        <div className="max-h-80 overflow-y-auto">
          <RichEditor
            ref={ed}
            id={`composer-${id}`}
            ariaLabel={note ? "Write an internal note" : "Write a reply"}
            value={text}
            placeholder={note ? "Add a note for your team. Mention someone with @name." : "Write a reply. Type # for saved replies."}
            className="min-h-[48px] md:min-h-[72px] px-3.5 py-2 text-sm leading-relaxed text-ink"
            onChange={(md) => {
              setText(md);
              if (md) pingTyping();
            }}
            onCaret={detectInline}
            onBlur={() => setTimeout(() => setPicker((p) => (p?.inline ? null : p)), 150)}
            onFiles={(files) => {
              void addFiles(files);
              return true;
            }}
            onKeyDown={(e) => {
              if (picker?.inline && options.length) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  setActive((a) => (a + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
                  return true;
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  choose(options[active]);
                  return true;
                }
              }
              if (e.key === "Escape" && picker) {
                e.preventDefault();
                e.stopPropagation();
                setPicker(null);
                return true;
              }
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void send(e.shiftKey);
                return true;
              }
            }}
          />
        </div>

        {quick && (
          <div className="border-t border-line/70 px-3 py-2">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[12px] font-medium text-ink-2">Reply buttons</span>
              <button className="text-[12px] text-muted hover:text-ink" onClick={() => setDraft((dr) => ({ ...dr, quick: null }))}>
                Remove buttons
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {quick.map((q, i) => (
                <span key={i} className="inline-flex items-center rounded-full border border-pine/40 bg-card pr-1 pl-2.5">
                  <input
                    aria-label={`Reply button ${i + 1}`}
                    value={q}
                    maxLength={60}
                    autoFocus={i === quick.length - 1 && !q}
                    placeholder="Button text"
                    onChange={(e) => setDraft((dr) => ({ ...dr, quick: (dr.quick ?? []).map((x, j) => (j === i ? e.target.value : x)) }))}
                    className="w-28 bg-transparent py-0.5 text-xs text-pine placeholder:text-faint focus:outline-none"
                  />
                  <button aria-label={`Remove reply button ${i + 1}`} className="rounded-full p-0.5 text-muted hover:text-ink" onClick={() => setDraft((dr) => ({ ...dr, quick: (dr.quick ?? []).filter((_, j) => j !== i) }))}>
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              {quick.length < MAX_QUICK && (
                <button className="inline-flex items-center gap-1 rounded-full border border-dashed border-line-2 px-2 py-0.5 text-xs text-muted hover:text-ink" onClick={() => setDraft((dr) => ({ ...dr, quick: [...(dr.quick ?? []), ""] }))}>
                  <Plus className="size-3" /> Add button
                </button>
              )}
            </div>
            <p className="mt-1.5 text-[11px] text-muted">The customer can tap one to answer. In email they're listed under your reply.</p>
          </div>
        )}

        {(draft.files.length > 0 || uploading > 0) && (
          <div className="flex flex-wrap gap-1.5 px-3 pb-2">
            {draft.files.map((f) => (
              <span key={f.id} className="inline-flex max-w-60 items-center gap-1.5 rounded-md border border-line bg-paper py-0.5 pr-1 pl-2 text-xs text-ink-2">
                <Paperclip className="size-3 shrink-0" />
                <span className="truncate">{f.filename}</span>
                <button aria-label={`Remove ${f.filename}`} className="rounded p-0.5 text-muted hover:bg-ink/5 hover:text-ink" onClick={() => setDraft((dr) => ({ ...dr, files: dr.files.filter((x) => x.id !== f.id) }))}>
                  <X className="size-3" />
                </button>
              </span>
            ))}
            {uploading > 0 && (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted">
                <Loader2 className="size-3 animate-spin" /> Uploading…
              </span>
            )}
          </div>
        )}

        <div className="@container flex flex-wrap items-center gap-0.5 gap-y-1 border-t border-line/70 px-2 py-1.5">
          <ToolButton label="Attach files" onClick={() => fileInput.current?.click()}>
            <Paperclip className="size-4" />
          </ToolButton>
          <input
            ref={fileInput}
            type="file"
            multiple
            className="sr-only"
            tabIndex={-1}
            onChange={(e) => {
              void addFiles([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
          <ToolButton label="Insert saved reply" active={picker?.kind === "saved"} onClick={() => (picker?.kind === "saved" ? setPicker(null) : openPicker("saved"))}>
            <Hash className="size-4" />
          </ToolButton>
          <ToolButton label="Link a help article" active={picker?.kind === "article"} onClick={() => (picker?.kind === "article" ? setPicker(null) : openPicker("article"))}>
            <BookOpen className="size-4" />
          </ToolButton>
          {!note && gifKey && (
            <ToolButton
              label="Insert a GIF"
              active={gifOpen}
              onClick={() => {
                setPicker(null);
                setGifOpen((o) => !o);
              }}
            >
              <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="5.5" width="18" height="13" rx="2.5" />
                <path d="M10.2 10.2a1.9 1.9 0 0 0-1.6-.8c-1.2 0-2 1-2 2.6s.8 2.6 2 2.6c.9 0 1.6-.6 1.6-1.6v-.6H8.8M13 9.5v5M15.8 14.5v-5h2.4M15.8 12h2" strokeWidth={1.6} />
              </svg>
            </ToolButton>
          )}
          {!note && (
            <ToolButton label="Add reply buttons" active={!!quick} onClick={() => setDraft((dr) => ({ ...dr, quick: dr.quick ? null : [""] }))}>
              <SquareMousePointer className="size-4" />
            </ToolButton>
          )}
          <ComposerAiButton conversationId={id} text={text} setText={setText} note={note} />
          {note && (
            <ToolButton label="Mention a teammate" active={picker?.kind === "mention"} onClick={() => (picker?.kind === "mention" ? setPicker(null) : openPicker("mention"))}>
              <AtSign className="size-4" />
            </ToolButton>
          )}
          {/* The hints show only when the footer has room for them in full. */}
          <span className="flex min-w-0 flex-[1_1_0] items-center justify-end overflow-hidden">
            <button type="button" onClick={openPalette} className="hidden rounded-full px-2 py-0.5 text-xs whitespace-nowrap text-faint hover:bg-ink/5 hover:text-ink @[40rem]:block">
              Use {modKey}K for shortcuts
            </button>
            <span className="hidden shrink-0 pr-2 text-xs whitespace-nowrap text-faint @[48rem]:inline">· {modKey}↵ to send</span>
          </span>
          {/* Send buttons stay together; in a very narrow panel they wrap below the tools. */}
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            {!note && d.conversation.status !== "closed" && (
              <Button size="sm" variant="ghost" disabled={!canSend} onClick={() => void send(true)} title="Send and close (⌘⇧↵)" className="shrink-0 max-md:hidden">
                Send and close
              </Button>
            )}
            <Button size="sm" variant="primary" disabled={!canSend || (!note && !contactCanBeEmailed)} loading={sending} onClick={() => void send(false)} className={cx("shrink-0", note && "bg-note-strong hover:bg-note-strong-hover")}>
              {note ? "Add note" : "Send"}
            </Button>
          </div>
        </div>

        <ComposerPalette
          d={d}
          open={palette}
          onClose={closePalette}
          mode={mode}
          internalOnly={internalOnly}
          hasQuickReplies={!!quick}
          insert={insertText}
          setMode={(m) => setMode(m)}
          toggleQuickReplies={() => setDraft((dr) => ({ ...dr, quick: dr.quick ? null : [""] }))}
        />

        {gifOpen && gifKey && !palette && (
          <GifPicker
            appKey={gifKey}
            customerId={me.data?.user?.id ?? "agent"}
            onClose={() => {
              setGifOpen(false);
              ed.current?.focus();
            }}
            onPick={(url) => {
              setGifOpen(false);
              ed.current?.insertMarkdown(gifMarkdown(url), { block: true });
            }}
          />
        )}

        {picker && !palette && (
          <PickerPanel
            picker={picker}
            options={options}
            active={active}
            setActive={setActive}
            loading={picker.kind === "article" ? articles.isFetching : picker.kind === "saved" ? saved.isLoading : team.isLoading}
            error={picker.kind === "article" && articles.isError ? "Help center search isn't available right now." : null}
            onQuery={(q) => setPicker((p) => (p ? { ...p, query: q } : p))}
            onChoose={choose}
            onClose={() => {
              setPicker(null);
              ed.current?.focus();
            }}
          />
        )}
      </div>
    </div>
  );
}

function ToolButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className={cx("inline-flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-ink/5 hover:text-ink", active ? "bg-ink/6 text-ink" : "text-muted")}>
      {children}
    </button>
  );
}

const PICKER_TITLES: Record<PickerKind, string> = { saved: "Saved replies", article: "Help articles", mention: "Mention a teammate" };

function PickerPanel(props: {
  picker: Picker;
  options: Option[];
  active: number;
  setActive: (n: number) => void;
  loading: boolean;
  error: string | null;
  onQuery: (q: string) => void;
  onChoose: (o: Option) => void;
  onClose: () => void;
}) {
  const { picker, options, active, setActive, loading, error, onQuery, onChoose, onClose } = props;
  const empty =
    picker.kind === "saved"
      ? picker.query
        ? "No saved replies match."
        : "No saved replies yet. Add them in Settings → Saved replies."
      : picker.kind === "article"
        ? picker.query
          ? "No articles match."
          : "Type to search your help center."
        : "No teammates match.";
  return (
    <div
      className="absolute right-2 bottom-full left-2 z-30 mb-2 overflow-hidden rounded-xl bg-card shadow-[var(--shadow-pop)]"
      onMouseDown={(e) => picker.inline && e.preventDefault()}
    >
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="text-[13px] font-medium">{PICKER_TITLES[picker.kind]}</span>
        {!picker.inline && (
          <input
            autoFocus
            value={picker.query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (options.length) setActive((active + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (options[active]) onChoose(options[active]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onClose();
              }
            }}
            placeholder="Search…"
            aria-label={`Search ${PICKER_TITLES[picker.kind].toLowerCase()}`}
            className={`h-7 min-w-0 flex-1 rounded-md border border-line-2 bg-paper px-2 text-[13px] ${focusRing}`}
          />
        )}
        {loading && <Loader2 className="size-3.5 animate-spin text-faint" />}
        <button aria-label="Close" onClick={onClose} className="ml-auto rounded p-0.5 text-muted hover:text-ink">
          <X className="size-3.5" />
        </button>
      </div>
      <ul role="listbox" className="max-h-64 overflow-y-auto p-1">
        {error ? (
          <li className="px-2.5 py-2 text-[13px] text-muted">{error}</li>
        ) : options.length === 0 ? (
          <li className="px-2.5 py-2 text-[13px] text-muted">{loading ? "Searching…" : empty}</li>
        ) : (
          options.map((o, i) => (
            <li key={o.id} role="option" aria-selected={i === active}>
              <button
                onMouseEnter={() => setActive(i)}
                onClick={() => onChoose(o)}
                className={cx("flex w-full items-start gap-2 rounded-md px-2.5 py-1.5 text-left", i === active ? "bg-ink/6" : "hover:bg-ink/4")}
              >
                {o.avatar && <Avatar name={o.avatar.name} src={o.avatar.src} size={20} />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-ink">{o.label}</span>
                  {o.detail && <span className="block truncate text-xs text-muted">{o.detail}</span>}
                </span>
              </button>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
