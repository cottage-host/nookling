import { useState, type DragEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, CalendarDays, ChevronUp, ExternalLink, Map as MapIcon, MoreHorizontal, Check } from "lucide-react";
import { FilterBar, FilterChip, Panel, PanelHeader, Segmented, StatusPill } from "@/components/kit";
import { api, qs } from "@/lib/api";
import { format } from "date-fns";
import { Avatar, Button, EmptyState, Menu, MenuItem, MenuSeparator, PageLoader, cx, toast } from "@/components/ui";
import { fbKey, useBoards, type Post, type StatusRef } from "@/portal/feedback/lib";
import { PostPane } from "./PostPane";

/* Mirrors GET /api/feedback/roadmap/board */
type Card = Post & { owner: { id: string; name: string; avatarUrl: string | null } | null; roadmapPosition: number };
type Column = { status: StatusRef & { showOnRoadmap: boolean }; posts: Card[] };
type Board = { columns: Column[] };
type Move = { postId: string; statusId: string; beforeId: string | null };

/** Optimistically apply a move to the cached board. */
function applyMove(board: Board, m: Move): Board {
  let card: Card | undefined;
  const cols = board.columns.map((c) => {
    const i = c.posts.findIndex((p) => p.id === m.postId);
    if (i === -1) return c;
    card = c.posts[i];
    return { ...c, posts: c.posts.filter((p) => p.id !== m.postId) };
  });
  if (!card) return board;
  return {
    columns: cols.map((c) => {
      if (c.status.id !== m.statusId) return c;
      const moved = { ...card!, status: { id: c.status.id, name: c.status.name, color: c.status.color, category: c.status.category } };
      const posts = [...c.posts];
      const at = m.beforeId ? posts.findIndex((p) => p.id === m.beforeId) : -1;
      posts.splice(at === -1 ? posts.length : at, 0, moved);
      return { ...c, posts };
    }),
  };
}

