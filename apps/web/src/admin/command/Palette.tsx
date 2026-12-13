import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Loader2, Search } from "lucide-react";
import { cx } from "@/components/ui";
import { Kbd } from "@/components/kit";

/**
 * A keyboard-first command palette (⌘K), used by the global admin search and
 * by the inbox composer. Pages can push sub-pages ("Assign to…" → teammates).
 */

export type Command = {
  id: string;
  label: string;
  /** Secondary text on the right (shortcut, count, status) or below the label. */
  hint?: ReactNode;
  detail?: ReactNode;
  icon?: ReactNode;
  /** Extra words that should match (e.g. "close resolve done"). */
  keywords?: string;
  group?: string;
  /** Run the command; return false to keep the palette open. */
  run?: () => void | boolean | Promise<void | boolean>;
  /** Open a sub-page instead of running. */
  page?: PalettePage;
  active?: boolean;
};

export type PalettePage = {
  id: string;
  title?: string;
  placeholder: string;
  /** Hook returning the commands for the current query. Called inside a component keyed by page id. */
  useItems: (query: string) => { items: Command[]; loading?: boolean; empty?: string };
  /** Fuzzy-filter items client-side by query (default true). */
  filter?: boolean;
};

/* ───────────── Fuzzy-ish matching ───────────── */

/** Higher is better; -1 = no match. Substrings beat scattered letters; word starts beat the middle. */
export function fuzzyScore(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const t = text.toLowerCase();
  const idx = t.indexOf(q);
  if (idx >= 0) {
    const wordStart = idx === 0 || /[\s\-_/#·(]/.test(t[idx - 1]);
    return 1000 - idx + (wordStart ? 200 : 0) + (t.length === q.length ? 300 : 0);
  }
  // Every query word appears somewhere ("assign bob" → "Assign to Bob Baker").
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length > 1 && words.every((w) => t.includes(w))) return 600 - t.length;
  // Subsequence with a penalty for gaps ("snz" → "Snooze").
  let ti = 0;
  let gaps = 0;
  let last = -1;
  for (const ch of q.replace(/\s+/g, "")) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    if (last >= 0) gaps += found - last - 1;
    last = found;
    ti = found + 1;
  }
  return Math.max(1, 300 - gaps * 8 - t.length);
}

