import type { ReactNode } from "react";
import { Link } from "react-router";
import { ChevronUp } from "lucide-react";
import { format } from "date-fns";
import { cx } from "@/components/ui";

/* Shared by the portal feed, the single-entry page and the admin preview. */

export const FIXED_CATEGORIES = [
  { value: "new", label: "New" },
  { value: "improved", label: "Improved" },
  { value: "fixed", label: "Fixed" },
] as const;

export const categoryLabel = (c: string) => FIXED_CATEGORIES.find((f) => f.value === c)?.label ?? c;

/** New = brand, Improved = blue, Fixed = amber, custom tags = neutral. */
export function CategoryBadge({ value }: { value: string }) {
  const style =
    value === "new"
      ? "bg-brand/12 text-brand"
      : value === "improved"
        ? "bg-[#3a6ea5]/12 text-[#2f5d8f] [[data-theme=dark]_&]:text-[#8db5e2]"
        : value === "fixed"
          ? "bg-[#b7791f]/14 text-[#8a5a12] [[data-theme=dark]_&]:text-[#e2b763]"
          : "bg-ink/6 text-ink-2";
  return <span className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold", style)}>{categoryLabel(value)}</span>;
}

export type LinkedPost = { id: string; slug: string; title: string; voteCount: number };

export function EntryView({
  title,
  titleHref,
  publishedAt,
  categories,
  coverImageUrl,
  body,
  linkedPosts,
  footer,
  headingLevel = 2,
  timeline,
}: {
  title: string;
  titleHref?: string;
  publishedAt: string | null;
  categories: string[];
  coverImageUrl: string | null;
  body: ReactNode;
  linkedPosts: LinkedPost[];
  footer?: ReactNode;
  headingLevel?: 1 | 2;
  /** Portal feed: a dot on the shared vertical line the list draws (see `timelineList`). */
  timeline?: boolean;
}) {
  const H = headingLevel === 1 ? "h1" : "h2";
  const date = publishedAt ? new Date(publishedAt) : null;
  return (
    <article className={cx("grid gap-y-3", timeline ? "gap-x-12 md:grid-cols-[120px_minmax(0,1fr)]" : "gap-x-10 md:grid-cols-[150px_minmax(0,1fr)]")}>
      <div className={cx("relative", timeline ? "md:pt-2 md:text-right" : "md:pt-1")}>
        {timeline && <span aria-hidden className="absolute top-3.5 -right-[29px] hidden size-2.5 rounded-full bg-brand ring-4 ring-paper md:block" />}
        <div className="md:sticky md:top-20">
          {date ? (
            <time dateTime={date.toISOString()} className="text-sm text-muted">
              {timeline ? format(date, date.getFullYear() === new Date().getFullYear() ? "MMM d" : "MMM d, yyyy") : format(date, "MMMM d, yyyy")}
            </time>
          ) : (
            <span className="text-sm text-faint">Not published</span>
          )}
        </div>
      </div>
      <div className="min-w-0">
        {categories.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-1.5">
            {categories.map((c) => (
              <CategoryBadge key={c} value={c} />
            ))}
          </div>
        )}
        <H className={cx("font-semibold tracking-[-0.025em] text-balance", headingLevel === 1 || timeline ? "text-3xl" : "text-2xl")}>
          {titleHref ? <Link to={titleHref} className="hover:text-brand">{title}</Link> : title}
        </H>
        {coverImageUrl && <img src={coverImageUrl} alt="" loading="lazy" className="mt-5 w-full rounded-xl border border-line object-cover" />}
        <div className="mt-5 text-[15.5px]">{body}</div>
        <LinkedPosts posts={linkedPosts} />
        {footer && <div className="mt-6">{footer}</div>}
      </div>
    </article>
  );
}

/** "Shipped feedback": the posts an entry delivered, with their vote counts. */
export function LinkedPosts({ posts }: { posts: LinkedPost[] }) {
  if (!posts.length) return null;
  return (
    <div className="mt-6">
      <p className="mb-2 text-[13px] font-medium text-ink-2">Shipped feedback</p>
      <ul className="flex flex-wrap gap-2">
        {posts.map((p) => (
          <li key={p.id}>
            <Link to={`/p/${p.slug}`} className="inline-flex items-center gap-2 rounded-full border border-line bg-card py-1 pr-3 pl-1.5 text-sm text-ink hover:border-brand/50">
              <span className="inline-flex items-center gap-0.5 rounded-full bg-ink/5 px-1.5 py-0.5 text-xs font-semibold tabular-nums text-ink-2">
                <ChevronUp className="size-3" aria-hidden />
                {p.voteCount}
                <span className="sr-only">votes</span>
              </span>
              {p.title}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Classes for the list around timeline entries: the vertical line the dots sit on. */
export const timelineList = "relative md:before:absolute md:before:top-4 md:before:bottom-0 md:before:left-[144px] md:before:w-px md:before:bg-line";
