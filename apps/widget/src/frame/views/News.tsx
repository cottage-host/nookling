import { useStore } from "../store";
import { useFetch } from "../hooks";
import { longDate, sanitize } from "../format";
import type { NewsEntry } from "../types";
import { AvatarStack, Empty, ExpandButton, Icon, Spinner, ViewHeader } from "../ui";

const LIST = "/api/changelog?limit=10";

export function News() {
  const s = useStore();
  const { data, error, loading } = useFetch<{ entries: NewsEntry[] }>(LIST);
  const entries = data?.entries ?? [];
  return (
    <div class="view">
      <ViewHeader center title="News" onClose={s.close} />
      <div class="scroll news-list">
        {loading ? (
          <div class="center-pad">
            <Spinner />
          </div>
        ) : error || !entries.length ? (
          <Empty icon={<Icon.news size={32} />} title="No news yet" text={error ? "News isn't available right now." : "Product updates will show up here."} />
        ) : (
          <>
            <div class="news-head">
              <span>
                <span class="news-head-title">Latest</span>
                <br />
                <span class="news-head-sub">From Team {s.boot.settings.workspace.name}</span>
              </span>
              {s.boot.settings.showTeam && <AvatarStack team={s.boot.team} size={40} />}
            </div>
            {entries.map((e) => (
              <button key={e.slug} type="button" class="card card-link news-item" onClick={() => s.push({ name: "entry", slug: e.slug })}>
                {e.coverImageUrl && <img class="news-card-cover" src={e.coverImageUrl} alt="" loading="lazy" />}
                <span class="news-card-body">
                  {e.categories?.length > 0 && (
                    <span class="chips">
                      {e.categories.map((c) => (
                        <span key={c} class="chip">
                          {c}
                        </span>
                      ))}
                    </span>
                  )}
                  <span class="news-item-row">
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span class="card-title">{e.title}</span>
                      {e.excerpt && <span class="card-sub clamp-2">{e.excerpt}</span>}
                      <span class="news-date">{longDate(e.publishedAt)}</span>
                    </span>
                    <Icon.chevronRight />
                  </span>
                </span>
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

export function EntryView({ slug }: { slug: string }) {
  const s = useStore();
  // Entries come from the list endpoint (the messenger only shows recent ones).
  const { data, error, loading } = useFetch<{ entries: NewsEntry[] }>(LIST);
  const e = data?.entries?.find((x) => x.slug === slug);
  return (
    <div class="view">
      <ViewHeader
        title=""
        onBack={s.canGoBack ? s.back : () => s.setTab("news")}
        onClose={s.close}
        actions={s.expandable && <ExpandButton expanded={s.expanded} onToggle={s.toggleExpanded} />}
      />
      <div class="scroll">
        {loading ? (
          <div class="center-pad">
            <Spinner />
          </div>
        ) : error || !e ? (
          <Empty title="This update couldn't be loaded" text="It may have been unpublished." />
        ) : (
          <article class="article">
            {e.coverImageUrl && <img class="entry-cover" src={e.coverImageUrl} alt="" />}
            {e.categories?.length > 0 && (
              <span class="chips">
                {e.categories.map((c) => (
                  <span key={c} class="chip">
                    {c}
                  </span>
                ))}
              </span>
            )}
            <h1>{e.title}</h1>
            <p class="article-meta">{longDate(e.publishedAt)}</p>
            <div class="prose" dangerouslySetInnerHTML={{ __html: sanitize(e.html ?? "") }} />
            <a class="btn-secondary block" href={`/changelog/${encodeURIComponent(e.slug)}`} target="_blank" rel="noopener noreferrer">
              View on our changelog <Icon.external />
            </a>
          </article>
        )}
      </div>
    </div>
  );
}
