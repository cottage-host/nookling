import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams, type RouteObject } from "react-router";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { Bell, ListFilter, Mail, Megaphone, Rss } from "lucide-react";
import { format } from "date-fns";
import { api, qs } from "@/lib/api";
import { usePublicSettings } from "@/lib/session";
import { Button, EmptyState, Input, Menu, MenuItem, Modal, PageLoader, cx, toast } from "@/components/ui";
import { Breadcrumbs, Callout, DocHeader, HeroButton, PortalCard, PortalContainer, PortalHero } from "@/components/kit";
import { useDocumentTitle } from "@/portal/help/shared";
import { CategoryBadge, EntryView, LinkedPosts, categoryLabel, timelineList, type LinkedPost } from "./EntryView";

/* ── Types (mirror apps/server/src/routes/changelog.ts) ── */

export type PublicEntry = {
  id: string; slug: string; title: string; html: string; excerpt: string; categories: string[]; coverImageUrl: string | null; publishedAt: string;
  reactions: Record<string, number>; myReactions: string[]; linkedPosts: LinkedPost[];
};
type Page = { entries: PublicEntry[]; nextCursor: string | null };
type Single = { entry: PublicEntry & { state: string }; older: { slug: string; title: string } | null; newer: { slug: string; title: string } | null };

const EMOJI = ["👍", "❤️", "🎉", "🔥", "👀"];

/** Anonymous visitors react with a random per-browser key. */
function reactorKey() {
  const k = "ing-reactor-key";
  let v = localStorage.getItem(k);
  if (!v) {
    v = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(k, v);
  }
  return v;
}

/** Advertise the RSS feed in <head> while on changelog pages. */
function useRssLink() {
  useEffect(() => {
    const link = document.createElement("link");
    link.rel = "alternate";
    link.type = "application/rss+xml";
    link.title = "Changelog";
    link.href = "/api/changelog/rss.xml";
    document.head.appendChild(link);
    return () => link.remove();
  }, []);
}

