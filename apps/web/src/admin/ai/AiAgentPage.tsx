import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, FileText, Lock, MoreHorizontal, Plus, Send } from "lucide-react";
import { Callout, Card, SettingsPage, SettingsSection, StatCard, StatusPill, Tabs, Segmented } from "@/components/kit";
import { Avatar, Button, EmptyState, Field, Input, Markdown, Menu, MenuItem, Modal, PageLoader, Select, Spinner, Textarea, Toggle, cx, toast } from "@/components/ui";
import { api } from "@/lib/api";
import { useTeams } from "../inbox/hooks";
import { owlSvg } from "../../../../widget/src/shared/owl";
import { aiKeys, useAiSettings, useKnowledge, useSaveAiSettings, type AgentSettings, type Snippet, type Source } from "./api";

type Tab = "settings" | "knowledge" | "test" | "performance";

export function AiAgentPage() {
  const [tab, setTab] = useState<Tab>("settings");
  const q = useAiSettings();
  const s = q.data;
  const connected = s ? s.enabled && (s.provider === "anthropic" ? s.hasKey || s.envKey : Boolean(s.baseUrl)) && Boolean(s.model) : false;
  return (
    <SettingsPage
      title="Ollie AI agent"
      subtitle="Answers your customers from your help center and snippets, and hands the conversation to your team when it can't help."
      back={{ to: "/admin/settings/ai", label: "AI" }}
      tabs={
        <Tabs
          value={tab}
          onChange={(v) => setTab(v as Tab)}
          items={[
            { value: "settings", label: "Settings" },
            { value: "knowledge", label: "Knowledge" },
            { value: "test", label: "Test" },
            { value: "performance", label: "Performance" },
          ]}
        />
      }
    >
      {!s ? (
        <PageLoader />
      ) : (
        <>
          {!connected && (
            <Callout
              tone="warning"
              title="AI isn't connected yet"
              action={
                <Link to="/admin/settings/ai" className="text-[13px] font-medium text-pine hover:underline">
                  Go to AI settings
                </Link>
              }
            >
              Turn on AI and connect a provider first. You can still set the agent up meanwhile.
            </Callout>
          )}
          {connected && !s.features.agent && (
            <Callout
              tone="warning"
              title="Ollie is turned off"
              action={
                <Link to="/admin/settings/ai" className="text-[13px] font-medium text-pine hover:underline">
                  Turn it on
                </Link>
              }
            >
              It's switched off under Features in AI settings, so it won't answer anyone.
            </Callout>
          )}
          {tab === "settings" && <AgentSettingsForm agent={s.agent} />}
          {tab === "knowledge" && <KnowledgeTab />}
          {tab === "test" && <TestTab name={s.agent.name} avatarUrl={s.agent.avatarUrl} connected={connected} />}
          {tab === "performance" && <PerformanceTab />}
        </>
      )}
    </SettingsPage>
  );
}

/* ── Settings ── */

