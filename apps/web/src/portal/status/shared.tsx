import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { useMediaQuery } from "@/lib/media";
import { Link } from "react-router";
import { format } from "date-fns";
import { cx } from "@/components/ui";

/* Types mirror apps/server/src/services/status/*. */
export type ComponentStatus = "operational" | "degraded" | "partial_outage" | "major_outage" | "maintenance";
export type IncidentStatus = "investigating" | "identified" | "monitoring" | "resolved" | "scheduled" | "in_progress" | "completed";
export type IncidentImpact = "none" | "minor" | "major" | "critical" | "maintenance";

export type UptimeDay = {
  day: string;
  uptimePct: number | null;
  worstStatus: ComponentStatus;
  incidents: { id: string; title: string; impact: IncidentImpact }[];
};

export type IncidentUpdate = { id: string; status: IncidentStatus; body: string; createdAt: string; author: { id: string; name: string } | null };
export type Incident = {
  id: string;
  title: string;
  status: IncidentStatus;
  impact: IncidentImpact;
  isMaintenance: boolean;
  scheduledFor: string | null;
  scheduledUntil: string | null;
  automated: boolean;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  components: { id: string; name: string; status: ComponentStatus; currentStatus: ComponentStatus }[];
  updates: IncidentUpdate[];
};

export type SummaryComponent = {
  id: string;
  name: string;
  description: string | null;
  status: ComponentStatus;
  monitored: boolean;
  showUptime: boolean;
  uptimePct: number | null;
  uptime: UptimeDay[];
};

export type Summary = {
  page: { title: string; name: string; collapseGroups?: boolean; showUptime?: boolean };
  status: ComponentStatus;
  updatedAt: string;
  lastCheckedAt: string | null;
  groups: { name: string | null; status: ComponentStatus; components: SummaryComponent[] }[];
  activeIncidents: Incident[];
  upcomingMaintenance: Incident[];
  recentIncidents: Incident[];
};

export const STATUS_COLOR: Record<ComponentStatus, string> = {
  operational: "#2f8f5b",
  degraded: "#c99a1c",
  partial_outage: "#dd7a33",
  major_outage: "#cf3f36",
  maintenance: "#3b73b9",
};
/** Deeper variants for solid backgrounds behind white text (WCAG AA for large text). */
export const BANNER_COLOR: Record<ComponentStatus, string> = {
  operational: "#24734a",
  degraded: "#8f6c0e",
  partial_outage: "#b0561b",
  major_outage: "#b3352c",
  maintenance: "#2f62a1",
};
export const NO_DATA_COLOR = "#d3d8d3";

export const STATUS_LABEL: Record<ComponentStatus, string> = {
  operational: "Operational",
  degraded: "Degraded performance",
  partial_outage: "Partial outage",
  major_outage: "Major outage",
  maintenance: "Under maintenance",
};

export const OVERALL_LABEL: Record<ComponentStatus, string> = {
  operational: "All systems operational",
  degraded: "Degraded performance",
  partial_outage: "Partial outage",
  major_outage: "Major outage",
  maintenance: "Under maintenance",
};

export const INCIDENT_STATUS_LABEL: Record<IncidentStatus, string> = {
  investigating: "Investigating",
  identified: "Identified",
  monitoring: "Monitoring",
  resolved: "Resolved",
  scheduled: "Scheduled",
  in_progress: "In progress",
  completed: "Completed",
};

export const IMPACT_LABEL: Record<IncidentImpact, string> = {
  none: "No impact",
  minor: "Minor",
  major: "Major",
  critical: "Critical",
  maintenance: "Maintenance",
};

export const IMPACT_COLOR: Record<IncidentImpact, string> = {
  none: "#6b746f",
  minor: STATUS_COLOR.degraded,
  major: STATUS_COLOR.partial_outage,
  critical: STATUS_COLOR.major_outage,
  maintenance: STATUS_COLOR.maintenance,
};

const SEVERITY: Record<ComponentStatus, number> = { operational: 0, maintenance: 1, degraded: 2, partial_outage: 3, major_outage: 4 };

