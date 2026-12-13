import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Flame, Hash, LayoutGrid, Lightbulb, ListFilter, Lock, Plus, Search as SearchIcon, SquarePen, TrendingUp, X } from "lucide-react";
import { api, qs } from "@/lib/api";
import { usePublicSettings } from "@/lib/session";
import { RichTextarea, Button, EmptyState, Menu, MenuItem, MenuLabel, MenuSeparator, Modal, PageLoader, Select, Spinner, cx, toast } from "@/components/ui";
import { PortalContainer } from "@/components/kit";
import { NotFound } from "@/components/NotFound";
import { fbKey, sortLabels, useBoards, useDebounced, useStatuses, type Board, type Post, type PostPage, type Sort } from "./lib";
import { PostRow, StatusBadge, useSignInGate } from "./components";

/** /feedback and /feedback/:boardSlug — board list with sort tabs, and a sidebar with boards (Featurebase-style). */
export function FeedbackPage() {
  const { boardSlug } = useParams();
  const boards = useBoards();
  const settings = usePublicSettings();
  const [params, setParams] = useSearchParams();
  const sort = (params.get("sort") as Sort | null) ?? settings.data?.feedback.defaultSort ?? "trending";
  const status = params.get("status") ?? "";
  const show = (params.get("show") as Show | null) ?? "";
  const tag = params.get("tag") ?? "";
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [searchOpen, setSearchOpen] = useState(Boolean(params.get("q")));
  const [composing, setComposing] = useState(false);
  const q = useDebounced(search.trim(), 300);

  useEffect(() => {
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (q) n.set("q", q);
      else n.delete("q");
      return n;
    }, { replace: true });
  }, [q, setParams]);

  // Reopen the form with the saved draft after signing in to post.
  // "New post" from a post page arrives as ?new=1.
  useEffect(() => {
    if (sessionStorage.getItem(DRAFT_KEY) || params.get("new")) setComposing(true);
    if (params.get("new")) setParam("new", "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setParam = (k: string, v: string) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (v) n.set(k, v);
      else n.delete(k);
      return n;
    }, { replace: true });

  const board = boardSlug ? boards.data?.find((b) => b.slug === boardSlug) : undefined;

  const posts = useInfiniteQuery({
    queryKey: [...fbKey, "posts", { board: boardSlug, sort, status, q, show, tag }],
    queryFn: ({ pageParam }) =>
      api.get<PostPage>(`/feedback/posts${qs({ board: boardSlug, sort, status, q, tag, [show]: show ? 1 : undefined, cursor: pageParam || undefined })}`),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: Boolean(settings.data),
  });

  useEffect(() => {
    document.title = `${board?.name ?? "Feedback"} · ${settings.data?.workspace.name ?? ""}`;
  }, [board, settings.data]);

  if (boards.isLoading) return <PageLoader />;
  if (boardSlug && !board) return <NotFound />;
  const list = posts.data?.pages.flatMap((p) => p.posts) ?? [];
  const allBoards = boards.data ?? [];
  const filtered = Boolean(q || status || tag);

  return (
    <PortalContainer>
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="min-w-0">
          <div className="rounded-2xl border border-line bg-card">
            <div className="px-5 pt-5 pb-4">
              <h1 className="text-xl font-semibold tracking-[-0.02em]">{board?.name ?? "Share your feedback"}</h1>
              <p className="mt-1 text-[15px] text-muted">
                {board?.description ?? `Tell us what would make ${settings.data?.workspace.name ?? "the product"} better for you. Vote on the ideas you'd like to see.`}
              </p>
            </div>
            <div className="flex items-center gap-1 border-t border-line px-3">
              <div role="tablist" aria-label="Sort posts" className={cx("flex min-w-0 items-stretch", searchOpen && "max-sm:hidden")}>
                {(Object.keys(sortLabels) as Sort[]).map((s) => {
                  const Icon = SORT_ICONS[s];
                  return (
                    <button
                      key={s}
                      role="tab"
                      aria-selected={sort === s}
                      onClick={() => setParam("sort", s)}
                      className={cx(
                        "relative inline-flex h-12 items-center gap-1.5 px-2.5 text-sm transition-colors",
                        "after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full",
                        sort === s ? "font-medium text-ink after:bg-brand" : "text-muted hover:text-ink",
                      )}
                    >
                      <Icon className={cx("hidden size-4 sm:block", sort === s && "text-brand")} aria-hidden />
                      {sortLabels[s]}
                    </button>
                  );
                })}
              </div>
              <div className={cx("ml-auto flex items-center gap-1", searchOpen && "max-sm:ml-0 max-sm:flex-1 max-sm:py-2")}>
                <FilterMenu show={show} status={status} tag={tag} onChange={setParam} />
                {searchOpen ? (
                  <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-line-2 px-2 focus-within:border-brand sm:w-56 sm:flex-none">
                    <SearchIcon className="size-4 shrink-0 text-faint" aria-hidden />
                    <input
                      autoFocus
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          setSearch("");
                          setSearchOpen(false);
                        }
                      }}
                      onBlur={() => !search && setSearchOpen(false)}
                      placeholder="Search posts"
                      aria-label="Search posts"
                      className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-faint focus:outline-none"
                    />
                    {search && (
                      <button onClick={() => setSearch("")} aria-label="Clear search" className="text-faint hover:text-ink">
                        <X className="size-3.5" />
                      </button>
                    )}
                  </div>
                ) : (
                  <button onClick={() => setSearchOpen(true)} aria-label="Search posts" className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-sm text-muted hover:bg-ink/5 hover:text-ink">
                    <SearchIcon className="size-4" aria-hidden /> <span className="hidden sm:inline">Search</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="px-5">
            {posts.isLoading ? (
              <div className="py-16 text-center"><Spinner /></div>
            ) : list.length ? (
              <ul>
                {list.map((p) => (
                  <PostRow key={p.id} post={p} href={`/p/${p.slug}`} showBoard={!boardSlug} />
                ))}
              </ul>
            ) : (
              <EmptyState
                icon={<Lightbulb className="size-7" />}
                title={filtered ? "No posts match" : show ? emptyShow[show].title : "No posts yet"}
                body={filtered ? "Try a different search or clear the filters." : show ? emptyShow[show].body : "Be the first to share an idea."}
                action={!filtered && !show && allBoards.length > 0 && <Button variant="brand" onClick={() => setComposing(true)}><Plus aria-hidden /> New post</Button>}
              />
            )}
          </div>
          {posts.hasNextPage && (
            <div className="mt-4 flex justify-center">
              <Button onClick={() => posts.fetchNextPage()} loading={posts.isFetchingNextPage}>Show more posts</Button>
            </div>
          )}
        </div>

        <aside className="order-first min-w-0 lg:order-none lg:sticky lg:top-20 lg:self-start">
          {allBoards.length > 0 && (
            <button
              onClick={() => setComposing(true)}
              className="flex h-11 w-full items-center gap-2.5 rounded-xl bg-brand px-4 text-[15px] font-medium text-on-brand shadow-sm transition hover:opacity-90"
            >
              <SquarePen className="size-4.5" aria-hidden /> New post
            </button>
          )}
          {allBoards.length > 1 && (
            <nav aria-label="Boards" className="mt-4 hidden space-y-0.5 rounded-2xl border border-line bg-card p-2 lg:block">
              <BoardLink to="/feedback" active={!boardSlug} label="All posts" count={allBoards.reduce((n, b) => n + b.postCount, 0)} icon={<LayoutGrid />} />
              {allBoards.map((b) => (
                <BoardLink key={b.id} to={`/feedback/${b.slug}`} active={b.slug === boardSlug} label={b.name} count={b.postCount} icon={b.isPrivate ? <Lock /> : <Hash />} />
              ))}
            </nav>
          )}
          {allBoards.length > 1 && (
            <div className="mt-3 flex gap-1.5 overflow-x-auto [scrollbar-width:none] lg:hidden">
              {[{ slug: "", name: "All posts" }, ...allBoards].map((b) => (
                <Link
                  key={b.slug}
                  to={b.slug ? `/feedback/${b.slug}` : "/feedback"}
                  className={cx("h-8 shrink-0 rounded-full border px-3 text-[13px] leading-[30px]", (boardSlug ?? "") === b.slug ? "border-ink bg-ink text-paper" : "border-line-2 text-ink-2")}
                >
                  {b.name}
                </Link>
              ))}
            </div>
          )}
        </aside>
      </div>
      <CreatePostModal open={composing} onClose={() => setComposing(false)} boards={allBoards} board={board} />
    </PortalContainer>
  );
}

