import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams, type RouteObject } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { CalendarClock, ChevronUp, CircleCheck, ExternalLink, Eye, EyeOff, FilePen, ImagePlus, Mail, Megaphone, MoreHorizontal, Plus, Search, Tag, Trash2, Users, X } from "lucide-react";
import { DocumentEditor,
  CellTitle, DetailRow, DetailSection, DetailsSidebar, FilterBar, FilterChip, Kbd, ModuleLayout, Panel, PanelBody, PanelHeader, ResultsBar, SearchField, Segmented, StatusPill, SubNav, SubNavAction, SubNavGroup, SubNavItem, Table, Td, Th, Tr,
} from "@/components/kit";
import { api, qs } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import {
  Badge, Button, EmptyState, IconButton, Input, Markdown, MarkdownEditor, Menu, MenuItem, Modal, PageLoader, Toggle, cx, toast,
} from "@/components/ui";
import { useSaveShortcut, useUnsavedGuard } from "@/portal/help/shared";
import { CategoryBadge, EntryView, FIXED_CATEGORIES, categoryLabel, type LinkedPost } from "@/portal/changelog/EntryView";

/* ── Types (mirror apps/server/src/routes/changelog.ts admin endpoints) ── */

type State = "draft" | "scheduled" | "published";
type AdminEntry = {
  id: string; slug: string; title: string; body?: string; excerpt: string; categories: string[]; coverImageUrl: string | null;
  status: "draft" | "published"; state: State; publishedAt: string | null; notify: boolean; notifiedAt: string | null;
  linkedPostIds: string[]; linkedPosts: LinkedPost[]; reactions: Record<string, number>;
  author: { id: string; name: string; avatarUrl: string | null } | null; createdAt: string; updatedAt: string;
};
type PostHit = { id: string; number: number; slug: string; title: string; voteCount: number; status: { name: string; color: string } | null; board: string | null };

function StateBadge({ e }: { e: Pick<AdminEntry, "state" | "publishedAt"> }) {
  if (e.state === "scheduled") return <StatusPill tone="warning">Scheduled</StatusPill>;
  if (e.state === "published") return <StatusPill tone="success">Published</StatusPill>;
  return <StatusPill>Draft</StatusPill>;
}

const STATE_VIEWS: { value: "" | State; label: string; icon: ReactNode }[] = [
  { value: "", label: "All entries", icon: <Megaphone /> },
  { value: "published", label: "Published", icon: <CircleCheck /> },
  { value: "scheduled", label: "Scheduled", icon: <CalendarClock /> },
  { value: "draft", label: "Drafts", icon: <FilePen /> },
];

const totalReactions = (r: Record<string, number>) => Object.values(r).reduce((a, n) => a + n, 0);

/* ── Subscribers ── */

function SubscribersModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["changelog-admin", "subscribers"],
    queryFn: () => api.get<{ count: number; subscribers: { id: string; email: string; createdAt: string }[] }>("/changelog/admin/subscribers"),
    enabled: open,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/changelog/admin/subscribers/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["changelog-admin"] }),
  });
  return (
    <Modal open={open} onClose={onClose} title="Changelog subscribers">
      <p className="mb-3 text-sm text-muted">
        People who subscribed on the changelog page. Voters and authors of linked feedback are emailed too, unless they unsubscribed.
      </p>
      {q.isLoading ? (
        <PageLoader />
      ) : !q.data?.subscribers.length ? (
        <p className="py-6 text-center text-sm text-muted">No subscribers yet. Visitors can subscribe from the changelog page.</p>
      ) : (
        <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-md border border-line">
          {q.data.subscribers.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{s.email}</span>
              <span className="text-xs text-faint">{ago(s.createdAt)}</span>
              <IconButton label={`Remove ${s.email}`} size="sm" onClick={() => remove.mutate(s.id)}>
                <X />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

/* ── List ── */

function ChangelogAdmin() {
  const [params, setParams] = useSearchParams();
  const status = (params.get("status") ?? "") as "" | State;
  const category = params.get("category") ?? "";
  const [search, setSearch] = useState("");
  const [subsOpen, setSubsOpen] = useState(false);
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ["changelog-admin", "entries", status],
    queryFn: () => api.get<{ entries: AdminEntry[]; subscriberCount: number }>(`/changelog/admin/entries${qs({ status })}`),
    placeholderData: (p) => p,
  });
  // Every entry, for the SubNav counts and the category list (the same request as the "All" view).
  const all = useQuery({
    queryKey: ["changelog-admin", "entries", ""],
    queryFn: () => api.get<{ entries: AdminEntry[]; subscriberCount: number }>(`/changelog/admin/entries${qs({ status: "" })}`),
  });
  const setFilter = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  const allEntries = all.data?.entries;
  const countState = (s: "" | State) => (allEntries ? (s ? allEntries.filter((e) => e.state === s).length : allEntries.length) : undefined);
  const customCats = [...new Set((allEntries ?? []).flatMap((e) => e.categories).filter((c) => !FIXED_CATEGORIES.some((f) => f.value === c)))].sort();
  const cats = [...FIXED_CATEGORIES.map((c) => c.value as string), ...customCats];

  const term = search.trim().toLowerCase();
  const entries = (q.data?.entries ?? []).filter(
    (e) => (!category || e.categories.includes(category)) && (!term || e.title.toLowerCase().includes(term) || e.excerpt.toLowerCase().includes(term)),
  );
  const view = STATE_VIEWS.find((v) => v.value === status) ?? STATE_VIEWS[0];
  const subs = q.data?.subscriberCount ?? all.data?.subscriberCount;

  const nav = (
    <SubNav
      title="Changelog"
      actions={<SubNavAction label="New entry" onClick={() => navigate("new")} />}
      footer={
        <>
          <SubNavItem icon={<Users />} label="Subscribers" count={subs} onClick={() => setSubsOpen(true)} />
          <SubNavItem icon={<ExternalLink />} label="View changelog" onClick={() => window.open("/changelog", "_blank")} />
        </>
      }
    >
      {STATE_VIEWS.map((v) => (
        <SubNavItem key={v.value} icon={v.icon} label={v.label} count={countState(v.value)} active={status === v.value && !category} onClick={() => setParams(v.value ? { status: v.value } : {}, { replace: true })} />
      ))}
      <SubNavGroup label="Categories">
        {cats.map((c) => (
          <SubNavItem
            key={c}
            icon={<Tag />}
            label={categoryLabel(c)}
            count={allEntries ? allEntries.filter((e) => e.categories.includes(c)).length : undefined}
            active={category === c}
            onClick={() => setFilter("category", category === c ? "" : c)}
          />
        ))}
      </SubNavGroup>
    </SubNav>
  );

  return (
    <ModuleLayout id="changelog" nav={nav}>
      <Panel className="flex-1">
        <PanelHeader
          title={category ? `${categoryLabel(category)}${status ? ` · ${view.label}` : ""}` : view.label}
          subtitle="Tell customers what shipped. Published entries appear on the portal and in the messenger."
          actions={
            <Button variant="primary" onClick={() => navigate("new")}>
              <Plus /> New entry
            </Button>
          }
        />
        <FilterBar>
          <SearchField value={search} onChange={setSearch} placeholder="Search entries" />
          <Menu trigger={(t) => <FilterChip label="Category" value={category ? categoryLabel(category) : undefined} onClick={t} onClear={() => setFilter("category", "")} />}>
            {(close) => (
              <>
                <MenuItem active={!category} onClick={() => { close(); setFilter("category", ""); }}>Any category</MenuItem>
                {cats.map((c) => (
                  <MenuItem key={c} active={category === c} onClick={() => { close(); setFilter("category", c); }}>{categoryLabel(c)}</MenuItem>
                ))}
              </>
            )}
          </Menu>
        </FilterBar>
        <PanelBody>
          {q.isLoading ? (
            <PageLoader />
          ) : !entries.length ? (
            <EmptyState
              icon={<Megaphone className="size-8" />}
              title={term || category ? "No entries match these filters" : status ? `No ${view.label.toLowerCase()} entries` : "No changelog entries yet"}
              body={term || category ? "Try a different search or category." : "Write about something you shipped. Link the feedback it resolves and everyone who asked for it gets an email."}
              action={!term && !category ? <Button variant="primary" onClick={() => navigate("new")}><Plus /> New entry</Button> : undefined}
            />
          ) : (
            <>
              <ResultsBar count={entries.length} noun={["entry", "entries"]} />
              <Table>
                <thead>
                  <tr>
                    <Th>Entry</Th>
                    <Th className="hidden w-48 lg:table-cell">Categories</Th>
                    <Th className="w-32">Status</Th>
                    <Th className="hidden w-40 xl:table-cell">Engagement</Th>
                    <Th className="w-40">Date</Th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e) => {
                    const reactions = totalReactions(e.reactions);
                    return (
                      <Tr key={e.id} onClick={() => navigate(e.id)}>
                        <Td className="max-w-0">
                          <CellTitle
                            leading={
                              e.coverImageUrl ? (
                                <img src={e.coverImageUrl} alt="" className="hidden h-10 w-16 shrink-0 rounded-md border border-line object-cover sm:block" />
                              ) : undefined
                            }
                            title={e.title}
                            subtitle={e.excerpt || "No content yet"}
                          />
                        </Td>
                        <Td className="hidden lg:table-cell">
                          <span className="flex flex-wrap gap-1">{e.categories.map((c) => <CategoryBadge key={c} value={c} />)}</span>
                        </Td>
                        <Td><StateBadge e={e} /></Td>
                        <Td className="hidden text-[13px] xl:table-cell" muted>
                          <span className="flex flex-col">
                            {e.notifiedAt && <span className="inline-flex items-center gap-1" title={dateTime(e.notifiedAt)}><Mail className="size-3" /> Emailed {ago(e.notifiedAt)}</span>}
                            {e.linkedPosts.length > 0 && <span>{e.linkedPosts.length} linked {e.linkedPosts.length === 1 ? "post" : "posts"}</span>}
                            {reactions > 0 && <span>{reactions} {reactions === 1 ? "reaction" : "reactions"}</span>}
                            {!e.notifiedAt && !e.linkedPosts.length && !reactions && <span className="text-faint">–</span>}
                          </span>
                        </Td>
                        <Td muted className="text-[13px] whitespace-nowrap">
                          {e.state === "draft" ? (
                            <span title={dateTime(e.updatedAt)}>Edited {ago(e.updatedAt)}</span>
                          ) : e.publishedAt ? (
                            <span title={dateTime(e.publishedAt)}>{format(new Date(e.publishedAt), e.state === "scheduled" ? "MMM d, h:mm a" : "MMM d, yyyy")}</span>
                          ) : null}
                        </Td>
                      </Tr>
                    );
                  })}
                </tbody>
              </Table>
            </>
          )}
        </PanelBody>
      </Panel>
      <SubscribersModal open={subsOpen} onClose={() => setSubsOpen(false)} />
    </ModuleLayout>
  );
}

