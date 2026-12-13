import { useState } from "react";
import { useSearchParams } from "react-router";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Lightbulb, MessageSquare, Plus, Pin, ExternalLink } from "lucide-react";
import { CellTitle, FilterBar, FilterChip, Panel, PanelBody, PanelHeader, ResultsBar, SearchField, StatusPill, Table, Td, Th, Tr } from "@/components/kit";
import { api, qs } from "@/lib/api";
import { short } from "@/lib/format";
import { Badge, Button, EmptyState, Field, Input, MarkdownEditor, Menu, MenuItem, Modal, PageLoader, Select, toast } from "@/components/ui";
import { fbKey, sortLabels, useBoards, useDebounced, useStatuses, type Post, type PostPage, type Sort } from "@/portal/feedback/lib";
import { StatusBadge, VoteButton } from "@/portal/feedback/components";
import { PostPane } from "./PostPane";
import { RevenueCell, type PostRevenueFields } from "../companies/PostRevenue";
import { useCounts } from "./routes";

/** The team can also sort by revenue: total monthly spend of the companies that voted. */
type AdminSort = Sort | "revenue";
const adminSortLabels: Record<AdminSort, string> = { ...sortLabels, revenue: "Revenue" };

/** /admin/feedback — post list with filters; opening a post shows its detail view. */
export function PostsAdmin() {
  const [params, setParams] = useSearchParams();
  const board = params.get("board") ?? "";
  const status = params.get("status") ?? "";
  const pending = params.get("pending") === "1";
  const sort = (params.get("sort") as AdminSort | null) ?? "new";
  const selected = params.get("post");
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 300);
  const [creating, setCreating] = useState(false);
  const boards = useBoards();
  const statuses = useStatuses();
  const counts = useCounts();

  const set = (patch: Record<string, string | null>) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) (v ? n.set(k, v) : n.delete(k));
      return n;
    });

  const posts = useInfiniteQuery({
    queryKey: [...fbKey, "posts", "admin", { board, status, pending, sort, q }],
    queryFn: ({ pageParam }) =>
      api.get<PostPage>(`/feedback/posts${qs({ board, status, sort, q, approved: pending ? "false" : undefined, cursor: pageParam || undefined, limit: 50 })}`),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const list = posts.data?.pages.flatMap((p) => p.posts) ?? [];

  const boardRow = boards.data?.find((b) => b.slug === board);
  const statusRow = statuses.data?.find((s) => s.id === status);
  const title = pending ? "Pending approval" : board ? (boardRow?.name ?? "Board") : status ? (statusRow?.name ?? "Status") : "All posts";

  // The counts endpoint gives an exact total when at most one view filter is on; otherwise count what's loaded.
  const c = counts.data;
  const filters = [board, status, pending].filter(Boolean).length;
  const exact =
    !c || q || filters > 1
      ? null
      : pending
        ? c.pending
        : board
          ? (boardRow ? (c.byBoard[boardRow.id] ?? 0) : null)
          : status
            ? (c.byStatus[status] ?? 0)
            : c.total;
  const count = exact ?? (posts.isLoading ? null : list.length);

  const newPost = <NewPostModal open={creating} onClose={() => setCreating(false)} defaultBoard={board} onCreated={(slug) => set({ post: slug })} />;

  if (selected) {
    const back = new URLSearchParams(params);
    back.delete("post");
    return (
      <>
        <PostPane key={selected} slug={selected} back={{ to: { search: back.toString() }, label: `Back to ${title}` }} onClose={() => set({ post: null })} onOpen={(slug) => set({ post: slug })} />
        {newPost}
      </>
    );
  }

  return (
    <Panel className="flex-1">
      <PanelHeader
        title={title}
        subtitle={pending ? "New posts wait here until you approve them." : boardRow?.description || undefined}
        actions={
          <>
            <Button variant="ghost" onClick={() => window.open(board ? `/feedback/${board}` : "/feedback", "_blank")}>
              <ExternalLink /> View portal
            </Button>
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Plus /> New post
            </Button>
          </>
        }
      />
      <FilterBar>
        <SearchField value={search} onChange={setSearch} placeholder="Search posts" />
        <Menu
          trigger={(t) => (
            <FilterChip label="Status" value={statusRow?.name} onClick={t} onClear={() => set({ status: null })} />
          )}
        >
          {(close) => (
            <>
              <MenuItem active={!status} onClick={() => { close(); set({ status: null }); }}>Any status</MenuItem>
              {statuses.data?.map((s) => (
                <MenuItem key={s.id} active={status === s.id} onClick={() => { close(); set({ status: s.id }); }}>
                  <span aria-hidden className="size-2 rounded-full" style={{ background: s.color }} />
                  {s.name}
                </MenuItem>
              ))}
            </>
          )}
        </Menu>
        <Menu trigger={(t) => <FilterChip label="Sort" value={adminSortLabels[sort]} onClick={t} />}>
          {(close) => (
            <>
              {(Object.keys(adminSortLabels) as AdminSort[]).map((s) => (
                <MenuItem key={s} active={sort === s} onClick={() => { close(); set({ sort: s === "new" ? null : s }); }}>
                  {adminSortLabels[s]}
                </MenuItem>
              ))}
            </>
          )}
        </Menu>
      </FilterBar>
      <PanelBody>
        {posts.isLoading ? (
          <PageLoader />
        ) : list.length ? (
          <>
            <ResultsBar count={count} noun={exact == null && posts.hasNextPage ? ["post", "posts loaded"] : ["post", "posts"]} />
            <Table>
              <thead>
                <tr>
                  <Th className="w-16">Votes</Th>
                  <Th>Post</Th>
                  <Th className="w-28 sm:w-36">Status</Th>
                  <Th className="hidden w-40 lg:table-cell">Board</Th>
                  <Th className="hidden w-24 xl:table-cell" align="right">
                    <span title="Monthly spend of the companies that voted">Revenue</span>
                  </Th>
                  <Th className="hidden w-20 lg:table-cell" align="right">Replies</Th>
                  <Th className="hidden w-24 sm:table-cell">Created</Th>
                </tr>
              </thead>
              <tbody>
                {list.map((p) => (
                  <PostRow key={p.id} post={p} onOpen={() => set({ post: p.slug })} />
                ))}
              </tbody>
            </Table>
            {posts.hasNextPage && (
              <div className="flex justify-center pb-6">
                <Button size="sm" onClick={() => posts.fetchNextPage()} loading={posts.isFetchingNextPage}>Load more</Button>
              </div>
            )}
          </>
        ) : (
          <EmptyState
            icon={<Lightbulb className="size-8" />}
            title={pending ? "Nothing waiting for approval" : q ? "No posts match your search" : "No posts here yet"}
            body={pending ? "Turn on approval in Feedback settings to review posts before they go public." : q ? "Try a different search or clear the filters." : "Posts from your portal, the messenger and the inbox show up here."}
            action={!pending && !q ? <Button variant="primary" onClick={() => setCreating(true)}><Plus /> New post</Button> : undefined}
          />
        )}
      </PanelBody>
      {newPost}
    </Panel>
  );
}

function PostRow({ post: p, onOpen }: { post: Post; onOpen: () => void }) {
  return (
    <Tr onClick={onOpen}>
      <Td>
        <VoteButton post={p} tone="pine" size="sm" />
      </Td>
      <Td className="max-w-0">
        <CellTitle
          title={
            <span className="inline-flex max-w-full items-center gap-1.5">
              <span className="truncate">{p.title}</span>
              {p.pinned && <Pin className="size-3 shrink-0 text-faint" aria-label="Pinned" />}
            </span>
          }
          subtitle={
            <span className="inline-flex max-w-full items-center gap-2">
              <span className="truncate">{p.author.name}</span>
              {p.tags.slice(0, 3).map((t) => <Badge key={t}>{t}</Badge>)}
            </span>
          }
        />
      </Td>
      <Td>
        <span className="flex flex-col items-start gap-1">
          <StatusBadge status={p.status} />
          {!p.approved && <StatusPill tone="warning">Pending</StatusPill>}
        </span>
      </Td>
      <Td className="hidden truncate text-ink-2 lg:table-cell">{p.board.name}</Td>
      <Td className="hidden xl:table-cell" align="right"><RevenueCell revenue={(p as Post & PostRevenueFields).revenue} /></Td>
      <Td className="hidden lg:table-cell" align="right" muted>
        <span className="inline-flex items-center gap-1">
          <MessageSquare className="size-3.5" aria-hidden /> {p.commentCount}
        </span>
      </Td>
      <Td muted className="hidden whitespace-nowrap sm:table-cell"><time dateTime={p.createdAt}>{short(p.createdAt)}</time></Td>
    </Tr>
  );
}

function NewPostModal({ open, onClose, defaultBoard, onCreated }: { open: boolean; onClose: () => void; defaultBoard: string; onCreated: (slug: string) => void }) {
  const boards = useBoards();
  const qc = useQueryClient();
  const [boardId, setBoardId] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const effectiveBoard = boardId || boards.data?.find((b) => b.slug === defaultBoard)?.id || boards.data?.[0]?.id || "";
  const create = useMutation({
    mutationFn: () => api.post<Post>("/feedback/posts", { boardId: effectiveBoard, title, body }),
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: fbKey });
      toast.ok("Post created");
      setTitle("");
      setBody("");
      onClose();
      onCreated(p.slug);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New post"
      width={620}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={create.isPending} disabled={title.trim().length < 3 || !effectiveBoard} onClick={() => create.mutate()}>Create post</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Board">
          <Select value={effectiveBoard} onChange={(e) => setBoardId(e.target.value)}>
            {boards.data?.map((b) => <option key={b.id} value={b.id}>{b.name}{b.isPrivate ? " (private)" : ""}</option>)}
          </Select>
        </Field>
        <Field label="Title"><Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Short, descriptive title" autoFocus /></Field>
        <Field label="Description"><MarkdownEditor value={body} onChange={setBody} minHeight={140} /></Field>
      </div>
    </Modal>
  );
}
