import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { useStore } from "../store";
import { useFetch } from "../hooks";
import { ago, helpTarget, sanitize } from "../format";
import type { HelpArticle, HelpArticleRef, HelpCollection } from "../types";
import { AvatarStack, Empty, ExpandButton, Icon, Spinner, ViewHeader } from "../ui";

const unavailable = "Help articles aren't available right now. Send us a message instead and we'll help you out.";

function ArticleList({ articles }: { articles: HelpArticleRef[] }) {
  const s = useStore();
  return (
    <ul class="link-list bordered">
      {articles.map((a) => (
        <li key={a.slug}>
          <button type="button" class="link-row tall" onClick={() => s.push({ name: "article", slug: a.slug })}>
            <span class="link-row-text">
              <span class="link-row-title">{a.title}</span>
              {a.description && <span class="link-row-sub clamp-2">{a.description}</span>}
            </span>
            <Icon.chevronRight />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function Help({ focusSearch }: { focusSearch?: boolean }) {
  const s = useStore();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<HelpArticleRef[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const { data: collections, error, loading } = useFetch<HelpCollection[]>("/api/help/collections");

  useEffect(() => {
    if (focusSearch || !s.mobile) input.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setResults(null);
      setSearchError(null);
      return;
    }
    setSearching(true);
    const t = setTimeout(() => {
      api
        .get<HelpArticleRef[]>(`/api/help/search?q=${encodeURIComponent(term)}`)
        .then((r) => {
          setResults(Array.isArray(r) ? r : []);
          setSearchError(null);
        })
        .catch(() => setSearchError(unavailable))
        .finally(() => setSearching(false));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const list = Array.isArray(collections) ? collections : [];
  return (
    <div class="view">
      <ViewHeader center title="Help" onClose={s.close}>
        <label class="search-box">
          <input
            ref={input}
            type="search"
            placeholder="Search for help"
            aria-label="Search for help"
            value={q}
            onInput={(e) => setQ((e.target as HTMLInputElement).value)}
          />
          {searching ? <Spinner /> : <Icon.search />}
        </label>
      </ViewHeader>
      <div class="scroll">
        {q.trim() ? (
          searchError ? (
            <Empty title="Search isn't working right now" text={searchError} />
          ) : results === null ? (
            <div class="center-pad">
              <Spinner />
            </div>
          ) : results.length === 0 ? (
            <Empty icon={<Icon.search size={28} />} title={`No results for “${q.trim()}”`} text="Try different words, or send us a message.">
              <button type="button" class="btn-secondary" onClick={() => s.push({ name: "conversation", prefill: q.trim() })}>
                Send us a message
              </button>
            </Empty>
          ) : (
            <ArticleList articles={results} />
          )
        ) : loading ? (
          <div class="center-pad">
            <Spinner />
          </div>
        ) : error || !list.length ? (
          <Empty icon={<Icon.help size={32} />} title="No help articles yet" text={error ? unavailable : "Have a question? Send us a message."} />
        ) : (
          <>
            <p class="section-label">
              {list.length} {list.length === 1 ? "collection" : "collections"}
            </p>
            <ul class="link-list bordered">
              {list.map((c) => (
                <li key={c.id}>
                  <button type="button" class="link-row tall" onClick={() => s.push({ name: "collection", slug: c.slug, title: c.name })}>
                    <span class="link-row-text">
                      <span class="link-row-title">
                        {c.icon && !/[a-z]/i.test(c.icon) && <span class="collection-icon">{c.icon}</span>}
                        {c.name}
                      </span>
                      {c.description && <span class="link-row-sub clamp-2">{c.description}</span>}
                      <span class="link-row-meta">
                        {c.articleCount} {c.articleCount === 1 ? "article" : "articles"}
                      </span>
                    </span>
                    <Icon.chevronRight />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

type CollectionPage = {
  collection: HelpCollection;
  articles: HelpArticleRef[];
  children?: HelpCollection[];
  authors?: { name: string; avatarUrl: string | null }[];
};

const countLabel = (n: number) => `${n} ${n === 1 ? "article" : "articles"}`;

function byline(authors: { name: string }[]) {
  const first = authors[0]?.name.split(" ")[0];
  if (!first) return null;
  const rest = authors.length - 1;
  return rest ? `By ${first} and ${rest} ${rest === 1 ? "other" : "others"}` : `By ${first}`;
}

export function CollectionView({ slug, title }: { slug: string; title?: string }) {
  const s = useStore();
  const { data, error, loading } = useFetch<CollectionPage>(`/api/help/collections/${encodeURIComponent(slug)}`);
  const c = data?.collection;
  const authors = data?.authors ?? [];
  const children = (data?.children ?? []).filter((x) => x.articleCount > 0);
  return (
    <div class="view">
      <ViewHeader center title="Help" onBack={s.back} onClose={s.close} />
      <div class="scroll">
        {loading ? (
          <div class="center-pad">
            <Spinner />
          </div>
        ) : error || !c ? (
          <Empty title="This collection couldn't be loaded" text={unavailable} />
        ) : (
          <>
            <section class="coll-intro">
              <h2 class="coll-name">
                {c.icon && !/[a-z]/i.test(c.icon) && <span class="collection-icon">{c.icon}</span>}
                {c.name || title}
              </h2>
              {c.description && <p class="coll-desc">{c.description}</p>}
              <div class="coll-meta">
                <span class="coll-meta-text">
                  <span>{countLabel(c.articleCount)}</span>
                  {byline(authors) && <span>{byline(authors)}</span>}
                </span>
                <AvatarStack team={authors} size={28} />
              </div>
            </section>
            {data.articles.length > 0 && (
              <ul class="coll-articles">
                {data.articles.map((a) => (
                  <li key={a.slug}>
                    <button type="button" class="coll-article" onClick={() => s.push({ name: "article", slug: a.slug })}>
                      <span>{a.title}</span>
                      <Icon.chevronRight />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {children.length > 0 && (
              <ul class="coll-children">
                {children.map((x) => (
                  <li key={x.id}>
                    <button type="button" class="coll-child" onClick={() => s.push({ name: "collection", slug: x.slug, title: x.name })}>
                      <span class="link-row-text">
                        <span class="link-row-title">{x.name}</span>
                        {x.description && <span class="link-row-sub clamp-2">{x.description}</span>}
                        <span class="link-row-meta">{countLabel(x.articleCount)}</span>
                      </span>
                      <Icon.chevronRight />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {!data.articles.length && !children.length && <Empty title="No articles in this collection yet" />}
          </>
        )}
      </div>
    </div>
  );
}

const REACTIONS = [
  { value: "sad", emoji: "😞", label: "No" },
  { value: "neutral", emoji: "😐", label: "Somewhat" },
  { value: "happy", emoji: "😃", label: "Yes" },
] as const;

export function ArticleView({ slug }: { slug: string }) {
  const s = useStore();
  const { data, error, loading } = useFetch<{ article: HelpArticle }>(`/api/help/articles/${encodeURIComponent(slug)}`);
  const [reaction, setReaction] = useState<string | null>(null);
  const a = data?.article;

  /** Links to other help articles and collections open here; in-page anchors scroll; the rest open a new tab. */
  function openInPlace(e: MouseEvent) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = (e.target as Element).closest?.("a[href]");
    const href = link?.getAttribute("href");
    if (!link || !href) return;
    if (href.startsWith("#")) {
      e.preventDefault();
      const id = decodeURIComponent(href.slice(1));
      (e.currentTarget as HTMLElement).querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const t = helpTarget(href, s.boot.settings.links);
    if (!t) return;
    e.preventDefault();
    if (t.kind === "article") {
      if (t.slug !== slug) s.push({ name: "article", slug: t.slug });
    } else s.push({ name: "collection", slug: t.slug });
  }

  function react(value: string) {
    setReaction(value);
    api.post(`/api/help/articles/${encodeURIComponent(slug)}/reaction`, { reaction: value }).catch(() => {});
  }

  return (
    <div class="view">
      <ViewHeader
        title={a?.collection?.name ?? ""}
        onBack={s.canGoBack ? s.back : () => s.setTab("help")}
        onClose={s.close}
        actions={s.expandable && <ExpandButton expanded={s.expanded} onToggle={s.toggleExpanded} />}
      />
      <div class="scroll">
        {loading ? (
          <div class="center-pad">
            <Spinner />
          </div>
        ) : error || !a ? (
          <Empty title="This article couldn't be loaded" text={error === "Not found" ? "It may have been moved or unpublished." : unavailable} />
        ) : (
          <article class="article">
            <h1>{a.title}</h1>
            {a.description && <p class="article-desc">{a.description}</p>}
            {a.updatedAt && <p class="article-meta">Updated {ago(a.updatedAt)}</p>}
            <div class="prose" onClick={openInPlace} dangerouslySetInnerHTML={{ __html: sanitize(a.html ?? "") }} />
            <div class="reactions">
              {reaction ? (
                <p class="reactions-title">Thanks for letting us know</p>
              ) : (
                <>
                  <p class="reactions-title">Did this answer your question?</p>
                  <div class="reaction-row">
                    {REACTIONS.map((r) => (
                      <button key={r.value} type="button" class="reaction" aria-label={r.label} title={r.label} onClick={() => react(r.value)}>
                        {r.emoji}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {reaction && reaction !== "happy" && (
                <button type="button" class="btn-secondary" onClick={() => s.push({ name: "conversation" })}>
                  Send us a message
                </button>
              )}
            </div>
          </article>
        )}
      </div>
    </div>
  );
}