function ReactionBar({ entry, onChange }: { entry: PublicEntry; onChange: (r: { reactions: Record<string, number>; myReactions: string[] }) => void }) {
  const toggle = useMutation({
    mutationFn: (emoji: string) =>
      api.post<{ reactions: Record<string, number>; myReactions: string[] }>(`/changelog/${entry.slug}/reactions`, { emoji, reactorKey: reactorKey() }),
    onMutate: (emoji) => {
      const mine = entry.myReactions.includes(emoji);
      onChange({
        reactions: { ...entry.reactions, [emoji]: Math.max((entry.reactions[emoji] ?? 0) + (mine ? -1 : 1), 0) },
        myReactions: mine ? entry.myReactions.filter((e) => e !== emoji) : [...entry.myReactions, emoji],
      });
    },
    onSuccess: (r) => onChange(r),
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="React to this update">
      {EMOJI.map((e) => {
        const n = entry.reactions[e] ?? 0;
        const mine = entry.myReactions.includes(e);
        return (
          <button
            key={e}
            type="button"
            aria-pressed={mine}
            aria-label={`${e} ${n}`}
            onClick={() => toggle.mutate(e)}
            className={cx(
              "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-sm transition-colors",
              mine ? "border-brand/40 bg-brand/8 text-ink" : "border-line bg-card text-muted hover:border-line-2 hover:text-ink",
              !n && !mine && "opacity-70 hover:opacity-100",
            )}
          >
            <span aria-hidden>{e}</span>
            {n > 0 && <span className="text-[13px] font-medium tabular-nums">{n}</span>}
          </button>
        );
      })}
    </div>
  );
}

function SubscribeForm({ className }: { className?: string }) {
  const [email, setEmail] = useState("");
  const [done, setDone] = useState(false);
  const sub = useMutation({
    mutationFn: () => api.post<{ ok: boolean; alreadySubscribed: boolean }>("/changelog/subscribe", { email }),
    onSuccess: (r) => {
      setDone(true);
      toast.ok(r.alreadySubscribed ? "You're already subscribed" : "Subscribed. Check your inbox.");
    },
    onError: (e) => toast.error((e as Error).message.replace(/^email: /, "")),
  });
  if (done) return <p className={cx("text-sm text-muted", className)}>You'll get an email when we ship something new.</p>;
  return (
    <form
      className={cx("flex gap-2", className)}
      onSubmit={(e) => {
        e.preventDefault();
        if (email.trim()) sub.mutate();
      }}
    >
      <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" aria-label="Email address" className="min-w-0 sm:w-56" />
      <Button type="submit" variant="brand" loading={sub.isPending}>Subscribe</Button>
    </form>
  );
}

function ChangelogFeed() {
  const [params, setParams] = useSearchParams();
  const category = params.get("category") ?? "";
  const unsubscribed = params.get("unsubscribed");
  const settings = usePublicSettings();
  const qc = useQueryClient();
  useDocumentTitle("Changelog");
  useRssLink();
  const key = ["changelog", "feed", category];
  const cats = useQuery({ queryKey: ["changelog", "categories"], queryFn: () => api.get<{ value: string; label: string }[]>("/changelog/categories") });
  const feed = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => api.get<Page>(`/changelog${qs({ limit: 10, cursor: pageParam, category, reactorKey: reactorKey() })}`),
    initialPageParam: "" as string,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const update = (id: string, patch: Partial<PublicEntry>) =>
    qc.setQueryData<InfiniteData<Page>>(key, (d) => d && { ...d, pages: d.pages.map((p) => ({ ...p, entries: p.entries.map((e) => (e.id === id ? { ...e, ...patch } : e)) })) });
  const entries = feed.data?.pages.flatMap((p) => p.entries) ?? [];
  const [subscribeOpen, setSubscribeOpen] = useState(false);
  const setCategory = (v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set("category", v);
    else next.delete("category");
    next.delete("unsubscribed");
    setParams(next, { replace: true });
  };

  return (
    <>
      <PortalHero
        title="Changelog"
        subtitle={`New features, improvements and fixes in ${settings.data?.workspace.name ?? "the product"}.`}
        width="medium"
        className="md:pl-[188px]"
        actions={
          <>
            {(cats.data?.length ?? 0) > 1 && (
              <Menu
                align="right"
                trigger={(t) => (
                  <button onClick={t} aria-label="Filter by category" title="Filter by category" className={cx("inline-flex size-9 items-center justify-center rounded-lg hover:bg-ink/5 hover:text-ink", category ? "text-brand" : "text-muted")}>
                    <ListFilter className="size-4.5" />
                  </button>
                )}
              >
                {(close) =>
                  [{ value: "", label: "All updates" }, ...(cats.data ?? [])].map((c) => (
                    <MenuItem key={c.value} active={category === c.value} onClick={() => { setCategory(c.value); close(); }}>{c.label}</MenuItem>
                  ))
                }
              </Menu>
            )}
            <HeroButton variant="ghost" href="/api/changelog/rss.xml" label="RSS feed">
              <Rss aria-hidden />
            </HeroButton>
            <HeroButton onClick={() => setSubscribeOpen(true)}>
              <Bell aria-hidden /> Subscribe
            </HeroButton>
          </>
        }
      />
      <PortalContainer width="medium">
        {unsubscribed && (
          <div className="mb-6">
            <Callout tone={unsubscribed === "1" ? "info" : "danger"}>
              {unsubscribed === "1" ? "You've been unsubscribed. You won't get changelog emails anymore." : "That unsubscribe link didn't work. Try the link from your most recent email."}
            </Callout>
          </div>
        )}

        {category && (
          <p className="mb-2 text-sm text-muted">
            Showing {categoryLabel(category).toLowerCase()} updates ·{" "}
            <button onClick={() => setCategory("")} className="font-medium text-brand hover:underline">Show all</button>
          </p>
        )}

        {feed.isLoading ? (
          <PageLoader />
        ) : !entries.length ? (
          <EmptyState
            icon={<Megaphone className="size-7" />}
            title={category ? `No ${categoryLabel(category).toLowerCase()} updates yet` : "No updates yet"}
            body={category ? "Try another category." : "Subscribe and we'll email you when the first one ships."}
            action={!category && <Button variant="brand" onClick={() => setSubscribeOpen(true)}><Mail aria-hidden /> Subscribe</Button>}
          />
        ) : (
          <ol className={timelineList}>
            {entries.map((e) => (
              <li key={e.id} className="py-8 md:py-10">
                <EntryView
                  timeline
                  title={e.title}
                  titleHref={`/changelog/${e.slug}`}
                  publishedAt={e.publishedAt}
                  categories={e.categories}
                  coverImageUrl={e.coverImageUrl}
                  body={<div className="prose-ink" dangerouslySetInnerHTML={{ __html: e.html }} />}
                  linkedPosts={e.linkedPosts}
                  footer={<ReactionBar entry={e} onChange={(r) => update(e.id, r)} />}
                />
              </li>
            ))}
          </ol>
        )}
        {feed.hasNextPage && (
          <div className="flex justify-center pt-4 md:pl-[168px]">
            <Button onClick={() => void feed.fetchNextPage()} loading={feed.isFetchingNextPage}>Load older updates</Button>
          </div>
        )}
      </PortalContainer>
      <Modal open={subscribeOpen} onClose={() => setSubscribeOpen(false)} title="Get updates by email">
        <p className="mb-4 text-sm text-ink-2">One email per release. Unsubscribe anytime.</p>
        <SubscribeForm />
      </Modal>
    </>
  );
}

function ChangelogEntryPage() {
  const { slug = "" } = useParams();
  const qc = useQueryClient();
  const key = ["changelog", "entry", slug];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<Single>(`/changelog/${slug}${qs({ reactorKey: reactorKey() })}`) });
  useDocumentTitle(q.data?.entry.title);
  useRssLink();
  if (q.isLoading) return <PageLoader />;
  if (!q.data)
    return (
      <>
        <PortalHero size="compact" />
        <PortalContainer>
          <EmptyState title="Update not found" body="It may have been unpublished." action={<Link to="/changelog" className="text-sm font-medium text-brand underline underline-offset-2">See all updates</Link>} />
        </PortalContainer>
      </>
    );
  const { entry, older, newer } = q.data;
  const date = entry.publishedAt ? new Date(entry.publishedAt) : null;
  return (
    <>
      <PortalHero size="compact" />
      <PortalContainer width="narrow">
        <Breadcrumbs items={[{ to: "/changelog", label: "Changelog" }, { label: entry.title }]} />
        {entry.state !== "published" && (
          <div className="mb-6">
            <Callout tone="warning">This update isn't public yet. Only your team can see it.</Callout>
          </div>
        )}
        <article>
          <DocHeader
            title={entry.title}
            meta={
              <>
                {date ? <time dateTime={date.toISOString()}>{format(date, "MMMM d, yyyy")}</time> : <span>Not published</span>}
                {entry.categories.map((c) => <CategoryBadge key={c} value={c} />)}
              </>
            }
          />
          {entry.coverImageUrl && <img src={entry.coverImageUrl} alt="" className="mb-8 w-full rounded-2xl border border-line object-cover" />}
          <div className="prose-ink text-[15.5px]" dangerouslySetInnerHTML={{ __html: entry.html }} />
          <LinkedPosts posts={entry.linkedPosts} />
          {entry.state === "published" && (
            <div className="mt-8">
              <ReactionBar entry={entry} onChange={(r) => qc.setQueryData<Single>(key, (d) => d && { ...d, entry: { ...d.entry, ...r } })} />
            </div>
          )}
        </article>
        {(older || newer) && (
          <nav aria-label="More updates" className="mt-12 grid gap-3 border-t border-line pt-8 sm:grid-cols-2">
            {newer ? (
              <PortalCard to={`/changelog/${newer.slug}`} padded={false} className="px-4 py-3">
                <span className="block text-xs text-muted">Newer</span>
                <span className="block truncate text-sm font-medium">{newer.title}</span>
              </PortalCard>
            ) : <span className="hidden sm:block" />}
            {older && (
              <PortalCard to={`/changelog/${older.slug}`} padded={false} className="px-4 py-3 sm:text-right">
                <span className="block text-xs text-muted">Older</span>
                <span className="block truncate text-sm font-medium">{older.title}</span>
              </PortalCard>
            )}
          </nav>
        )}
        <PortalCard className="mt-8 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-semibold">Get updates by email</p>
            <p className="text-sm text-muted">One email per release. Unsubscribe anytime.</p>
          </div>
          <SubscribeForm />
        </PortalCard>
      </PortalContainer>
    </>
  );
}

export const changelogPortalRoutes: RouteObject[] = [
  { path: "changelog", element: <ChangelogFeed /> },
  { path: "changelog/:slug", element: <ChangelogEntryPage /> },
];
