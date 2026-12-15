import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, CornerDownLeft, Loader2, NotebookPen, RotateCcw, Send, Sparkles, Undo2, Wand2 } from "lucide-react";
import { api } from "@/lib/api";
import { Button, Markdown, Menu, MenuItem, MenuLabel, MenuNote, MenuSeparator, Textarea, cx, toast } from "@/components/ui";
import { useAiStatus, type Source } from "../ai/api";
import { AgentAvatar } from "../ai/AiAgentPage";
import { inboxKeys } from "./hooks";
import type { ConversationDetail, Message } from "./types";

/* ───────────── Reply box: writing actions and Generate reply ───────────── */

/**
 * The AI button in the reply box. Writing actions rewrite the draft in place; Generate reply
 * writes one from the conversation (building on the draft, if there is one). Undo puts the
 * draft back as it was.
 */
export function ComposerAiButton({ conversationId, text, setText, note }: { conversationId: string; text: string; setText: (md: string) => void; note: boolean }) {
  const status = useAiStatus();
  const [busy, setBusy] = useState<string | null>(null);
  const [undo, setUndo] = useState<string | null>(null);
  // Forget the undo once the teammate edits the result.
  const result = useRef<string | null>(null);
  useEffect(() => {
    if (result.current !== null && text !== result.current) {
      result.current = null;
      setUndo(null);
    }
  }, [text]);
  if (!status.data?.features.compose) return null;
  const prompts = status.data.prompts;
  const hasText = text.trim().length > 0;

  async function run(label: string, fn: () => Promise<string>) {
    setBusy(label);
    const before = text;
    try {
      const out = await fn();
      result.current = out;
      setText(out);
      setUndo(before);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  const rewrite = (id: string, title: string) => run(title, async () => (await api.post<{ text: string }>("/ai/rewrite", { text, promptId: id, conversationId })).text);
  const generate = () => run("Generate reply", async () => (await api.post<{ text: string }>(`/ai/conversations/${conversationId}/draft`, { hint: text })).text);

  return (
    <>
      <Menu
        side="below"
        panelClassName="w-72"
        trigger={(toggle) => (
          <button
            type="button"
            aria-label="AI"
            title="AI"
            onClick={toggle}
            disabled={!!busy}
            className={cx("inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-full px-2 text-muted hover:bg-ink/5 hover:text-ink disabled:opacity-60", busy && "text-pine")}
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
            {busy && <span className="max-w-40 truncate text-xs">{busy}…</span>}
          </button>
        )}
      >
        {(close) => (
          <>
            {!note && (
              <MenuItem
                onClick={() => {
                  close();
                  void generate();
                }}
              >
                <Wand2 /> <span className="flex-1">{hasText ? "Generate reply from my notes" : "Generate reply"}</span>
              </MenuItem>
            )}
            {prompts.length > 0 && (
              <>
                {!note && <MenuSeparator />}
                <MenuLabel>{hasText ? "Rewrite the draft" : "Write something to rewrite it"}</MenuLabel>
                {prompts.map((p) => (
                  <button
                    key={p.id}
                    disabled={!hasText}
                    onClick={() => {
                      close();
                      void rewrite(p.id, p.title);
                    }}
                    className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-sm text-ink hover:bg-ink/5 disabled:pointer-events-none disabled:text-faint"
                  >
                    {p.title}
                  </button>
                ))}
              </>
            )}
            <MenuNote>AI can make mistakes. Read it before you send.</MenuNote>
          </>
        )}
      </Menu>
      {undo !== null && !busy && (
        <button
          type="button"
          onClick={() => {
            result.current = null;
            setText(undo);
            setUndo(null);
          }}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-2 text-xs text-muted hover:bg-ink/5 hover:text-ink"
        >
          <Undo2 className="size-3.5" /> Undo
        </button>
      )}
    </>
  );
}

/** Copilot's "Insert into reply" reaches the composer through this event. */
export const COMPOSER_INSERT = "nookling:composer-insert";
export type ComposerInsert = { conversationId: string; markdown: string };

/* ───────────── Summarize ───────────── */

export function useSummarize(d: ConversationDetail) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ message: Message }>(`/ai/conversations/${d.conversation.id}/summarize`),
    onSuccess: (r) => {
      qc.setQueryData<ConversationDetail>(inboxKeys.conversation(d.conversation.id), (old) =>
        old && !old.messages.some((m) => m.id === r.message.id) ? { ...old, messages: [...old.messages, r.message] } : old,
      );
      toast.ok("Summary added as a note");
    },
    onError: (e) => toast.error((e as Error).message),
  });
}

/* ───────────── The AI agent's part, above the reply box ───────────── */

export function AgentBanner({ d }: { d: ConversationDetail }) {
  const status = useAiStatus();
  if (d.conversation.aiState !== "active") return null;
  const name = status.data?.agent.name ?? "The AI agent";
  return (
    <div className="mx-2 mb-1.5 flex items-center gap-2 rounded-xl bg-pine-wash px-3 py-2 text-[13px] text-ink-2 md:mx-5">
      <AgentAvatar name={name} src={status.data?.agent.avatarUrl ?? null} size={22} />
      <span className="min-w-0 flex-1">
        <strong className="font-medium text-ink">{name}</strong> (AI agent) is answering this conversation. Replying takes over from it.
      </span>
    </div>
  );
}

/* ───────────── Copilot ───────────── */

type Turn = { role: "user" | "assistant"; content: string; sources?: Source[]; error?: boolean };
const chats = new Map<string, Turn[]>();

