import { Hono } from "hono";
import { z } from "zod";
import { sql, type SQL } from "drizzle-orm";
import { db } from "../db/index.js";
import { type AppEnv, requireUser } from "../lib/auth.js";
import { getSetting } from "../lib/settings.js";

/**
 * Reports (Intercom Reports / Quackback Analytics): SQL aggregates over the
 * inbox, team, feedback and help center. Spam is excluded everywhere. Days and
 * hours are bucketed in the workspace timezone.
 */
export const reportsRoutes = new Hono<AppEnv>();
reportsRoutes.use("*", requireUser);

const rangeQuery = z.object({
  days: z.coerce.number().int().refine((n) => [7, 30, 90].includes(n), "Pick 7, 30 or 90 days").default(30),
  teammate: z.string().trim().max(64).optional().or(z.literal("").transform(() => undefined)),
});

async function workspaceTimezone() {
  const tz = (await getSetting("workspace")).timezone || "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

type Range = { tz: string; days: number; from: Date; to: Date; prevFrom: Date; startDay: string };

/** The last `days` calendar days in the workspace timezone, today included, plus the period before it. */
async function resolveRange(days: number): Promise<Range> {
  const tz = await workspaceTimezone();
  const [row] = await db.execute<{ from: string; start_day: string }>(
    sql`select (((now() at time zone ${tz})::date - ${days - 1}::int)::timestamp at time zone ${tz}) as "from", ((now() at time zone ${tz})::date - ${days - 1}::int)::text as start_day`,
  );
  const from = new Date(row.from);
  return { tz, days, from, to: new Date(), prevFrom: new Date(from.getTime() - days * 86400_000), startDay: row.start_day };
}

/** Timestamps go to postgres as ISO strings (raw `sql` params aren't serialized from Date). */
const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;
const num = (v: unknown) => (v == null ? null : Number(v));
const int = (v: unknown) => Number(v ?? 0);

/* ───────────── Inbox ───────────── */

async function inboxSummary(from: Date, to: Date, teammate: string | undefined) {
  const byTeammate = teammate ? sql`and c.assignee_id = ${teammate}` : sql``;
  const [r] = await db.execute<Record<string, unknown>>(sql`
    select
      (select count(*) from conversations c where not c.spam and c.created_at >= ${ts(from)} and c.created_at < ${ts(to)} ${byTeammate}) as new_conversations,
      (select count(*) from conversations c where not c.spam and c.status = 'closed' and c.closed_at >= ${ts(from)} and c.closed_at < ${ts(to)} ${byTeammate}) as closed,
      (select percentile_cont(0.5) within group (order by extract(epoch from (c.first_response_at - c.created_at)))
         from conversations c
         where not c.spam and c.created_by_user_id is null and c.first_response_at is not null and c.created_at >= ${ts(from)} and c.created_at < ${ts(to)} ${byTeammate}) as median_first_response,
      (select percentile_cont(0.5) within group (order by extract(epoch from (c.closed_at - c.created_at)))
         from conversations c
         where not c.spam and c.status = 'closed' and c.closed_at >= ${ts(from)} and c.closed_at < ${ts(to)} ${byTeammate}) as median_time_to_close,
      (select count(*) from messages m join conversations c on c.id = m.conversation_id
         where not c.spam and m.author_type = 'agent' and not m.is_note and m.created_at >= ${ts(from)} and m.created_at < ${ts(to)}
         ${teammate ? sql`and m.author_user_id = ${teammate}` : sql``}) as replies_sent,
      (select avg(c.rating) from conversations c where not c.spam and c.rating is not null and coalesce(c.closed_at, c.created_at) >= ${ts(from)} and coalesce(c.closed_at, c.created_at) < ${ts(to)} ${byTeammate}) as csat_avg,
      (select count(*) from conversations c where not c.spam and c.rating is not null and coalesce(c.closed_at, c.created_at) >= ${ts(from)} and coalesce(c.closed_at, c.created_at) < ${ts(to)} ${byTeammate}) as csat_count
  `);
  return {
    newConversations: int(r.new_conversations),
    closed: int(r.closed),
    medianFirstResponseSec: num(r.median_first_response),
    medianTimeToCloseSec: num(r.median_time_to_close),
    repliesSent: int(r.replies_sent),
    csatAverage: num(r.csat_avg),
    csatCount: int(r.csat_count),
  };
}

reportsRoutes.get("/inbox", async (c) => {
  const p = rangeQuery.parse(c.req.query());
  const range = await resolveRange(p.days);
  const { tz, from, to } = range;
  const byTeammate: SQL = p.teammate ? sql`and c.assignee_id = ${p.teammate}` : sql``;
  const local = (col: SQL) => sql`(${col} at time zone ${tz})`;

  const [summary, previous, daily, ratings, heatmap, tickets, tags] = await Promise.all([
    inboxSummary(from, to, p.teammate),
    inboxSummary(range.prevFrom, from, p.teammate),
    db.execute<{ day: string; chat: string; email: string; portal: string; closed: string }>(sql`
      with days as (select generate_series(${range.startDay}::date, ${range.startDay}::date + ${p.days - 1}::int, interval '1 day')::date as day),
      created as (
        select ${local(sql`c.created_at`)}::date as day, c.channel from conversations c
        where not c.spam and c.created_at >= ${ts(from)} and c.created_at < ${ts(to)} ${byTeammate}
      ),
      closed as (
        select ${local(sql`c.closed_at`)}::date as day from conversations c
        where not c.spam and c.status = 'closed' and c.closed_at >= ${ts(from)} and c.closed_at < ${ts(to)} ${byTeammate}
      )
      select d.day::text as day,
        (select count(*) from created x where x.day = d.day and x.channel = 'chat') as chat,
        (select count(*) from created x where x.day = d.day and x.channel = 'email') as email,
        (select count(*) from created x where x.day = d.day and x.channel = 'portal') as portal,
        (select count(*) from closed x where x.day = d.day) as closed
      from days d order by d.day
    `),
    db.execute<{ rating: number; n: string }>(sql`
      select c.rating, count(*) as n from conversations c
      where not c.spam and c.rating between 1 and 5 and coalesce(c.closed_at, c.created_at) >= ${ts(from)} and coalesce(c.closed_at, c.created_at) < ${ts(to)} ${byTeammate}
      group by c.rating
    `),
    db.execute<{ dow: number; hour: number; n: string }>(sql`
      select (extract(isodow from ${local(sql`c.created_at`)})::int - 1) as dow, extract(hour from ${local(sql`c.created_at`)})::int as hour, count(*) as n
      from conversations c
      where not c.spam and c.created_by_user_id is null and c.created_at >= ${ts(from)} and c.created_at < ${ts(to)} ${byTeammate}
      group by 1, 2
    `),
    db.execute<{ state: string; n: string }>(sql`
      select c.ticket_state as state, count(*) as n from conversations c
      where not c.spam and c.ticket_type_id is not null and c.ticket_created_at >= ${ts(from)} and c.ticket_created_at < ${ts(to)} ${byTeammate}
      group by c.ticket_state
    `),
    db.execute<{ id: string; name: string; color: string; n: string }>(sql`
      select t.id, t.name, t.color, count(*) as n from conversation_tags ct
      join tags t on t.id = ct.tag_id
      join conversations c on c.id = ct.conversation_id
      where not c.spam and c.created_at >= ${ts(from)} and c.created_at < ${ts(to)} ${byTeammate}
      group by t.id, t.name, t.color order by n desc, t.name limit 8
    `),
  ]);

  const dist = [1, 2, 3, 4, 5].map((rating) => ({ rating, count: int(ratings.find((r) => Number(r.rating) === rating)?.n) }));
  return c.json({
    range: { days: p.days, from, to, timezone: tz, teammate: p.teammate ?? null },
    summary,
    previous,
    daily: daily.map((d) => ({ day: d.day, chat: int(d.chat), email: int(d.email), portal: int(d.portal), closed: int(d.closed) })),
    csat: { average: summary.csatAverage, count: summary.csatCount, distribution: dist },
    heatmap: heatmap.map((h) => ({ dow: Number(h.dow), hour: Number(h.hour), count: int(h.n) })),
    ticketsByState: ["submitted", "in_progress", "waiting_on_customer", "resolved"].map((state) => ({ state, count: int(tickets.find((t) => t.state === state)?.n) })),
    topTags: tags.map((t) => ({ id: t.id, name: t.name, color: t.color, count: int(t.n) })),
  });
});

/* ───────────── Teammates ───────────── */

reportsRoutes.get("/team", async (c) => {
  const p = rangeQuery.parse(c.req.query());
  const { from, to } = await resolveRange(p.days);
  const rows = await db.execute<Record<string, unknown>>(sql`
    select u.id, u.name, u.avatar_url, u.away,
      (select count(*) from messages m join conversations c on c.id = m.conversation_id
         where not c.spam and m.author_user_id = u.id and m.author_type = 'agent' and not m.is_note and m.created_at >= ${ts(from)} and m.created_at < ${ts(to)}) as replies,
      (select count(*) from messages m join conversations c on c.id = m.conversation_id
         where not c.spam and m.author_user_id = u.id and m.author_type = 'agent' and m.is_note and m.created_at >= ${ts(from)} and m.created_at < ${ts(to)}) as notes,
      (select count(*) from messages m join conversations c on c.id = m.conversation_id
         where not c.spam and m.author_user_id = u.id and m.author_type = 'system' and m.event->>'kind' = 'closed' and m.created_at >= ${ts(from)} and m.created_at < ${ts(to)}) as closed,
      (select percentile_cont(0.5) within group (order by extract(epoch from (c.first_response_at - c.created_at)))
         from conversations c
         where not c.spam and c.assignee_id = u.id and c.created_by_user_id is null and c.first_response_at is not null and c.created_at >= ${ts(from)} and c.created_at < ${ts(to)}) as median_first_response,
      (select avg(c.rating) from conversations c
         where not c.spam and c.assignee_id = u.id and c.rating is not null and coalesce(c.closed_at, c.created_at) >= ${ts(from)} and coalesce(c.closed_at, c.created_at) < ${ts(to)}) as csat,
      (select count(*) from conversations c where not c.spam and c.assignee_id = u.id and c.status = 'open') as open_now
    from users u
    order by u.name
  `);
  return c.json({
    teammates: rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      avatarUrl: (r.avatar_url as string | null) ?? null,
      away: Boolean(r.away),
      replies: int(r.replies),
      notes: int(r.notes),
      closed: int(r.closed),
      medianFirstResponseSec: num(r.median_first_response),
      csat: num(r.csat),
      openNow: int(r.open_now),
    })),
  });
});

