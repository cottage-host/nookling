/**
 * Portal UI kit: building blocks for every customer-facing page (help center, feedback,
 * roadmap, changelog, status, sign-in). The structure follows Featurebase's portal.
 *
 *   Logo │ Feedback  Roadmap  Changelog  Help  Status        ⌕  ☾  Sign in   ← PortalLayout top bar
 *   ─────┴──────────────────────────────────────────────────────────────── (active tab underlined)
 *     Page title                                              [action]       ← PortalHero (plain)
 *     One line that says what this page is for
 *
 *     main column                                  │ aside (PortalColumns)
 *
 * Every page renders one `PortalHero` (compact on detail pages, where it renders nothing)
 * followed by a `PortalContainer`. The workspace brand colour is reserved for calls to action.
 */
import type { ReactNode } from "react";
import { Link, type To } from "react-router";
import { ChevronRight, Search } from "lucide-react";
import { cx } from "@/components/ui";

/** Picks readable text for a brand background: returns "#fff" or a near-black. */
export function onBrandColor(hex: string | null | undefined) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!m) return "#ffffff";
  const n = parseInt(m[1]!, 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  return lum > 0.45 ? "#17201b" : "#ffffff";
}

const WIDTHS = { narrow: "max-w-3xl", medium: "max-w-5xl", default: "max-w-6xl", wide: "max-w-7xl" } as const;

/** Page-width wrapper below the page header. */
export function PortalContainer({ children, width = "default", className }: { children: ReactNode; width?: keyof typeof WIDTHS; className?: string }) {
  return <div className={cx("mx-auto w-full px-5 py-8", WIDTHS[width], className)}>{children}</div>;
}

/**
 * The page header: title and one line about the page, with actions on the right and an
 * optional search box. Plain, on the page background (Featurebase-style). `size="compact"`
 * renders nothing beyond `children`: detail pages carry their own title in the body.
 */
