/**
 * Admin UI kit: the layout and building blocks every admin screen is made from.
 *
 * Anatomy of an admin screen (see /admin/kit for a live reference):
 *
 *   ┌ rail ┐┌ SubNav panel ┐┌ main Panel ─────────────────────────────┐
 *   │ icons ││ Title    [+] ││ [≡] Title              [Learn] [Primary]│ ← PanelHeader
 *   │       ││ ▸ Item     4 ││  Tabs (optional)                        │
 *   │       ││ ▸ Item     0 ││  FilterBar: [chip ▾] [chip ▾] + Add     │
 *   │       ││ Group      ▾ ││  ResultsBar: "12 posts"  [bulk actions] │
 *   │       ││   ▸ Item     ││  Table / list / SettingsSection cards   │
 *   └───────┘└──────────────┘└─────────────────────────────────────────┘
 *
 * Every module uses `ModuleLayout` with a `SubNav`. Inside it, each page is a `Panel`
 * with a `PanelHeader`. Detail views add a `DetailsSidebar` on the right.
 */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Link, NavLink, useLocation, type To } from "react-router";
import { ArrowDown, ArrowLeft, ArrowUp, ChevronDown, ChevronRight, PanelLeft, PanelRight, Plus, Search, X } from "lucide-react";
import { useBreakpoint } from "@/lib/media";
import { cx, focusRing, IconButton, toast } from "@/components/ui";
import { BodyModeSwitch, LOSSY_NOTE, MarkdownBody, useBodyMode } from "@/components/editor/MarkdownBody";
import type { RichEditorHandle } from "@/components/editor/RichEditor";

/* ── Module layout + sub navigation ── */

type ModuleCtx = {
  navOpen: boolean;
  toggleNav: () => void;
  hasNav: boolean;
  navFrom: "md" | "xl";
  /** Below `navFrom` the SubNav is a drawer over the page. */
  openDrawer: () => void;
  closeDrawer: () => void;
  /** Below xl a DetailsSidebar is a sheet over the page, opened from the header. */
  sheetOpen: boolean;
  setSheetOpen: (open: boolean) => void;
  hasSheet: boolean;
  registerSheet: () => () => void;
  /** Where the header's back arrow leads below `navFrom`, for modules whose index is their menu. */
  indexPath?: string;
};
const ModuleContext = createContext<ModuleCtx>({
  navOpen: false,
  toggleNav: () => {},
  hasNav: false,
  navFrom: "md",
  openDrawer: () => {},
  closeDrawer: () => {},
  sheetOpen: false,
  setSheetOpen: () => {},
  hasSheet: false,
  registerSheet: () => () => {},
});

/**
 * The two-panel layout of an admin module: a collapsible `SubNav` panel on the left and
 * the page on the right. Collapse state is remembered per module. `navFrom` is the breakpoint
 * where the SubNav appears (use "xl" for dense multi-panel modules such as the inbox); below
 * it the SubNav slides in as a drawer from the header's menu button.
 */
export function ModuleLayout({
  id,
  nav,
  children,
  navFrom = "md",
  indexPath,
}: {
  id: string;
  nav?: ReactNode;
  children: ReactNode;
  navFrom?: "md" | "xl";
  /**
   * Below `navFrom`, the module's index page shows the SubNav as a full-page list (as in
   * phone settings apps) and other pages get a back arrow to it instead of the menu button.
   */
  indexPath?: string;
}) {
  const key = `nookling:nav:${id}`;
  const [navOpen, setNavOpen] = useState(() => localStorage.getItem(key) !== "closed");
  useEffect(() => localStorage.setItem(key, navOpen ? "open" : "closed"), [key, navOpen]);
  const wide = useBreakpoint(navFrom);
  const [drawer, setDrawer] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheets, setSheets] = useState(0);
  const location = useLocation();
  // Following a link closes the drawer and any open details sheet.
  useEffect(() => {
    setDrawer(false);
    setSheetOpen(false);
  }, [location.pathname]);
  return (
    <ModuleContext.Provider
      value={{
        navOpen: !!nav && navOpen,
        toggleNav: () => setNavOpen((o) => !o),
        hasNav: !!nav,
        navFrom,
        openDrawer: () => setDrawer(true),
        closeDrawer: () => setDrawer(false),
        sheetOpen,
        setSheetOpen,
        hasSheet: sheets > 0,
        indexPath,
        registerSheet: () => {
          setSheets((n) => n + 1);
          return () => setSheets((n) => n - 1);
        },
      }}
    >
      <div className="flex h-full min-h-0 gap-2">
        {nav && navOpen && wide && <div className="w-60 shrink-0">{nav}</div>}
        <div className="flex min-w-0 flex-1 gap-2">{children}</div>
      </div>
      {nav && !wide && drawer && (
        <Overlay side="top" label="Menu" onClose={() => setDrawer(false)}>
          {nav}
        </Overlay>
      )}
    </ModuleContext.Provider>
  );
}