/** /admin/feedback/roadmap — Quackback-style kanban of roadmap statuses. */
export function RoadmapBoard() {
  const [params, setParams] = useSearchParams();
  const board = params.get("board") ?? "";
  const all = params.get("all") === "1";
  const selected = params.get("post");
  const boards = useBoards();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const queryKey = [...fbKey, "roadmap-board", { board, all }];
  const data = useQuery({
    queryKey,
    queryFn: () => api.get<Board>(`/feedback/roadmap/board${qs({ board, all: all ? 1 : undefined })}`),
  });
  const set = (patch: Record<string, string | null>) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) (v ? n.set(k, v) : n.delete(k));
      return n;
    });

  const move = useMutation({
    mutationFn: (m: Move) => api.post<{ ok: true; changed: boolean }>("/feedback/roadmap/move", m),
    onMutate: async (m) => {
      await qc.cancelQueries({ queryKey });
      const prev = qc.getQueryData<Board>(queryKey);
      if (prev) qc.setQueryData(queryKey, applyMove(prev, m));
      return { prev };
    },
    onSuccess: (r, m) => {
      if (r.changed) {
        const name = data.data?.columns.find((c) => c.status.id === m.statusId)?.status.name;
        toast.ok(`Moved to ${name ?? "new status"}. Followers were notified.`);
      }
    },
    onError: (e, _m, ctx) => {
      if (ctx?.prev) qc.setQueryData(queryKey, ctx.prev);
      toast.error((e as Error).message);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: fbKey }),
  });

  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ statusId: string; beforeId: string | null } | null>(null);

  const onCardDragOver = (e: DragEvent<HTMLElement>, col: Column, index: number) => {
    if (!dragId) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    const rect = e.currentTarget.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    const target = after ? col.posts[index + 1] : col.posts[index];
    setDrop({ statusId: col.status.id, beforeId: target?.id ?? null });
  };
  const finishDrop = () => {
    if (dragId && drop && drop.beforeId !== dragId) move.mutate({ postId: dragId, ...drop });
    setDragId(null);
    setDrop(null);
  };

  const columns = data.data?.columns ?? [];

  if (selected) {
    const back = new URLSearchParams(params);
    back.delete("post");
    return <PostPane key={selected} slug={selected} back={{ to: { search: back.toString() }, label: "Back to the roadmap" }} onClose={() => set({ post: null })} onOpen={(slug) => set({ post: slug })} />;
  }

  const boardRow = boards.data?.find((b) => b.slug === board);

  return (
    <Panel className="flex-1">
      <PanelHeader
        title="Roadmap"
        subtitle="Drag cards between columns to change their status, or within a column to set the order on the public roadmap."
        actions={
          <Button variant="ghost" onClick={() => window.open("/roadmap", "_blank")}>
            <ExternalLink /> View public roadmap
          </Button>
        }
      />
      <FilterBar>
        <Menu trigger={(t) => <FilterChip label="Board" value={boardRow?.name} onClick={t} onClear={() => set({ board: null })} />}>
          {(close) => (
            <>
              <MenuItem active={!board} onClick={() => { close(); set({ board: null }); }}>All boards</MenuItem>
              {boards.data?.map((b) => (
                <MenuItem key={b.id} active={board === b.slug} onClick={() => { close(); set({ board: b.slug }); }}>{b.name}</MenuItem>
              ))}
            </>
          )}
        </Menu>
        <Segmented
          label="Columns"
          value={all ? "all" : "roadmap"}
          onChange={(v) => set({ all: v === "all" ? "1" : null })}
          options={[{ value: "roadmap", label: "Roadmap statuses" }, { value: "all", label: "All statuses" }]}
        />
      </FilterBar>

      {data.isLoading ? (
        <PageLoader />
      ) : !columns.length ? (
        <EmptyState
          icon={<MapIcon className="size-8" />}
          title="No statuses are on the roadmap"
          body={'Turn on "Show on roadmap" for a status to add its column here.'}
          action={<Button variant="primary" onClick={() => navigate("/admin/feedback/statuses")}>Manage statuses</Button>}
        />
      ) : (
        <div className="flex min-h-0 flex-1 items-start gap-3 overflow-auto px-6 pt-2 pb-6" onDragEnd={() => { setDragId(null); setDrop(null); }}>
          {columns.map((col) => {
            const active = drop?.statusId === col.status.id;
            return (
              <section
                key={col.status.id}
                aria-label={col.status.name}
                className={cx("flex max-h-full w-72 shrink-0 flex-col rounded-xl border transition-colors", active ? "border-pine/50 bg-pine-wash/60" : "border-line bg-paper")}
                onDragOver={(e) => {
                  // Cards handle their own drag-over; anywhere else in the column means "at the end".
                  if (!dragId) return;
                  e.preventDefault();
                  if (!active || drop?.beforeId !== null) setDrop({ statusId: col.status.id, beforeId: null });
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  finishDrop();
                }}
              >
                <h2 className="flex h-11 shrink-0 items-center gap-2 px-3.5 text-sm font-semibold">
                  <span aria-hidden className="size-2.5 rounded-full" style={{ background: col.status.color }} />
                  {col.status.name}
                  <span className="font-normal text-muted tabular-nums">{col.posts.length}</span>
                  {!col.status.showOnRoadmap && <span className="ml-auto"><StatusPill>Not public</StatusPill></span>}
                </h2>
                <ul className="min-h-24 overflow-y-auto px-2.5 pb-1">
                  {col.posts.map((p, i) => (
                    <li key={p.id} className="pb-2" onDragOver={(e) => onCardDragOver(e, col, i)} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); finishDrop(); }}>
                      {active && drop?.beforeId === p.id && dragId !== p.id && <DropLine />}
                      <RoadmapCard
                        card={p}
                        column={col}
                        columns={columns}
                        index={i}
                        dragging={dragId === p.id}
                        selected={false}
                        onOpen={() => set({ post: p.slug })}
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", p.id);
                          setDragId(p.id);
                        }}
                        onMove={(m) => move.mutate(m)}
                      />
                    </li>
                  ))}
                  {active && drop?.beforeId === null && <li aria-hidden><DropLine /></li>}
                  {!col.posts.length && !active && <li className="px-2 py-6 text-center text-[13px] text-faint">Drop posts here</li>}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </Panel>
  );
}