/* ───────────── Feedback + help snapshot ───────────── */

reportsRoutes.get("/feedback", async (c) => {
  const p = rangeQuery.parse(c.req.query());
  const range = await resolveRange(p.days);
  const { tz, from, to } = range;
  const [daily, totals, articles] = await Promise.all([
    db.execute<{ day: string; posts: string; votes: string }>(sql`
      with days as (select generate_series(${range.startDay}::date, ${range.startDay}::date + ${p.days - 1}::int, interval '1 day')::date as day)
      select d.day::text as day,
        (select count(*) from posts x where (x.created_at at time zone ${tz})::date = d.day and x.created_at >= ${ts(from)} and x.merged_into_id is null) as posts,
        (select count(*) from post_votes v where (v.created_at at time zone ${tz})::date = d.day and v.created_at >= ${ts(from)}) as votes
      from days d order by d.day
    `),
    db.execute<Record<string, unknown>>(sql`
      select
        (select count(*) from posts where created_at >= ${ts(from)} and created_at < ${ts(to)} and merged_into_id is null) as posts,
        (select count(*) from post_votes where created_at >= ${ts(from)} and created_at < ${ts(to)}) as votes,
        (select count(*) from post_comments where created_at >= ${ts(from)} and created_at < ${ts(to)} and not is_internal) as comments,
        (select coalesce(sum(views), 0) from help_articles) as article_views,
        (select count(*) from help_articles where status = 'published') as published_articles
    `),
    db.execute<Record<string, unknown>>(sql`
      select id, slug, title, views, reactions_sad, reactions_neutral, reactions_happy
      from help_articles where status = 'published' order by views desc, title limit 6
    `),
  ]);
  const t = totals[0];
  return c.json({
    range: { days: p.days, from, to, timezone: tz },
    daily: daily.map((d) => ({ day: d.day, posts: int(d.posts), votes: int(d.votes) })),
    totals: { posts: int(t.posts), votes: int(t.votes), comments: int(t.comments), articleViews: int(t.article_views), publishedArticles: int(t.published_articles) },
    topArticles: articles.map((a) => ({
      id: String(a.id),
      slug: String(a.slug),
      title: String(a.title),
      views: int(a.views),
      reactions: { sad: int(a.reactions_sad), neutral: int(a.reactions_neutral), happy: int(a.reactions_happy) },
    })),
  });
});