/**
 * A panel sliding over the page from one side, with a dimmed backdrop. Escape or a tap on
 * the backdrop closes it. Used for the SubNav drawer and the details sheet on small screens.
 */
function Overlay({ side, label, onClose, children }: { side: "left" | "right" | "top"; label: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={label}>
      <button type="button" aria-label="Close" tabIndex={-1} onClick={onClose} className="absolute inset-0 animate-[fade-in_150ms_ease-out] bg-black/40" />
      <div
        className={cx(
          "absolute inset-y-0 flex w-[min(20rem,88vw)] flex-col p-1.5 [&>*]:h-full [&>*]:w-full [&>*]:rounded-[var(--radius-panel)] [&>*]:shadow-[var(--shadow-pop)]",
          side === "left"
            ? "left-0 animate-[slide-in-left_180ms_ease-out]"
            : side === "top"
              ? // Phones: the module's views drop down from the title, as in Intercom's app.
                "inset-x-0 top-0 bottom-auto !w-full pt-[calc(0.375rem+env(safe-area-inset-top))] animate-[slide-in-down_200ms_ease-out] [&>*]:max-h-[75dvh] [&>*]:!h-auto"
              : "right-0 w-[min(24rem,100vw)] animate-[slide-in-right_180ms_ease-out]",
        )}
      >
        {children}
      </div>
    </div>
  );
}

export const useModuleLayout = () => useContext(ModuleContext);

/** Rounded white surface floating on the admin frame. Panels are the only top-level surfaces. */
export function Panel({ children, className, as: As = "section", ...rest }: { children: ReactNode; className?: string; as?: "section" | "aside" | "div" } & Record<string, unknown>) {
  return (
    <As className={cx("flex min-h-0 min-w-0 flex-col overflow-hidden bg-card md:rounded-[var(--radius-panel)] md:shadow-[var(--shadow-panel)]", className)} {...rest}>
      {children}
    </As>
  );
}

/** Scrollable body of a panel. `padded` gives the standard page gutter. */
export function PanelBody({ children, className, padded = false, width }: { children: ReactNode; className?: string; padded?: boolean; width?: "narrow" | "default" | "wide" }) {
  return (
    <div className={cx("min-h-0 flex-1 overflow-y-auto", padded && "px-4 py-4 md:px-6 md:py-5", className)}>
      {width ? <div className={cx("mx-auto", width === "narrow" ? "max-w-3xl" : width === "default" ? "max-w-6xl" : "max-w-[96rem]")}>{children}</div> : children}
    </div>
  );
}

/**
 * Header row of every panel: optional sub-nav toggle or back link, title, and actions on the
 * right (secondary actions first, the one primary action last). Tabs sit underneath.
 */
