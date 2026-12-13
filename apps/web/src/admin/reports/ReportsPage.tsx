import type { ReactNode } from "react";
import { Link, useNavigate, useSearchParams, type RouteObject } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { BookOpen, CalendarDays, MessagesSquare, Star, UserRound, Users } from "lucide-react";
import { api, qs } from "@/lib/api";
import {
  Callout, Card, CellTitle, FilterChip, ModuleLayout, Panel, PanelBody, PanelHeader, ResultsBar, StatCard, SubNav, SubNavItem, Table, Td, Th, Tr,
} from "@/components/kit";
import { Avatar, Menu, MenuItem, PageLoader, cx } from "@/components/ui";
import { TICKET_STATES, useTeam } from "../inbox/hooks";
import { BarList, DailyBars, Heatmap, Legend, SERIES, TableView } from "./charts";

type Summary = {
  newConversations: number;
  closed: number;
  medianFirstResponseSec: number | null;
  medianTimeToCloseSec: number | null;
  repliesSent: number;
  csatAverage: number | null;
  csatCount: number;
};
type InboxReport = {
  range: { days: number; from: string; to: string; timezone: string; teammate: string | null };
  summary: Summary;
  previous: Summary;
  daily: { day: string; chat: number; email: number; portal: number; closed: number }[];
  csat: { average: number | null; count: number; distribution: { rating: number; count: number }[] };
  heatmap: { dow: number; hour: number; count: number }[];
  ticketsByState: { state: string; count: number }[];
  topTags: { id: string; name: string; color: string; count: number }[];
};
type TeamReport = {
  teammates: { id: string; name: string; avatarUrl: string | null; away: boolean; replies: number; notes: number; closed: number; medianFirstResponseSec: number | null; csat: number | null; openNow: number }[];
};
type FeedbackReport = {
  daily: { day: string; posts: number; votes: number }[];
  totals: { posts: number; votes: number; comments: number; articleViews: number; publishedArticles: number };
  topArticles: { id: string; slug: string; title: string; views: number; reactions: { sad: number; neutral: number; happy: number } }[];
};

const RANGES = [7, 30, 90] as const;
const CHANNELS = [
  { key: "chat", label: "Chat", color: SERIES[0] },
  { key: "email", label: "Email", color: SERIES[1] },
  { key: "portal", label: "Portal", color: SERIES[2] },
];

