import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Layers, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { List, ListRow, Panel, PanelBody, PanelHeader, ResultsBar, SettingsPage, SettingsSection, StatusPill } from "@/components/kit";
import { api } from "@/lib/api";
import { Badge, Button, ColorPicker, EmptyState, ErrorText, Field, IconButton, Input, Menu, MenuItem, Modal, PageLoader, Select, Textarea, Toggle, toast } from "@/components/ui";
import { fbKey, sortLabels, useBoards, useStatuses, type Board, type PostStatus, type Sort } from "@/portal/feedback/lib";

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: fbKey });
    void qc.invalidateQueries({ queryKey: ["settings"] });
  };
}

function move<T extends { id: string }>(list: T[], index: number, dir: -1 | 1) {
  const next = [...list];
  const j = index + dir;
  if (j < 0 || j >= next.length) return null;
  [next[index], next[j]] = [next[j], next[index]];
  return next.map((x) => x.id);
}

function ReorderButtons({ index, length, onMove }: { index: number; length: number; onMove: (dir: -1 | 1) => void }) {
  return (
    <>
      <IconButton label="Move up" size="sm" disabled={index === 0} onClick={() => onMove(-1)}>
        <ArrowUp />
      </IconButton>
      <IconButton label="Move down" size="sm" disabled={index === length - 1} onClick={() => onMove(1)}>
        <ArrowDown />
      </IconButton>
    </>
  );
}

/** "⋯" menu at the end of a board or status row. Omit `onDelete` when the row can't be deleted. */
function RowMenu({ name, onEdit, onDelete }: { name: string; onEdit: () => void; onDelete?: () => void }) {
  return (
    <Menu
      align="right"
      trigger={(t) => (
        <IconButton label={`Options for ${name}`} onClick={t}>
          <MoreHorizontal />
        </IconButton>
      )}
    >
      {(close) => (
        <>
          <MenuItem onClick={() => { close(); onEdit(); }}><Pencil /> Edit</MenuItem>
          {onDelete ? (
            <MenuItem danger onClick={() => { close(); onDelete(); }}><Trash2 /> Delete</MenuItem>
          ) : (
            <p className="px-2.5 py-1.5 text-xs text-muted">The default status can't be deleted.</p>
          )}
        </>
      )}
    </Menu>
  );
}

/* ───────────── Boards ───────────── */