/* ── Editor pieces ── */

function CategoryPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [custom, setCustom] = useState("");
  const toggle = (c: string) => onChange(value.includes(c) ? value.filter((x) => x !== c) : [...value, c]);
  const customTags = value.filter((v) => !FIXED_CATEGORIES.some((f) => f.value === v));
  function addCustom() {
    const t = custom.trim();
    if (t && !value.some((v) => v.toLowerCase() === t.toLowerCase())) onChange([...value, t]);
    setCustom("");
  }
  return (
    <div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Categories">
        {FIXED_CATEGORIES.map((c) => (
          <button
            key={c.value}
            type="button"
            aria-pressed={value.includes(c.value)}
            onClick={() => toggle(c.value)}
            className={cx("rounded-full border px-2.5 py-1 text-xs font-medium", value.includes(c.value) ? "border-pine bg-pine-wash text-pine" : "border-line-2 text-muted hover:text-ink")}
          >
            {c.label}
          </button>
        ))}
        {customTags.map((t) => (
          <span key={t} className="inline-flex items-center gap-1 rounded-full border border-line-2 bg-ink/5 py-1 pr-1 pl-2.5 text-xs font-medium text-ink-2">
            {t}
            <button type="button" aria-label={`Remove ${t}`} onClick={() => toggle(t)} className="rounded-full p-0.5 hover:bg-ink/10">
              <X className="size-3" />
            </button>
          </span>
        ))}
      </div>
      <Input
        value={custom}
        onChange={(e) => setCustom(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            addCustom();
          }
        }}
        onBlur={addCustom}
        placeholder="Add a custom tag and press Enter"
        aria-label="Custom tag"
        className="mt-2 h-8 text-[13px]"
      />
    </div>
  );
}