export function fuzzyFilter(items: Command[], query: string) {
  if (!query.trim()) return items;
  return items
    .map((c, i) => ({ c, i, s: Math.max(fuzzyScore(query, c.label), c.keywords ? fuzzyScore(query, c.keywords) - 50 : -1, c.group ? fuzzyScore(query, `${c.group} ${c.label}`) - 100 : -1) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.c);
}

/** Groups in order of first appearance. */
function grouped(items: Command[]) {
  const out: { group: string | undefined; items: { cmd: Command; index: number }[] }[] = [];
  items.forEach((cmd, index) => {
    let g = out.find((x) => x.group === cmd.group);
    if (!g || (cmd.group === undefined && out[out.length - 1] !== g)) {
      g = { group: cmd.group, items: [] };
      out.push(g);
    }
    g.items.push({ cmd, index });
  });
  return out;
}

/* ───────────── Palette ───────────── */

export function Palette({
  open,
  onClose,
  root,
  anchored = false,
  label,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  root: PalettePage;
  /** Render inside the nearest positioned parent (composer) instead of as a centered overlay. */
  anchored?: boolean;
  label: string;
  footer?: ReactNode;
}) {
  const [stack, setStack] = useState<PalettePage[]>([]);
  useEffect(() => {
    if (open) setStack([]);
  }, [open]);
  if (!open) return null;
  const page = stack[stack.length - 1] ?? root;

  const body = (
    <div
      role="dialog"
      aria-modal
      aria-label={label}
      className={cx(
        "overflow-hidden rounded-2xl bg-card shadow-[var(--shadow-pop)]",
        anchored ? "absolute right-2 bottom-full left-2 z-40 mb-2" : "w-full max-w-[600px]",
      )}
    >
      <PageView
        key={page.id + stack.length}
        page={page}
        depth={stack.length}
        onBack={() => setStack((s) => s.slice(0, -1))}
        onPush={(p) => setStack((s) => [...s, p])}
        onClose={onClose}
      />
      {footer}
    </div>
  );
  if (anchored) return body;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-ink/30 p-4 pt-[12vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      {body}
    </div>,
    document.body,
  );
}

function PageView({ page, depth, onBack, onPush, onClose }: { page: PalettePage; depth: number; onBack: () => void; onPush: (p: PalettePage) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [running, setRunning] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const result = page.useItems(query);
  const items = useMemo(() => (page.filter === false ? result.items : fuzzyFilter(result.items, query)), [result.items, query, page.filter]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    if (active >= items.length) setActive(Math.max(0, items.length - 1));
  }, [items.length, active]);
  useLayoutEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  async function choose(cmd: Command | undefined) {
    if (!cmd || running) return;
    if (cmd.page) return onPush(cmd.page);
    if (!cmd.run) return;
    setRunning(true);
    try {
      const keep = await cmd.run();
      if (keep !== false) onClose();
    } finally {
      setRunning(false);
    }
  }

  const groups = grouped(items);
  const optionId = (i: number) => `${listId}-opt-${i}`;

  return (
    <>
      <div className="flex items-center gap-2 border-b border-line px-3">
        {depth > 0 ? (
          <button onClick={onBack} aria-label="Back" className="-ml-1 inline-flex size-7 items-center justify-center rounded-full text-muted hover:bg-ink/5 hover:text-ink">
            <ChevronLeft className="size-4" />
          </button>
        ) : (
          <Search className="size-4 shrink-0 text-faint" />
        )}
        {page.title && <span className="shrink-0 rounded-full bg-ink/6 px-2 py-0.5 text-xs font-medium text-ink-2">{page.title}</span>}
        <input
          ref={input}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={page.placeholder}
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={items.length ? optionId(active) : undefined}
          aria-autocomplete="list"
          aria-label={page.placeholder}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp" || (e.ctrlKey && (e.key === "n" || e.key === "p"))) {
              e.preventDefault();
              if (!items.length) return;
              const down = e.key === "ArrowDown" || e.key === "n";
              setActive((a) => (a + (down ? 1 : items.length - 1)) % items.length);
            } else if (e.key === "Home" && items.length) {
              e.preventDefault();
              setActive(0);
            } else if (e.key === "End" && items.length) {
              e.preventDefault();
              setActive(items.length - 1);
            } else if (e.key === "Enter") {
              e.preventDefault();
              void choose(items[active]);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (depth > 0) onBack();
              else onClose();
            } else if (e.key === "Backspace" && !query && depth > 0) {
              e.preventDefault();
              onBack();
            } else if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
          className="h-12 min-w-0 flex-1 bg-transparent text-[15px] text-ink placeholder:text-faint focus:outline-none focus-visible:outline-none"
        />
        {(result.loading || running) && <Loader2 className="size-4 animate-spin text-faint" />}
        <span className="hidden sm:inline-flex"><Kbd>Esc</Kbd></span>
      </div>
      <ul ref={list} id={listId} role="listbox" aria-label={page.title ?? "Commands"} className="max-h-[min(420px,55vh)] overflow-y-auto p-1.5">
        {!items.length ? (
          <li className="px-3 py-6 text-center text-[13px] text-muted">{result.loading ? "Searching…" : (result.empty ?? (query ? "Nothing matches" : "Nothing here yet"))}</li>
        ) : (
          groups.map((g, gi) => (
            <Fragment key={gi}>
              {g.group && (
                <li role="presentation" className="px-2.5 pt-2.5 pb-1 text-xs font-medium text-muted first:pt-1">
                  {g.group}
                </li>
              )}
              {g.items.map(({ cmd, index }) => (
                <li
                  key={cmd.id}
                  id={optionId(index)}
                  data-index={index}
                  role="option"
                  aria-selected={index === active}
                  onMouseMove={() => index !== active && setActive(index)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void choose(cmd)}
                  className={cx("flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm", index === active ? "bg-pine-wash text-ink" : "text-ink-2")}
                >
                  {cmd.icon && <span className="flex size-5 shrink-0 items-center justify-center text-muted">{cmd.icon}</span>}
                  <span className="min-w-0 flex-1">
                    <span className={cx("block truncate", cmd.active && "font-medium")}>{cmd.label}</span>
                    {cmd.detail && <span className="block truncate text-xs text-muted">{cmd.detail}</span>}
                  </span>
                  {cmd.hint && <span className="shrink-0 text-xs text-muted">{cmd.hint}</span>}
                  {cmd.page && <ChevronRight className="size-3.5 shrink-0 text-faint" />}
                </li>
              ))}
            </Fragment>
          ))
        )}
      </ul>
    </>
  );
}

/** Small footer with key hints. */
export function PaletteHints({ children }: { children?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 border-t border-line px-3 py-2 text-xs text-muted">
      <span>
        <Kbd>↑↓</Kbd> to move
      </span>
      <span>
        <Kbd>↵</Kbd> to choose
      </span>
      <span>
        <Kbd>Esc</Kbd> to go back
      </span>
      {children && <span className="ml-auto">{children}</span>}
    </div>
  );
}

/** Debounced copy of a value. */
export function useDebounced<T>(value: T, ms = 160) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = isMac ? "⌘" : "Ctrl+";