export function BoardsSettings() {
  const boards = useBoards();
  const invalidate = useInvalidate();
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<Board | "new" | null>(params.get("new") === "1" ? "new" : null);
  // The SubNav's "New board" button links here with ?new=1.
  useEffect(() => {
    if (params.get("new") !== "1") return;
    setEditing("new");
    setParams((p) => { const n = new URLSearchParams(p); n.delete("new"); return n; }, { replace: true });
  }, [params, setParams]);
  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.post("/feedback/boards/reorder", { ids }),
    onSuccess: invalidate,
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/feedback/boards/${id}`),
    onSuccess: () => { toast.ok("Board deleted"); invalidate(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const list = boards.data ?? [];
  return (
    <Panel className="flex-1">
      <PanelHeader
        title="Boards"
        subtitle="Boards group feedback on your portal, like feature requests and bug reports."
        actions={<Button variant="primary" onClick={() => setEditing("new")}><Plus /> New board</Button>}
      />
      <PanelBody>
        {boards.isLoading ? <PageLoader /> : list.length ? (
          <>
            <div aria-hidden className="h-3" />
            <ResultsBar count={list.length} noun={["board", "boards"]} end={list.length > 1 ? <span className="text-xs text-muted">The order here is the order on your portal.</span> : undefined} />
            <List>
              {list.map((b, i) => (
                <ListRow key={b.id} className="group/row">
                  <Layers className="size-4 shrink-0 text-muted" aria-hidden />
                  <button type="button" onClick={() => setEditing(b)} className="min-w-0 flex-1 text-left">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{b.name}</span>
                      {b.isPrivate && <Badge>Private</Badge>}
                      {b.allowAnonymous && <Badge>Anonymous posts</Badge>}
                    </span>
                    <span className="mt-0.5 block truncate text-[13px] text-muted">/feedback/{b.slug} · {b.postCount} {b.postCount === 1 ? "post" : "posts"}</span>
                  </button>
                  <span className="flex opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100">
                    <ReorderButtons index={i} length={list.length} onMove={(d) => { const ids = move(list, i, d); if (ids) reorder.mutate(ids); }} />
                  </span>
                  <RowMenu
                    name={b.name}
                    onEdit={() => setEditing(b)}
                    onDelete={() => confirm(`Delete "${b.name}"? Its ${b.postCount} posts, votes and comments are deleted too. This can't be undone.`) && remove.mutate(b.id)}
                  />
                </ListRow>
              ))}
            </List>
          </>
        ) : (
          <EmptyState icon={<Layers className="size-8" />} title="No boards yet" body="Create a board so customers can start sharing feedback." action={<Button variant="primary" onClick={() => setEditing("new")}><Plus /> New board</Button>} />
        )}
      </PanelBody>
      {editing && <BoardModal board={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

function BoardModal({ board, onClose }: { board: Board | null; onClose: () => void }) {
  const invalidate = useInvalidate();
  const [form, setForm] = useState({
    name: board?.name ?? "",
    slug: board?.slug ?? "",
    description: board?.description ?? "",
    isPrivate: board?.isPrivate ?? false,
    allowAnonymous: board?.allowAnonymous ?? false,
  });
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  const save = useMutation({
    mutationFn: () => {
      const body = { ...form, slug: form.slug.trim() || undefined, description: form.description.trim() || null };
      return board ? api.patch(`/feedback/boards/${board.id}`, body) : api.post("/feedback/boards", body);
    },
    onSuccess: () => {
      toast.ok(board ? "Board saved" : "Board created");
      invalidate();
      onClose();
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={board ? "Edit board" : "New board"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} disabled={!form.name.trim()} onClick={() => save.mutate()}>{board ? "Save board" : "Create board"}</Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorText error={save.error} />
        <Field label="Name"><Input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Feature requests" autoFocus /></Field>
        <Field label="URL" hint={`Your board lives at /feedback/${form.slug || "…"}. Leave empty to generate it from the name.`}>
          <Input value={form.slug} onChange={(e) => set({ slug: e.target.value })} placeholder="feature-requests" />
        </Field>
        <Field label="Description"><Textarea value={form.description} onChange={(e) => set({ description: e.target.value })} rows={2} placeholder="Shown at the top of the board" /></Field>
        <div className="divide-y divide-line">
          <Toggle checked={form.isPrivate} onChange={(v) => set({ isPrivate: v })} label="Private board" description="Only your team can see it. Useful for internal ideas." />
          <Toggle checked={form.allowAnonymous} onChange={(v) => set({ allowAnonymous: v })} label="Allow anonymous posts" description="Visitors can post without signing in." />
        </div>
      </div>
    </Modal>
  );
}

/* ───────────── Statuses ───────────── */

const categories: { value: PostStatus["category"]; label: string; hint: string }[] = [
  { value: "open", label: "Open", hint: "New or being considered" },
  { value: "active", label: "Active", hint: "Planned or in progress" },
  { value: "done", label: "Done", hint: "Shipped" },
  { value: "closed", label: "Closed", hint: "Won't do or not relevant" },
];

export function StatusesSettings() {
  const statuses = useStatuses();
  const invalidate = useInvalidate();
  const [editing, setEditing] = useState<PostStatus | "new" | null>(null);
  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.post("/feedback/statuses/reorder", { ids }),
    onSuccess: invalidate,
    onError: (e) => toast.error((e as Error).message),
  });
  const update = useMutation({
    mutationFn: ({ id, ...body }: Partial<PostStatus> & { id: string }) => api.patch(`/feedback/statuses/${id}`, body),
    onSuccess: invalidate,
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/feedback/statuses/${id}`),
    onSuccess: () => { toast.ok("Status deleted"); invalidate(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const list = statuses.data ?? [];
  return (
    <Panel className="flex-1">
      <PanelHeader
        title="Statuses"
        subtitle="Statuses show customers where an idea stands. Roadmap columns follow this order."
        actions={<Button variant="primary" onClick={() => setEditing("new")}><Plus /> New status</Button>}
      />
      <PanelBody>
        {statuses.isLoading ? <PageLoader /> : (
          <>
            <div aria-hidden className="h-3" />
            <ResultsBar count={list.length} noun={["status", "statuses"]} />
            <List>
              {list.map((s, i) => (
                <ListRow key={s.id} className="group/row">
                  <span aria-hidden className="size-3 shrink-0 rounded-full" style={{ background: s.color }} />
                  <button type="button" onClick={() => setEditing(s)} className="min-w-0 flex-1 text-left">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{s.name}</span>
                      {s.isDefault && <StatusPill tone="brand">Default</StatusPill>}
                    </span>
                    <span className="block text-[13px] text-muted">{categories.find((c) => c.value === s.category)?.label} · {categories.find((c) => c.value === s.category)?.hint}</span>
                  </button>
                  <label className="flex items-center gap-1.5 text-[13px] text-ink-2">
                    <input type="checkbox" className="accent-pine" checked={s.showOnRoadmap} onChange={(e) => update.mutate({ id: s.id, showOnRoadmap: e.target.checked })} />
                    On roadmap
                  </label>
                  <span className="flex opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100">
                    <ReorderButtons index={i} length={list.length} onMove={(d) => { const ids = move(list, i, d); if (ids) reorder.mutate(ids); }} />
                  </span>
                  <RowMenu
                    name={s.name}
                    onEdit={() => setEditing(s)}
                    onDelete={s.isDefault ? undefined : () => confirm(`Delete "${s.name}"? Posts with this status move to the default status.`) && remove.mutate(s.id)}
                  />
                </ListRow>
              ))}
            </List>
          </>
        )}
      </PanelBody>
      {editing && <StatusModal status={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

function StatusModal({ status, onClose }: { status: PostStatus | null; onClose: () => void }) {
  const invalidate = useInvalidate();
  const [form, setForm] = useState({
    name: status?.name ?? "",
    color: status?.color ?? "#3b82f6",
    category: status?.category ?? ("open" as PostStatus["category"]),
    showOnRoadmap: status?.showOnRoadmap ?? true,
    isDefault: status?.isDefault ?? false,
  });
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  const save = useMutation({
    mutationFn: () => (status ? api.patch(`/feedback/statuses/${status.id}`, form) : api.post("/feedback/statuses", form)),
    onSuccess: () => {
      toast.ok(status ? "Status saved" : "Status created");
      invalidate();
      onClose();
    },
  });
  const validColor = /^#[0-9a-fA-F]{6}$/.test(form.color);
  return (
    <Modal
      open
      onClose={onClose}
      title={status ? "Edit status" : "New status"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} disabled={!form.name.trim() || !validColor} onClick={() => save.mutate()}>{status ? "Save status" : "Create status"}</Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorText error={save.error} />
        <Field label="Name"><Input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Planned" autoFocus /></Field>
        <Field label="Color" error={validColor ? null : "Use a hex color like #3b82f6"}>
          <ColorPicker label="Status color" value={form.color} onChange={(v) => set({ color: v })} invalid={!validColor} />
        </Field>
        <Field label="Category" hint={categories.find((c) => c.value === form.category)?.hint}>
          <Select value={form.category} onChange={(e) => set({ category: e.target.value as PostStatus["category"] })}>
            {categories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </Select>
        </Field>
        <div className="divide-y divide-line">
          <Toggle checked={form.showOnRoadmap} onChange={(v) => set({ showOnRoadmap: v })} label="Show on roadmap" description="Adds a column for this status to the public roadmap." />
          <Toggle
            checked={form.isDefault}
            onChange={(v) => (status?.isDefault && !v ? toast.error("Make another status the default instead.") : set({ isDefault: v }))}
            label="Default for new posts"
            description="New posts start with this status."
          />
        </div>
      </div>
    </Modal>
  );
}

/* ───────────── Settings ───────────── */

type FeedbackSettingsValue = { requireApproval: boolean; allowAnonymousVoting: boolean; defaultSort: Sort };

export function FeedbackSettings() {
  const q = useQuery({ queryKey: ["settings", "all"], queryFn: () => api.get<{ settings: { feedback: FeedbackSettingsValue } }>("/settings") });
  const invalidate = useInvalidate();
  const [draft, setDraft] = useState<FeedbackSettingsValue | null>(null);
  useEffect(() => {
    if (q.data && !draft) setDraft(q.data.settings.feedback);
  }, [q.data, draft]);
  const save = useMutation({
    mutationFn: (v: FeedbackSettingsValue) => api.patch<{ value: FeedbackSettingsValue }>("/settings/feedback", v),
    onSuccess: (r) => {
      setDraft(r.value);
      invalidate();
      toast.ok("Settings saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <SettingsPage
      title="Feedback settings"
      subtitle="How customers post and vote on your portal."
      actions={draft && <Button variant="primary" loading={save.isPending} onClick={() => save.mutate(draft)}>Save changes</Button>}
    >
      {!draft ? <PageLoader /> : (
        <>
          <SettingsSection title="Moderation" description="Decide whether new posts go live right away.">
            <Toggle
              checked={draft.requireApproval}
              onChange={(v) => setDraft({ ...draft, requireApproval: v })}
              label="Approve new posts before they're public"
              description="Posts from customers wait under Pending approval. Authors still see their own post."
            />
          </SettingsSection>
          <SettingsSection title="Voting" description="Who can upvote ideas on your portal.">
            <Toggle
              checked={draft.allowAnonymousVoting}
              onChange={(v) => setDraft({ ...draft, allowAnonymousVoting: v })}
              label="Allow voting without signing in"
              description="Visitors can upvote right away. Posting and commenting still need an account."
            />
          </SettingsSection>
          <SettingsSection title="Default sort" description="How posts are ordered when someone opens a board.">
            <Field label="Sort posts by">
              <Select value={draft.defaultSort} onChange={(e) => setDraft({ ...draft, defaultSort: e.target.value as Sort })} className="max-w-48">
                {(Object.keys(sortLabels) as Sort[]).map((s) => <option key={s} value={s}>{sortLabels[s]}</option>)}
              </Select>
            </Field>
          </SettingsSection>
          <WidgetSnippet />
        </>
      )}
    </SettingsPage>
  );
}

/** Embed snippet for the feedback widget (served by the server at /feedback-widget.js). */
function WidgetSnippet() {
  const boards = useBoards();
  const [board, setBoard] = useState("");
  const [tab, setTab] = useState(true);
  const [side, setSide] = useState<"right" | "left">("right");
  const attrs = [board && `data-board="${board}"`, !tab && `data-tab="false"`, tab && side === "left" && `data-position="left"`].filter(Boolean).join(" ");
  const snippet = `<script src="${location.origin}/feedback-widget.js"${attrs ? ` ${attrs}` : ""} async></script>`;
  const button = `<button data-nookling-feedback${board ? `="${board}"` : ""}>Give feedback</button>`;
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => toast.ok("Copied to clipboard"),
      () => toast.error("Couldn't copy. Select the text and copy it manually."),
    );
  return (
    <SettingsSection
      title="Feedback widget"
      description={
        <>
          <p>Collect ideas inside your product. The widget opens a small form where people can post, see similar posts and vote, without leaving your app.</p>
          <p className="mt-2">
            People signed in to your portal are recognized when their browser allows it; otherwise they sign in from the form. Anonymous posts follow each board's "Allow anonymous posts" setting.
          </p>
        </>
      }
    >
      <Field label="Board for new posts">
        <Select value={board} onChange={(e) => setBoard(e.target.value)}>
          <option value="">First public board</option>
          {boards.data?.filter((b) => !b.isPrivate).map((b) => <option key={b.id} value={b.slug}>{b.name}</option>)}
        </Select>
      </Field>
      <Toggle checked={tab} onChange={setTab} label="Show the Feedback tab" description="A tab on the edge of the screen. Turn off to open the form from your own buttons only." />
      {tab && (
        <Field label="Tab position">
          <Select value={side} onChange={(e) => setSide(e.target.value as "right" | "left")}>
            <option value="right">Right edge</option>
            <option value="left">Left edge</option>
          </Select>
        </Field>
      )}
      <div>
        <p className="mb-1.5 text-[13px] font-medium text-ink-2">Paste before the closing &lt;/body&gt; tag</p>
        <div className="relative">
          <pre className="overflow-x-auto rounded-lg border border-line bg-paper px-3 py-2.5 pr-20 font-mono text-[12.5px] whitespace-pre-wrap text-ink-2">{snippet}</pre>
          <Button size="sm" variant="outline" className="absolute top-2 right-2" onClick={() => copy(snippet)}>Copy</Button>
        </div>
      </div>
      <div>
        <p className="mb-1.5 text-[13px] font-medium text-ink-2">Open it from your own button (optional)</p>
        <div className="relative">
          <pre className="overflow-x-auto rounded-lg border border-line bg-paper px-3 py-2.5 pr-20 font-mono text-[12.5px] whitespace-pre-wrap text-ink-2">{button}</pre>
          <Button size="sm" variant="outline" className="absolute top-2 right-2" onClick={() => copy(button)}>Copy</Button>
        </div>
        <p className="mt-1 text-xs text-muted">Any element with data-nookling-feedback opens the form. Or call NooklingFeedback.open() from your code.</p>
      </div>
    </SettingsSection>
  );
}