/** Colour of one uptime bar: the worse of the recorded status and what the uptime % implies. */
export function dayLevel(d: UptimeDay): ComponentStatus | null {
  if (d.uptimePct == null && d.worstStatus === "operational" && d.incidents.length === 0) return null;
  let s = d.worstStatus;
  if (d.uptimePct != null) {
    const fromPct: ComponentStatus = d.uptimePct < 95 ? "major_outage" : d.uptimePct < 99 ? "partial_outage" : d.uptimePct < 99.9 ? "degraded" : "operational";
    if (SEVERITY[fromPct] > SEVERITY[s]) s = fromPct;
  }
  return s;
}

export const fmtPct = (p: number | null | undefined, digits = 2) =>
  p == null ? "—" : `${p >= 99.995 && p < 100 ? "99.99" : p === 100 ? "100" : p.toFixed(digits)}%`;

/** The UTC day string rendered as a local calendar date (no timezone shift). */
export const dayDate = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
};

export function StatusDot({ status, className }: { status: ComponentStatus; className?: string }) {
  return <span aria-hidden className={cx("inline-block size-2.5 shrink-0 rounded-full", className)} style={{ background: STATUS_COLOR[status] }} />;
}

export function StatusLabel({ status, className }: { status: ComponentStatus; className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-2 text-sm", className)} style={{ color: status === "operational" ? STATUS_COLOR.operational : STATUS_COLOR[status] }}>
      <StatusDot status={status} />
      <span className="font-medium">{STATUS_LABEL[status]}</span>
    </span>
  );
}

function describeDay(d: UptimeDay) {
  const lvl = dayLevel(d);
  const parts = [format(dayDate(d.day), "MMMM d, yyyy")];
  parts.push(d.uptimePct == null ? (lvl ? STATUS_LABEL[lvl] : "No data") : `${fmtPct(d.uptimePct)} uptime`);
  if (lvl && lvl !== "operational" && d.uptimePct != null) parts.push(STATUS_LABEL[lvl]);
  if (d.incidents.length) parts.push(`${d.incidents.length} incident${d.incidents.length > 1 ? "s" : ""}: ${d.incidents.map((i) => i.title).join(", ")}`);
  else if (lvl === "operational") parts.push("No incidents");
  return parts.join(". ");
}

/**
 * 90-day uptime bars. One thin bar per day; hover or focus + arrow keys to inspect a day.
 * On narrow screens only the last 30 days are shown.
 */
export function UptimeBars({ days, uptimePct, name, incidentHref = (id) => `/status/incidents/${id}` }: { days: UptimeDay[]; uptimePct: number | null; name: string; incidentHref?: (id: string) => string }) {
  const narrow = useMediaQuery("(max-width: 639px)");
  const shown = narrow ? days.slice(-30) : days;
  const [active, setActive] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const tipId = useId();
  const current = active != null ? shown[active] : null;

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const last = shown.length - 1;
    const step: Record<string, (i: number) => number> = {
      ArrowLeft: (i) => Math.max(0, i - 1),
      ArrowRight: (i) => Math.min(last, i + 1),
      Home: () => 0,
      End: () => last,
    };
    const fn = step[e.key];
    if (fn) {
      e.preventDefault();
      setActive((a) => fn(a ?? last));
    } else if (e.key === "Escape") setActive(null);
  }

  const tipLeft = active != null ? ((active + 0.5) / shown.length) * 100 : 0;

  return (
    <div>
      <div
        role="group"
        tabIndex={0}
        aria-label={`${name}: uptime for the last ${shown.length} days. Use the arrow keys to inspect each day.`}
        aria-describedby={current ? tipId : undefined}
        onKeyDown={onKey}
        onFocus={() => {
          setFocused(true);
          setActive((a) => a ?? shown.length - 1);
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setFocused(false);
            setActive(null);
          }
        }}
        onMouseLeave={() => !focused && setActive(null)}
        className="relative rounded-sm"
      >
        <div className="flex h-8 items-stretch gap-[2px]">
          {shown.map((d, i) => {
            const lvl = dayLevel(d);
            return (
              <div
                key={d.day}
                aria-hidden
                onMouseEnter={() => setActive(i)}
                className={cx("min-w-0 flex-1 rounded-[2px] transition-opacity", active != null && active !== i && "opacity-60")}
                style={{ background: lvl ? STATUS_COLOR[lvl] : NO_DATA_COLOR }}
              />
            );
          })}
        </div>
        {current && (
          <div
            id={tipId}
            role="tooltip"
            className="absolute top-full z-20 pt-2"
            style={{ left: `clamp(0px, calc(${tipLeft}% - 8rem), calc(100% - 16rem))` }}
          >
            <div className="w-64 rounded-lg border border-line bg-card p-3 text-left shadow-[0_12px_32px_-8px_rgba(23,32,27,0.25)]">
              <p className="text-[13px] font-semibold text-ink">{format(dayDate(current.day), "EEE, MMMM d, yyyy")}</p>
              <DayDetail d={current} incidentHref={incidentHref} />
            </div>
          </div>
        )}
      </div>
      <div className="mt-2 flex items-center gap-3 text-xs text-muted">
        <span>{shown.length} days ago</span>
        <span aria-hidden className="h-px flex-1 bg-line" />
        <span className="font-medium text-ink-2">{uptimePct == null ? "No data yet" : `${fmtPct(uptimePct)} uptime`}</span>
        <span aria-hidden className="h-px flex-1 bg-line" />
        <span>Today</span>
      </div>
      <p className="sr-only" aria-live="polite">{current ? describeDay(current) : ""}</p>
    </div>
  );
}

