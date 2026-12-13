import { useEffect, useRef, useState } from "react";
import { Loader2, Search, X } from "lucide-react";

/**
 * GIF search powered by KLIPY (https://docs.klipy.com), for agent replies.
 * KLIPY requires requests and media loads to come from the user's browser, so this calls
 * their API directly with the workspace's app key and inserts their own media URL.
 */
const API = "https://api.klipy.com/api/v1";

type Variant = { url: string; width: number; height: number };
type Sizes = Partial<Record<"gif" | "webp" | "jpg" | "mp4" | "webm", Variant>>;
type KlipyItem = { id: number | string; slug: string; title?: string; type?: string; blur_preview?: string; file?: Partial<Record<"hd" | "md" | "sm" | "xs", Sizes>> };

async function fetchGifs(appKey: string, q: string, page: number, customerId: string) {
  const params = new URLSearchParams({ page: String(page), per_page: "24", customer_id: customerId, content_filter: "high", format_filter: "gif,webp" });
  if (q) params.set("q", q);
  const res = await fetch(`${API}/${encodeURIComponent(appKey)}/gifs/${q ? "search" : "trending"}?${params}`);
  if (!res.ok) throw new Error(`KLIPY ${res.status}`);
  const json = (await res.json()) as { data?: { data?: KlipyItem[]; has_next?: boolean } | KlipyItem[] };
  const d = json.data;
  const items = Array.isArray(d) ? d : Array.isArray(d?.data) ? d.data : [];
  return { items: items.filter((i) => i.type !== "ad" && i.file), hasNext: !Array.isArray(d) && Boolean(d?.has_next) };
}

function shareTrigger(appKey: string, slug: string, customerId: string, q: string) {
  fetch(`${API}/${encodeURIComponent(appKey)}/gifs/share/${encodeURIComponent(slug)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ customer_id: customerId, q }),
  }).catch(() => {});
}

const thumb = (i: KlipyItem) => i.file?.sm?.webp ?? i.file?.sm?.gif ?? i.file?.xs?.gif;
const full = (i: KlipyItem) => i.file?.md?.gif ?? i.file?.hd?.gif ?? i.file?.sm?.gif;

export const gifMarkdown = (url: string) => `![GIF](${url})`;

export function GifPicker({ appKey, customerId, onPick, onClose }: { appKey: string; customerId: string; onPick: (url: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<KlipyItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const reqId = useRef(0);

  function load(term: string, p: number) {
    const id = ++reqId.current;
    setLoading(true);
    fetchGifs(appKey, term, p, customerId)
      .then((r) => {
        if (id !== reqId.current) return;
        setItems((prev) => (p === 1 ? r.items : [...prev, ...r.items]));
        setHasNext(r.hasNext);
        setPage(p);
        setError(false);
      })
      .catch(() => id === reqId.current && setError(true))
      .finally(() => id === reqId.current && setLoading(false));
  }

  useEffect(() => {
    const t = setTimeout(() => load(q.trim(), 1), q ? 300 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const cols: KlipyItem[][] = [[], [], []];
  const heights = [0, 0, 0];
  for (const i of items) {
    const t = thumb(i);
    const c = heights.indexOf(Math.min(...heights));
    cols[c].push(i);
    heights[c] += t && t.width ? t.height / t.width : 1;
  }

  return (
    <div
      role="dialog"
      aria-label="GIFs"
      className="absolute right-2 bottom-full left-2 z-30 mb-2 flex h-96 flex-col overflow-hidden rounded-xl bg-card shadow-[var(--shadow-pop)]"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <Search className="size-4 shrink-0 text-muted" />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search KLIPY"
          aria-label="Search KLIPY"
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted"
        />
        <button type="button" aria-label="Close" onClick={onClose} className="rounded-full p-1 text-muted hover:bg-ink/5 hover:text-ink">
          <X className="size-4" />
        </button>
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto p-2"
        onScroll={(e) => {
          const el = e.currentTarget;
          if (hasNext && !loading && el.scrollHeight - el.scrollTop - el.clientHeight < 200) load(q.trim(), page + 1);
        }}
      >
        {error ? (
          <p className="py-10 text-center text-sm text-muted">GIFs aren't available right now.</p>
        ) : !loading && !items.length ? (
          <p className="py-10 text-center text-sm text-muted">No GIFs found{q.trim() ? ` for “${q.trim()}”` : ""}.</p>
        ) : (
          <div className="flex items-start gap-1.5">
            {cols.map((col, ci) => (
              <div key={ci} className="flex min-w-0 flex-1 flex-col gap-1.5">
                {col.map((i) => {
                  const t = thumb(i);
                  const f = full(i);
                  if (!t || !f) return null;
                  return (
                    <button
                      key={i.slug}
                      type="button"
                      title={i.title}
                      aria-label={i.title || "GIF"}
                      className="block w-full overflow-hidden rounded-lg bg-ink/5 bg-cover bg-center hover:ring-2 hover:ring-brand"
                      style={{ aspectRatio: `${t.width || 1} / ${t.height || 1}`, backgroundImage: i.blur_preview ? `url(${i.blur_preview})` : undefined }}
                      onClick={() => {
                        shareTrigger(appKey, i.slug, customerId, q.trim());
                        onPick(f.url);
                      }}
                    >
                      <img src={t.url} alt="" loading="lazy" className="block size-full object-cover" />
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
        {loading && (
          <div className="flex justify-center py-6">
            <Loader2 className="size-5 animate-spin text-muted" />
          </div>
        )}
      </div>
      <p className="shrink-0 px-3 py-1.5 text-right text-[11px] text-faint">Powered by KLIPY</p>
    </div>
  );
}
