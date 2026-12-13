import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, Loader2, Search } from "lucide-react";
import { useAnchoredPanel } from "./popover";
import { cx, popSurface } from "./styles";

export type PickerOption = {
  id: string;
  label: ReactNode;
  /** Leading visual (avatar, mark, icon). */
  icon?: ReactNode;
  /** Muted text on the right. */
  hint?: ReactNode;
  /** Shown with a check and can't be picked again (e.g. already added). */
  done?: boolean;
  /** Extra classes, e.g. to style a "Create …" option. */
  className?: string;
};

/**
 * A searchable popover anchored to its trigger, for picking one thing (a company, an issue,
 * a contact) where Intercom uses a dropdown rather than a dialog. The caller owns the query
 * and the options (usually from a search request); the picker handles the panel, focus and
 * keyboard: arrows move, Enter picks, Escape closes.
 *
 * `keepOpen` leaves the panel open after a pick, for adding several in a row.
 * `onEnter` handles Enter when no option is highlighted (e.g. a pasted URL).
 */
export function SearchPicker({
  trigger,
  query,
  onQuery,
  options,
  onPick,
  placeholder = "Search",
  loading,
  empty,
  header,
  footer,
  keepOpen,
  onEnter,
  align = "start",
  width = 320,
  label,
  open: openProp,
  onOpenChange,
}: {
  trigger: (toggle: () => void, open: boolean) => ReactNode;
  query: string;
  onQuery: (q: string) => void;
  options: PickerOption[];
  onPick: (id: string, close: () => void) => void;
  placeholder?: string;
  loading?: boolean;
  /** Shown when there are no options. */
  empty?: ReactNode;
  /** Above the search field (e.g. a source switch). */
  header?: ReactNode;
  /** Below the list (e.g. a hint). */
  footer?: ReactNode;
  keepOpen?: boolean;
  onEnter?: (query: string, close: () => void) => void;
  align?: "start" | "end";
  width?: number;
  /** Accessible name for the list. */
  label?: string;
  /** Control the panel from outside (e.g. opened from a menu item); otherwise the trigger toggles it. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = useCallback(
    (o: boolean) => {
      setOpenState(o);
      onOpenChange?.(o);
    },
    [onOpenChange],
  );
  const [active, setActive] = useState(0);
  const anchor = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    onQuery("");
  }, [onQuery, setOpen]);
  const style = useAnchoredPanel({ open, onClose: close, anchor, panel, align, preferredHeight: 380 });
  const pickable = options.filter((o) => !o.done);

  useEffect(() => setActive(0), [query, options.length]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pick = (o: PickerOption) => {
    if (o.done) return;
    onPick(o.id, close);
    if (!keepOpen) close();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(pickable.length - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const o = pickable[active];
      if (o) pick(o);
      else if (onEnter && query.trim()) onEnter(query.trim(), close);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  return (
    <div ref={anchor} className="relative inline-block max-w-full">
      {trigger(() => (open ? close() : setOpen(true)), open)}
      {open &&
        style &&
        createPortal(
          <div ref={panel} className={cx("z-[70] flex flex-col", popSurface)} style={{ ...style, width, minWidth: undefined }}>
            {header && <div className="px-1.5 pt-1.5 pb-1">{header}</div>}
            <div className="flex items-center gap-2 px-2.5 py-1.5">
              {loading ? <Loader2 className="size-4 shrink-0 animate-spin text-muted" /> : <Search className="size-4 shrink-0 text-muted" />}
              <input
                autoFocus
                value={query}
                onChange={(e) => onQuery(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={placeholder}
                aria-label={placeholder}
                role="combobox"
                aria-expanded
                aria-autocomplete="list"
                className="w-full bg-transparent text-sm text-ink placeholder:text-faint focus:outline-none"
              />
            </div>
            <div role="separator" className="-mx-1 my-1 h-px shrink-0 bg-line" />
            <div ref={list} role="listbox" aria-label={label ?? placeholder} className="min-h-0 flex-1 overflow-y-auto">
              {options.map((o) => {
                const i = pickable.indexOf(o);
                const isActive = i === active && i >= 0;
                return (
                  <div
                    key={o.id}
                    role="option"
                    aria-selected={isActive}
                    aria-disabled={o.done || undefined}
                    data-index={i >= 0 ? i : undefined}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => i >= 0 && setActive(i)}
                    onClick={() => pick(o)}
                    className={cx(
                      "flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm",
                      o.done ? "cursor-default text-muted" : "cursor-pointer text-ink",
                      isActive && "bg-ink/5",
                      o.className,
                    )}
                  >
                    {o.icon}
                    <span className="min-w-0 flex-1 truncate">{o.label}</span>
                    {o.done ? (
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-pine">
                        <Check className="size-3.5" /> Added
                      </span>
                    ) : (
                      o.hint && <span className="shrink-0 truncate text-xs text-muted">{o.hint}</span>
                    )}
                  </div>
                );
              })}
              {!options.length && <p className="px-2.5 py-1.5 text-sm text-muted">{loading ? "Searching…" : (empty ?? "No matches")}</p>}
            </div>
            {footer && (
              <>
                <div role="separator" className="-mx-1 my-1 h-px shrink-0 bg-line" />
                <div className="px-2.5 pt-0.5 pb-1.5 text-xs leading-relaxed text-muted">{footer}</div>
              </>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