function DayDetail({ d, incidentHref }: { d: UptimeDay; incidentHref: (id: string) => string }) {
  const lvl = dayLevel(d);
  return (
    <div className="mt-1.5 space-y-2 text-[13px]">
      <p className="flex items-center gap-2 text-ink-2">
        <span aria-hidden className="inline-block size-2 rounded-full" style={{ background: lvl ? STATUS_COLOR[lvl] : NO_DATA_COLOR }} />
        {d.uptimePct != null ? <span>{fmtPct(d.uptimePct)} uptime</span> : <span>{lvl ? STATUS_LABEL[lvl] : "No data for this day"}</span>}
        {lvl && lvl !== "operational" && d.uptimePct != null && <span className="text-muted">· {STATUS_LABEL[lvl]}</span>}
      </p>
      {d.incidents.length > 0 ? (
        <ul className="space-y-1 border-t border-line pt-2">
          {d.incidents.map((i) => (
            <li key={i.id} className="flex items-start gap-2">
              <span aria-hidden className="mt-1.5 inline-block size-1.5 shrink-0 rounded-full" style={{ background: IMPACT_COLOR[i.impact] }} />
              <Link to={incidentHref(i.id)} className="text-ink hover:underline">{i.title}</Link>
            </li>
          ))}
        </ul>
      ) : lvl ? (
        <p className="text-muted">No incidents reported.</p>
      ) : null}
    </div>
  );
}

/** Timeline of incident updates, newest first. */
export function UpdateTimeline({ updates, compact, renderBody }: { updates: IncidentUpdate[]; compact?: boolean; renderBody: (u: IncidentUpdate) => ReactNode }) {
  return (
    <ol className={cx("divide-y divide-line", compact && "text-sm")}>
      {updates.map((u) => (
        <li key={u.id} className={cx("grid gap-x-6 gap-y-1 sm:grid-cols-[9rem_1fr]", compact ? "py-3" : "py-5")}>
          <div>
            <p className="text-sm font-semibold text-ink">{INCIDENT_STATUS_LABEL[u.status]}</p>
            <p className="text-xs text-muted">
              <time dateTime={u.createdAt}>{format(new Date(u.createdAt), "MMM d, h:mm a")}</time>
            </p>
          </div>
          <div className="min-w-0 text-ink-2">
            {renderBody(u)}
            {u.author && <p className="mt-1 text-xs text-faint">Posted by {u.author.name}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function maintenanceWindow(i: Pick<Incident, "scheduledFor" | "scheduledUntil">) {
  if (!i.scheduledFor) return "";
  const a = new Date(i.scheduledFor);
  const b = i.scheduledUntil ? new Date(i.scheduledUntil) : null;
  if (!b) return format(a, "MMM d, h:mm a");
  const sameDay = a.toDateString() === b.toDateString();
  return `${format(a, "MMM d, h:mm a")} – ${format(b, sameDay ? "h:mm a" : "MMM d, h:mm a")}`;
}