/** 42s · 14m · 3h 20m · 2d 4h */
export function duration(sec: number | null | undefined) {
  if (sec == null) return "—";
  const s = Math.round(sec);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${m % 60 ? ` ${m % 60}m` : ""}`;
  const d = Math.floor(h / 24);
  return `${d}d${h % 24 ? ` ${h % 24}h` : ""}`;
}

function delta(cur: number | null, prev: number | null, opts: { lowerIsBetter?: boolean; days: number; kind?: "time" }) {
  if (cur == null || prev == null || prev === 0) return <span className="text-faint">No earlier data</span>;
  const pct = Math.round(((cur - prev) / prev) * 100);
  if (pct === 0) return <span>Same as the previous {opts.days} days</span>;
  const word = opts.kind === "time" ? (pct < 0 ? "faster" : "slower") : pct > 0 ? "up" : "down";
  return (
    <span>
      {Math.abs(pct)}% {word} vs previous {opts.days} days
    </span>
  );
}

/* ── Shared shell: sub-nav, header with the date range, scoped params ── */

function useReportParams() {
  const [params, setParams] = useSearchParams();
  const days = (RANGES as readonly number[]).includes(Number(params.get("days"))) ? Number(params.get("days")) : 30;
  const teammate = params.get("teammate") ?? "";
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  return { params, days, teammate, set };
}

function ReportsNav() {
  const { params } = useReportParams();
  // Keep the chosen range (and teammate) when switching report pages.
  const to = (path: string) => {
    const s = params.toString();
    return `${path}${s ? `?${s}` : ""}`;
  };
  return (
    <SubNav title="Reports">
      <SubNavItem to={to("/admin/reports")} end icon={<MessagesSquare />} label="Conversations" />
      <SubNavItem to={to("/admin/reports/team")} icon={<Users />} label="Teammates" />
      <SubNavItem to={to("/admin/reports/feedback")} icon={<BookOpen />} label="Feedback and help center" />
    </SubNav>
  );
}

function DateRangeChip() {
  const { days, set } = useReportParams();
  return (
    <Menu
      align="right"
      trigger={(t) => <FilterChip icon={<CalendarDays />} label="Date range" value={`Last ${days} days`} onClick={t} aria-label={`Date range: last ${days} days`} />}
    >
      {(close) =>
        RANGES.map((d) => (
          <MenuItem key={d} active={days === d} onClick={() => { close(); set("days", d === 30 ? "" : String(d)); }}>
            Last {d} days
          </MenuItem>
        ))
      }
    </Menu>
  );
}

function ReportShell({ title, subtitle, actions, children }: { title: string; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <ModuleLayout id="reports" nav={<ReportsNav />}>
      <Panel className="flex-1">
        <PanelHeader
          title={title}
          subtitle={subtitle}
          actions={
            <>
              {actions}
              <DateRangeChip />
            </>
          }
        />
        {children}
      </Panel>
    </ModuleLayout>
  );
}

function LoadError({ error }: { error: unknown }) {
  return (
    <div className="px-6 py-5">
      <Callout tone="danger" title="Couldn't load this report">
        {(error as Error)?.message} Reload the page to try again.
      </Callout>
    </div>
  );
}

const statGrid = "grid grid-cols-2 gap-3 md:grid-cols-3";

/* ── Conversations ── */

export function ReportsPage() {
  const { days, teammate, set } = useReportParams();
  const team = useTeam();
  const inbox = useQuery({ queryKey: ["reports", "inbox", days, teammate], queryFn: () => api.get<InboxReport>(`/reports/inbox${qs({ days, teammate })}`), placeholderData: keepPreviousData });

  const r = inbox.data;
  const who = teammate ? team.data?.find((u) => u.id === teammate)?.name : null;
  const scope = who ? `assigned to ${who}` : "across the team";

  return (
    <ReportShell
      title="Conversations"
      subtitle={`How your inbox is doing. Spam is left out.${r ? ` Times in ${r.range.timezone}.` : ""}`}
      actions={
        <Menu
          align="right"
          panelClassName="max-h-80 overflow-y-auto"
          trigger={(t) => <FilterChip icon={<UserRound />} label="Teammate" value={teammate ? (who ?? "…") : undefined} onClear={() => set("teammate", "")} onClick={t} />}
        >
          {(close) => (
            <>
              <MenuItem active={!teammate} onClick={() => { close(); set("teammate", ""); }}>Everyone</MenuItem>
              {team.data?.map((u) => (
                <MenuItem key={u.id} active={teammate === u.id} onClick={() => { close(); set("teammate", u.id); }}>
                  <Avatar name={u.name} src={u.avatarUrl} size={20} /> {u.name}
                </MenuItem>
              ))}
            </>
          )}
        </Menu>
      }
    >
      <PanelBody padded width="wide">
        {!r ? (
          inbox.isError ? <LoadError error={inbox.error} /> : <PageLoader />
        ) : (
          <div className={cx("space-y-5 transition-opacity", inbox.isPlaceholderData && "opacity-60")}>
            <div className={cx(statGrid, "xl:grid-cols-6")}>
              <StatCard label="New conversations" value={r.summary.newConversations} hint={delta(r.summary.newConversations, r.previous.newConversations, { days })} />
              <div className="grid" title="Time from a customer starting a conversation to the first teammate reply (conversations your team started are left out).">
                <StatCard
                  label="Median first response"
                  value={duration(r.summary.medianFirstResponseSec)}
                  hint={delta(r.summary.medianFirstResponseSec, r.previous.medianFirstResponseSec, { days, kind: "time" })}
                />
              </div>
              <StatCard label="Median time to close" value={duration(r.summary.medianTimeToCloseSec)} hint={delta(r.summary.medianTimeToCloseSec, r.previous.medianTimeToCloseSec, { days, kind: "time" })} />
              <StatCard label="Conversations closed" value={r.summary.closed} hint={delta(r.summary.closed, r.previous.closed, { days })} />
              <StatCard
                label="Customer satisfaction"
                value={r.summary.csatAverage == null ? "—" : `${r.summary.csatAverage.toFixed(1)} / 5`}
                hint={`${r.summary.csatCount} rating${r.summary.csatCount === 1 ? "" : "s"}`}
              />
              <StatCard label="Replies sent" value={r.summary.repliesSent} hint={delta(r.summary.repliesSent, r.previous.repliesSent, { days })} />
            </div>

            <Card
              title="New conversations per day"
              description={`By channel, ${scope}.`}
              actions={<Legend items={CHANNELS.map((c) => ({ label: c.label, color: c.color }))} />}
            >
              <DailyBars title="New conversations per day by channel" data={r.daily} series={CHANNELS} yLabel="Conversations" />
              <TableView columns={["Day", "Chat", "Email", "Portal", "Total"]} rows={r.daily.map((d) => [d.day, d.chat, d.email, d.portal, d.chat + d.email + d.portal])} />
            </Card>

            <div className="grid gap-5 lg:grid-cols-2">
              <Card title="Conversations closed per day" description={`Closed ${scope}.`}>
                <DailyBars title="Conversations closed per day" data={r.daily} series={[{ key: "closed", label: "Closed", color: SERIES[0] }]} yLabel="Closed" height={200} />
                <TableView columns={["Day", "Closed"]} rows={r.daily.map((d) => [d.day, d.closed])} />
              </Card>
              <Card title="Customer satisfaction" description={r.csat.count ? `${r.csat.count} conversation ratings` : "Ratings customers gave after a conversation"}>
                <div className="flex items-start gap-6">
                  <div className="shrink-0">
                    <p className="text-[34px] leading-none font-semibold tracking-[-0.02em] tabular-nums">{r.csat.average == null ? "—" : r.csat.average.toFixed(1)}</p>
                    <p className="mt-1 text-xs text-muted">average out of 5</p>
                  </div>
                  <div className="min-w-0 flex-1">
                    <BarList
                      items={[...r.csat.distribution].reverse().map((d) => ({
                        key: String(d.rating),
                        label: (
                          <span className="inline-flex items-center gap-1">
                            {d.rating} <Star className="size-3 fill-current text-faint" aria-label="stars" />
                          </span>
                        ),
                        value: d.count,
                        detail: `${d.count} rating${d.count === 1 ? "" : "s"} of ${d.rating}`,
                      }))}
                      empty="No ratings in this period"
                    />
                  </div>
                </div>
              </Card>
            </div>

            <Card title="Busiest hours" description={`When customers start conversations, ${scope}. Hover or tab through a cell for its count.`}>
              <Heatmap cells={r.heatmap} timezone={r.range.timezone} />
            </Card>

            <div className="grid gap-5 lg:grid-cols-2">
              <Card title="Tickets by state" description="Tickets created in this period, by where they are now.">
                <BarList
                  items={r.ticketsByState.map((t) => {
                    const info = TICKET_STATES.find((s) => s.id === t.state);
                    return { key: t.state, label: info?.label ?? t.state, value: t.count };
                  })}
                  empty="No tickets in this period"
                />
              </Card>
              <Card
                title="Top tags"
                description="Most-used tags on new conversations."
                actions={
                  <Link to="/admin/settings/tags" className="text-[13px] text-muted hover:text-ink">
                    Manage tags
                  </Link>
                }
              >
                <BarList items={r.topTags.map((t) => ({ key: t.id, label: t.name, value: t.count, marker: t.color }))} empty="No tagged conversations in this period" />
              </Card>
            </div>
          </div>
        )}
      </PanelBody>
    </ReportShell>
  );
}

/* ── Teammates ── */

function TeamReportPage() {
  const { days, teammate, params } = useReportParams();
  const navigate = useNavigate();
  const people = useQuery({ queryKey: ["reports", "team", days], queryFn: () => api.get<TeamReport>(`/reports/team${qs({ days })}`), placeholderData: keepPreviousData });
  const rows = people.data ? [...people.data.teammates].sort((a, b) => b.replies - a.replies) : [];
  // Clicking a teammate opens the conversations report filtered to them (or clears it).
  const filterTo = (id: string) => {
    const next = new URLSearchParams(params);
    if (id === teammate) next.delete("teammate");
    else next.set("teammate", id);
    const s = next.toString();
    navigate(`/admin/reports${s ? `?${s}` : ""}`);
  };

  return (
    <ReportShell title="Teammates" subtitle="Closed counts who closed the conversation; first response is for conversations assigned to them.">
      <PanelBody>
        {!people.data ? (
          people.isError ? <LoadError error={people.error} /> : <PageLoader />
        ) : (
          <div className={cx("pt-3 transition-opacity", people.isPlaceholderData && "opacity-60")}>
            <ResultsBar count={rows.length} noun={["teammate", "teammates"]} end={<span className="text-xs text-muted">Last {days} days · click a teammate to see their conversations</span>} />
            <Table>
              <thead>
                <tr>
                  <Th>Teammate</Th>
                  <Th align="right" sort="desc">Replies sent</Th>
                  <Th align="right">Notes</Th>
                  <Th align="right">Closed</Th>
                  <Th align="right">Median first response</Th>
                  <Th align="right">CSAT</Th>
                  <Th align="right">Open now</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((u) => (
                  <Tr key={u.id} selected={u.id === teammate} onClick={() => filterTo(u.id)}>
                    <Td>
                      <span title={`Show conversations for ${u.name}`}>
                        <CellTitle leading={<Avatar name={u.name} src={u.avatarUrl} size={28} />} title={u.name} subtitle={u.away ? "Away" : undefined} />
                      </span>
                    </Td>
                    <Td align="right">{u.replies}</Td>
                    <Td align="right" muted>{u.notes}</Td>
                    <Td align="right">{u.closed}</Td>
                    <Td align="right">{duration(u.medianFirstResponseSec)}</Td>
                    <Td align="right">{u.csat == null ? "—" : u.csat.toFixed(1)}</Td>
                    <Td align="right">{u.openNow}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </PanelBody>
    </ReportShell>
  );
}

/* ── Feedback and help center ── */

function FeedbackReportPage() {
  const { days } = useReportParams();
  const feedback = useQuery({ queryKey: ["reports", "feedback", days], queryFn: () => api.get<FeedbackReport>(`/reports/feedback${qs({ days })}`), placeholderData: keepPreviousData });
  const f = feedback.data;
  return (
    <ReportShell title="Feedback and help center" subtitle="A snapshot of your community over the same period.">
      <PanelBody padded width="wide">
        {!f ? (
          feedback.isError ? <LoadError error={feedback.error} /> : <PageLoader />
        ) : (
          <div className={cx("space-y-5 transition-opacity", feedback.isPlaceholderData && "opacity-60")}>
            <div className={cx(statGrid, "xl:grid-cols-4")}>
              <StatCard label="New posts" value={f.totals.posts} hint={`Last ${days} days`} />
              <StatCard label="Votes" value={f.totals.votes} hint={`Last ${days} days`} />
              <StatCard label="Comments" value={f.totals.comments} hint="Public comments" />
              <StatCard label="Article views" value={f.totals.articleViews.toLocaleString()} hint={`All time · ${f.totals.publishedArticles} published`} />
            </div>
            <div className="grid gap-5 lg:grid-cols-2">
              <Card title="New posts per day">
                <DailyBars title="New feedback posts per day" data={f.daily} series={[{ key: "posts", label: "Posts", color: SERIES[0] }]} yLabel="Posts" height={180} />
                <TableView columns={["Day", "Posts"]} rows={f.daily.map((d) => [d.day, d.posts])} />
              </Card>
              <Card title="Votes per day">
                <DailyBars title="Votes on feedback posts per day" data={f.daily} series={[{ key: "votes", label: "Votes", color: SERIES[0] }]} yLabel="Votes" height={180} />
                <TableView columns={["Day", "Votes"]} rows={f.daily.map((d) => [d.day, d.votes])} />
              </Card>
            </div>
            <Card title="Top help articles" description="Published articles by views (all time).">
              <BarList
                items={f.topArticles.map((a) => ({
                  key: a.id,
                  label: (
                    <Link to={`/admin/help/articles/${a.id}`} className="hover:underline">
                      {a.title}
                    </Link>
                  ),
                  value: a.views,
                  detail: `😃 ${a.reactions.happy} · 😐 ${a.reactions.neutral} · 😞 ${a.reactions.sad}`,
                }))}
                format={(v) => v.toLocaleString()}
                empty="No published articles yet"
              />
            </Card>
          </div>
        )}
      </PanelBody>
    </ReportShell>
  );
}

export const reportsAdminRoutes: RouteObject[] = [
  { path: "reports", element: <ReportsPage /> },
  { path: "reports/team", element: <TeamReportPage /> },
  { path: "reports/feedback", element: <FeedbackReportPage /> },
];
