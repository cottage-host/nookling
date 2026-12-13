import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format, isSameDay } from "date-fns";
import { Activity, AlertTriangle, CheckCircle2, ChevronDown, Mail, Rss, Wrench, XCircle } from "lucide-react";
import { api } from "@/lib/api";
import { ago } from "@/lib/format";
import { Button, EmptyState, ErrorText, Field, Input, Markdown, Modal, PageLoader, cx } from "@/components/ui";
import { Callout, HeroButton, PortalCard, PortalContainer, PortalHero, PortalList, PortalSection } from "@/components/kit";
import {
  BANNER_COLOR,
  IMPACT_COLOR,
  INCIDENT_STATUS_LABEL,
  OVERALL_LABEL,
  STATUS_COLOR,
  StatusDot,
  StatusLabel,
  STATUS_LABEL,
  UpdateTimeline,
  UptimeBars,
  maintenanceWindow,
  type ComponentStatus,
  type Incident,
  type Summary,
} from "./shared";

export const useStatusSummary = () =>
  useQuery({
    queryKey: ["status", "summary"],
    queryFn: () => api.get<Summary>("/status/summary"),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

const BannerIcon = ({ status }: { status: ComponentStatus }) => {
  const cls = "size-6 shrink-0";
  if (status === "operational") return <CheckCircle2 className={cls} />;
  if (status === "maintenance") return <Wrench className={cls} />;
  if (status === "major_outage") return <XCircle className={cls} />;
  return <AlertTriangle className={cls} />;
};

export function StatusPage() {
  const q = useStatusSummary();
  const [subscribeOpen, setSubscribeOpen] = useState(false);

  useEffect(() => {
    if (q.data) document.title = `${q.data.page.title} · ${q.data.page.name}`;
  }, [q.data]);

  if (q.isLoading) return <PageLoader />;
  if (!q.data)
    return (
      <>
        <PortalHero title="Status" />
        <PortalContainer>
          <ErrorText error={q.error ?? new Error("Couldn't load the status page. Refresh to try again.")} />
        </PortalContainer>
      </>
    );
  const s = q.data;
  const inProgressMaintenance = s.activeIncidents.filter((i) => i.isMaintenance);
  const activeIncidents = s.activeIncidents.filter((i) => !i.isMaintenance);

  return (
    <>
      <PortalHero
        title={
          <span aria-live="polite" className="flex items-center gap-3">
            <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full text-white shadow-sm ring-4 ring-ink/5 sm:size-11" style={{ background: BANNER_COLOR[s.status] }}>
              <BannerIcon status={s.status} />
            </span>
            {OVERALL_LABEL[s.status]}
          </span>
        }
        subtitle={
          <>
            {s.page.title} · Last updated <time dateTime={s.updatedAt}>{format(new Date(s.updatedAt), "MMM d, h:mm a")}</time>
          </>
        }
        actions={
          <>
            <HeroButton variant="ghost" href="/api/status/feed.rss">
              <Rss aria-hidden /> RSS
            </HeroButton>
            <HeroButton onClick={() => setSubscribeOpen(true)}>
              <Mail aria-hidden /> Subscribe to updates
            </HeroButton>
          </>
        }
      />
      <PortalContainer className="space-y-12">
        <SubscribeNotice />

        {(activeIncidents.length > 0 || inProgressMaintenance.length > 0) && (
          <PortalSection title="Current incidents">
            <div className="space-y-4">
              {[...activeIncidents, ...inProgressMaintenance].map((i) => (
                <ActiveIncidentCard key={i.id} incident={i} />
              ))}
            </div>
          </PortalSection>
        )}

        <PortalSection title="Components">
          {s.groups.length === 0 ? (
            <PortalCard>
              <EmptyState icon={<Activity className="size-7" />} title="No components yet" body="The team hasn't added any components to track. Check back soon." />
            </PortalCard>
          ) : (
            <PortalCard padded={false} className="divide-y divide-line overflow-hidden">
              {s.groups.map((g) =>
                g.name ? (
                  <ComponentGroup key={g.name} group={g} collapsed={!!s.page.collapseGroups} uptime={s.page.showUptime !== false} />
                ) : (
                  g.components.map((c) => <ComponentRow key={c.id} c={c} uptime={s.page.showUptime !== false} />)
                ),
              )}
            </PortalCard>
          )}
          {s.groups.length > 0 && s.page.showUptime !== false && <Legend />}
        </PortalSection>

        {s.upcomingMaintenance.length > 0 && (
          <PortalSection title="Scheduled maintenance">
            <PortalList>
              {s.upcomingMaintenance.map((m) => (
                <li key={m.id} className="px-5 py-4">
                  <IncidentTitleLink i={m} />
                  <p className="mt-0.5 text-sm text-ink-2">{maintenanceWindow(m)}</p>
                  {m.updates[0] && <Markdown source={m.updates[0].body} className="mt-2 text-sm text-ink-2" />}
                  {m.components.length > 0 && <p className="mt-2 text-xs text-muted">Affects {m.components.map((c) => c.name).join(", ")}</p>}
                </li>
              ))}
            </PortalList>
          </PortalSection>
        )}

        <PastIncidents incidents={s.recentIncidents} />
      </PortalContainer>

      <Modal open={subscribeOpen} onClose={() => setSubscribeOpen(false)} title="Subscribe to updates">
        <SubscribeForm onDone={() => {}} />
      </Modal>
    </>
  );
}

function SubscribeNotice() {
  const [params, setParams] = useSearchParams();
  const sub = params.get("subscribed");
  const unsub = params.get("unsubscribed");
  if (!sub && !unsub) return null;
  const invalid = sub === "invalid" || unsub === "invalid";
  const text = invalid
    ? "That link is invalid or has expired. Subscribe again to get a fresh one."
    : sub
      ? "You're subscribed. We'll email you when we create, update or resolve an incident."
      : "You've been unsubscribed and won't get any more status emails.";
  return (
    <Callout
      tone={invalid ? "danger" : "success"}
      onDismiss={() => {
        params.delete("subscribed");
        params.delete("unsubscribed");
        setParams(params, { replace: true });
      }}
    >
      {text}
    </Callout>
  );
}

export function SubscribeForm({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const m = useMutation({
    mutationFn: () => api.post<{ ok: boolean; message: string }>("/status/subscribe", { email }),
    onSuccess: onDone,
  });
  if (m.isSuccess)
    return (
      <div className="space-y-2 py-2 text-sm text-ink-2">
        <p className="font-medium text-ink">Check your inbox</p>
        <p>We sent a confirmation link to {email}. Click it to start getting updates.</p>
      </div>
    );
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate();
      }}
    >
      <p className="text-sm text-ink-2">Get an email when we create, update or resolve an incident, and before scheduled maintenance.</p>
      <Field label="Email address">
        <Input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
      </Field>
      <ErrorText error={m.error} />
      <div className="flex items-center justify-between gap-3">
        <a href="/api/status/feed.rss" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
          <Rss className="size-4" /> Or follow the RSS feed
        </a>
        <Button type="submit" variant="brand" loading={m.isPending}>Subscribe</Button>
      </div>
    </form>
  );
}