function DropLine() {
  return <div className="mb-2 h-0.5 rounded-full bg-pine" />;
}

function RoadmapCard({
  card: p,
  column,
  columns,
  index,
  dragging,
  selected,
  onOpen,
  onDragStart,
  onMove,
}: {
  card: Card;
  column: Column;
  columns: Column[];
  index: number;
  dragging: boolean;
  selected: boolean;
  onOpen: () => void;
  onDragStart: (e: DragEvent<HTMLElement>) => void;
  onMove: (m: Move) => void;
}) {
  const statusId = column.status.id;
  const up = index > 0 ? column.posts[index - 1].id : undefined;
  const down = index < column.posts.length - 1 ? (column.posts[index + 2]?.id ?? null) : undefined;
  return (
    <article
      draggable
      onDragStart={onDragStart}
      className={cx(
        "group cursor-grab rounded-lg border bg-card p-3 shadow-[0_1px_0_rgba(23,32,27,0.04)] transition active:cursor-grabbing",
        selected ? "border-pine ring-1 ring-pine" : "border-line hover:border-line-2",
        dragging && "opacity-40",
      )}
    >
      <div className="flex items-start gap-2.5">
        <span className="flex h-9 w-8 shrink-0 flex-col items-center justify-center rounded-md border border-line-2 text-xs font-semibold text-ink-2 tabular-nums" title={`${p.voteCount} votes`}>
          <ChevronUp className="size-3.5" strokeWidth={2.4} aria-hidden />
          <span className="-mt-0.5">{p.voteCount}</span>
          <span className="sr-only">votes</span>
        </span>
        <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left text-sm leading-snug font-medium text-ink hover:underline hover:underline-offset-2">
          {p.title}
        </button>
        <Menu
          align="right"
          trigger={(t) => (
            <button type="button" onClick={t} aria-label={`Move "${p.title}"`} className="-mt-1 -mr-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-faint hover:bg-ink/5 hover:text-ink focus-visible:text-ink">
              <MoreHorizontal className="size-4" aria-hidden />
            </button>
          )}
        >
          {(close) => (
            <>
              <p className="px-2.5 pt-1.5 pb-1 text-xs text-muted">Move to</p>
              {columns.map((c) => (
                <MenuItem
                  key={c.status.id}
                  active={c.status.id === statusId}
                  onClick={() => {
                    close();
                    if (c.status.id !== statusId) onMove({ postId: p.id, statusId: c.status.id, beforeId: null });
                  }}
                >
                  <span aria-hidden className="size-2 rounded-full" style={{ background: c.status.color }} />
                  <span className="flex-1">{c.status.name}</span>
                  {c.status.id === statusId && <Check className="size-3.5 text-pine" aria-label="Current" />}
                </MenuItem>
              ))}
              <MenuSeparator />
              {up !== undefined && (
                <MenuItem onClick={() => { close(); onMove({ postId: p.id, statusId, beforeId: up }); }}>
                  <ArrowUp aria-hidden /> Move up
                </MenuItem>
              )}
              {down !== undefined && (
                <MenuItem onClick={() => { close(); onMove({ postId: p.id, statusId, beforeId: down }); }}>
                  <ArrowDown aria-hidden /> Move down
                </MenuItem>
              )}
            </>
          )}
        </Menu>
      </div>
      <div className="mt-2.5 flex items-center gap-2 pl-[42px] text-xs text-muted">
        <span className="min-w-0 truncate">{p.board.name}</span>
        {p.eta && (
          <span className="inline-flex shrink-0 items-center gap-1" title="Estimated delivery">
            <CalendarDays className="size-3" aria-hidden /> {format(new Date(p.eta), "MMM d, yyyy")}
          </span>
        )}
        <span className="ml-auto shrink-0">
          {p.owner ? (
            <span title={`Owner: ${p.owner.name}`}><Avatar name={p.owner.name} src={p.owner.avatarUrl} size={20} /></span>
          ) : (
            <span className="text-faint">Unassigned</span>
          )}
        </span>
      </div>
    </article>
  );
}