function CoverImage({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  async function upload(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) return toast.error("Choose an image file (PNG, JPG, GIF or WebP).");
    setBusy(true);
    try {
      onChange((await api.upload(file)).url);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      {value ? (
        <div className="group relative">
          <img src={value} alt="Cover" className="w-full rounded-lg border border-line object-cover" />
          <div className="absolute top-2 right-2 flex gap-1">
            <Button size="sm" variant="outline" onClick={() => input.current?.click()} loading={busy}>Replace</Button>
            <Button size="sm" variant="outline" onClick={() => onChange(null)}>Remove</Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => input.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void upload(e.dataTransfer.files[0]);
          }}
          className="flex h-24 w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-line-2 text-[13px] text-muted hover:border-pine hover:text-ink"
        >
          <ImagePlus className="size-5" />
          {busy ? "Uploading…" : "Upload or drop an image"}
        </button>
      )}
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => void upload(e.target.files?.[0])} />
    </div>
  );
}

function LinkedPostsPicker({ value, onChange }: { value: LinkedPost[]; onChange: (v: LinkedPost[]) => void }) {
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 200);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);
  const hits = useQuery({
    queryKey: ["changelog-admin", "post-search", term],
    queryFn: () => api.get<PostHit[]>(`/changelog/admin/post-search${qs({ q: term })}`),
    enabled: open,
  });
  const available = (hits.data ?? []).filter((h) => !value.some((v) => v.id === h.id));
  return (
    <div ref={wrap}>
      {value.length > 0 && (
        <ul className="mb-2 space-y-1">
          {value.map((p) => (
            <li key={p.id} className="flex items-center gap-2 rounded-md border border-line bg-card px-2 py-1.5 text-[13px]">
              <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-muted tabular-nums"><ChevronUp className="size-3" />{p.voteCount}</span>
              <span className="min-w-0 flex-1 truncate">{p.title}</span>
              <IconButton label={`Unlink ${p.title}`} size="sm" onClick={() => onChange(value.filter((v) => v.id !== p.id))}>
                <X />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
        <Input
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
          placeholder="Link a feedback post"
          aria-label="Search feedback posts"
          className="h-8 pl-8 text-[13px]"
        />
        {open && (
          <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-md border border-line bg-card p-1 shadow-[0_12px_32px_-8px_rgba(23,32,27,0.25)]">
            {hits.isLoading ? (
              <p className="px-2 py-2 text-[13px] text-muted">Searching…</p>
            ) : hits.isError ? (
              <p className="px-2 py-2 text-[13px] text-danger">{(hits.error as Error).message}</p>
            ) : !available.length ? (
              <p className="px-2 py-2 text-[13px] text-muted">{term ? "No posts match." : "No feedback posts yet."}</p>
            ) : (
              available.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => {
                    onChange([...value, { id: h.id, slug: h.slug, title: h.title, voteCount: h.voteCount }]);
                    setQ("");
                    setOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] hover:bg-ink/5"
                >
                  <span className="w-8 shrink-0 text-xs font-semibold text-muted tabular-nums">▲ {h.voteCount}</span>
                  <span className="min-w-0 flex-1 truncate">{h.title}</span>
                  {h.status && <Badge color={h.status.color}>{h.status.name}</Badge>}
                </button>
              ))
            )}
          </div>
        )}
      </div>
      <p className="mt-1 text-xs text-muted">Voters and authors of linked posts get the release email.</p>
    </div>
  );
}

/* ── Editor ── */

type Draft = { title: string; body: string; categories: string[]; coverImageUrl: string | null; linkedPosts: LinkedPost[]; notify: boolean };
const emptyDraft: Draft = { title: "", body: "", categories: ["new"], coverImageUrl: null, linkedPosts: [], notify: true };
const toLocalInput = (d: Date) => format(d, "yyyy-MM-dd'T'HH:mm");

function EntryEditor() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["changelog-admin", "entry", id], queryFn: () => api.get<{ entry: AdminEntry }>(`/changelog/admin/entries/${id}`), enabled: !isNew });
  const [draft, setDraft] = useState<Draft | null>(isNew ? emptyDraft : null);
  const [saved, setSaved] = useState<Draft | null>(isNew ? emptyDraft : null);
  const [when, setWhen] = useState<"now" | "schedule">("now");
  const [scheduleAt, setScheduleAt] = useState(() => toLocalInput(new Date(Date.now() + 86400_000)));
  const [preview, setPreview] = useState(false);
  const entry = q.data?.entry;

  useEffect(() => {
    if (entry && !draft) {
      const d: Draft = { title: entry.title, body: entry.body ?? "", categories: entry.categories, coverImageUrl: entry.coverImageUrl, linkedPosts: entry.linkedPosts, notify: entry.notify };
      setDraft(d);
      setSaved(d);
      if (entry.state === "scheduled" && entry.publishedAt) {
        setWhen("schedule");
        setScheduleAt(toLocalInput(new Date(entry.publishedAt)));
      }
    }
  }, [entry, draft]);

  const dirty = !!draft && !!saved && JSON.stringify(draft) !== JSON.stringify(saved);
  const bypass = useUnsavedGuard(dirty);
  const state: State = entry?.state ?? "draft";

  const save = useMutation({
    mutationFn: async (action: "save" | "publish" | "unpublish") => {
      if (!draft) throw new Error("Nothing to save");
      if (!draft.title.trim()) throw new Error("Give the entry a title before saving.");
      const body: Record<string, unknown> = {
        title: draft.title,
        body: draft.body,
        categories: draft.categories,
        coverImageUrl: draft.coverImageUrl,
        linkedPostIds: draft.linkedPosts.map((p) => p.id),
        notify: draft.notify,
      };
      if (action === "publish") {
        const at = when === "schedule" ? new Date(scheduleAt) : new Date();
        if (when === "schedule" && (Number.isNaN(at.getTime()) || at.getTime() < Date.now())) throw new Error("Pick a time in the future to schedule this entry.");
        body.status = "published";
        body.publishedAt = at.toISOString();
      }
      if (action === "unpublish") body.status = "draft";
      return isNew
        ? api.post<{ entry: AdminEntry; notified: number }>("/changelog/admin/entries", body)
        : api.patch<{ entry: AdminEntry; notified: number }>(`/changelog/admin/entries/${id}`, body);
    },
    onSuccess: (r, action) => {
      setSaved(draft);
      qc.setQueryData(["changelog-admin", "entry", r.entry.id], { entry: { ...r.entry, body: draft?.body } });
      void qc.invalidateQueries({ queryKey: ["changelog-admin", "entries"] });
      void qc.invalidateQueries({ queryKey: ["changelog"] });
      const msg =
        action === "unpublish"
          ? "Entry moved back to drafts"
          : action === "publish"
            ? r.entry.state === "scheduled"
              ? `Scheduled for ${dateTime(r.entry.publishedAt)}`
              : r.notified
                ? `Published and emailed to ${r.notified} ${r.notified === 1 ? "person" : "people"}`
                : "Entry published"
            : r.notified
              ? `Saved and emailed to ${r.notified} ${r.notified === 1 ? "person" : "people"}`
              : "Changes saved";
      toast.ok(msg);
      if (isNew) {
        bypass();
        navigate(`/admin/changelog/${r.entry.id}`, { replace: true });
      }
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const del = useMutation({
    mutationFn: () => api.delete(`/changelog/admin/entries/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["changelog-admin"] });
      toast.ok("Entry deleted");
      bypass();
      navigate("/admin/changelog");
    },
  });
  useSaveShortcut(() => {
    if (!save.isPending && draft?.title.trim()) save.mutate("save");
  });

  if (!isNew && q.isLoading) return <PageLoader />;
  if (!isNew && !entry)
    return (
      <ModuleLayout id="changelog-editor">
        <Panel className="flex-1">
          <PanelHeader title="Entry not found" back={{ to: "/admin/changelog", label: "Back to the changelog" }} />
          <EmptyState icon={<Megaphone className="size-8" />} title="Entry not found" body="It may have been deleted." action={<Button onClick={() => navigate("/admin/changelog")}>Back to the changelog</Button>} />
        </Panel>
      </ModuleLayout>
    );
  if (!draft) return <PageLoader />;
  const set = (p: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...p } : d));
  const alreadyEmailed = !!entry?.notifiedAt;
  const publishLabel = when === "schedule" ? (state === "scheduled" ? "Update schedule" : "Schedule entry") : "Publish entry";

  return (
    <ModuleLayout id="changelog-editor">
      <Panel className="flex-1">
        <PanelHeader
          back={{ to: "/admin/changelog", label: "Back to the changelog" }}
          title={draft.title.trim() || (isNew ? "New entry" : "Untitled entry")}
          subtitle={<span aria-live="polite">{dirty ? "Unsaved changes" : entry ? `Saved ${ago(entry.updatedAt)}` : "Not saved yet"}</span>}
          actions={
            <>
              <Button variant="ghost" onClick={() => setPreview(true)}>
                <Eye /> <span className="max-sm:sr-only">Preview</span>
              </Button>
              {entry && state === "published" && (
                <Button variant="ghost" onClick={() => window.open(`/changelog/${entry.slug}`, "_blank")}>
                  <ExternalLink /> View on portal
                </Button>
              )}
              {entry && (
                <Menu
                  align="right"
                  trigger={(t) => (
                    <IconButton label="More actions" onClick={t}>
                      <MoreHorizontal />
                    </IconButton>
                  )}
                >
                  {(close) => (
                    <>
                      {state !== "draft" && (
                        <MenuItem onClick={() => { close(); save.mutate("unpublish"); }}>
                          <EyeOff /> {state === "scheduled" ? "Cancel schedule" : "Unpublish"}
                        </MenuItem>
                      )}
                      <MenuItem danger onClick={() => { close(); if (window.confirm("Delete this entry? This can't be undone.")) del.mutate(); }}>
                        <Trash2 /> Delete entry
                      </MenuItem>
                    </>
                  )}
                </Menu>
              )}
              {state === "draft" ? (
                <>
                  <Button variant="secondary" loading={save.isPending && save.variables === "save"} onClick={() => save.mutate("save")} title="Save (⌘S)">Save draft</Button>
                  <Button variant="primary" loading={save.isPending && save.variables === "publish"} onClick={() => save.mutate("publish")}>{publishLabel}</Button>
                </>
              ) : (
                <>
                  {state === "scheduled" && (
                    <Button variant="secondary" loading={save.isPending && save.variables === "publish"} onClick={() => save.mutate("publish")}>{when === "now" ? "Publish now" : publishLabel}</Button>
                  )}
                  <Button variant="primary" loading={save.isPending && save.variables === "save"} disabled={!dirty} onClick={() => save.mutate("save")} title="Save (⌘S)">Save changes</Button>
                </>
              )}
            </>
          }
        />
        <PanelBody>
          <DocumentEditor
            title={draft.title}
            onTitle={(v) => set({ title: v })}
            titlePlaceholder="What did you ship?"
            body={draft.body}
            onBody={(v) => set({ body: v })}
            bodyPlaceholder="Describe the change and why it matters. Paste screenshots or GIFs."
            autoFocus={isNew}
          />
        </PanelBody>
      </Panel>

      <DetailsSidebar title="Entry settings">
        <DetailSection id="changelog-publishing" title="Publishing">
          <dl>
            <DetailRow label="Status"><StateBadge e={{ state, publishedAt: entry?.publishedAt ?? null }} /></DetailRow>
            {entry?.publishedAt && state !== "draft" && <DetailRow label={state === "scheduled" ? "Goes live" : "Published"}>{dateTime(entry.publishedAt)}</DetailRow>}
            {entry?.author && <DetailRow label="Author">{entry.author.name}</DetailRow>}
          </dl>
          {state !== "published" && (
            <div className="mt-2 space-y-2">
              <Segmented
                label="When to publish"
                value={when}
                onChange={setWhen}
                options={[{ value: "now", label: "Publish now" }, { value: "schedule", label: state === "scheduled" ? "Reschedule" : "Schedule" }]}
              />
              {when === "schedule" && (
                <Input type="datetime-local" value={scheduleAt} min={toLocalInput(new Date())} onChange={(e) => setScheduleAt(e.target.value)} aria-label="Publish at" />
              )}
            </div>
          )}
        </DetailSection>
        <DetailSection id="changelog-notify" title="Notify">
          {alreadyEmailed ? (
            <p className="flex items-start gap-2 text-[13px] text-muted">
              <Mail className="mt-0.5 size-4 shrink-0" /> Emailed to subscribers {dateTime(entry!.notifiedAt)}. It won't be sent again.
            </p>
          ) : (
            <Toggle
              checked={draft.notify}
              onChange={(v) => set({ notify: v })}
              label="Email subscribers"
              description={state === "scheduled" ? "Sent when the entry goes live." : state === "published" ? "Turn on and save to send it now." : "Sent once, when you publish."}
            />
          )}
        </DetailSection>
        <DetailSection id="changelog-categories" title="Categories">
          <CategoryPicker value={draft.categories} onChange={(v) => set({ categories: v })} />
        </DetailSection>
        <DetailSection id="changelog-cover" title="Cover image">
          <CoverImage value={draft.coverImageUrl} onChange={(v) => set({ coverImageUrl: v })} />
        </DetailSection>
        <DetailSection id="changelog-linked" title={<>Shipped feedback {draft.linkedPosts.length > 0 && <span className="font-normal text-muted">{draft.linkedPosts.length}</span>}</>}>
          <LinkedPostsPicker value={draft.linkedPosts} onChange={(v) => set({ linkedPosts: v })} />
        </DetailSection>
        <p className="px-5 py-4 text-xs leading-relaxed text-muted">
          Press <Kbd>⌘</Kbd> <Kbd>S</Kbd> to save.
        </p>
      </DetailsSidebar>

      <Modal open={preview} onClose={() => setPreview(false)} title="Preview" width={860}>
        <div className="py-2">
          <EntryView
            title={draft.title || "Untitled update"}
            publishedAt={entry?.publishedAt ?? (when === "schedule" ? new Date(scheduleAt).toISOString() : new Date().toISOString())}
            categories={draft.categories}
            coverImageUrl={draft.coverImageUrl}
            body={draft.body.trim() ? <Markdown source={draft.body} /> : <p className="text-faint">Nothing written yet.</p>}
            linkedPosts={draft.linkedPosts}
          />
        </div>
      </Modal>
    </ModuleLayout>
  );
}

export const changelogAdminRoutes: RouteObject[] = [
  { path: "changelog", element: <ChangelogAdmin /> },
  { path: "changelog/new", element: <EntryEditor key="new" /> },
  { path: "changelog/:id", element: <EntryEditor /> },
];