function ActiveIncidentCard({ incident: i }: { incident: Incident }) {
  const color = i.isMaintenance ? STATUS_COLOR.maintenance : IMPACT_COLOR[i.impact];
  const [latest, ...older] = i.updates;
  const [showAll, setShowAll] = useState(false);
  return (
    <article className="overflow-hidden rounded-2xl border bg-card" style={{ borderColor: `color-mix(in srgb, ${color} 35%, var(--color-line))` }}>
      <div className="px-5 pt-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="flex items-center gap-2.5 text-[17px] font-semibold tracking-[-0.01em]">
            <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: color, boxShadow: `0 0 0 4px color-mix(in srgb, ${color} 18%, transparent)` }} />
            <Link to={`/status/incidents/${i.id}`} className="hover:underline">{i.title}</Link>
          </h2>
          <span className="text-xs text-muted">
            {i.isMaintenance ? maintenanceWindow(i) : `Started ${ago(i.createdAt)}`}
          </span>
        </div>
        {i.components.length > 0 && <p className="mt-1 text-[13px] text-muted">Affects {i.components.map((c) => c.name).join(", ")}</p>}
      </div>
      {latest && (
        <div className="px-5">
          <UpdateTimeline updates={showAll ? i.updates : [latest]} compact renderBody={(u) => <Markdown source={u.body} />} />
        </div>
      )}
      {older.length > 0 && (
        <div className="border-t border-line px-5 py-2.5">
          <button onClick={() => setShowAll((v) => !v)} aria-expanded={showAll} className="text-[13px] font-medium text-brand hover:underline">
            {showAll ? "Show latest update only" : `Show ${older.length} earlier update${older.length > 1 ? "s" : ""}`}
          </button>
        </div>
      )}
    </article>
  );
}

