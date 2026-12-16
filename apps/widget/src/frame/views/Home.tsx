import { useEffect, useMemo, useRef } from "preact/hooks";
import { useStore } from "../store";
import { backdropText, paintBackdrop, readBackdrop, type Backdrop } from "../../backdrop";
import { useFetch, useTick } from "../hooks";
import { ago, plainText, replyTimeShort } from "../format";
import type { HelpArticleRef, HelpCollection, NewsEntry } from "../types";
import { AiAvatar, Avatar, AvatarStack, Icon } from "../ui";
import { CreateTicketCard, RecentTicketsCard } from "./Tickets";
import { StatusCard, ongoing, useStatusSummary } from "./Status";
import { FeedbackCard } from "./Feedback";

/**
 * Fills in the greeting: {first_name} and {name}, each with an optional fallback for visitors whose
 * name isn't known ({first_name|there}). Greetings written before placeholders existed still
 * swap "there" for the first name.
 */
export function greeting(title: string, name: string | null) {
  const full = name?.trim() || "";
  const first = full.split(/\s+/)[0] ?? "";
  const placeholder = /\{\s*(first_name|name)\s*(?:\|([^}]*))?\}/gi;
  if (placeholder.test(title))
    return title
      .replace(placeholder, (_, key: string, fallback = "") => (key.toLowerCase() === "name" ? full : first) || fallback.trim())
      // An empty placeholder ("Welcome back, {first_name}.") shouldn't leave ", ." behind.
      .replace(/[,\s]+([.!?])/g, "$1")
      .replace(/\s{2,}/g, " ")
      .trim();
  if (!first) return title;
  return /\bthere\b/i.test(title) ? title.replace(/\bthere\b/i, first) : title;
}