export function PanelHeader({
  title,
  subtitle,
  actions,
  back,
  tabs,
  icon,
  border = true,
  navToggle = true,
  subtitleClip = true,
  detailsToggle = true,
  backBelow,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  back?: { to: To; label: string };
  tabs?: ReactNode;
  icon?: ReactNode;
  border?: boolean;
  /** Set false on secondary panels of a module (e.g. a detail beside a list) so only one panel shows the sub-nav toggle. */
  navToggle?: boolean;
  /** Set false when the subtitle holds a menu (e.g. a status picker) whose dropdown must not be clipped; the subtitle then truncates its own text. */
  subtitleClip?: boolean;
  /** Set false when the page has its own button for the details sidebar. */
  detailsToggle?: boolean;
  /** Show `back` only below this breakpoint (e.g. a list beside the page makes it redundant). */
  backBelow?: "lg" | "xl";
}) {
  const { hasNav: moduleHasNav, navOpen, toggleNav, navFrom, openDrawer, hasSheet, sheetOpen, setSheetOpen, indexPath } = useModuleLayout();
  const hasNav = moduleHasNav && navToggle;
  const wide = useBreakpoint(navFrom);
  const xl = useBreakpoint("xl");
  const showDetailsToggle = detailsToggle && hasSheet && !xl;
  const titlePicker = !back && hasNav && !wide && !indexPath;
  return (
    <header className={cx("shrink-0", border && !tabs && "border-b border-line")}>
      {/* In a narrow panel the actions wrap onto their own row rather than squeezing the title. */}
      <div className="flex min-h-14 flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2 md:min-h-16 md:px-4 md:py-2.5">
        {back ? (
          <Link to={back.to} aria-label={back.label} title={back.label} className={cx("inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-ink/5 hover:text-ink", backBelow === "lg" && "lg:hidden", backBelow === "xl" && "xl:hidden")}>
            <ArrowLeft className="size-4" />
          </Link>
        ) : hasNav && !wide && indexPath ? (
          <Link to={indexPath} aria-label="Back" title="Back" className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-ink/5 hover:text-ink">
            <ArrowLeft className="size-4" />
          </Link>
        ) : (
          hasNav &&
          wide && (
            <IconButton label={navOpen ? "Hide menu" : "Show menu"} onClick={toggleNav}>
              <PanelLeft />
            </IconButton>
          )
        )}
        {icon && <span className="shrink-0 text-muted [&_svg]:size-5">{icon}</span>}
        <div className={cx("min-w-0 flex-[1_1_12rem]", !back && !(hasNav && wide) && !icon && "pl-2", titlePicker && "pl-1")}>
          {titlePicker ? (
            // Below navFrom the title opens the module's views, like the inbox picker in phone apps.
            <h1 className="min-w-0">
              <button type="button" onClick={openDrawer} aria-haspopup="dialog" className="-ml-1 inline-flex max-w-full items-center gap-1 rounded-lg px-1 py-0.5 text-lg font-semibold tracking-[-0.015em] active:bg-ink/5">
                <span className="truncate">{title}</span>
                <ChevronDown className="size-4 shrink-0 text-muted" strokeWidth={2.4} />
              </button>
            </h1>
          ) : (
            <h1 className="truncate text-lg font-semibold tracking-[-0.015em]">{title}</h1>
          )}
          {subtitle && <div className={cx("min-w-0 text-[13px] text-muted", subtitleClip && "line-clamp-2 md:truncate")}>{subtitle}</div>}
        </div>
        {(actions || showDetailsToggle) && (
          <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
            {actions}
            {showDetailsToggle && (
              <IconButton label="Details" aria-expanded={sheetOpen} onClick={() => setSheetOpen(!sheetOpen)}>
                <PanelRight />
              </IconButton>
            )}
          </div>
        )}
      </div>
      {tabs && <div className="border-b border-line px-6">{tabs}</div>}
    </header>
  );
}

/** Left panel of a module: title, an optional action (usually "+"), then items and groups. */
export function SubNav({ title, actions, children, footer }: { title: ReactNode; actions?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <Panel as="aside" className="h-full" aria-label={typeof title === "string" ? title : undefined}>
      <div className="flex min-h-16 shrink-0 items-center justify-between gap-2 px-4 py-2.5">
        <h2 className="truncate pl-1 text-lg font-semibold tracking-[-0.015em]">{title}</h2>
        {actions && <div className="flex items-center gap-1">{actions}</div>}
      </div>
      <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">{children}</nav>
      {footer && <div className="shrink-0 border-t border-line p-2">{footer}</div>}
    </Panel>
  );
}

const navItemClass = (active: boolean) =>
  cx(
    "group flex h-11 w-full items-center gap-3 rounded-lg px-2.5 text-left text-[15px] transition-colors md:h-9 md:gap-2.5 md:text-sm [&>svg]:size-4 [&>svg]:shrink-0",
    active ? "bg-ink/[0.065] font-medium text-ink [&>svg]:text-ink" : "text-ink-2 hover:bg-ink/[0.04] [&>svg]:text-muted",
  );

/**
 * One row of a SubNav. Pass `to` for a route (active state comes from the URL) or
 * `onClick` + `active` for in-page filters.
 */
export function SubNavItem({
  to,
  end,
  onClick,
  active,
  icon,
  label,
  count,
  trailing,
  indent,
}: {
  to?: To;
  end?: boolean;
  onClick?: () => void;
  active?: boolean;
  icon?: ReactNode;
  label: ReactNode;
  count?: number | null;
  trailing?: ReactNode;
  indent?: boolean;
}) {
  // Picking an item closes the drawer on small screens, even when the URL doesn't change.
  const { closeDrawer } = useModuleLayout();
  const inner = (
    <>
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
      {count != null && <span className="text-xs text-muted tabular-nums">{count}</span>}
    </>
  );
  if (to != null)
    return (
      <NavLink to={to} end={end} onClick={closeDrawer} className={({ isActive }) => cx(navItemClass(active ?? isActive), indent && "pl-8")}>
        {inner}
      </NavLink>
    );
  return (
    <button
      type="button"
      onClick={() => {
        onClick?.();
        closeDrawer();
      }}
      aria-current={active ? "page" : undefined}
      className={cx(navItemClass(!!active), indent && "pl-8")}
    >
      {inner}
    </button>
  );
}