function AgentSettingsForm({ agent }: { agent: AgentSettings }) {
  const [d, setD] = useState(agent);
  const [lang, setLang] = useState("");
  const save = useSaveAiSettings("Ollie saved");
  const teams = useTeams();
  useEffect(() => setD(agent), [agent]);
  const set = (patch: Partial<AgentSettings>) => setD({ ...d, ...patch });
  const dirty = JSON.stringify(d) !== JSON.stringify(agent);
  const addLang = () => {
    const v = lang.trim();
    if (v && !d.languages.some((l) => l.toLowerCase() === v.toLowerCase())) set({ languages: [...d.languages, v] });
    setLang("");
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-card px-4 py-3 md:px-6">
        <div className="flex items-center gap-3">
          <AgentAvatar name={d.name} src={d.avatarUrl} size={36} />
          <div>
            <p className="text-sm font-medium">{d.name || "AI agent"}</p>
            <p className="text-[13px] text-muted">{d.enabled ? (d.autoAnswer ? "Answers new conversations" : "Answers where a workflow hands over") : "Not answering customers"}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="primary" onClick={() => save.mutate({ agent: d })} loading={save.isPending} disabled={!dirty || !d.name.trim()}>
            Save
          </Button>
        </div>
      </div>

      <SettingsSection title="Answering" description="When the agent is on, it replies to customers right away. A teammate replying takes over at any time.">
        <div className="divide-y divide-line rounded-xl border border-line px-4">
          <Toggle label="Answer customers" description="The main switch for the agent." checked={d.enabled} onChange={(v) => set({ enabled: v })} />
          <Toggle
            label="Answer new conversations by itself"
            description="Off: it only answers where a workflow's “Let Ollie answer” step hands a conversation over. Either way, a customer-facing workflow that runs first takes priority."
            checked={d.autoAnswer}
            onChange={(v) => set({ autoAnswer: v })}
          />
          <Toggle label="In the messenger" checked={d.channels.chat} onChange={(v) => set({ channels: { ...d.channels, chat: v } })} />
          <Toggle label="By email" description="Replies to new email conversations too." checked={d.channels.email} onChange={(v) => set({ channels: { ...d.channels, email: v } })} />
        </div>
      </SettingsSection>

      <SettingsSection title="Identity" description="Customers see this name and picture on the agent's messages, with an AI label.">
        <Field label="Name">
          <Input value={d.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="Picture" hint="Optional.">
          <div className="flex items-center gap-3">
            <AgentAvatar name={d.name} src={d.avatarUrl} size={40} />
            <label className="inline-flex h-9 cursor-pointer items-center rounded-full border border-line-2 bg-card px-4 text-sm font-medium hover:bg-paper">
              Upload
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) set({ avatarUrl: (await api.upload(f)).url });
                }}
              />
            </label>
            {d.avatarUrl && (
              <Button variant="ghost" onClick={() => set({ avatarUrl: null })}>
                Remove
              </Button>
            )}
          </div>
        </Field>
        <Field label="Notice for customers" hint="Shown at the top of the chat while the agent is answering. Leave empty for none.">
          <Input value={d.notice} maxLength={300} onChange={(e) => set({ notice: e.target.value })} />
        </Field>
      </SettingsSection>

      <SettingsSection title="How it answers" description="The agent only answers from your knowledge. These shape how it writes.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Tone">
            <Select value={d.tone} onChange={(e) => set({ tone: e.target.value as AgentSettings["tone"] })}>
              <option value="friendly">Friendly</option>
              <option value="professional">Professional</option>
              <option value="neutral">Neutral</option>
              <option value="casual">Casual</option>
            </Select>
          </Field>
          <Field label="Answer length">
            <Select value={d.length} onChange={(e) => set({ length: e.target.value as AgentSettings["length"] })}>
              <option value="concise">Concise</option>
              <option value="balanced">Balanced</option>
              <option value="detailed">Detailed</option>
            </Select>
          </Field>
        </div>
        <Field label="Languages" hint="Languages it may reply in. Empty: the customer's language. Otherwise it uses the customer's language when it's listed, or the first one.">
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-line-2 bg-card px-2 py-1.5">
            {d.languages.map((l) => (
              <span key={l} className="inline-flex items-center gap-1 rounded-full bg-ink/6 py-0.5 pr-1 pl-2.5 text-xs">
                {l}
                <button aria-label={`Remove ${l}`} className="rounded-full px-1 text-muted hover:text-ink" onClick={() => set({ languages: d.languages.filter((x) => x !== l) })}>
                  ×
                </button>
              </span>
            ))}
            <input
              value={lang}
              onChange={(e) => setLang(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === ",") {
                  e.preventDefault();
                  addLang();
                }
              }}
              onBlur={addLang}
              placeholder={d.languages.length ? "" : "Type a language and press Enter"}
              className="min-w-32 flex-1 bg-transparent py-0.5 text-sm outline-none"
            />
          </div>
        </Field>
        <Field label="Instructions" hint="How it should answer, in your words. For example what to ask first, or what to call your product.">
          <Textarea
            rows={4}
            maxLength={8000}
            value={d.instructions}
            onChange={(e) => set({ instructions: e.target.value })}
            placeholder="Ask for the order number before answering questions about an order. Keep answers under three sentences."
          />
        </Field>
        <Field label="Guardrails" hint="Rules it must never break.">
          <Textarea
            rows={3}
            maxLength={4000}
            value={d.guardrails}
            onChange={(e) => set({ guardrails: e.target.value })}
            placeholder="Never promise a refund. Never discuss pricing for enterprise plans."
          />
        </Field>
        <Toggle label="Link the help articles it used" description="Adds links under an answer. Snippets are private and never linked." checked={d.citations} onChange={(v) => set({ citations: v })} />
      </SettingsSection>

      <SettingsSection
        title="Handing over"
        description="When it can't help, the customer asks for a person, or it has answered too many times, the conversation goes to your team and waits in the inbox."
      >
        <Toggle label="Offer to hand over to a person" description="Off: it never offers a person, and only says when it can't help." checked={d.handoff} onChange={(v) => set({ handoff: v })} />
        {d.handoff && (
          <Field label="Hand over to" hint="Optional. Puts the conversation in this team's inbox.">
            <Select value={d.handoffTeamId ?? ""} onChange={(e) => set({ handoffTeamId: e.target.value || null })}>
              <option value="">No team (leave it where it is)</option>
              {(teams.data ?? []).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Answers before handing over" hint="Between 1 and 20 in one conversation.">
          <Input type="number" min={1} max={20} className="w-24" value={d.maxReplies} onChange={(e) => set({ maxReplies: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })} />
        </Field>
        <Toggle label="Close the conversation when the customer says it helped" checked={d.closeWhenResolved} onChange={(v) => set({ closeWhenResolved: v })} />
      </SettingsSection>
    </>
  );
}

export function AgentAvatar({ name, src, size = 28, className }: { name: string; src: string | null; size?: number; className?: string }) {
  if (src) return <Avatar name={name} src={src} size={size} className={className} />;
  return (
    <span
      style={{ width: size, height: size }}
      className={cx("inline-flex shrink-0 items-center justify-center rounded-full bg-pine", className)}
      title={name}
      dangerouslySetInnerHTML={{ __html: owlSvg({ body: "var(--color-on-pine)", eyes: "var(--color-pine)" }, { size: Math.round(size * 0.72), animated: false }) }}
    />
  );
}

/* ── Knowledge ── */

function KnowledgeTab() {
  const q = useKnowledge();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Partial<Snippet> | null>(null);
  const toggle = useMutation({
    mutationFn: (sn: Snippet) => api.patch(`/ai/snippets/${sn.id}`, { enabled: !sn.enabled }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: aiKeys.knowledge }),
    onError: (e) => toast.error((e as Error).message),
  });
  const del = useMutation({
    mutationFn: (sn: Snippet) => api.delete(`/ai/snippets/${sn.id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: aiKeys.knowledge });
      toast.ok("Snippet deleted");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  if (!q.data) return <PageLoader />;
  const k = q.data;
  return (
    <>
      <SettingsSection title="Help center" description="The agent and Copilot use your published help articles. To keep one out, open it and turn off “Let AI use this article”.">
        <div className="flex items-center gap-3 rounded-xl border border-line px-4 py-3">
          <FileText className="size-5 text-muted" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">
              {k.articles} published article{k.articles === 1 ? "" : "s"}
            </p>
            <p className="text-[13px] text-muted">{k.articlesExcluded ? `${k.articlesExcluded} more kept out of AI` : "All published articles are used"}</p>
          </div>
          <Link to="/admin/help" className="text-[13px] font-medium text-pine hover:underline">
            Manage articles
          </Link>
        </div>
        {!k.helpOn && <Callout tone="warning">The help center module is off, but the agent still uses published articles. Links to them won't work until it's on.</Callout>}
      </SettingsSection>
      <SettingsSection title="Snippets" description="Private knowledge only the AI sees, like policies or internal how-tos. Write each one as a complete answer." layout="stack">
        <div className="flex justify-end">
          <Button variant="secondary" size="sm" onClick={() => setEditing({ title: "", body: "" })}>
            <Plus className="size-4" /> New snippet
          </Button>
        </div>
        {k.snippets.length === 0 ? (
          <EmptyState icon={<Lock />} title="No snippets yet" body="Add answers that aren't in your public help center." />
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {k.snippets.map((sn) => (
              <li key={sn.id} className="flex items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className={cx("text-sm font-medium", !sn.enabled && "text-muted")}>{sn.title}</p>
                  <p className="line-clamp-2 text-[13px] text-muted">{sn.body}</p>
                </div>
                {!sn.enabled && <StatusPill>Off</StatusPill>}
                <Menu
                  align="right"
                  trigger={(open) => (
                    <button aria-label={`Actions for ${sn.title}`} onClick={open} className="rounded-full p-1.5 text-muted hover:bg-ink/5 hover:text-ink">
                      <MoreHorizontal className="size-4" />
                    </button>
                  )}
                >
                  {(close) => (
                    <>
                      <MenuItem
                        onClick={() => {
                          close();
                          setEditing(sn);
                        }}
                      >
                        Edit
                      </MenuItem>
                      <MenuItem
                        onClick={() => {
                          close();
                          toggle.mutate(sn);
                        }}
                      >
                        {sn.enabled ? "Turn off" : "Turn on"}
                      </MenuItem>
                      <MenuItem
                        danger
                        onClick={() => {
                          close();
                          if (confirm(`Delete “${sn.title}”?`)) del.mutate(sn);
                        }}
                      >
                        Delete
                      </MenuItem>
                    </>
                  )}
                </Menu>
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>
      {editing && <SnippetModal snippet={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function SnippetModal({ snippet, onClose }: { snippet: Partial<Snippet>; onClose: () => void }) {
  const [title, setTitle] = useState(snippet.title ?? "");
  const [body, setBody] = useState(snippet.body ?? "");
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => (snippet.id ? api.patch(`/ai/snippets/${snippet.id}`, { title, body }) : api.post("/ai/snippets", { title, body })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: aiKeys.knowledge });
      toast.ok("Snippet saved");
      onClose();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={snippet.id ? "Edit snippet" : "New snippet"}
      width={640}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!title.trim() || !body.trim()} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Title">
          <Input autoFocus value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="Refund policy" />
        </Field>
        <Field label="Answer" hint="The agent searches this text, so write it as a complete answer rather than a fragment. Markdown works.">
          <Textarea rows={10} value={body} maxLength={50000} onChange={(e) => setBody(e.target.value)} placeholder="We refund any order within 30 days of purchase. To ask for one, …" />
        </Field>
      </div>
    </Modal>
  );
}

/* ── Test ── */

type TestMsg = { from: "customer" | "agent"; text: string; action?: string; suggestions?: string[]; used?: Source[]; searched?: Source[]; confirm?: boolean };
type TestResult = { reply: string; action: string; confirm: boolean; suggestions: string[]; used: Source[]; searched: Source[] };

const ACTION_LABEL: Record<string, string> = {
  answer: "Answered",
  clarify: "Asked a clarifying question",
  cannot_help: "Couldn't help",
  handoff: "Would hand over to the team",
  resolved: "Would mark it resolved",
};

function TestTab({ name, avatarUrl, connected }: { name: string; avatarUrl: string | null; connected: boolean }) {
  const [msgs, setMsgs] = useState<TestMsg[]>([]);
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const run = useMutation({
    mutationFn: (history: TestMsg[]) => api.post<TestResult>("/ai/agent/test", { messages: history.map(({ from, text }) => ({ from, text })) }),
    onSuccess: (r) => setMsgs((m) => [...m, { from: "agent", text: r.reply, action: r.action, suggestions: r.suggestions, used: r.used, searched: r.searched, confirm: r.confirm }]),
  });
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [msgs.length, run.isPending]);
  const send = (body = text) => {
    if (!body.trim() || run.isPending) return;
    const next = [...msgs, { from: "customer" as const, text: body.trim() }];
    setMsgs(next);
    setText("");
    run.mutate(next);
  };
  return (
    <Card
      title="Try the agent"
      description="Write as a customer would. Nothing is sent to anyone, and saved settings are used (save first)."
      actions={
        msgs.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setMsgs([]);
              run.reset();
            }}
          >
            Start over
          </Button>
        )
      }
    >
      <div className="max-h-[60vh] min-h-48 space-y-4 overflow-y-auto rounded-xl bg-paper p-3 md:p-4">
        {msgs.length === 0 && !run.isPending && <p className="py-10 text-center text-[13px] text-muted">Ask something your customers often ask.</p>}
        {msgs.map((m, i) =>
          m.from === "customer" ? (
            <div key={i} className="flex justify-end">
              <p className="max-w-[80%] rounded-2xl rounded-br-md bg-pine px-3.5 py-2 text-sm whitespace-pre-wrap text-on-pine">{m.text}</p>
            </div>
          ) : (
            <div key={i} className="flex items-start gap-2">
              <AgentAvatar name={name} src={avatarUrl} size={28} />
              <div className="max-w-[85%] min-w-0 space-y-1.5">
                <div className="rounded-2xl rounded-bl-md border border-line bg-card px-3.5 py-2 text-sm">
                  {m.text ? <Markdown source={m.text} /> : <span className="text-muted italic">(no message)</span>}
                </div>
                {m.confirm && <p className="pl-1 text-xs text-muted">Then asks “Did that answer your question?”</p>}
                {m.suggestions && m.suggestions.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {m.suggestions.map((sg) => (
                      <button key={sg} onClick={() => send(sg)} className="rounded-full border border-pine/40 bg-card px-2.5 py-0.5 text-xs text-pine hover:bg-pine-wash">
                        {sg}
                      </button>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-1 text-xs text-muted">
                  <StatusPill tone={m.action === "answer" || m.action === "resolved" ? "success" : m.action === "clarify" ? "info" : "warning"}>{ACTION_LABEL[m.action ?? ""] ?? m.action}</StatusPill>
                  {m.used && m.used.length > 0 ? (
                    <span>
                      Used:{" "}
                      {m.used.map((u, j) => (
                        <span key={j}>
                          {j > 0 && ", "}
                          {u.url ? (
                            <a href={u.url} target="_blank" rel="noreferrer" className="text-pine hover:underline">
                              {u.title}
                            </a>
                          ) : (
                            <>{u.title} (snippet)</>
                          )}
                        </span>
                      ))}
                    </span>
                  ) : (
                    <span>{m.searched?.length ? `Looked at ${m.searched.length} source${m.searched.length === 1 ? "" : "s"}, used none` : "No matching knowledge"}</span>
                  )}
                </div>
              </div>
            </div>
          ),
        )}
        {run.isPending && (
          <div className="flex items-center gap-2 text-[13px] text-muted">
            <AgentAvatar name={name} src={avatarUrl} size={28} /> <Spinner /> Thinking…
          </div>
        )}
        {run.isError && <Callout tone="danger">{(run.error as Error).message}</Callout>}
        <div ref={end} />
      </div>
      <form
        className="mt-3 flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <Textarea
          rows={2}
          value={text}
          disabled={!connected}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          placeholder={connected ? "Type a customer message…" : "Connect an AI provider first"}
          className="flex-1"
        />
        <Button variant="primary" disabled={!text.trim() || !connected} loading={run.isPending}>
          <Send className="size-4" /> Send
        </Button>
      </form>
    </Card>
  );
}

/* ── Performance ── */

type Stats = { days: number; conversations: number; active: number; resolved: number; handedOff: number; replies: number; rating: { average: number; count: number } | null };

function PerformanceTab() {
  const [days, setDays] = useState("30");
  const q = useQuery({ queryKey: aiKeys.stats(Number(days)), queryFn: () => api.get<Stats>(`/ai/agent/stats?days=${days}`) });
  const s = q.data;
  const pct = (n: number) => (s && s.conversations ? `${Math.round((n / s.conversations) * 100)}%` : "–");
  return (
    <>
      <div className="flex justify-end">
        <Segmented
          label="Period"
          value={days}
          onChange={setDays}
          options={[
            { value: "7", label: "7 days" },
            { value: "30", label: "30 days" },
            { value: "90", label: "90 days" },
          ]}
        />
      </div>
      {!s ? (
        <PageLoader />
      ) : s.conversations === 0 ? (
        <EmptyState icon={<Bot />} title="No conversations yet" body="Numbers show up here once the agent has answered customers." />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <StatCard label="Conversations" value={s.conversations} hint={`${s.replies} answer${s.replies === 1 ? "" : "s"} sent`} />
          <StatCard label="Resolved by the agent" value={pct(s.resolved)} hint={`${s.resolved} where the customer said it helped`} />
          <StatCard label="Handed to the team" value={pct(s.handedOff)} hint={`${s.handedOff} conversation${s.handedOff === 1 ? "" : "s"}`} />
          <StatCard label="Still with the agent" value={s.active} hint="No answer either way yet" />
          <StatCard label="Answers per conversation" value={(s.replies / s.conversations).toFixed(1)} />
          <StatCard
            label="Rating when resolved"
            value={s.rating ? `${s.rating.average.toFixed(1)} / 5` : "–"}
            hint={s.rating ? `${s.rating.count} rating${s.rating.count === 1 ? "" : "s"}` : "No ratings yet"}
          />
        </div>
      )}
    </>
  );
}