/** The header background (solid, gradient, pattern, image or animated; see backdrop/). */
function HomeBackground({ settings, color, dark }: { settings: ReturnType<typeof readBackdrop>; color: string; dark: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  const painter = useRef<Backdrop | null>(null);
  useEffect(() => {
    if (!el.current) return;
    if (painter.current) painter.current.update(settings, color, dark);
    else painter.current = paintBackdrop(el.current, settings, color, dark);
  }, [settings, color, dark]);
  useEffect(() => () => { painter.current?.destroy(); painter.current = null; }, []);
  return <div ref={el} class="home-bg" data-fade={settings.fade ? "1" : "0"} aria-hidden="true" />;
}

export function Home() {
  const s = useStore();
  useTick();
  const { settings, team } = s.boot;
  const bg = useMemo(() => readBackdrop(settings.background), [settings.background]);
  const text = backdropText(bg, settings.color, s.dark);
  const status = useStatusSummary(settings.showStatus);
  // Something's down: lead with it, so people see it before writing in.
  const incidentFirst = ongoing(status).length > 0;
  const recent = s.conversations?.find((c) => c.unreadCount > 0 || Date.now() - new Date(c.lastMessageAt).getTime() < 7 * 86400_000);

  return (
    <div class="scroll home">
      <div class={`home-head text-${text}`}>
        <HomeBackground settings={bg} color={settings.color} dark={s.dark} />
        <div class="home-brand">
          {settings.workspace.logoUrl ? (
            <img class="home-logo" src={settings.workspace.logoUrl} alt={settings.workspace.name} />
          ) : (
            <span class="home-name">{settings.workspace.name}</span>
          )}
          <span class="home-brand-right">
            {settings.showTeam && <AvatarStack team={team} size={40} ring="var(--c-dark)" />}
            <button type="button" class="icon-btn on-color" onClick={s.close} aria-label="Close messenger">
              <Icon.close size={22} />
            </button>
          </span>
        </div>
        <h1 class="home-greeting">
          <span class="faded">{greeting(settings.greetingTitle, s.contact.name)}</span>
          <span>{settings.greetingSubtitle}</span>
        </h1>
      </div>

      <div class="home-cards">
        {status && incidentFirst && <StatusCard summary={status} />}
        {recent && (
          <button type="button" class="card card-link recent" onClick={() => s.push({ name: "conversation", id: recent.id })}>
            <span class="card-label">Recent message</span>
            <span class="recent-row">
              {recent.agent ? (
                <Avatar name={recent.agent.name} url={recent.agent.avatarUrl} size={36} />
              ) : recent.aiState === "active" && settings.aiAgent ? (
                <AiAvatar name={settings.aiAgent.name} url={settings.aiAgent.avatarUrl} size={36} />
              ) : (
                <AvatarStack team={team.slice(0, 1)} size={36} />
              )}
              <span class="recent-text">
                <span class={`recent-preview${recent.unreadCount ? " unread" : ""}`}>
                  {plainText(recent.lastMessage.body) || (recent.lastMessage.attachments[0] ? `📎 ${recent.lastMessage.attachments[0].filename}` : "")}
                </span>
                <span class="recent-meta">
                  {recent.lastMessage.author.type === "contact" ? "You" : recent.lastMessage.author.type === "system" ? settings.workspace.name : recent.lastMessage.author.name} · {ago(recent.lastMessageAt)}
                </span>
              </span>
              {recent.unreadCount > 0 ? <span class="dot" aria-label="Unread" /> : <Icon.chevronRight />}
            </span>
          </button>
        )}

        <RecentTicketsCard />

        <button type="button" class="card card-link send-card" onClick={() => s.push({ name: "conversation" })}>
          <span class="send-card-text">
            <span class="card-title">Send us a message</span>
            <span class="card-sub">{replyTimeShort(settings.replyTime, settings.replyTimeCustom)}</span>
          </span>
          <span class="send-card-icon">
            <Icon.sendFilled />
          </span>
        </button>

        {s.boot.tickets?.enabled && <CreateTicketCard types={s.boot.tickets.types} />}

        {settings.showHelp && <HelpCard />}
        {settings.showFeedback && <FeedbackCard />}
        {settings.showNews && <NewsCard />}
        {status && !incidentFirst && <StatusCard summary={status} />}
      </div>
    </div>
  );
}

function HelpCard() {
  const s = useStore();
  // If the help center is unavailable the card still offers search, which fails gracefully.
  const { data: collections } = useFetch<HelpCollection[]>("/api/help/collections");
  const first = Array.isArray(collections) ? collections.find((c) => c.articleCount > 0) : undefined;
  const { data: col } = useFetch<{ articles: HelpArticleRef[] }>(first ? `/api/help/collections/${encodeURIComponent(first.slug)}` : null);
  const articles = col?.articles?.slice(0, 4) ?? [];
  return (
    <div class="card help-card">
      <button type="button" class="help-search" onClick={() => s.setTab("help")} aria-label="Search for help">
        <span>Search for help</span>
        <Icon.search />
      </button>
      {articles.length > 0 && (
        <ul class="link-list">
          {articles.map((a) => (
            <li key={a.slug}>
              <button
                type="button"
                class="link-row"
                onClick={() => {
                  s.setTab("help");
                  s.push({ name: "article", slug: a.slug });
                }}
              >
                <span>{a.title}</span>
                <Icon.chevronRight />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewsCard() {
  const s = useStore();
  const { data } = useFetch<{ entries: NewsEntry[] }>("/api/changelog?limit=10");
  const entry = data?.entries?.[0];
  if (!entry) return null;
  return (
    <button
      type="button"
      class="card card-link news-card"
      onClick={() => {
        s.setTab("news");
        s.push({ name: "entry", slug: entry.slug });
      }}
    >
      {entry.coverImageUrl && <img class="news-card-cover" src={entry.coverImageUrl} alt="" loading="lazy" />}
      <span class="news-card-body">
        <span class="card-label">Latest news</span>
        <span class="card-title">{entry.title}</span>
        {entry.excerpt && <span class="card-sub clamp-2">{entry.excerpt}</span>}
      </span>
    </button>
  );
}