function ComponentGroup({ group, collapsed, uptime }: { group: Summary["groups"][number]; collapsed: boolean; uptime: boolean }) {
  // Collapsed by default when the page says so, but never hide a group that has a problem.
  const [open, setOpen] = useState(!collapsed || group.status !== "operational");
  const id = `group-${group.name}`.replace(/\W+/g, "-");
  return (
    <div>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={id}
        className="flex w-full items-center gap-3 px-5 py-4 text-left hover:bg-paper/60"
      >
        <ChevronDown className={cx("size-4 shrink-0 text-muted transition-transform", !open && "-rotate-90")} />
        <span className="flex-1 font-semibold">{group.name}</span>
        <span className="text-xs text-muted">{group.components.length} component{group.components.length === 1 ? "" : "s"}</span>
        <StatusLabel status={group.status} className="hidden sm:inline-flex" />
        {/* Phones: just the dot, with the status for screen readers. */}
        <span className="sm:hidden" style={{ color: STATUS_COLOR[group.status] }} title={STATUS_LABEL[group.status]}>
          <StatusDot status={group.status} />
          <span className="sr-only">{STATUS_LABEL[group.status]}</span>
        </span>
      </button>
      {open && (
        <div id={id} className="divide-y divide-line border-t border-line bg-paper/40 pl-4">
          {group.components.map((c) => <ComponentRow key={c.id} c={c} uptime={uptime} />)}
        </div>
      )}
    </div>
  );
}

function ComponentRow({ c, uptime }: { c: Summary["groups"][number]["components"][number]; uptime: boolean }) {
  return (
    <div className="px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <p className="font-medium text-ink">{c.name}</p>
          {c.description && <p className="text-[13px] text-muted">{c.description}</p>}
        </div>
        <StatusLabel status={c.status} />
      </div>
      {uptime && c.showUptime && c.uptime.length > 0 && (
        <div className="mt-3">
          <UptimeBars days={c.uptime} uptimePct={c.uptimePct} name={c.name} />
        </div>
      )}
    </div>
  );
}

function Legend() {
  const items: [string, string][] = [
    [STATUS_COLOR.operational, "Operational"],
    [STATUS_COLOR.degraded, "Degraded"],
    [STATUS_COLOR.partial_outage, "Partial outage"],
    [STATUS_COLOR.major_outage, "Major outage"],
    [STATUS_COLOR.maintenance, "Maintenance"],
    ["#d3d8d3", "No data"],
  ];
  return (
    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-label="Legend">
      {items.map(([c, l]) => (
        <li key={l} className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-3 w-1.5 rounded-[1px]" style={{ background: c }} />
          {l}
        </li>
      ))}
    </ul>
  );
}

function PastIncidents({ incidents }: { incidents: Incident[] }) {
  const startOf = (i: Incident) => new Date(i.isMaintenance && i.scheduledFor ? i.scheduledFor : i.createdAt);
  // Only finished incidents; open ones and upcoming maintenance have their own sections.
  const seen = new Set<string>();
  const done = incidents
    .filter((i) => i.resolvedAt && (seen.has(i.id) ? false : (seen.add(i.id), true)))
    .sort((a, b) => +startOf(b) - +startOf(a));
  // Group by day, newest first, listing only days that had something.
  const days: { day: Date; list: Incident[] }[] = [];
  for (const i of done) {
    const last = days[days.length - 1];
    if (last && isSameDay(last.day, startOf(i))) last.list.push(i);
    else days.push({ day: startOf(i), list: [i] });
  }
  return (
    <PortalSection title="Past incidents" action={<Link to="/status/history" className="text-sm font-medium text-brand hover:underline">View incident history</Link>}>
      {days.length === 0 ? (
        <p className="text-sm text-muted">No incidents in the last 14 days.</p>
      ) : (
        <div className="space-y-6">
          {days.map(({ day, list }) => (
            <div key={day.toISOString()}>
              <h3 className="border-b border-line pb-2 text-[15px] font-semibold text-ink">{format(day, "MMM d, yyyy")}</h3>
              <ul className="space-y-4 pt-3">
                {list.map((i) => {
                  const latest = i.updates[0];
                  return (
                    <li key={i.id}>
                      <IncidentTitleLink i={i} />
                      {latest && (
                        <div className="mt-1 text-sm text-ink-2">
                          <span className="font-medium text-ink">{INCIDENT_STATUS_LABEL[latest.status]}</span>
                          <span className="text-muted"> — </span>
                          <Markdown source={latest.body} className="inline [&>*]:inline" />
                        </div>
                      )}
                      <p className="mt-0.5 text-xs text-muted">{format(new Date(latest?.createdAt ?? i.createdAt), "MMM d, h:mm a")}</p>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </PortalSection>
  );
}

/** Incident title with an impact-coloured dot (text stays ink for contrast). */
export function IncidentTitleLink({ i }: { i: Incident }) {
  return (
    <Link to={`/status/incidents/${i.id}`} className="inline-flex items-baseline gap-2 font-semibold text-ink hover:underline">
      <span aria-hidden className="inline-block size-2.5 shrink-0 translate-y-[-1px] rounded-full" style={{ background: i.isMaintenance ? STATUS_COLOR.maintenance : IMPACT_COLOR[i.impact] }} />
      {i.title}
    </Link>
  );
}