const PRESETS = ["Summarize this conversation", "What should I do next?", "Draft a reply to the customer"];

export function CopilotPanel({ d }: { d: ConversationDetail }) {
  const id = d.conversation.id;
  const [turns, setTurnsState] = useState<Turn[]>(() => chats.get(id) ?? []);
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();
  const setTurns = (fn: (t: Turn[]) => Turn[]) =>
    setTurnsState((cur) => {
      const next = fn(cur);
      chats.set(id, next);
      return next;
    });
  useEffect(() => setTurnsState(chats.get(id) ?? []), [id]);
  const ask = useMutation({
    mutationFn: (history: Turn[]) =>
      api.post<{ text: string; sources: Source[] }>("/ai/copilot", { conversationId: id, messages: history.filter((t) => !t.error).map(({ role, content }) => ({ role, content })) }),
    onSuccess: (r) => setTurns((t) => [...t, { role: "assistant", content: r.text, sources: r.sources }]),
    onError: (e) => setTurns((t) => [...t, { role: "assistant", content: (e as Error).message, error: true }]),
  });
  const note = useMutation({
    mutationFn: (body: string) => api.post<{ message: Message }>(`/inbox/conversations/${id}/messages`, { body, isNote: true }),
    onSuccess: (r) => {
      qc.setQueryData<ConversationDetail>(inboxKeys.conversation(id), (old) => (old && !old.messages.some((m) => m.id === r.message.id) ? { ...old, messages: [...old.messages, r.message] } : old));
      toast.ok("Added as a note");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [turns.length, ask.isPending]);

  const send = (q = text) => {
    if (!q.trim() || ask.isPending) return;
    const next = [...turns, { role: "user" as const, content: q.trim() }];
    setTurns(() => next);
    setText("");
    ask.mutate(next);
  };
  const insert = (markdown: string) => window.dispatchEvent(new CustomEvent<ComposerInsert>(COMPOSER_INSERT, { detail: { conversationId: id, markdown } }));

  return (
    <div className="flex h-full min-h-[60vh] flex-col xl:min-h-0">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {turns.length === 0 && (
          <div className="pt-6 text-center">
            <span className="mx-auto mb-3 flex size-10 items-center justify-center rounded-full bg-pine-wash text-pine">
              <Sparkles className="size-5" />
            </span>
            <p className="text-sm font-medium">Ask Copilot</p>
            <p className="mx-auto mt-1 max-w-60 text-[13px] text-muted">About this conversation, or anything in your help center and snippets.</p>
            <div className="mt-4 flex flex-col items-center gap-1.5">
              {PRESETS.map((p) => (
                <button key={p} onClick={() => send(p)} className="rounded-full border border-line-2 bg-card px-3 py-1 text-[13px] text-ink-2 hover:bg-paper">
                  {p}
                </button>
              ))}
            </div>
          </div>
        )}
        {turns.map((t, i) =>
          t.role === "user" ? (
            <div key={i} className="flex justify-end">
              <p className="max-w-[90%] rounded-2xl rounded-br-md bg-ink/[0.06] px-3 py-1.5 text-[13px] whitespace-pre-wrap">{t.content}</p>
            </div>
          ) : (
            <div key={i} className="space-y-1.5">
              <div className={cx("text-[13px] leading-relaxed", t.error && "text-danger")}>{t.error ? t.content : <Markdown source={t.content} className="prose-sm" />}</div>
              {!t.error && t.sources && t.sources.length > 0 && (
                <details className="text-xs text-muted">
                  <summary className="cursor-pointer select-none hover:text-ink">Knowledge it looked at ({t.sources.length})</summary>
                  <ul className="mt-1 space-y-0.5 pl-3">
                    {t.sources.map((s, j) => (
                      <li key={j}>
                        {s.url ? (
                          <a href={s.url} target="_blank" rel="noreferrer" className="text-pine hover:underline">
                            {s.title}
                          </a>
                        ) : (
                          <>
                            {s.title} <span className="text-faint">(snippet)</span>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {!t.error && (
                <div className="flex flex-wrap gap-1">
                  {d.contact && (
                    <Button size="sm" variant="ghost" onClick={() => insert(t.content)}>
                      <CornerDownLeft /> Insert into reply
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => note.mutate(t.content)}>
                    <NotebookPen /> Add as note
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void navigator.clipboard.writeText(t.content).then(
                        () => toast.ok("Copied"),
                        () => toast.error("Couldn't copy"),
                      )
                    }
                  >
                    <Copy /> Copy
                  </Button>
                </div>
              )}
            </div>
          ),
        )}
        {ask.isPending && (
          <p className="flex items-center gap-2 text-[13px] text-muted">
            <Loader2 className="size-4 animate-spin" /> Thinking…
          </p>
        )}
        <div ref={end} />
      </div>
      <div className="border-t border-line p-3">
        <div className="flex items-end gap-2">
          <Textarea
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            placeholder="Ask anything…"
            className="flex-1 resize-none text-[13px]"
          />
          <Button variant="primary" size="sm" aria-label="Ask" onClick={() => send()} disabled={!text.trim()} loading={ask.isPending} className="mb-0.5">
            <Send />
          </Button>
        </div>
        <div className="mt-1.5 flex items-center justify-between text-[11px] text-faint">
          <span>Only you see this chat.</span>
          {turns.length > 0 && (
            <button onClick={() => setTurns(() => [])} className="inline-flex items-center gap-1 hover:text-ink">
              <RotateCcw className="size-3" /> Clear
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
