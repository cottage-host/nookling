import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams, type RouteObject } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, BookOpen, ExternalLink, Eye, EyeOff, Inbox, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { DocumentEditor,
  CellTitle, DetailRow, DetailSection, DetailsSidebar, FilterBar, Kbd, ModuleLayout, Panel, PanelBody, PanelHeader, ResultsBar, SearchField, Segmented, StatusPill, SubNav, SubNavAction, SubNavGroup, SubNavItem, Table, Td, Th, Tr,
} from "@/components/kit";
import { useAiStatus } from "../ai/api";
import { api, qs } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import {
  Avatar, Button, EmptyState, ErrorText, Field, IconButton, Input, MarkdownEditor, Menu, MenuItem, Modal, PageLoader, Select, Textarea, Toggle, cx, toast,
} from "@/components/ui";
import { COLLECTION_ICONS, CollectionIcon, useSaveShortcut, useUnsavedGuard } from "@/portal/help/shared";

/* ── Types (mirror apps/server/src/routes/help.ts admin endpoints) ── */

type Collection = {
  id: string; slug: string; name: string; description: string | null; icon: string | null; parentId: string | null; position: number;
  articleCount: number; publishedCount: number;
};
type CollectionsResponse = { collections: Collection[]; uncategorizedCount: number; totalCount: number };
type Reactions = { sad: number; neutral: number; happy: number };
type Article = {
  id: string; slug: string; title: string; description: string | null; body?: string; status: "draft" | "published"; collectionId: string | null; aiEnabled?: boolean;
  position: number; views: number; reactions: Reactions; publishedAt: string | null; createdAt: string; updatedAt: string;
  author: { id: string; name: string; avatarUrl: string | null } | null;
};
type Stats = { totals: { articles: number; published: number; views: number }; reactions: Reactions };

const useCollections = () => useQuery({ queryKey: ["help-admin", "collections"], queryFn: () => api.get<CollectionsResponse>("/help/admin/collections") });

/** Collections in display order: parents, each followed by its sub-collections. */
function ordered(cols: Collection[]) {
  const top = cols.filter((c) => !c.parentId || !cols.some((p) => p.id === c.parentId));
  return top.flatMap((t) => [{ c: t, depth: 0 }, ...cols.filter((c) => c.parentId === t.id).map((c) => ({ c, depth: 1 }))]);
}

function satisfaction(r: Reactions) {
  const total = r.sad + r.neutral + r.happy;
  return total ? Math.round((r.happy / total) * 100) : null;
}

function ReactionSummary({ r }: { r: Reactions }) {
  const total = r.sad + r.neutral + r.happy;
  if (!total) return <span className="text-faint">–</span>;
  return (
    <span className="inline-flex items-center gap-2 tabular-nums" title={`😃 ${r.happy} · 😐 ${r.neutral} · 😞 ${r.sad}`}>
      <span aria-label={`${r.happy} happy`}>😃 {r.happy}</span>
      <span aria-label={`${r.neutral} neutral`} className="text-muted">😐 {r.neutral}</span>
      <span aria-label={`${r.sad} sad`} className="text-muted">😞 {r.sad}</span>
    </span>
  );
}

const StatusBadge = ({ status }: { status: Article["status"] }) =>
  status === "published" ? <StatusPill tone="success">Published</StatusPill> : <StatusPill>Draft</StatusPill>;

/* ── Collection modal ── */

