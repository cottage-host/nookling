import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";
import type { Tone } from "@/components/kit";
import type { ComponentStatus, Incident, IncidentImpact, IncidentStatus, UptimeDay } from "@/portal/status/shared";

export type AdminComponent = {
  id: string;
  name: string;
  description: string | null;
  groupName: string | null;
  position: number;
  status: ComponentStatus;
  monitorUrl: string | null;
  monitorMethod: "GET" | "HEAD";
  monitorExpectedStatus: number;
  monitorIntervalSeconds: number;
  monitorTimeoutMs: number;
  monitorKeyword: string | null;
  lastCheckedAt: string | null;
  consecutiveFailures: number;
  showUptime: boolean;
  createdAt: string;
  uptimePct: number | null;
  uptime: UptimeDay[];
  last24h: { checks: number; failed: number; avgLatencyMs: number | null; uptimePct: number | null } | null;
  lastCheck: Check | null;
};

export type Check = { ok: boolean; latencyMs: number | null; statusCode: number | null; error: string | null; checkedAt: string };

export const statusKeys = {
  all: ["status-admin"] as const,
  components: ["status-admin", "components"] as const,
  checks: (id: string) => ["status-admin", "checks", id] as const,
  incidents: (state: string) => ["status-admin", "incidents", state] as const,
  incident: (id: string) => ["status-admin", "incident", id] as const,
};

export function useComponents() {
  return useQuery({
    queryKey: statusKeys.components,
    queryFn: () => api.get<{ components: AdminComponent[] }>("/status/admin/components"),
    refetchInterval: 30_000,
  });
}

export function useIncidents(state: "active" | "scheduled" | "resolved") {
  return useQuery({
    queryKey: statusKeys.incidents(state),
    queryFn: () => api.get<{ incidents: Incident[]; counts: { active: number; scheduled: number; resolved: number } }>(`/status/admin/incidents?state=${state}`),
  });
}

/** Refresh status queries when the server says something changed (monitor checks, incidents). */
export function useStatusLive() {
  const qc = useQueryClient();
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useRealtime((e) => {
    if (e.type !== "status.updated" || timer.current) return;
    // Coalesce bursts (every monitor check emits an event).
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      void qc.invalidateQueries({ queryKey: statusKeys.all });
    }, 3_000);
  });
}

export function useIsAdmin() {
  const me = useMe();
  return me.data?.user ? me.data.user.role !== "agent" : false;
}

/* ── StatusPill tones for status values ── */


export const COMPONENT_TONE: Record<ComponentStatus, Tone> = {
  operational: "success",
  degraded: "warning",
  partial_outage: "warning",
  major_outage: "danger",
  maintenance: "info",
};

export const INCIDENT_TONE: Record<IncidentStatus, Tone> = {
  investigating: "danger",
  identified: "warning",
  monitoring: "info",
  resolved: "success",
  scheduled: "info",
  in_progress: "warning",
  completed: "success",
};

export const IMPACT_TONE: Record<IncidentImpact, Tone> = { none: "neutral", minor: "warning", major: "danger", critical: "danger", maintenance: "info" };