const SORT_ICONS: Record<Sort, typeof Flame> = { trending: Flame, top: TrendingUp, new: Clock };

function BoardLink({ to, active, label, count, icon }: { to: string; active: boolean; label: string; count: number; icon: ReactNode }) {
  return (
    <Link
      to={to}
      aria-current={active ? "page" : undefined}
      className={cx(
        "flex h-10 items-center gap-3 rounded-lg px-3 text-[15px] transition-colors [&>svg]:size-4 [&>svg]:shrink-0",
        active ? "bg-ink/[0.06] font-medium text-ink [&>svg]:text-ink" : "text-ink-2 hover:bg-ink/[0.04] [&>svg]:text-faint",
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="text-xs text-faint tabular-nums">{count}</span>
    </Link>
  );
}

type Show = "mine" | "voted" | "following";
const showLabels: Record<Show | "", string> = { "": "All posts", mine: "My posts", voted: "Posts I voted on", following: "Posts I follow" };
const emptyShow: Record<Show, { title: string; body: string }> = {
  mine: { title: "You haven't posted yet", body: "Share an idea with New post. Your posts show up here." },
  voted: { title: "No votes yet", body: "Upvote the ideas you want most and find them here later." },
  following: { title: "You're not following any posts", body: "You follow posts you create, vote on or comment on." },
};

/** One "Filter" button for status, tag and the signed-in visitor's own posts. */
function FilterMenu({ show, status, tag, onChange }: { show: string; status: string; tag: string; onChange: (k: string, v: string) => void }) {
  const gate = useSignInGate();
  const statuses = useStatuses();
  const tags = useQuery({ queryKey: [...fbKey, "tags"], queryFn: () => api.get<string[]>("/feedback/tags"), staleTime: 60_000 });
  const count = [show, status, tag].filter(Boolean).length;
  return (
    <Menu
      align="right"
      panelClassName="w-60"
      trigger={(t) => (
        <button
          onClick={t}
          aria-label={count ? `Filters, ${count} on` : "Filters"}
          className={cx("inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-sm hover:bg-ink/5 hover:text-ink", count ? "text-ink" : "text-muted")}
        >
          <ListFilter className="size-4" aria-hidden />
          {count > 0 && <span className="rounded-full bg-brand px-1.5 text-[11px] leading-[18px] font-semibold text-on-brand">{count}</span>}
        </button>
      )}
    >
      {(close) => (
        <>
          {gate.signedIn && (
            <>
              <MenuLabel>Show</MenuLabel>
              {(Object.keys(showLabels) as (Show | "")[]).map((k) => (
                <MenuItem key={k} active={show === k} onClick={() => { onChange("show", k); close(); }}>{showLabels[k]}</MenuItem>
              ))}
            </>
          )}
          <MenuLabel separated={gate.signedIn}>Status</MenuLabel>
          <MenuItem active={!status} onClick={() => { onChange("status", ""); close(); }}>Any status</MenuItem>
          {statuses.data?.map((s) => (
            <MenuItem key={s.id} active={status === s.id} onClick={() => { onChange("status", s.id); close(); }}>
              <span aria-hidden className="size-2 rounded-full" style={{ background: s.color }} />
              {s.name}
            </MenuItem>
          ))}
          {(tags.data?.length || tag) && (
            <>
              <MenuLabel separated>Tag</MenuLabel>
              <MenuItem active={!tag} onClick={() => { onChange("tag", ""); close(); }}>Any tag</MenuItem>
              {tags.data?.map((t) => (
                <MenuItem key={t} active={tag === t} onClick={() => { onChange("tag", t); close(); }}>{t}</MenuItem>
              ))}
            </>
          )}
          {count > 0 && (
            <>
              <MenuSeparator />
              <MenuItem onClick={() => { onChange("show", ""); onChange("status", ""); onChange("tag", ""); close(); }}>Clear filters</MenuItem>
            </>
          )}
        </>
      )}
    </Menu>
  );
}

type Roadmap = { columns: { status: Post["status"] & {}; posts: Post[] }[] };

export function useRoadmap(board?: string) {
  return useQuery({ queryKey: [...fbKey, "roadmap", board ?? ""], queryFn: () => api.get<Roadmap>(`/feedback/roadmap${qs({ board })}`) });
}

const DRAFT_KEY = "nookling-feedback-draft";

/** "New post" form in a dialog, with duplicate suggestions as you type the title. */
function CreatePostModal({ open, onClose, boards, board }: { open: boolean; onClose: () => void; boards: Board[]; board?: Board }) {
  const gate = useSignInGate();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [boardId, setBoardId] = useState(board?.id ?? "");
  useEffect(() => setBoardId(board?.id ?? boards[0]?.id ?? ""), [board, boards]);

  // Keep a draft across the sign-in redirect.
  useEffect(() => {
    if (!open) return;
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (!raw) return;
    sessionStorage.removeItem(DRAFT_KEY);
    try {
      const d = JSON.parse(raw) as { title: string; body: string };
      setTitle(d.title);
      setBody(d.body);
    } catch {
      /* ignore */
    }
  }, [open]);

  const target = boards.find((b) => b.id === boardId);
  const mustSignIn = !gate.signedIn && !target?.allowAnonymous;
  const term = useDebounced(title.trim(), 300);
  const similar = useQuery({
    queryKey: [...fbKey, "similar", term],
    queryFn: () => api.get<{ posts: Post[] }>(`/feedback/posts/similar${qs({ q: term })}`),
    enabled: open && term.length >= 3,
  });
  const matches = useMemo(() => (term.length >= 3 ? (similar.data?.posts ?? []) : []), [similar.data, term]);

  const create = useMutation({
    mutationFn: () => api.post<Post>("/feedback/posts", { boardId, title: title.trim(), body }),
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: fbKey });
      void qc.invalidateQueries({ queryKey: ["me"] });
      toast.ok(p.approved ? "Thanks! Your post is live." : "Thanks! Your post will appear once the team approves it.");
      setTitle("");
      setBody("");
      onClose();
      navigate(`/p/${p.slug}`);
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const submit = () => {
    if (mustSignIn) {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ title, body }));
      return gate.toLogin();
    }
    if (title.trim().length >= 3) create.mutate();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New post"
      width={600}
      footer={
        <>
          {boards.length > 1 && (
            <label className="mr-auto flex items-center gap-2 text-sm text-muted">
              Board
              <Select value={boardId} onChange={(e) => setBoardId(e.target.value)} className="h-8 w-auto! min-w-36">
                {boards.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </Select>
            </label>
          )}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          {mustSignIn ? (
            <Button variant="brand" onClick={submit}>Sign in to post</Button>
          ) : (
            <Button variant="brand" onClick={submit} loading={create.isPending} disabled={title.trim().length < 3}>Submit post</Button>
          )}
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label htmlFor="new-post-title" className="sr-only">Title</label>
        <input
          id="new-post-title"
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Short, descriptive title"
          maxLength={200}
          className="w-full bg-transparent text-lg font-semibold text-ink placeholder:font-normal placeholder:text-faint focus:outline-none"
        />
        <RichTextarea
          bare
          id="new-post-body"
          ariaLabel="Description"
          value={body}
          onChange={setBody}
          onSubmit={submit}
          placeholder="What problem would this solve for you? Add any details that help."
          minHeight={140}
          maxHeight={420}
          className="mt-2 -mx-3 [&_.rich-editor]:text-[15px] [&_.rich-editor]:text-ink-2"
        />
        {matches.length > 0 && (
          <div className="mt-2 rounded-lg bg-paper px-3 py-2.5">
            <p className="text-[13px] font-medium text-ink-2">Similar posts: vote on one instead of posting a duplicate</p>
            <ul className="mt-1.5 space-y-1">
              {matches.map((p) => (
                <li key={p.id} className="flex items-center gap-2 text-sm">
                  <span className="w-7 shrink-0 text-right text-xs font-semibold text-muted tabular-nums">{p.voteCount}</span>
                  <Link to={`/p/${p.slug}`} onClick={onClose} className="min-w-0 truncate text-ink hover:text-brand hover:underline">{p.title}</Link>
                  <StatusBadge status={p.status} className="ml-auto shrink-0" />
                </li>
              ))}
            </ul>
          </div>
        )}
      </form>
    </Modal>
  );
}
