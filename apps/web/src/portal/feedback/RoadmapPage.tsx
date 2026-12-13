import { useEffect } from "react";
import { Link, useSearchParams } from "react-router";
import { Hash, LayoutGrid, Map as MapIcon } from "lucide-react";
import { usePublicSettings } from "@/lib/session";
import { Avatar, EmptyState, PageLoader, cx } from "@/components/ui";
import { useBoards } from "./lib";
import { useRoadmap } from "./FeedbackPage";
import { VoteButton } from "./components";

/** /roadmap — board tabs, then one column per roadmap status with post cards (Featurebase-style). */
export function RoadmapPage() {
  const [params, setParams] = useSearchParams();
  const board = params.get("board") ?? "";
  const boards = useBoards();
  const roadmap = useRoadmap(board || undefined);
  const settings = usePublicSettings();

  useEffect(() => {
    document.title = `Roadmap · ${settings.data?.workspace.name ?? ""}`;
  }, [settings.data]);

  const tabs = [{ slug: "", name: "All boards" }, ...(boards.data ?? [])];
  const cols = roadmap.data?.columns ?? [];

  return (
    <>
      {(boards.data?.length ?? 0) > 1 && (
        <div className="border-b border-line">
          <nav aria-label="Boards" className="mx-auto flex max-w-[88rem] gap-1 overflow-x-auto px-4 py-2 [scrollbar-width:none]">
            {tabs.map((b) => {
              const on = board === b.slug;
              return (
                <button
                  key={b.slug}
                  onClick={() => setParams(b.slug ? { board: b.slug } : {}, { replace: true })}
                  aria-pressed={on}
                  className={cx(
                    "inline-flex h-9 shrink-0 items-center gap-2 rounded-lg px-3 text-sm whitespace-nowrap transition-colors [&>svg]:size-4",
                    on ? "bg-ink/[0.07] font-medium text-ink" : "text-muted hover:bg-ink/[0.04] hover:text-ink",
                  )}
                >
                  {b.slug ? <Hash aria-hidden /> : <LayoutGrid aria-hidden />}
                  {b.name}
                </button>
              );
            })}
          </nav>
        </div>
      )}

      <div className="mx-auto max-w-[88rem] px-5 py-8">
        {roadmap.isLoading ? (
          <PageLoader />
        ) : !cols.length ? (
          <EmptyState
            icon={<MapIcon className="size-7" />}
            title="The roadmap is empty right now"
            body="Share an idea or vote on the ones you want most, and you'll see them here once they're planned."
            action={<Link to="/feedback" className="text-sm font-medium text-brand underline underline-offset-2">Go to feedback</Link>}
          />
        ) : (
          <div
            className="-mx-5 flex snap-x scroll-px-5 gap-5 overflow-x-auto px-5 pb-4 lg:mx-0 lg:grid lg:overflow-visible lg:px-0"
            style={{ gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` }}
          >
            {cols.map((col) => (
              <section key={col.status.id} aria-labelledby={`col-${col.status.id}`} className="flex w-80 shrink-0 snap-start flex-col lg:w-auto">
                <header className="mb-4 px-1">
                  <h2 id={`col-${col.status.id}`} className="flex items-center gap-2.5 text-[17px] font-semibold tracking-[-0.01em]">
                    <span aria-hidden className="size-3.5 rounded-full border-2" style={{ borderColor: col.status.color, background: col.status.category === "done" ? col.status.color : "transparent" }} />
                    {col.status.name}
                    <span className="text-sm font-normal text-faint tabular-nums">{col.posts.length}</span>
                  </h2>
                </header>
                {col.posts.length ? (
                  <ul className="flex max-h-[calc(100dvh-14rem)] flex-col gap-3 overflow-y-auto pr-1 pb-1">
                    {col.posts.map((p) => (
                      <li key={p.id} className="relative rounded-2xl border border-line bg-card p-4 transition hover:border-line-2 hover:shadow-[0_10px_30px_-18px_rgba(23,32,27,0.35)]">
                        <div className="flex items-start gap-3">
                          <div className="min-w-0 flex-1">
                            <p className="mb-1 truncate text-[13px] text-muted">{p.board.name}</p>
                            <Link to={`/p/${p.slug}`} className="line-clamp-3 text-[15px] leading-snug font-semibold text-ink after:absolute after:inset-0">
                              {p.title}
                            </Link>
                          </div>
                          <div className="relative z-10">
                            <VoteButton post={p} size="pill" />
                          </div>
                        </div>
                        {p.excerpt && <p className="mt-2 line-clamp-2 text-sm text-muted">{p.excerpt}</p>}
                        <p className="mt-3 flex items-center gap-1.5 text-[13px] text-muted">
                          <Avatar name={p.author.name} src={p.author.avatarUrl} size={18} />
                          <span className="truncate">{p.author.name}</span>
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="rounded-2xl border border-dashed border-line-2 px-4 py-8 text-center text-sm text-faint">Nothing here yet</p>
                )}
              </section>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