function CollectionModal({ open, onClose, collection, all }: { open: boolean; onClose: () => void; collection: Collection | null; all: Collection[] }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [icon, setIcon] = useState("book-open");
  const [parentId, setParentId] = useState("");
  useEffect(() => {
    if (!open) return;
    setName(collection?.name ?? "");
    setDescription(collection?.description ?? "");
    setIcon(collection?.icon ?? "book-open");
    setParentId(collection?.parentId ?? "");
  }, [open, collection]);
  const hasChildren = !!collection && all.some((c) => c.parentId === collection.id);
  const parents = all.filter((c) => !c.parentId && c.id !== collection?.id);
  const save = useMutation({
    mutationFn: () => {
      const body = { name, description, icon, parentId: parentId || null };
      return collection ? api.patch(`/help/admin/collections/${collection.id}`, body) : api.post("/help/admin/collections", body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["help-admin"] });
      toast.ok(collection ? "Collection updated" : "Collection created");
      onClose();
    },
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={collection ? "Edit collection" : "New collection"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            {collection ? "Save collection" : "Create collection"}
          </Button>
        </>
      }
    >
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Billing and payments" autoFocus />
        </Field>
        <Field label="Description" hint="Shown under the name on the help center home.">
          <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-[13px] font-medium text-ink-2">Icon</legend>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(COLLECTION_ICONS).map(([key, { label }]) => (
              <button
                type="button"
                key={key}
                title={label}
                aria-label={label}
                aria-pressed={icon === key}
                onClick={() => setIcon(key)}
                className={cx("flex size-9 items-center justify-center rounded-md border", icon === key ? "border-pine bg-pine-wash text-pine" : "border-line text-muted hover:text-ink")}
              >
                <CollectionIcon icon={key} className="size-4" />
              </button>
            ))}
          </div>
        </fieldset>
        <Field label="Parent collection" hint={hasChildren ? "This collection has sub-collections, so it stays at the top level." : "Optional. Sub-collections are one level deep."}>
          <Select value={parentId} onChange={(e) => setParentId(e.target.value)} disabled={hasChildren}>
            <option value="">None (top level)</option>
            {parents.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </Select>
        </Field>
        <ErrorText error={save.error} />
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/* ── Help center overview ── */

function HelpAdmin() {
  const [params, setParams] = useSearchParams();
  const collection = params.get("collection") ?? "";
  const status = params.get("status") ?? "";
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 200);
    return () => clearTimeout(t);
  }, [q]);
  const qc = useQueryClient();
  const cols = useCollections();
  const stats = useQuery({ queryKey: ["help-admin", "stats"], queryFn: () => api.get<Stats>("/help/admin/stats") });
  const articles = useQuery({
    queryKey: ["help-admin", "articles", collection, status, term],
    queryFn: () => api.get<{ articles: Article[] }>(`/help/admin/articles${qs({ collection, status, q: term })}`),
    placeholderData: (p) => p,
  });
  const [editing, setEditing] = useState<Collection | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const navigate = useNavigate();

  const list = useMemo(() => ordered(cols.data?.collections ?? []), [cols.data]);
  const colName = (id: string | null) => cols.data?.collections.find((c) => c.id === id)?.name;
  const setFilter = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  const reorderCollections = useMutation({
    mutationFn: (ids: string[]) => api.post("/help/admin/collections/reorder", { ids }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["help-admin", "collections"] }),
  });
  function moveCollection(c: Collection, dir: -1 | 1) {
    const all = cols.data!.collections;
    const siblings = all.filter((x) => (x.parentId ?? null) === (c.parentId ?? null));
    const i = siblings.findIndex((x) => x.id === c.id);
    const j = i + dir;
    if (j < 0 || j >= siblings.length) return;
    [siblings[i], siblings[j]] = [siblings[j], siblings[i]];
    // Keep a global order: parents first in their order, sub-collections after.
    const ids = c.parentId ? [...all.filter((x) => x.parentId !== c.parentId), ...siblings].map((x) => x.id) : [...siblings, ...all.filter((x) => x.parentId)].map((x) => x.id);
    qc.setQueryData<CollectionsResponse>(["help-admin", "collections"], (d) => d && { ...d, collections: ids.map((id) => d.collections.find((x) => x.id === id)!) });
    reorderCollections.mutate(ids);
  }
  const deleteCollection = useMutation({
    mutationFn: (id: string) => api.delete(`/help/admin/collections/${id}`),
    onSuccess: (_d, id) => {
      if (collection === id) setFilter("collection", "");
      void qc.invalidateQueries({ queryKey: ["help-admin"] });
      toast.ok("Collection deleted. Its articles are now uncategorized.");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const reorderArticles = useMutation({
    mutationFn: (ids: string[]) => api.post("/help/admin/articles/reorder", { collectionId: collection, ids }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["help-admin", "articles"] }),
  });
  const canReorder = !!collection && collection !== "none" && !status && !term;
  const rows = articles.data?.articles ?? [];
  const ownRows = rows.filter((a) => a.collectionId === collection);
  function moveArticle(a: Article, dir: -1 | 1) {
    const ids = ownRows.map((x) => x.id);
    const i = ids.indexOf(a.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    qc.setQueryData<{ articles: Article[] }>(["help-admin", "articles", collection, status, term], (d) => d && { articles: [...ids.map((id) => d.articles.find((x) => x.id === id)!), ...d.articles.filter((x) => x.collectionId !== collection)] });
    reorderArticles.mutate(ids);
  }

  const s = stats.data;
  const sat = s ? satisfaction(s.reactions) : null;
  const newArticle = () => navigate(`articles/new${collection && collection !== "none" ? `?collection=${collection}` : ""}`);
  const current = collection === "none" ? "Uncategorized" : collection ? (colName(collection) ?? "Articles") : "All articles";

  const nav = (
    <SubNav
      title="Help center"
      footer={<SubNavItem icon={<ExternalLink />} label="View help center" onClick={() => window.open("/help", "_blank")} />}
    >
      <SubNavItem icon={<BookOpen />} label="All articles" count={cols.data?.totalCount} active={!collection} onClick={() => setFilter("collection", "")} />
      <SubNavGroup label="Collections" action={<SubNavAction label="New collection" onClick={() => { setEditing(null); setModalOpen(true); }} />}>
        {cols.isLoading && <PageLoader />}
        {list.map(({ c, depth }) => {
          const siblings = cols.data!.collections.filter((x) => (x.parentId ?? null) === (c.parentId ?? null));
          const idx = siblings.findIndex((x) => x.id === c.id);
          return (
            <div key={c.id} className="group relative">
              <SubNavItem
                indent={!!depth}
                icon={<CollectionIcon icon={c.icon} />}
                label={c.name}
                active={collection === c.id}
                onClick={() => setFilter("collection", c.id)}
                trailing={<span className="text-xs text-muted tabular-nums group-hover:invisible group-focus-within:invisible">{c.articleCount}</span>}
              />
              <div className="absolute top-1/2 right-1 hidden -translate-y-1/2 group-hover:block group-focus-within:block">
                <Menu
                  align="right"
                  trigger={(t) => (
                    <IconButton label={`Options for ${c.name}`} size="sm" onClick={t}>
                      <MoreHorizontal />
                    </IconButton>
                  )}
                >
                  {(close) => (
                    <>
                      <MenuItem onClick={() => { close(); setEditing(c); setModalOpen(true); }}><Pencil /> Edit</MenuItem>
                      {idx > 0 && <MenuItem onClick={() => { close(); moveCollection(c, -1); }}><ArrowUp /> Move up</MenuItem>}
                      {idx < siblings.length - 1 && <MenuItem onClick={() => { close(); moveCollection(c, 1); }}><ArrowDown /> Move down</MenuItem>}
                      <MenuItem onClick={() => { close(); window.open(`/help/c/${c.slug}`, "_blank"); }}><ExternalLink /> View on portal</MenuItem>
                      <MenuItem
                        danger
                        onClick={() => {
                          close();
                          if (window.confirm(`Delete “${c.name}”? Its ${c.articleCount} articles will become uncategorized.`)) deleteCollection.mutate(c.id);
                        }}
                      >
                        <Trash2 /> Delete
                      </MenuItem>
                    </>
                  )}
                </Menu>
              </div>
            </div>
          );
        })}
        {(cols.data?.uncategorizedCount ?? 0) > 0 && (
          <SubNavItem icon={<Inbox />} label="Uncategorized" count={cols.data?.uncategorizedCount} active={collection === "none"} onClick={() => setFilter("collection", "none")} />
        )}
      </SubNavGroup>
    </SubNav>
  );

  return (
    <ModuleLayout id="help" nav={nav}>
      <Panel className="flex-1">
        <PanelHeader
          title={current}
          subtitle={s ? `${s.totals.published} published of ${s.totals.articles} · ${s.totals.views.toLocaleString()} views${sat !== null ? ` · ${sat}% positive reactions` : ""}` : undefined}
          actions={
            <Button variant="primary" onClick={newArticle}>
              <Plus /> New article
            </Button>
          }
        />
        <FilterBar end={canReorder && ownRows.length > 1 ? <span className="text-xs text-muted">Use the arrows to set the order on the help center.</span> : undefined}>
          <SearchField value={q} onChange={setQ} placeholder="Search articles" />
          <Segmented
            label="Status"
            value={status as "" | "published" | "draft"}
            onChange={(v) => setFilter("status", v)}
            options={[{ value: "", label: "All" }, { value: "published", label: "Published" }, { value: "draft", label: "Drafts" }]}
          />
        </FilterBar>
        <PanelBody>
          {articles.isLoading ? (
            <PageLoader />
          ) : !rows.length ? (
            <EmptyState
              icon={<BookOpen className="size-8" />}
              title={term || status ? "No articles match these filters" : "No articles here yet"}
              body={term || status ? "Try a different search or status." : "Write the answer to a question customers ask often."}
              action={!term && !status ? <Button variant="primary" onClick={newArticle}><Plus /> New article</Button> : undefined}
            />
          ) : (
            <>
              <ResultsBar count={rows.length} noun={["article", "articles"]} />
              <Table>
                <thead>
                  <tr>
                    <Th>Article</Th>
                    <Th className="hidden w-32 md:table-cell">Status</Th>
                    <Th className="hidden w-24 lg:table-cell" align="right">Views</Th>
                    <Th className="hidden w-44 xl:table-cell">Reactions</Th>
                    <Th className="w-32">Updated</Th>
                    {canReorder && <Th className="w-20"><span className="sr-only">Order</span></Th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((a) => {
                    const own = ownRows.findIndex((x) => x.id === a.id);
                    return (
                      <Tr key={a.id} onClick={() => navigate(`articles/${a.id}`)}>
                        <Td>
                          <CellTitle
                            title={a.title}
                            subtitle={!collection || collection !== a.collectionId ? (colName(a.collectionId) ?? "Uncategorized") : a.description || "No description"}
                          />
                        </Td>
                        <Td className="hidden md:table-cell"><StatusBadge status={a.status} /></Td>
                        <Td className="hidden lg:table-cell" align="right">{a.views.toLocaleString()}</Td>
                        <Td className="hidden xl:table-cell"><ReactionSummary r={a.reactions} /></Td>
                        <Td muted className="whitespace-nowrap"><span title={dateTime(a.updatedAt)}>{ago(a.updatedAt)}</span></Td>
                        {canReorder && (
                          <Td>
                            {own >= 0 && (
                              <span className="flex opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100" onClick={(e) => e.stopPropagation()}>
                                <IconButton label="Move up" size="sm" disabled={own === 0} onClick={() => moveArticle(a, -1)}><ArrowUp /></IconButton>
                                <IconButton label="Move down" size="sm" disabled={own === ownRows.length - 1} onClick={() => moveArticle(a, 1)}><ArrowDown /></IconButton>
                              </span>
                            )}
                          </Td>
                        )}
                      </Tr>
                    );
                  })}
                </tbody>
              </Table>
            </>
          )}
        </PanelBody>
      </Panel>
      <CollectionModal open={modalOpen} onClose={() => setModalOpen(false)} collection={editing} all={cols.data?.collections ?? []} />
    </ModuleLayout>
  );
}

/* ── Article editor ── */

type Draft = { title: string; description: string; body: string; collectionId: string; aiEnabled: boolean };
const emptyDraft: Draft = { title: "", description: "", body: "", collectionId: "", aiEnabled: true };

function ArticleEditor() {
  const { id } = useParams();
  const isNew = !id;
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const cols = useCollections();
  const ai = useAiStatus();
  const article = useQuery({ queryKey: ["help-admin", "article", id], queryFn: () => api.get<{ article: Article }>(`/help/admin/articles/${id}`), enabled: !isNew });
  const [draft, setDraft] = useState<Draft | null>(isNew ? { ...emptyDraft, collectionId: params.get("collection") ?? "" } : null);
  const [saved, setSaved] = useState<Draft | null>(isNew ? { ...emptyDraft, collectionId: params.get("collection") ?? "" } : null);

  useEffect(() => {
    const a = article.data?.article;
    if (a && !draft) {
      const d = { title: a.title, description: a.description ?? "", body: a.body ?? "", collectionId: a.collectionId ?? "", aiEnabled: a.aiEnabled ?? true };
      setDraft(d);
      setSaved(d);
    }
  }, [article.data, draft]);

  const dirty = !!draft && !!saved && JSON.stringify(draft) !== JSON.stringify(saved);
  const bypass = useUnsavedGuard(dirty);
  const current = article.data?.article;
  const status = current?.status ?? "draft";

  const save = useMutation({
    mutationFn: async (action: "save" | "publish" | "unpublish") => {
      if (!draft) throw new Error("Nothing to save");
      if (!draft.title.trim()) throw new Error("Give the article a title before saving.");
      const body = { title: draft.title, description: draft.description, body: draft.body, collectionId: draft.collectionId || null, aiEnabled: draft.aiEnabled };
      if (isNew) {
        return api.post<{ article: Article }>("/help/admin/articles", { ...body, status: action === "publish" ? "published" : "draft" });
      }
      const r = await api.patch<{ article: Article }>(`/help/admin/articles/${id}`, body);
      if (action === "publish") return api.post<{ article: Article }>(`/help/admin/articles/${id}/publish`);
      if (action === "unpublish") return api.post<{ article: Article }>(`/help/admin/articles/${id}/unpublish`);
      return r;
    },
    onSuccess: (r, action) => {
      setSaved(draft);
      qc.setQueryData(["help-admin", "article", r.article.id], { article: { ...r.article, body: draft?.body } });
      void qc.invalidateQueries({ queryKey: ["help-admin"] });
      void qc.invalidateQueries({ queryKey: ["help"] });
      toast.ok(action === "publish" ? "Article published" : action === "unpublish" ? "Article unpublished" : "Changes saved");
      if (isNew) {
        bypass();
        navigate(`/admin/help/articles/${r.article.id}`, { replace: true });
      }
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const del = useMutation({
    mutationFn: () => api.delete(`/help/admin/articles/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["help-admin"] });
      toast.ok("Article deleted");
      bypass();
      navigate("/admin/help");
    },
  });

  useSaveShortcut(() => {
    if (!save.isPending && draft?.title.trim()) save.mutate("save");
  });

  if (!isNew && article.isLoading) return <PageLoader />;
  if (!isNew && !current)
    return (
      <ModuleLayout id="help-editor">
        <Panel className="flex-1">
          <PanelHeader title="Article not found" back={{ to: "/admin/help", label: "Back to the help center" }} />
          <EmptyState icon={<BookOpen className="size-8" />} title="Article not found" body="It may have been deleted." action={<Button onClick={() => navigate("/admin/help")}>Back to the help center</Button>} />
        </Panel>
      </ModuleLayout>
    );
  if (!draft) return <PageLoader />;
  const set = (p: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...p } : d));
  const colList = ordered(cols.data?.collections ?? []);

  return (
    <ModuleLayout id="help-editor">
      <Panel className="flex-1">
        <PanelHeader
          back={{ to: "/admin/help", label: "Back to the help center" }}
          title={draft.title.trim() || (isNew ? "New article" : "Untitled article")}
          subtitle={<span aria-live="polite">{dirty ? "Unsaved changes" : current ? `Saved ${ago(current.updatedAt)}` : "Not saved yet"}</span>}
          actions={
            <>
              {current && (
                <Button variant="ghost" onClick={() => window.open(`/help/a/${current.slug}`, "_blank")}>
                  <Eye /> {status === "published" ? "View on portal" : "Preview"}
                </Button>
              )}
              {current && (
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
                      {status === "published" && (
                        <MenuItem onClick={() => { close(); save.mutate("unpublish"); }}>
                          <EyeOff /> Unpublish
                        </MenuItem>
                      )}
                      <MenuItem danger onClick={() => { close(); if (window.confirm("Delete this article? This can't be undone.")) del.mutate(); }}>
                        <Trash2 /> Delete article
                      </MenuItem>
                    </>
                  )}
                </Menu>
              )}
              {status === "published" ? (
                <Button variant="primary" loading={save.isPending && save.variables === "save"} disabled={!dirty} onClick={() => save.mutate("save")} title="Save (⌘S)">
                  Save changes
                </Button>
              ) : (
                <>
                  <Button variant="secondary" loading={save.isPending && save.variables === "save"} onClick={() => save.mutate("save")} title="Save (⌘S)">Save draft</Button>
                  <Button variant="primary" loading={save.isPending && save.variables === "publish"} onClick={() => save.mutate("publish")}>Publish article</Button>
                </>
              )}
            </>
          }
        />
        <PanelBody>
          <DocumentEditor
            title={draft.title}
            onTitle={(v) => set({ title: v })}
            titlePlaceholder="Article title"
            body={draft.body}
            onBody={(v) => set({ body: v })}
            bodyPlaceholder="Write the answer. Use ## headings to build the table of contents."
            autoFocus={isNew}
          />
        </PanelBody>
      </Panel>
      <DetailsSidebar title="Article settings">
        <DetailSection id="help-article-settings" title="Settings">
          <div className="space-y-4 pb-2">
            <Field label="Collection">
              <Select value={draft.collectionId} onChange={(e) => set({ collectionId: e.target.value })}>
                <option value="">Uncategorized</option>
                {colList.map(({ c, depth }) => (
                  <option key={c.id} value={c.id}>{depth ? `– ${c.name}` : c.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Description" hint="Shown in search results and lists.">
              <Textarea rows={3} value={draft.description} onChange={(e) => set({ description: e.target.value })} placeholder="One line about what this answers" />
            </Field>
            {(ai.data?.features.agent || ai.data?.features.copilot) && (
              <Toggle
                label="Let AI use this article"
                description={`${ai.data.features.agent && ai.data.features.copilot ? `${ai.data.agent.name} and Copilot answer` : ai.data.features.agent ? `${ai.data.agent.name} answers` : "Copilot answers"} from it once it's published.`}
                checked={draft.aiEnabled} onChange={(v) => set({ aiEnabled: v })} />
            )}
          </div>
        </DetailSection>
        <DetailSection id="help-article-details" title="Details">
          <dl>
            <DetailRow label="Status"><StatusBadge status={status} /></DetailRow>
            {current?.author && <DetailRow label="Author"><span className="inline-flex items-center gap-1.5"><Avatar name={current.author.name} src={current.author.avatarUrl} size={18} /> {current.author.name}</span></DetailRow>}
            {current?.publishedAt && <DetailRow label="Published">{dateTime(current.publishedAt)}</DetailRow>}
            {current && <DetailRow label="Updated">{dateTime(current.updatedAt)}</DetailRow>}
            {current && <DetailRow label="URL"><span className="text-muted">/help/a/{current.slug}</span></DetailRow>}
          </dl>
        </DetailSection>
        {current && (
          <DetailSection id="help-article-performance" title="Performance">
            <dl>
              <DetailRow label="Views"><span className="tabular-nums">{current.views.toLocaleString()}</span></DetailRow>
              <DetailRow label="Reactions"><ReactionSummary r={current.reactions} /></DetailRow>
            </dl>
          </DetailSection>
        )}
        <p className="px-5 py-4 text-xs leading-relaxed text-muted">
          Press <Kbd>⌘</Kbd> <Kbd>S</Kbd> to save. Paste or drop images straight into the editor.
        </p>
      </DetailsSidebar>
    </ModuleLayout>
  );
}

export const helpAdminRoutes: RouteObject[] = [
  { path: "help", element: <HelpAdmin /> },
  { path: "help/articles/new", element: <ArticleEditor key="new" /> },
  { path: "help/articles/:id", element: <ArticleEditor /> },
];
