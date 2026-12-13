import { useStore } from "../store";
import { useFetch } from "../hooks";
import { ago, plainText } from "../format";
import type { StatusIncident, StatusSummary } from "../types";
import { Icon } from "../ui";

/** One cached summary for the Home card and the new-conversation notice (useFetch caches for a minute). */
const SUMMARY = "/api/status/summary?days=1";

export function useStatusSummary(enabled: boolean) {
  return useFetch<StatusSummary>(enabled ? SUMMARY : null).data;
}

const OVERALL: Record<StatusSummary["status"], string> = {
  operational: "All systems operational",
  degraded: "Some systems are degraded",
  partial_outage: "Partial outage",
  major_outage: "Major outage",
  maintenance: "Maintenance in progress",
};

/** Tone for the dot: green when fine, blue for maintenance, amber/red by impact. */
function tone(i: Pick<StatusIncident, "impact" | "isMaintenance"> | null, overall?: StatusSummary["status"]) {
  if (i) return i.isMaintenance ? "maint" : i.impact === "critical" || i.impact === "major" ? "bad" : "warn";
  if (overall === "operational") return "ok";
  if (overall === "maintenance") return "maint";
  return overall === "major_outage" ? "bad" : "warn";
}

function incidentUrl(base: string, id: string) {
  return `${base.replace(/\/$/, "")}/incidents/${encodeURIComponent(id)}`;
}

const latest = (i: StatusIncident) => i.updates[0];

function whenText(i: StatusIncident) {
  if (!i.scheduledFor) return "";
  const from = new Date(i.scheduledFor);
  const fmt = (d: Date) => d.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return i.scheduledUntil ? `${fmt(from)} – ${new Date(i.scheduledUntil).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : fmt(from);
}

/** Active incidents and maintenance happening now, worst first (maintenance last). */
export function ongoing(summary: StatusSummary | null | undefined) {
  return [...(summary?.activeIncidents ?? [])].sort((a, b) => Number(a.isMaintenance) - Number(b.isMaintenance));
}

/** Home card: the current incident when there is one, otherwise a one-line "all good" (or the next maintenance). */
export function StatusCard({ summary }: { summary: StatusSummary }) {
  const s = useStore();
  const base = s.boot.settings.links.status;
  const active = ongoing(summary);
  const next = summary.upcomingMaintenance[0];

  if (active.length) {
    const i = active[0];
    const u = latest(i);
    return (
      <a class={`card card-link status-card is-${tone(i)}`} href={incidentUrl(base, i.id)} target="_blank" rel="noopener noreferrer">
        <span class="card-label status-label">
          <span class="status-dot" aria-hidden="true" />
          {i.isMaintenance ? "Maintenance in progress" : "Ongoing incident"}
          {active.length > 1 && <span class="status-more">+{active.length - 1} more</span>}
        </span>
        <span class="card-title">{i.title}</span>
        {u && <span class="card-sub clamp-2">{plainText(u.body)}</span>}
        <span class="status-meta">
          {i.components.length > 0 && <>{i.components.map((c) => c.name).join(", ")} · </>}
          Updated {ago(u?.createdAt ?? i.createdAt).replace(/^Just now$/, "just now")}
          <Icon.external size={13} />
        </span>
      </a>
    );
  }

  return (
    <a class="card card-link status-card status-compact" href={base} target="_blank" rel="noopener noreferrer">
      <span class="status-row">
        <span class={`status-dot is-${tone(null, summary.status)}`} aria-hidden="true" />
        <span class="status-row-text">
          <span class="card-title">{OVERALL[summary.status]}</span>
          {next && (
            <span class="card-sub">
              Maintenance planned {whenText(next)}
            </span>
          )}
        </span>
        <Icon.external size={15} />
      </span>
    </a>
  );
}

/**
 * Slim heads-up under the header of a brand-new conversation while something is
 * down: one quiet line, so people who are affected can check the status page
 * first and everyone else isn't alarmed.
 */
export function StatusNotice() {
  const s = useStore();
  const summary = useStatusSummary(s.boot.settings.showStatus);
  const active = ongoing(summary);
  if (!active.length) return null;
  const i = active[0];
  const label = i.isMaintenance ? "Maintenance" : "Known issue";
  const more = active.length > 1 ? ` +${active.length - 1}` : "";
  return (
    <a
      class={`status-notice is-${tone(i)}`}
      href={incidentUrl(s.boot.settings.links.status, i.id)}
      target="_blank"
      rel="noopener noreferrer"
      title="View on the status page"
    >
      <span class="status-dot" aria-hidden="true" />
      <span class="status-notice-text">
        <strong>{label}:</strong> {i.title}
        {more}
      </span>
      <span class="status-notice-link">
        Details <Icon.external size={12} />
      </span>
    </a>
  );
}
