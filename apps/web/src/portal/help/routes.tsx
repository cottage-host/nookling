import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams, type RouteObject } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, ChevronRight, FileText, MessageCircle, Search } from "lucide-react";
import { api, qs } from "@/lib/api";
import { fullDate } from "@/lib/format";
import { usePublicSettings } from "@/lib/session";
import { Avatar, Button, EmptyState, PageLoader, cx } from "@/components/ui";
import {
  AsideBlock, Breadcrumbs, Callout, CardGrid, DocHeader, IconTile, PortalCard, PortalColumns, PortalList, PortalListItem, PortalSection,
} from "@/components/kit";
import { CollectionIcon, useDocumentTitle } from "./shared";
import { openNewMessage, useMessengerReady } from "../PortalLayout";

/* ── Types (mirror apps/server/src/routes/help.ts) ── */

export type HelpCollection = { id: string; slug: string; name: string; description: string | null; icon: string | null; parentId: string | null; articleCount: number };
type ArticleLink = { slug: string; title: string; description: string | null };
type SearchResult = ArticleLink & { status?: string; collection: { slug: string; name: string } | null };
type CollectionPage = { collection: HelpCollection; articles: ArticleLink[]; children: HelpCollection[]; parent: { slug: string; name: string } | null };
type ArticlePage = {
  article: {
    id: string; slug: string; title: string; description: string | null; html: string; body: string; status: "draft" | "published";
    updatedAt: string; publishedAt: string | null; author: { id: string; name: string; avatarUrl: string | null } | null;
    collection?: { slug: string; name: string }; parentCollection?: { slug: string; name: string };
  };
  related: ArticleLink[];
};

const useCollections = () => useQuery({ queryKey: ["help", "collections"], queryFn: () => api.get<HelpCollection[]>("/help/collections") });

function useDebounced<T>(value: T, ms = 150) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/* ── Search box with keyboard-navigable results ── */