/** A labelled, optionally collapsible group of SubNav items, with an optional action (e.g. add). */
export function SubNavGroup({ label, action, children, collapsible = true, defaultOpen = true }: { label: ReactNode; action?: ReactNode; children: ReactNode; collapsible?: boolean; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="pt-4">
      <div className="flex h-8 items-center gap-1 pr-1 pl-2.5">
        {collapsible ? (
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-1 text-[13px] font-medium text-muted hover:text-ink">
            <span className="truncate">{label}</span>
            <ChevronDown className={cx("size-3.5 shrink-0 transition-transform", !open && "-rotate-90")} />
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-muted">{label}</span>
        )}
        {action}
      </div>
      {open && <div className="mt-0.5 space-y-0.5">{children}</div>}
    </div>
  );
}

/** Small round "+" (or other) button for SubNav headers and groups. */
export function SubNavAction({ label, onClick, icon }: { label: string; onClick: () => void; icon?: ReactNode }) {
  return (
    <IconButton label={label} onClick={onClick} size="sm" filled>
      {icon ?? <Plus />}
    </IconButton>
  );
}

/* ── Tabs ── */

type TabItem = { label: ReactNode; count?: number | null } & ({ to: To; end?: boolean } | { value: string });

/** Underline tabs under a PanelHeader. Route tabs (`to`) or controlled tabs (`value`). */
export function Tabs({ items, value, onChange, className }: { items: TabItem[]; value?: string; onChange?: (v: string) => void; className?: string }) {
  const cls = (active: boolean) =>
    cx(
      "relative -mb-px inline-flex h-10 items-center gap-1.5 border-b-2 text-sm whitespace-nowrap transition-colors",
      active ? "border-pine font-medium text-ink" : "border-transparent text-muted hover:text-ink",
    );
  return (
    <div role="tablist" className={cx("flex gap-5 overflow-x-auto", className)}>
      {items.map((t, i) => {
        const content = (
          <>
            {t.label}
            {t.count != null && <span className="text-xs text-muted tabular-nums">{t.count}</span>}
          </>
        );
        return "to" in t ? (
          <NavLink key={i} to={t.to} end={t.end} role="tab" className={({ isActive }) => cls(isActive)}>
            {content}
          </NavLink>
        ) : (
          <button key={t.value} type="button" role="tab" aria-selected={value === t.value} onClick={() => onChange?.(t.value)} className={cls(value === t.value)}>
            {content}
          </button>
        );
      })}
    </div>
  );
}

