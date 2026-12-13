import { useEffect, useRef, useState } from "preact/hooks";
import { Icon, Spinner } from "../ui";

/**
 * GIF search powered by KLIPY (https://docs.klipy.com).
 * KLIPY requires requests and media loads to come from the visitor's browser, so this
 * talks to their API directly with the workspace's app key and never re-hosts media.
 */
const API = "https://api.klipy.com/api/v1";

type Variant = { url: string; width: number; height: number };
type Sizes = Partial<Record<"gif" | "webp" | "jpg" | "mp4" | "webm", Variant>>;
type KlipyItem = {
  id: number | string;
  slug: string;
  title?: string;
  type?: string;
  blur_preview?: string;
  file?: Partial<Record<"hd" | "md" | "sm" | "xs", Sizes>>;
};
export type PickedGif = { url: string; width: number; height: number; title: string };

async function fetchGifs(appKey: string, q: string, page: number, customerId: string) {
  const params = new URLSearchParams({ page: String(page), per_page: "24", customer_id: customerId, content_filter: "high", format_filter: "gif,webp" });
  if (q) params.set("q", q);
  const res = await fetch(`${API}/${encodeURIComponent(appKey)}/gifs/${q ? "search" : "trending"}?${params}`);
  if (!res.ok) throw new Error(`KLIPY ${res.status}`);
  const json = (await res.json()) as { data?: { data?: KlipyItem[]; has_next?: boolean } | KlipyItem[] };
  const d = json.data;
  const items = Array.isArray(d) ? d : Array.isArray(d?.data) ? d.data : [];
  const hasNext = !Array.isArray(d) && Boolean(d?.has_next);
  // Only GIF items can be shown here; ad objects carry HTML and need their own renderer.
  return { items: items.filter((i) => i.type !== "ad" && i.file), hasNext };
}

/** Tell KLIPY a GIF was shared (their analytics; failures don't matter to the visitor). */
function shareTrigger(appKey: string, slug: string, customerId: string, q: string) {
  fetch(`${API}/${encodeURIComponent(appKey)}/gifs/share/${encodeURIComponent(slug)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ customer_id: customerId, q }),
  }).catch(() => {});
}

const thumb = (i: KlipyItem) => i.file?.sm?.webp ?? i.file?.sm?.gif ?? i.file?.xs?.gif;
const full = (i: KlipyItem) => i.file?.md?.gif ?? i.file?.hd?.gif ?? i.file?.sm?.gif;

export function GifPicker({ appKey, customerId, onPick, onClose }: { appKey: string; customerId: string; onPick: (g: PickedGif) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<KlipyItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const reqId = useRef(0);

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);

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
  }, [q]);

  // Two columns, each item placed in the shorter one (masonry).
  const cols: KlipyItem[][] = [[], []];
  const heights = [0, 0];
  for (const i of items) {
    const t = thumb(i);
    const h = t && t.width ? t.height / t.width : 1;
    const c = heights[0] <= heights[1] ? 0 : 1;
    cols[c].push(i);
    heights[c] += h;
  }

  return (
    <div
      class="gif-pop"
      role="dialog"
      aria-label="GIFs"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <label class="search-box gif-search">
        <input ref={input} type="search" placeholder="Search KLIPY" aria-label="Search KLIPY" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        <Icon.search />
      </label>
      <div
        class="gif-grid"
        onScroll={(e) => {
          const el = e.currentTarget as HTMLDivElement;
          if (hasNext && !loading && el.scrollHeight - el.scrollTop - el.clientHeight < 200) load(q.trim(), page + 1);
        }}
      >
        {error ? (
          <p class="gif-empty">GIFs aren't available right now.</p>
        ) : !loading && items.length === 0 ? (
          <p class="gif-empty">No GIFs found{q.trim() ? ` for “${q.trim()}”` : ""}.</p>
        ) : (
          <div class="gif-cols">
            {cols.map((col, ci) => (
              <div key={ci} class="gif-col">
                {col.map((i) => {
                  const t = thumb(i);
                  const f = full(i);
                  if (!t || !f) return null;
                  return (
                    <button
                      key={i.slug}
                      type="button"
                      class="gif-item"
                      title={i.title}
                      aria-label={i.title || "GIF"}
                      style={{ aspectRatio: `${t.width || 1} / ${t.height || 1}`, backgroundImage: i.blur_preview ? `url(${i.blur_preview})` : undefined }}
                      onClick={() => {
                        shareTrigger(appKey, i.slug, customerId, q.trim());
                        onPick({ url: f.url, width: f.width, height: f.height, title: i.title ?? "" });
                      }}
                    >
                      <img src={t.url} alt="" loading="lazy" />
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
        {loading && (
          <div class="center-pad">
            <Spinner />
          </div>
        )}
      </div>
      <p class="gif-credit">Powered by KLIPY</p>
    </div>
  );
}

/** A message that is just a GIF: `![GIF](https://…)`. */
export const GIF_MESSAGE = /^!\[GIF\]\((https:\/\/[^\s)]+)\)$/;
export const gifMarkdown = (url: string) => `![GIF](${url})`;
