import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { createPortal } from "react-dom";
import { ChevronUp, FileText, Lightbulb, Search, X } from "lucide-react";
import { api, qs } from "@/lib/api";
import { usePublicSettings } from "@/lib/session";
import { Spinner, cx } from "@/components/ui";
import { useDebounced, type Post } from "./feedback/lib";

type Article = { slug: string; title: string; description: string | null; collection: { name: string } | null };
type Hit = { key: string; to: string; title: string; sub?: string | null; kind: "post" | "article"; votes?: number };

/** Search across feedback posts and help articles, opened from the top bar or with "/". */
export function PortalSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const settings = usePublicSettings();
  const m = settings.data?.workspace.modules;
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const term = useDebounced(q.trim(), 200);

  useEffect(() => {
    if (!open) return;
    setQ("");
    setActive(0);
    const t = setTimeout(() => input.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [open]);

  const posts = useQuery({
    queryKey: ["portal-search", "posts", term],
    queryFn: () => api.get<{ posts: Post[] }>(`/feedback/posts${qs({ q: term, limit: 5 })}`),
    enabled: open && term.length >= 2 && Boolean(m?.feedback),
  });
  const articles = useQuery({
    queryKey: ["portal-search", "articles", term],
    queryFn: () => api.get<Article[]>(`/help/search${qs({ q: term, limit: 5 })}`),
    enabled: open && term.length >= 2 && Boolean(m?.help),
  });

  const hits: Hit[] = [
    ...(posts.data?.posts ?? []).map((p) => ({ key: `p${p.id}`, to: `/p/${p.slug}`, title: p.title, sub: p.board.name, kind: "post" as const, votes: p.voteCount })),
    ...(articles.data ?? []).map((a) => ({ key: `a${a.slug}`, to: `/help/a/${a.slug}`, title: a.title, sub: a.collection?.name ?? a.description, kind: "article" as const })),
  ];
  const loading = term.length >= 2 && (posts.isFetching || articles.isFetching);

  useEffect(() => setActive(0), [term]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  const groups = [
    { kind: "post", label: "Feedback" },
    { kind: "article", label: "Help articles" },
  ] as const;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-ink/30 p-4 pt-[12vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal aria-label="Search" className="w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-card shadow-[var(--shadow-pop)]">
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search className="size-5 shrink-0 text-faint" aria-hidden />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((i) => Math.min(i + 1, hits.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter" && hits[active]) {
                navigate(hits[active].to);
                onClose();
              }
            }}
            placeholder={m?.feedback && m?.help ? "Search requests and help articles" : m?.help ? "Search help articles" : "Search requests"}
            aria-label="Search"
            role="combobox"
            aria-expanded={hits.length > 0}
            aria-controls="portal-search-results"
            aria-activedescendant={hits[active] ? `ps-${hits[active].key}` : undefined}
            className="h-14 min-w-0 flex-1 bg-transparent text-base text-ink placeholder:text-faint focus:outline-none"
          />
          {loading && <Spinner />}
          <button onClick={onClose} aria-label="Close search" className="rounded-md p-1 text-faint hover:bg-ink/5 hover:text-ink">
            <X className="size-4" />
          </button>
        </div>
        <div id="portal-search-results" role="listbox" className="max-h-[60vh] overflow-y-auto p-2">
          {term.length < 2 ? (
            <p className="px-3 py-6 text-center text-sm text-muted">Type to search{m?.feedback ? " feature requests" : ""}{m?.feedback && m?.help ? " and" : ""}{m?.help ? " help articles" : ""}.</p>
          ) : !hits.length && !loading ? (
            <p className="px-3 py-6 text-center text-sm text-muted">No results for “{term}”.</p>
          ) : (
            groups.map((g) => {
              const items = hits.filter((h) => h.kind === g.kind);
              if (!items.length) return null;
              return (
                <div key={g.kind} className="py-1">
                  <p className="px-3 pt-1 pb-1.5 text-[11px] font-semibold tracking-wide text-faint uppercase">{g.label}</p>
                  {items.map((h) => {
                    const i = hits.indexOf(h);
                    return (
                      <Link
                        key={h.key}
                        id={`ps-${h.key}`}
                        role="option"
                        aria-selected={i === active}
                        to={h.to}
                        onClick={onClose}
                        onMouseEnter={() => setActive(i)}
                        className={cx("flex items-center gap-3 rounded-lg px-3 py-2.5", i === active && "bg-ink/5")}
                      >
                        {h.kind === "post" ? <Lightbulb className="size-4 shrink-0 text-faint" aria-hidden /> : <FileText className="size-4 shrink-0 text-faint" aria-hidden />}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-ink">{h.title}</span>
                          {h.sub && <span className="block truncate text-xs text-muted">{h.sub}</span>}
                        </span>
                        {h.votes != null && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-semibold text-muted tabular-nums">
                            <ChevronUp className="size-3.5" aria-hidden />
                            {h.votes}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