/** Compact segmented switch for 2–4 mutually exclusive views (e.g. list / board). */
export function Segmented<T extends string>({ options, value, onChange, label }: { options: { value: T; label: ReactNode; title?: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-full bg-ink/[0.055] p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cx(
            "inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[13px] whitespace-nowrap transition-colors [&_svg]:size-3.5",
            value === o.value ? "bg-card font-medium text-ink shadow-[0_1px_2px_rgba(23,32,27,0.12)]" : "text-muted hover:text-ink",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ── Filters, search, results ── */

/** Row of filter chips and search under the header. Put `SearchField` first, chips after. */
export function FilterBar({ children, end, className }: { children: ReactNode; end?: ReactNode; className?: string }) {
  return (
    <div className={cx("flex shrink-0 flex-wrap items-center gap-2 px-4 py-3 md:px-6", className)}>
      {children}
      {end && <div className="ml-auto flex items-center gap-2">{end}</div>}
    </div>
  );
}

/**
 * A pill showing one filter. Click opens its menu (wrap in `Menu`); `onClear` shows an ×.
 * Inactive chips read "Status"; active chips read "Status: Open".
 */
export function FilterChip({
  label,
  value,
  icon,
  onClear,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: ReactNode; value?: ReactNode; icon?: ReactNode; onClear?: () => void }) {
  const active = value != null && value !== "";
  return (
    <span className={cx("inline-flex h-8 items-center rounded-full border text-[13px] transition-colors", active ? "border-pine/25 bg-pine-wash text-ink" : "border-line-2 bg-card text-ink-2 hover:border-faint", className)}>
      <button type="button" className="inline-flex h-full items-center gap-1.5 pr-2 pl-3 [&_svg]:size-3.5" {...rest}>
        {icon}
        <span className={cx(active && "text-muted")}>{label}</span>
        {active && <span className="font-medium">{value}</span>}
        {!onClear || !active ? <ChevronDown className="text-muted" /> : null}
      </button>
      {onClear && active && (
        <button type="button" onClick={onClear} aria-label="Clear filter" className="mr-1 inline-flex size-6 items-center justify-center rounded-full text-muted hover:bg-ink/5 hover:text-ink">
          <X className="size-3.5" />
        </button>
      )}
    </span>
  );
}

/** Rounded search input used in filter bars and sub-navs. */
export function SearchField({
  value,
  onChange,
  placeholder = "Search",
  className,
  autoFocus,
  onKeyDown,
  onBlur,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  onBlur?: () => void;
}) {
  return (
    <label className={cx("relative inline-flex h-8 min-w-0 items-center", className ?? "w-64")}>
      <Search className="pointer-events-none absolute left-3 size-3.5 text-muted" />
      <input
        type="search"
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        placeholder={placeholder}
        aria-label={placeholder}
        className={`h-full w-full rounded-full border border-line-2 bg-card pr-3 pl-8 text-[13px] text-ink placeholder:text-faint ${focusRing} [&::-webkit-search-cancel-button]:hidden`}
      />
    </label>
  );
}

/** "12 posts" plus bulk actions above a table or list. */
export function ResultsBar({ count, noun, actions, end }: { count: number | null | undefined; noun: [string, string]; actions?: ReactNode; end?: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-3 px-4 pt-1 pb-2 md:px-6">
      <p className="text-[15px] font-semibold tracking-[-0.01em] tabular-nums">
        {count == null ? "…" : `${count.toLocaleString()} ${count === 1 ? noun[0] : noun[1]}`}
      </p>
      {actions && <div className="flex items-center gap-1.5">{actions}</div>}
      {end && <div className="ml-auto flex items-center gap-2">{end}</div>}
    </div>
  );
}

/* ── Tables and lists ── */

/** Full-width data table. Header cells use `Th`; rows use `Tr` (clickable with `to`/`onClick`). */
/** `flush` drops the page gutter, for tables inside a Card or SettingsSection (scrolls sideways when wide). */
export function Table({ children, className, flush = false }: { children: ReactNode; className?: string; flush?: boolean }) {
  return (
    <div className={cx(flush ? "overflow-x-auto" : "overflow-x-auto px-4 pb-6 md:px-6", className)}>
      <table className="w-full border-separate border-spacing-0 text-sm">{children}</table>
    </div>
  );
}

export function Th({ children, sort, onSort, align = "left", className, icon }: { children?: ReactNode; sort?: "asc" | "desc" | null; onSort?: () => void; align?: "left" | "right" | "center"; className?: string; icon?: ReactNode }) {
  const content = (
    <span className={cx("inline-flex items-center gap-1.5 [&_svg]:size-3.5", align === "right" && "flex-row-reverse")}>
      {icon && <span className="text-faint">{icon}</span>}
      {children}
      {sort === "asc" && <ArrowUp />}
      {sort === "desc" && <ArrowDown />}
    </span>
  );
  return (
    <th
      scope="col"
      aria-sort={sort === "asc" ? "ascending" : sort === "desc" ? "descending" : undefined}
      className={cx(
        "sticky top-0 z-[1] h-10 border-b border-line bg-card px-3 text-[13px] font-medium whitespace-nowrap first:pl-2 last:pr-2",
        sort ? "text-ink" : "text-muted",
        align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left",
        className,
      )}
    >
      {onSort ? (
        <button type="button" onClick={onSort} className="hover:text-ink">
          {content}
        </button>
      ) : (
        content
      )}
    </th>
  );
}

export function Tr({ children, onClick, selected, className }: { children: ReactNode; onClick?: () => void; selected?: boolean; className?: string }) {
  return (
    <tr
      onClick={onClick}
      onKeyDown={onClick ? (e) => (e.key === "Enter" ? onClick() : undefined) : undefined}
      tabIndex={onClick ? 0 : undefined}
      className={cx("group/row", onClick && "cursor-pointer", selected ? "bg-pine-wash/60" : onClick && "hover:bg-ink/[0.025]", className)}
    >
      {children}
    </tr>
  );
}

export function Td({ children, align = "left", className, muted }: { children?: ReactNode; align?: "left" | "right" | "center"; className?: string; muted?: boolean }) {
  return (
    <td
      className={cx(
        "h-14 border-b border-line px-3 align-middle first:pl-2 last:pr-2",
        align === "right" ? "text-right tabular-nums" : align === "center" ? "text-center" : "text-left",
        muted && "text-muted",
        className,
      )}
    >
      {children}
    </td>
  );
}

/** Primary cell content: title with an optional secondary line and leading visual. */
export function CellTitle({ title, subtitle, leading }: { title: ReactNode; subtitle?: ReactNode; leading?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      {leading}
      <div className="min-w-0">
        <p className="truncate font-medium text-ink">{title}</p>
        {subtitle && <p className="truncate text-[13px] text-muted">{subtitle}</p>}
      </div>
    </div>
  );
}

/** Divided list for non-tabular collections (inbox rows, settings lists). */
export function List({ children, className, inset = true }: { children: ReactNode; className?: string; inset?: boolean }) {
  return <ul className={cx("divide-y divide-line", inset && "mx-4 md:mx-6", className)}>{children}</ul>;
}

export function ListRow({ children, onClick, to, selected, className }: { children: ReactNode; onClick?: () => void; to?: To; selected?: boolean; className?: string }) {
  const cls = cx("flex w-full items-center gap-3 px-2 py-3 text-left text-sm", (onClick || to) && "hover:bg-ink/[0.025]", selected && "bg-pine-wash/60", className);
  return (
    <li>
      {to != null ? (
        <Link to={to} className={cls}>
          {children}
        </Link>
      ) : onClick ? (
        <button type="button" onClick={onClick} className={cls}>
          {children}
        </button>
      ) : (
        <div className={cls}>{children}</div>
      )}
    </li>
  );
}

/* ── Details sidebar (right panel of detail views) ── */

/** Right-hand panel on detail views (conversation, contact, post). */
export function DetailsSidebar({ children, title, actions, className }: { children: ReactNode; title?: ReactNode; actions?: ReactNode; className?: string }) {
  // Below xl there's no room beside the page: the sidebar becomes a sheet that the panel
  // header's Details button opens.
  const xl = useBreakpoint("xl");
  const { registerSheet, sheetOpen, setSheetOpen } = useModuleLayout();
  useEffect(() => (xl ? undefined : registerSheet()), [xl]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!xl) {
    if (!sheetOpen) return null;
    return (
      <Overlay side="right" label={typeof title === "string" ? title : "Details"} onClose={() => setSheetOpen(false)}>
        <Panel as="aside" className={className}>
          <div className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-line py-2 pr-2 pl-5">
            <h2 className="truncate text-[15px] font-semibold">{title ?? "Details"}</h2>
            <div className="flex items-center gap-1">
              {actions}
              <IconButton label="Close" onClick={() => setSheetOpen(false)}>
                <X />
              </IconButton>
            </div>
          </div>
          <div className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">{children}</div>
        </Panel>
      </Overlay>
    );
  }
  return (
    <Panel as="aside" className={cx("w-80 shrink-0", className)}>
      {(title || actions) && (
        <div className="flex min-h-16 shrink-0 items-center justify-between gap-2 border-b border-line px-5 py-2.5">
          <h2 className="truncate text-[15px] font-semibold">{title}</h2>
          {actions && <div className="flex items-center gap-1">{actions}</div>}
        </div>
      )}
      <div className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">{children}</div>
    </Panel>
  );
}

/** Collapsible section in a DetailsSidebar. Open state persists per `id`. */
export function DetailSection({ id, title, icon, action, children, defaultOpen = true }: { id?: string; title: ReactNode; icon?: ReactNode; action?: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
  const key = id ? `nookling:section:${id}` : null;
  const [open, setOpen] = useState(() => (key ? (localStorage.getItem(key) ?? (defaultOpen ? "1" : "0")) === "1" : defaultOpen));
  useEffect(() => {
    if (key) localStorage.setItem(key, open ? "1" : "0");
  }, [key, open]);
  return (
    <section className="px-5 py-3">
      <div className="flex h-8 items-center gap-2">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm font-semibold text-ink [&>svg]:size-4 [&>svg]:shrink-0">
          {icon && <span className="text-muted [&_svg]:size-4">{icon}</span>}
          <span className="truncate">{title}</span>
        </button>
        {action}
        <button type="button" onClick={() => setOpen((o) => !o)} aria-label={open ? "Collapse" : "Expand"} className="text-muted hover:text-ink">
          <ChevronDown className={cx("size-4 transition-transform", !open && "-rotate-90")} />
        </button>
      </div>
      {open && <div className="pt-1.5 pb-1">{children}</div>}
    </section>
  );
}

/** Label/value row inside a DetailSection. */
export function DetailRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-start gap-3 py-1.5 text-[13px]">
      <dt className="truncate text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </div>
  );
}

/* ── Settings pages ── */

/**
 * A settings page: header with title and (usually) a Save button, then SettingsSection
 * cards. Wrap in a <form> yourself when Enter should save. `back` for sub-pages (an integration, an import job).
 */
export function SettingsPage({ title, subtitle, actions, back, tabs, children, width = "default", aside }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; back?: { to: To; label: string }; tabs?: ReactNode; children: ReactNode; width?: "narrow" | "default" | "wide"; /** Sticky column beside the sections on wide screens, e.g. a live preview. */ aside?: ReactNode }) {
  return (
    <Panel className="flex-1">
      <PanelHeader title={title} subtitle={subtitle} actions={actions} back={back} tabs={tabs} />
      <PanelBody padded width={aside ? "wide" : width} className={aside ? "pt-0" : undefined}>
        {aside ? (
          <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
            <div className="min-w-0 space-y-4 pt-5">{children}</div>
            <aside className="hidden pt-5 xl:sticky xl:top-0 xl:block">{aside}</aside>
          </div>
        ) : (
          <div className="space-y-4">{children}</div>
        )}
      </PanelBody>
    </Panel>
  );
}

/**
 * Bordered card with explanation on the left and controls on the right
 * (stacks on narrow screens). `layout="stack"` puts controls under the heading.
 */
export function SettingsSection({ title, description, help, children, layout = "split", footer, tone }: { title: ReactNode; description?: ReactNode; help?: { href: string; label: string }; children: ReactNode; layout?: "split" | "stack"; footer?: ReactNode; tone?: "danger" }) {
  return (
    <section className={cx("rounded-xl border bg-card", tone === "danger" ? "border-danger/30" : "border-line")}>
      <div className={cx("gap-x-10 gap-y-4 p-4 md:p-6", layout === "split" ? "grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" : "space-y-4")}>
        <div className="min-w-0">
          <h2 className={cx("text-[15px] font-semibold tracking-[-0.01em]", tone === "danger" && "text-danger")}>{title}</h2>
          {description && <div className="mt-1 text-[13px] leading-relaxed text-muted">{description}</div>}
          {help && (
            <a href={help.href} target="_blank" rel="noreferrer" className="mt-2 inline-block text-[13px] text-pine hover:underline">
              {help.label}
            </a>
          )}
        </div>
        <div className={cx("min-w-0 space-y-4", layout === "split" && "max-w-2xl")}>{children}</div>
      </div>
      {footer && <div className="flex items-center justify-end gap-2 border-t border-line px-6 py-3">{footer}</div>}
    </section>
  );
}

/* ── Feedback and status ── */

/** Inline message box. Use for page-level notices, not for form field errors. */
export function Callout({ tone = "info", title, children, action, onDismiss, icon }: { tone?: "info" | "warning" | "danger" | "success"; title?: ReactNode; children?: ReactNode; action?: ReactNode; onDismiss?: () => void; icon?: ReactNode }) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cx(
        "flex items-start gap-3 rounded-xl px-4 py-3 text-[13px]",
        tone === "info" && "bg-ink/[0.04] text-ink-2",
        tone === "warning" && "bg-brass-wash text-ink-2",
        tone === "danger" && "bg-danger-wash text-danger",
        tone === "success" && "bg-pine-wash text-ink-2",
      )}
    >
      {icon && <span className="mt-0.5 shrink-0 [&_svg]:size-4">{icon}</span>}
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold text-ink">{title}</p>}
        {children && <div className={cx("leading-relaxed", title && "mt-0.5")}>{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
      {onDismiss && (
        <button type="button" onClick={onDismiss} aria-label="Dismiss" className="shrink-0 text-muted hover:text-ink">
          <X className="size-4" />
        </button>
      )}
    </div>
  );
}

const toneDot = { neutral: "bg-faint", success: "bg-emerald-500", warning: "bg-brass", danger: "bg-danger", info: "bg-sky-500", brand: "bg-pine" } as const;
export type Tone = keyof typeof toneDot;

/** Coloured dot + label, for states (Open, Verified, Degraded…). */
export function StatusPill({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-ink/[0.05] px-2 py-0.5 text-xs font-medium whitespace-nowrap text-ink-2">
      <span className={cx("size-1.5 rounded-full", toneDot[tone])} />
      {children}
    </span>
  );
}

/** Number tile for overviews and reports. */
export function StatCard({ label, value, hint, trend }: { label: ReactNode; value: ReactNode; hint?: ReactNode; trend?: { value: string; good: boolean } }) {
  return (
    <div className="rounded-xl border border-line bg-card p-4">
      <p className="text-[13px] text-muted">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-[-0.02em] tabular-nums">{value}</p>
      {(hint || trend) && (
        <p className="mt-1 text-xs text-muted">
          {trend && <span className={cx("mr-1 font-medium", trend.good ? "text-pine" : "text-danger")}>{trend.value}</span>}
          {hint}
        </p>
      )}
    </div>
  );
}

/** Bordered container for grouped content inside a panel body (charts, forms, previews). */
export function Card({ title, description, actions, children, className, padded = true }: { title?: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; padded?: boolean }) {
  return (
    <section className={cx("rounded-xl border border-line bg-card", className)}>
      {(title || actions) && (
        <div className={cx("flex flex-wrap justify-between gap-3 px-5 pt-4", description ? "items-start" : "items-center")}>
          {title && (
            <div className="min-w-0">
              <h3 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h3>
              {description && <p className="mt-0.5 text-[13px] text-muted">{description}</p>}
            </div>
          )}
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cx(padded && "p-5", padded && title && "pt-3")}>{children}</div>
    </section>
  );
}

/** Small "Learn ▸" style link-out used next to header actions. */
export function HelpLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1 rounded-full px-3 text-sm text-ink-2 hover:bg-ink/5">
      {children}
      <ChevronRight className="size-3.5" />
    </a>
  );
}