function HelpSearch({ size = "lg", initial = "", autoFocus }: { size?: "lg" | "md"; initial?: string; autoFocus?: boolean }) {
  const [q, setQ] = useState(initial);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const navigate = useNavigate();
  const listId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const term = useDebounced(q.trim());
  const results = useQuery({
    queryKey: ["help", "search", term],
    queryFn: () => api.get<SearchResult[]>(`/help/search${qs({ q: term, limit: 8 })}`),
    enabled: term.length > 0,
    placeholderData: (prev) => prev,
  });
  const items = term ? (results.data ?? []) : [];

  useEffect(() => setActive(-1), [term]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  function go(path: string) {
    setOpen(false);
    navigate(path);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(i + 1, items.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, -1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (active >= 0 && items[active]) go(`/help/a/${items[active].slug}`);
      else if (q.trim()) go(`/help/search?q=${encodeURIComponent(q.trim())}`);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  const showPanel = open && term.length > 0 && !results.isLoading;
  return (
    <div ref={wrap} className="relative">
      <Search className={cx("pointer-events-none absolute top-1/2 -translate-y-1/2 text-faint", size === "lg" ? "left-4 size-5" : "left-3.5 size-4")} aria-hidden />
      <input
        type="search"
        role="combobox"
        aria-expanded={showPanel}
        aria-controls={listId}
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        aria-autocomplete="list"
        aria-label="Search the help center"
        autoFocus={autoFocus}
        value={q}
        placeholder="Search for articles…"
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className={cx(
          "w-full rounded-xl border border-line-2 bg-card text-ink placeholder:text-faint focus:border-brand focus:ring-4 focus:ring-brand/15 focus:outline-none focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden",
          size === "lg" ? "h-14 pr-4 pl-12 text-base" : "h-11 pr-3 pl-10 text-[15px]",
        )}
      />
      {showPanel && (
        <div className="absolute inset-x-0 top-full z-30 mt-2 overflow-hidden rounded-xl border border-line bg-card text-left shadow-[0_16px_40px_-12px_rgba(23,32,27,0.25)]">
          {items.length ? (
            <ul id={listId} role="listbox" aria-label="Matching articles" className="max-h-96 divide-y divide-line overflow-y-auto">
              {items.map((r, i) => (
                <li key={r.slug} id={`${listId}-${i}`} role="option" aria-selected={i === active}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(i)}
                    onClick={() => go(`/help/a/${r.slug}`)}
                    className={cx("flex w-full items-start gap-3 px-4 py-3 text-left", i === active && "bg-brand/6")}
                  >
                    <FileText className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-ink">{r.title}</span>
                      {(r.description || r.collection) && (
                        <span className="block truncate text-[13px] text-muted">{r.description ?? r.collection?.name}</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
              <li>
                <button type="button" onClick={() => go(`/help/search?q=${encodeURIComponent(q.trim())}`)} className="w-full px-4 py-2.5 text-left text-[13px] text-muted hover:text-ink">
                  See all results for “{q.trim()}”
                </button>
              </li>
            </ul>
          ) : (
            <p id={listId} className="px-4 py-4 text-sm text-muted">No articles match “{q.trim()}”. Try different words, or send us a message.</p>
          )}
        </div>
      )}
    </div>
  );
}

/* ── Pages ── */

const articleCount = (n: number) => `${n} ${n === 1 ? "article" : "articles"}`;

type TreeNode = { slug: string; name: string; icon: string | null; articles: { slug: string; title: string }[] };
type Tree = (TreeNode & { children: TreeNode[] })[];

/** Every help page: collections and their articles down the left, the page on the right (Featurebase-style). */
function HelpShell({ children, narrow }: { children: ReactNode; narrow?: boolean }) {
  return (
    <div className="mx-auto grid max-w-[88rem] gap-10 px-5 py-8 lg:grid-cols-[16rem_minmax(0,1fr)] xl:gap-16">
      <HelpNav />
      <div className={cx("min-w-0", narrow && "max-w-3xl")}>{children}</div>
    </div>
  );
}

function HelpNav() {
  const tree = useQuery({ queryKey: ["help", "tree"], queryFn: () => api.get<Tree>("/help/tree"), staleTime: 60_000 });
  const { slug } = useParams();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (!tree.data?.length) return <div className="hidden lg:block" />;
  const isOpen = (n: TreeNode) => open[n.slug] ?? (n.slug === slug || n.articles.some((a) => a.slug === slug));
  const link = (on: boolean) => cx("block rounded-md py-1.5 text-[15px] leading-snug transition-colors", on ? "font-medium text-brand" : "text-muted hover:text-ink");
  return (
    <nav aria-label="Help articles" className="hidden lg:sticky lg:top-20 lg:block lg:max-h-[calc(100dvh-6rem)] lg:self-start lg:overflow-y-auto lg:pr-2 lg:[scrollbar-width:thin]">
      {tree.data.map((c) => (
        <div key={c.slug} className="[&+&]:mt-7">
          <Link to={`/help/c/${c.slug}`} className={cx("mb-1.5 flex items-center gap-2.5 text-[15px] font-semibold", c.slug === slug ? "text-brand" : "text-ink hover:text-brand")}>
            <CollectionIcon icon={c.icon} className="size-4 shrink-0" />
            <span className="min-w-0 truncate">{c.name}</span>
          </Link>
          <ul>
            {c.articles.map((a) => (
              <li key={a.slug}>
                <Link to={`/help/a/${a.slug}`} aria-current={a.slug === slug ? "page" : undefined} className={link(a.slug === slug)}>{a.title}</Link>
              </li>
            ))}
            {c.children.map((ch) => (
              <li key={ch.slug}>
                <button
                  onClick={() => setOpen((o) => ({ ...o, [ch.slug]: !isOpen(ch) }))}
                  aria-expanded={isOpen(ch)}
                  className="flex w-full items-center gap-1.5 py-1.5 text-left text-[15px] text-muted hover:text-ink"
                >
                  <span className="min-w-0 truncate">{ch.name}</span>
                  <ChevronRight className={cx("size-3.5 shrink-0 transition-transform", isOpen(ch) && "rotate-90")} aria-hidden />
                </button>
                {isOpen(ch) && (
                  <ul className="ml-1 border-l border-line pl-3">
                    {ch.articles.map((a) => (
                      <li key={a.slug}>
                        <Link to={`/help/a/${a.slug}`} aria-current={a.slug === slug ? "page" : undefined} className={link(a.slug === slug)}>{a.title}</Link>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function HelpHome() {
  const canMessage = useMessengerReady();
  const cols = useCollections();
  const settings = usePublicSettings();
  useDocumentTitle("Help center");
  return (
    <HelpShell>
      <div className="max-w-4xl">
        <h1 className="text-3xl font-semibold tracking-[-0.025em] sm:text-[2.6rem] sm:leading-[1.1]">How can we help?</h1>
        <p className="mt-3 text-base text-muted">Search the {settings.data?.workspace.name ?? ""} help center or browse by topic.</p>
        <div className="mt-6">
          <HelpSearch autoFocus />
        </div>
        <div className="mt-10">
          {cols.isLoading ? (
            <PageLoader />
          ) : !cols.data?.length ? (
            <EmptyState icon={<BookOpen className="size-7" />} title="No articles yet" body={canMessage ? "Our help center is still being written. In the meantime, send us a message and we'll help you directly." : "Our help center is still being written. Check back soon."} action={<MessageButton />} />
          ) : (
            <CardGrid cols={2}>
              {cols.data.map((c) => (
                <PortalCard key={c.id} to={`/help/c/${c.slug}`} className="group flex h-full flex-col">
                  <span className="flex items-center gap-2.5 font-semibold tracking-[-0.01em] text-ink group-hover:text-brand">
                    <CollectionIcon icon={c.icon} className="size-4.5 shrink-0" />
                    {c.name}
                  </span>
                  {c.description && <span className="mt-2 text-[15px] leading-relaxed text-muted">{c.description}</span>}
                  <span className="mt-auto pt-4 text-[13px] text-faint">{articleCount(c.articleCount)}</span>
                </PortalCard>
              ))}
            </CardGrid>
          )}
        </div>
      </div>
    </HelpShell>
  );
}

function ArticleList({ articles }: { articles: ArticleLink[] }) {
  return (
    <PortalList>
      {articles.map((a) => (
        <PortalListItem
          key={a.slug}
          to={`/help/a/${a.slug}`}
          leading={<FileText className="size-4 shrink-0 text-faint" aria-hidden />}
          title={a.title}
          description={a.description}
        />
      ))}
    </PortalList>
  );
}

function HelpSearchPage() {
  const canMessage = useMessengerReady();
  const [params] = useSearchParams();
  const q = params.get("q") ?? "";
  useDocumentTitle(q ? `Search: ${q}` : "Search");
  const results = useQuery({ queryKey: ["help", "search", q, "page"], queryFn: () => api.get<SearchResult[]>(`/help/search${qs({ q, limit: 50 })}`), enabled: !!q });
  return (
    <>
      <HelpShell narrow>
        <div className="mb-8">
          <HelpSearch size="md" initial={q} key={q} />
        </div>
        {!q ? (
          <EmptyState icon={<Search className="size-6" />} title="Search the help center" body="Type a few words above to find articles." />
        ) : results.isLoading ? (
          <PageLoader />
        ) : results.data?.length ? (
          <PortalSection title={`Results for “${q}”`} description={`${results.data.length} ${results.data.length === 1 ? "article" : "articles"}`}>
            <ArticleList articles={results.data} />
          </PortalSection>
        ) : (
          <EmptyState icon={<Search className="size-6" />} title={`No results for “${q}”`} body={canMessage ? "Try fewer or different words, or send us a message and we'll answer directly." : "Try fewer or different words."} action={<MessageButton />} />
        )}
      </HelpShell>
    </>
  );
}

function HelpCollectionPage() {
  const canMessage = useMessengerReady();
  const { slug = "" } = useParams();
  const q = useQuery({ queryKey: ["help", "collection", slug], queryFn: () => api.get<CollectionPage>(`/help/collections/${slug}`) });
  useDocumentTitle(q.data?.collection.name);
  if (q.isLoading) return <PageLoader />;
  if (!q.data)
    return (
      <>
        <HelpShell>
          <EmptyState title="Collection not found" body="It may have been renamed or removed." action={<Link to="/help" className="text-sm font-medium text-brand underline underline-offset-2">Back to the help center</Link>} />
        </HelpShell>
      </>
    );
  const { collection, articles, children, parent } = q.data;
  return (
    <>
      <HelpShell narrow>
        <Breadcrumbs items={[{ to: "/help", label: "Help center" }, ...(parent ? [{ to: `/help/c/${parent.slug}`, label: parent.name }] : []), { label: collection.name }]} />
        <header className="mb-8 flex items-start gap-4">
          <IconTile>
            <CollectionIcon icon={collection.icon} />
          </IconTile>
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-balance">{collection.name}</h1>
            {collection.description && <p className="mt-1 text-muted">{collection.description}</p>}
            <p className="mt-2 text-[13px] text-faint">{articleCount(collection.articleCount)}</p>
          </div>
        </header>
        {children.length > 0 && (
          <CardGrid cols={2} className="mb-6">
            {children.map((c) => (
              <PortalCard key={c.id} to={`/help/c/${c.slug}`} padded={false} className="group flex items-center gap-3 px-4 py-3.5">
                <CollectionIcon icon={c.icon} className="size-4 text-brand" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-ink group-hover:text-brand">{c.name}</span>
                  <span className="block text-[13px] text-faint">{articleCount(c.articleCount)}</span>
                </span>
              </PortalCard>
            ))}
          </CardGrid>
        )}
        {articles.length ? <ArticleList articles={articles} /> : !children.length && <EmptyState icon={<FileText className="size-6" />} title="No articles here yet" body={canMessage ? "Check back soon, or send us a message." : "Check back soon."} action={<MessageButton />} />}
      </HelpShell>
    </>
  );
}

/** Adds ids to h2/h3 and returns the table of contents. */
function withHeadingIds(html: string) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const root = doc.body.firstElementChild!;
  const toc: { id: string; text: string; level: 2 | 3 }[] = [];
  const used = new Set<string>();
  root.querySelectorAll("h2, h3").forEach((h) => {
    const text = h.textContent?.trim() ?? "";
    let id = h.id || text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "section";
    while (used.has(id)) id += "-1";
    used.add(id);
    h.id = id;
    toc.push({ id, text, level: h.tagName === "H2" ? 2 : 3 });
  });
  return { html: root.innerHTML, toc };
}

function useActiveHeading(ids: string[]) {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    if (!ids.length) return;
    const els = ids.map((id) => document.getElementById(id)).filter(Boolean) as HTMLElement[];
    const obs = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: "0px 0px -70% 0px" },
    );
    els.forEach((el) => obs.observe(el));
    return () => obs.disconnect();
  }, [ids]);
  return active;
}

type Reaction = "sad" | "neutral" | "happy";
const REACTIONS: { value: Reaction; emoji: string; label: string }[] = [
  { value: "sad", emoji: "😞", label: "Disappointed" },
  { value: "neutral", emoji: "😐", label: "Neutral" },
  { value: "happy", emoji: "😃", label: "Smiley" },
];

function ArticleReactions({ slug }: { slug: string }) {
  const key = `ing-help-reaction:${slug}`;
  const [choice, setChoice] = useState<Reaction | null>(() => (localStorage.getItem(key) as Reaction | null) ?? null);
  async function pick(r: Reaction) {
    if (r === choice) return;
    const previous = choice ?? undefined;
    setChoice(r);
    localStorage.setItem(key, r);
    await api.post(`/help/articles/${slug}/reaction`, { reaction: r, previous }).catch(() => {});
  }
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <p className="text-sm font-medium text-ink-2">{choice ? "Thanks for letting us know." : "Did this answer your question?"}</p>
      <div className="flex gap-2" role="group" aria-label="Rate this article">
        {REACTIONS.map((r) => (
          <button
            key={r.value}
            type="button"
            aria-label={r.label}
            aria-pressed={choice === r.value}
            onClick={() => void pick(r.value)}
            className={cx(
              "flex size-11 items-center justify-center rounded-full text-2xl transition-[transform,opacity,filter] hover:scale-110",
              choice && choice !== r.value && "opacity-40 grayscale",
              choice === r.value && "scale-110 bg-brand/10",
            )}
          >
            {r.emoji}
          </button>
        ))}
      </div>
    </div>
  );
}

function MessageButton({ children = "Send us a message" }: { children?: ReactNode }) {
  if (!useMessengerReady()) return null;
  return (
    <Button variant="brand" onClick={openNewMessage}>
      <MessageCircle aria-hidden />
      {children}
    </Button>
  );
}

function HelpArticlePage() {
  const canMessage = useMessengerReady();
  const { slug = "" } = useParams();
  const q = useQuery({ queryKey: ["help", "article", slug], queryFn: () => api.get<ArticlePage>(`/help/articles/${slug}`), staleTime: 60_000 });
  const content = useMemo(() => (q.data ? withHeadingIds(q.data.article.html) : null), [q.data]);
  const ids = useMemo(() => content?.toc.map((t) => t.id) ?? [], [content]);
  const active = useActiveHeading(ids);
  useDocumentTitle(q.data?.article.title);

  // Scroll to a deep-linked heading once the content is in.
  useEffect(() => {
    if (content && location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  }, [content]);

  if (q.isLoading) return <PageLoader />;
  if (!q.data || !content)
    return (
      <>
        <HelpShell>
          <EmptyState title="Article not found" body="It may have been moved or unpublished." action={<Link to="/help" className="text-sm font-medium text-brand underline underline-offset-2">Search the help center</Link>} />
        </HelpShell>
      </>
    );
  const { article, related } = q.data;
  const crumbs = [
    { to: "/help", label: "Help center" },
    ...(article.parentCollection ? [{ to: `/help/c/${article.parentCollection.slug}`, label: article.parentCollection.name }] : []),
    ...(article.collection ? [{ to: `/help/c/${article.collection.slug}`, label: article.collection.name }] : []),
    { label: article.title },
  ];

  const aside = (
    <>
      {content.toc.length > 1 && (
        <nav aria-label="On this page" className="mb-8 hidden lg:block">
          <AsideBlock title="On this page">
            <ul className="space-y-1.5 border-l border-line text-[13px]">
              {content.toc.map((t) => (
                <li key={t.id}>
                  <a
                    href={`#${t.id}`}
                    className={cx(
                      "-ml-px block border-l-2 leading-snug hover:text-ink",
                      t.level === 3 ? "pl-6" : "pl-3",
                      active === t.id ? "border-brand font-medium text-brand" : "border-transparent text-muted",
                    )}
                  >
                    {t.text}
                  </a>
                </li>
              ))}
            </ul>
          </AsideBlock>
        </nav>
      )}
      {canMessage && (
        <PortalCard>
          <p className="font-semibold">Still need help?</p>
          <p className="mt-1 text-sm text-muted">Our team usually replies within a few hours.</p>
          <div className="mt-4">
            <MessageButton />
          </div>
        </PortalCard>
      )}
    </>
  );

  return (
    <>
      <HelpShell>
        <Breadcrumbs items={crumbs} />
        <PortalColumns aside={aside}>
          <article>
            {article.status === "draft" && (
              <div className="mb-6">
                <Callout tone="warning">This is a draft. Only your team can see it.</Callout>
              </div>
            )}
            <DocHeader
              title={article.title}
              description={article.description}
              meta={
                <>
                  {article.author && <Avatar name={article.author.name} src={article.author.avatarUrl} size={28} />}
                  <span>
                    {article.author && <>Written by <span className="font-medium text-ink-2">{article.author.name}</span><br className="sm:hidden" /><span className="hidden sm:inline"> · </span></>}
                    Updated {fullDate(article.updatedAt)}
                  </span>
                </>
              }
            />
            <div className="prose-ink text-[15.5px]" dangerouslySetInnerHTML={{ __html: content.html }} />

            <div className="mt-12 rounded-2xl border border-line bg-card px-5 py-6">
              <ArticleReactions slug={article.slug} />
            </div>

            {related.length > 0 && (
              <PortalSection title="Related articles" className="mt-12">
                <ArticleList articles={related} />
              </PortalSection>
            )}
          </article>
        </PortalColumns>
      </HelpShell>
    </>
  );
}

export const helpPortalRoutes: RouteObject[] = [
  { path: "help", element: <HelpHome /> },
  { path: "help/search", element: <HelpSearchPage /> },
  { path: "help/c/:slug", element: <HelpCollectionPage /> },
  { path: "help/a/:slug", element: <HelpArticlePage /> },
];