export function PortalHero({
  title,
  subtitle,
  search,
  actions,
  children,
  size = "default",
  width = "default",
  className,
}: {
  className?: string;
  title?: ReactNode;
  subtitle?: ReactNode;
  search?: { value: string; onChange: (v: string) => void; placeholder: string; onSubmit?: () => void };
  actions?: ReactNode;
  children?: ReactNode;
  size?: "default" | "compact";
  width?: keyof typeof WIDTHS;
}) {
  if (size === "compact" && !children) return null;
  return (
    <div className={cx("mx-auto w-full px-5", WIDTHS[width], size === "compact" ? "pt-8" : "pt-10", className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            {title && <h1 className="text-2xl font-semibold tracking-[-0.02em] text-balance">{title}</h1>}
            {subtitle && <p className="mt-1 max-w-2xl text-[15px] text-muted">{subtitle}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      {search && (
        <form
          role="search"
          className="relative mt-6 max-w-2xl"
          onSubmit={(e) => {
            e.preventDefault();
            search.onSubmit?.();
          }}
        >
          <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-faint" />
          <input
            type="search"
            value={search.value}
            onChange={(e) => search.onChange(e.target.value)}
            placeholder={search.placeholder}
            aria-label={search.placeholder}
            className="h-12 w-full rounded-xl border border-line-2 bg-card pr-4 pl-12 text-base text-ink placeholder:text-faint focus:border-brand focus:ring-4 focus:ring-brand/15 focus:outline-none"
          />
        </form>
      )}
      {children}
    </div>
  );
}

/** Page-header action. `solid` is the brand call to action; `ghost` a quiet secondary. `href` renders a plain link (feeds, downloads). */
export function HeroButton({ children, onClick, to, href, variant = "solid", label }: { children: ReactNode; onClick?: () => void; to?: To; href?: string; variant?: "solid" | "ghost"; label?: string }) {
  const cls = cx(
    "inline-flex h-9 items-center gap-2 rounded-lg px-3.5 text-sm font-medium whitespace-nowrap transition [&_svg]:size-4",
    variant === "solid" ? "bg-brand text-on-brand shadow-sm hover:opacity-90" : "text-muted hover:bg-ink/5 hover:text-ink",
  );
  if (href != null)
    return (
      <a href={href} className={cls} aria-label={label} title={label}>
        {children}
      </a>
    );
  return to != null ? (
    <Link to={to} className={cls} aria-label={label} title={label}>
      {children}
    </Link>
  ) : (
    <button type="button" onClick={onClick} className={cls} aria-label={label} title={label}>
      {children}
    </button>
  );
}

/** Trail of links above detail content. The last item is the current page (no link). */
export function Breadcrumbs({ items, className }: { items: { label: ReactNode; to?: To }[]; className?: string }) {
  return (
    <nav aria-label="Breadcrumb" className={cx("mb-6 flex flex-wrap items-center gap-1 text-[13px] text-muted", className)}>
      {items.map((it, i) => (
        <span key={i} className="inline-flex items-center gap-1">
          {i > 0 && <ChevronRight className="size-3.5 text-faint" />}
          {it.to != null && i < items.length - 1 ? (
            <Link to={it.to} className="hover:text-ink hover:underline">
              {it.label}
            </Link>
          ) : (
            <span aria-current={i === items.length - 1 ? "page" : undefined} className={cx(i === items.length - 1 && "text-ink-2")}>
              {it.label}
            </span>
          )}
        </span>
      ))}
    </nav>
  );
}

/** Titled block of a portal page. */
export function PortalSection({ title, description, action, children, className }: { title?: ReactNode; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("[&+&]:mt-12", className)}>
      {(title || action) && (
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            {title && <h2 className="text-lg font-semibold tracking-[-0.015em]">{title}</h2>}
            {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** Responsive grid of cards (collections, boards, components). */
export function CardGrid({ children, cols = 3, className }: { children: ReactNode; cols?: 2 | 3; className?: string }) {
  return <div className={cx("grid gap-4 sm:grid-cols-2", cols === 3 && "lg:grid-cols-3", className)}>{children}</div>;
}

/** Card surface. With `to` the whole card is a link with a hover state. */
export function PortalCard({ children, to, className, padded = true }: { children: ReactNode; to?: To; className?: string; padded?: boolean }) {
  const cls = cx("block rounded-2xl border border-line bg-card", padded && "p-5", to != null && "transition hover:-translate-y-px hover:border-line-2 hover:shadow-[0_10px_30px_-16px_rgba(23,32,27,0.35)]", className);
  return to != null ? (
    <Link to={to} className={cls}>
      {children}
    </Link>
  ) : (
    <div className={cls}>{children}</div>
  );
}

/** Icon tile used at the top of cards (collection icons, board icons). */
export function IconTile({ children }: { children: ReactNode }) {
  return <span className="inline-flex size-10 items-center justify-center rounded-xl bg-brand/10 text-brand [&_svg]:size-5">{children}</span>;
}

/** Divided list inside a card (articles in a collection, posts, incidents). */
export function PortalList({ children, className }: { children: ReactNode; className?: string }) {
  return <ul className={cx("divide-y divide-line overflow-hidden rounded-2xl border border-line bg-card", className)}>{children}</ul>;
}

export function PortalListItem({ to, title, description, meta, leading, trailing }: { to?: To; title: ReactNode; description?: ReactNode; meta?: ReactNode; leading?: ReactNode; trailing?: ReactNode }) {
  const inner = (
    <>
      {leading}
      <div className="min-w-0 flex-1">
        <p className="font-medium text-ink">{title}</p>
        {description && <p className="mt-0.5 line-clamp-2 text-sm text-muted">{description}</p>}
        {meta && <p className="mt-1 text-xs text-faint">{meta}</p>}
      </div>
      {trailing ?? (to != null && <ChevronRight className="size-4 shrink-0 text-faint transition group-hover:translate-x-0.5 group-hover:text-brand" />)}
    </>
  );
  const cls = "group flex items-center gap-4 px-5 py-4";
  return <li>{to != null ? <Link to={to} className={cx(cls, "hover:bg-paper")}>{inner}</Link> : <div className={cls}>{inner}</div>}</li>;
}

/** Two columns: main content and a sticky aside (table of contents, filters, subscribe box). */
export function PortalColumns({ children, aside, asideFirst = false }: { children: ReactNode; aside: ReactNode; asideFirst?: boolean }) {
  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <div className={cx("min-w-0", asideFirst && "lg:order-2")}>{children}</div>
      <aside className={cx("min-w-0 lg:sticky lg:top-6 lg:self-start", asideFirst && "lg:order-1")}>{aside}</aside>
    </div>
  );
}

/** Small heading + content block for asides. */
export function AsideBlock({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="[&+&]:mt-8">
      <h3 className="mb-2 text-[13px] font-semibold text-ink-2">{title}</h3>
      {children}
    </div>
  );
}

/** Article or post body header: title, then byline meta. */
export function DocHeader({ title, description, meta }: { title: ReactNode; description?: ReactNode; meta?: ReactNode }) {
  return (
    <header className="mb-8">
      <h1 className="text-3xl font-semibold tracking-[-0.025em] text-balance sm:text-[2.25rem] sm:leading-[1.15]">{title}</h1>
      {description && <p className="mt-3 text-lg text-muted">{description}</p>}
      {meta && <div className="mt-5 flex flex-wrap items-center gap-3 text-sm text-muted">{meta}</div>}
    </header>
  );
}

/** Centered card for auth and single-purpose pages (sign in, unsubscribe, confirm). */
export function PortalFormCard({ title, description, children, footer }: { title: ReactNode; description?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-md">
      <div className="rounded-2xl border border-line bg-card p-6 shadow-[0_20px_50px_-30px_rgba(23,32,27,0.35)] sm:p-8">
        <h1 className="text-xl font-semibold tracking-[-0.02em]">{title}</h1>
        {description && <p className="mt-1.5 text-sm text-muted">{description}</p>}
        <div className="mt-6">{children}</div>
      </div>
      {footer && <div className="mt-4 text-center text-sm text-muted">{footer}</div>}
    </div>
  );
}