/** Keyboard shortcut hint. */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-line-2 bg-paper px-1 font-sans text-[11px] text-muted">{children}</kbd>;
}

/** Resets scroll of panel bodies on route change (for SPA navigations inside a module). */
export function useScrollReset(ref: { current: HTMLElement | null }) {
  const { pathname } = useLocation();
  useEffect(() => {
    ref.current?.scrollTo({ top: 0 });
  }, [pathname, ref]);
}

/* ── Document editor (articles, changelog entries) ── */

function useAutosize(ref: { current: HTMLTextAreaElement | null }, value: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [ref, value]);
}

/**
 * Full-panel writing surface: a sticky Visual/Markdown bar, a large title and a borderless
 * markdown body that grows with its content and fills the panel. Put it directly in a
 * `PanelBody` (no padding); settings for the document go in a `DetailsSidebar`.
 */
export function DocumentEditor({
  title,
  onTitle,
  titlePlaceholder,
  body,
  onBody,
  bodyPlaceholder,
  autoFocus,
  toolbar,
}: {
  title: string;
  onTitle: (v: string) => void;
  titlePlaceholder: string;
  body: string;
  onBody: (v: string) => void;
  bodyPlaceholder: string;
  autoFocus?: boolean;
  /** Extra controls on the right of the Visual/Markdown bar. */
  toolbar?: ReactNode;
}) {
  const view = useBodyMode();
  const [uploading, setUploading] = useState(0);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const bodyText = useRef<HTMLTextAreaElement>(null);
  const bodyEditor = useRef<RichEditorHandle>(null);
  useAutosize(titleRef, title);
  const focusBody = (where: "start" | "end") => {
    if (view.mode === "visual") return bodyEditor.current?.focus(where);
    const el = bodyText.current;
    if (!el) return;
    el.focus();
    const at = where === "start" ? 0 : el.value.length;
    el.setSelectionRange(at, at);
  };
  return (
    <div className="flex min-h-full flex-col">
      <div className="sticky top-0 z-[2] flex h-11 shrink-0 items-center gap-1 border-b border-line bg-card/95 px-4 backdrop-blur">
        <BodyModeSwitch mode={view.mode} onMode={view.setMode} />
        <span className="ml-auto flex min-w-0 items-center gap-3 text-xs text-faint">
          <span className="truncate">{uploading ? "Uploading…" : view.lossy ? LOSSY_NOTE : view.mode === "visual" ? "Select text to format · paste or drop images" : "Markdown · paste or drop images"}</span>
          {toolbar}
        </span>
      </div>
      <div
        className="mx-auto flex w-full max-w-4xl flex-1 cursor-text flex-col px-5 pt-6 pb-32 md:px-8 md:pt-10"
        onMouseDown={(e) => {
          // Clicking the empty canvas below the text puts the cursor at the end of the body.
          if (e.target === e.currentTarget) {
            e.preventDefault();
            focusBody("end");
          }
        }}
      >
        <textarea
          ref={titleRef}
          rows={1}
          value={title}
          onChange={(e) => onTitle(e.target.value.replace(/\n/g, " "))}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              focusBody("start");
            }
          }}
          placeholder={titlePlaceholder}
          aria-label="Title"
          autoFocus={autoFocus}
          className="w-full resize-none overflow-hidden bg-transparent text-[2rem] leading-tight font-semibold tracking-[-0.025em] text-ink placeholder:text-faint focus:outline-none"
        />
        <div className="mt-6">
          <MarkdownBody
            value={body}
            onChange={onBody}
            placeholder={bodyPlaceholder}
            mode={view.mode}
            onLossy={view.onLossy}
            onUploading={setUploading}
            onUploadError={(m) => toast.error(m)}
            editorRef={bodyEditor}
            textareaRef={bodyText}
            ariaLabel="Body"
            className="min-h-[50vh] text-[15px] leading-7"
          />
        </div>
      </div>
    </div>
  );
}
