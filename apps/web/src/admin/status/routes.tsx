import { useEffect, useState } from "react";
import { Outlet, useNavigate, type RouteObject } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, AlertTriangle, Boxes, CalendarClock, Copy, ExternalLink, LayoutDashboard, Plus, Settings } from "lucide-react";
import { api } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import {
  Callout, Card, List, ListRow, ModuleLayout, Panel, PanelBody, PanelHeader, SettingsPage, SettingsSection, StatCard, StatusPill, SubNav, SubNavItem,
} from "@/components/kit";
import { Button, EmptyState, ErrorText, Field, Input, PageLoader, Toggle, toast } from "@/components/ui";
import { IMPACT_LABEL, INCIDENT_STATUS_LABEL, OVERALL_LABEL, STATUS_LABEL, StatusDot, fmtPct, maintenanceWindow } from "@/portal/status/shared";
import { useStatusSummary } from "@/portal/status/StatusPage";
import { ComponentsPage, MiniBars } from "./ComponentsPage";
import { IncidentDetailPage, IncidentsPage, MaintenancePage, NewIncidentPage, NewMaintenancePage } from "./IncidentsPages";
import { COMPONENT_TONE, INCIDENT_TONE, useComponents, useIncidents, useIsAdmin, useStatusLive } from "./api";

function StatusLayout() {
  useStatusLive();
  const active = useIncidents("active");
  const components = useComponents();
  const counts = active.data?.counts;
  const nav = (
    <SubNav title="Status" footer={<SubNavItem icon={<ExternalLink />} label="View status page" onClick={() => window.open("/status", "_blank")} />}>
      <SubNavItem to="/admin/status" end icon={<LayoutDashboard />} label="Overview" />
      <SubNavItem to="/admin/status/incidents" icon={<AlertTriangle />} label="Incidents" count={counts?.active} />
      <SubNavItem to="/admin/status/maintenance" icon={<CalendarClock />} label="Maintenance" count={counts?.scheduled} />
      <SubNavItem to="/admin/status/components" icon={<Boxes />} label="Components" count={components.data?.components.length} />
      <SubNavItem to="/admin/status/settings" icon={<Settings />} label="Settings" />
    </SubNav>
  );
  return (
    <ModuleLayout id="status" nav={nav}>
      <Outlet />
    </ModuleLayout>
  );
}

/* ───────────── Overview ───────────── */

function OverviewPage() {
  const navigate = useNavigate();
  const summary = useStatusSummary();
  const comps = useComponents();
  const active = useIncidents("active");
  const scheduled = useIncidents("scheduled");
  const s = summary.data?.status;
  const list = comps.data?.components ?? [];
  const monitored = list.filter((c) => c.monitorUrl);
  const down = list.filter((c) => c.status !== "operational");
  const checks = monitored.reduce((a, c) => a + (c.last24h?.checks ?? 0), 0);
  const failed = monitored.reduce((a, c) => a + (c.last24h?.failed ?? 0), 0);

  return (
    <Panel className="flex-1">
      <PanelHeader
        title="Overview"
        subtitle={s ? OVERALL_LABEL[s] : "Components, monitors and incidents"}
        actions={
          <>
            <Button variant="secondary" onClick={() => navigate("/admin/status/maintenance/new")} title="Schedule maintenance">
              <CalendarClock /> <span className="max-sm:sr-only">Schedule maintenance</span>
            </Button>
            <Button variant="primary" onClick={() => navigate("/admin/status/incidents/new")}>
              <Plus /> Report incident
            </Button>
          </>
        }
      />
      <PanelBody padded width="wide">
        {comps.isLoading ? (
          <PageLoader />
        ) : (
          <div className="space-y-5">
            {s && s !== "operational" && (
              <Callout tone={s === "maintenance" ? "info" : s === "major_outage" ? "danger" : "warning"} icon={<StatusDot status={s} />} title={OVERALL_LABEL[s]}>
                {down.map((c) => `${c.name}: ${STATUS_LABEL[c.status]}`).join(" · ")}
              </Callout>
            )}
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <StatCard label="Components" value={list.length} hint={`${monitored.length} monitored`} />
              <StatCard label="Not operational" value={down.length} hint={down.length ? down.map((c) => c.name).join(", ") : "Everything is running"} />
              <StatCard label="Monitor uptime, 24 hours" value={checks ? fmtPct(((checks - failed) / checks) * 100) : "—"} hint={`${checks.toLocaleString()} checks`} />
              <StatCard label="Active incidents" value={active.data?.counts.active ?? "…"} hint={`${active.data?.counts.scheduled ?? 0} maintenance scheduled`} />
            </div>

            <div className="grid gap-5 xl:grid-cols-2">
              <Card title="Active incidents" padded={false} actions={<Button size="sm" variant="ghost" onClick={() => navigate("/admin/status/incidents")}>All incidents</Button>}>
                {!active.data?.incidents.length ? (
                  <p className="px-5 pt-2 pb-5 text-[13px] text-muted">No active incidents. Everything's quiet.</p>
                ) : (
                  <List className="pb-2" inset={false}>
                    {active.data.incidents.map((i) => (
                      <ListRow key={i.id} to={`/admin/status/incidents/${i.id}`} className="px-5">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{i.title}</span>
                          <span className="block truncate text-[13px] text-muted">{i.isMaintenance ? maintenanceWindow(i) : `${IMPACT_LABEL[i.impact]} impact · started ${ago(i.createdAt)}`}</span>
                        </span>
                        <StatusPill tone={INCIDENT_TONE[i.status]}>{INCIDENT_STATUS_LABEL[i.status]}</StatusPill>
                      </ListRow>
                    ))}
                  </List>
                )}
              </Card>
              <Card title="Upcoming maintenance" padded={false} actions={<Button size="sm" variant="ghost" onClick={() => navigate("/admin/status/maintenance")}>All maintenance</Button>}>
                {!scheduled.data?.incidents.length ? (
                  <p className="px-5 pt-2 pb-5 text-[13px] text-muted">Nothing scheduled. Plan maintenance ahead and subscribers get a heads-up.</p>
                ) : (
                  <List className="pb-2" inset={false}>
                    {scheduled.data.incidents.map((i) => (
                      <ListRow key={i.id} to={`/admin/status/incidents/${i.id}`} className="px-5">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{i.title}</span>
                          <span className="block truncate text-[13px] text-muted">{maintenanceWindow(i)}</span>
                        </span>
                        <StatusPill tone={INCIDENT_TONE[i.status]}>{INCIDENT_STATUS_LABEL[i.status]}</StatusPill>
                      </ListRow>
                    ))}
                  </List>
                )}
              </Card>
            </div>

            <Card title="Components" padded={false} actions={<Button size="sm" variant="ghost" onClick={() => navigate("/admin/status/components")}>Manage components</Button>}>
              {!list.length ? (
                <EmptyState
                  icon={<Activity className="size-8" />}
                  title="Add your first component"
                  body="Components are the parts of your product people care about, like your API or dashboard."
                  action={<Button variant="primary" onClick={() => navigate("/admin/status/components")}>Add component</Button>}
                />
              ) : (
                <List className="pb-2" inset={false}>
                  {list.map((c) => (
                    <ListRow key={c.id} className="px-5">
                      <StatusDot status={c.status} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{c.name}</span>
                        {c.groupName && <span className="block truncate text-[13px] text-muted">{c.groupName}</span>}
                      </span>
                      <span className="hidden sm:block">
                        <MiniBars days={c.uptime.slice(-30)} />
                      </span>
                      <span className="w-16 text-right text-[13px] tabular-nums">{fmtPct(c.uptimePct)}</span>
                      <span className="w-48 shrink-0 text-right">
                        <StatusPill tone={COMPONENT_TONE[c.status]}>{STATUS_LABEL[c.status]}</StatusPill>
                      </span>
                    </ListRow>
                  ))}
                </List>
              )}
            </Card>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}

/* ───────────── Settings ───────────── */

type StatusSettings = { title: string; autoIncidents: boolean; collapseGroups: boolean; showUptime: boolean };

function StatusSettingsPage() {
  const qc = useQueryClient();
  const isAdmin = useIsAdmin();
  const q = useQuery({ queryKey: ["settings", "all"], queryFn: () => api.get<{ settings: { status: StatusSettings }; env: { appUrl: string } }>("/settings") });
  const subs = useQuery({
    queryKey: ["status-admin", "subscribers"],
    queryFn: () => api.get<{ subscribers: { id: string; email: string; confirmed: boolean; createdAt: string }[]; confirmed: number }>("/status/admin/subscribers"),
  });
  const [draft, setDraft] = useState<StatusSettings | null>(null);
  useEffect(() => {
    if (q.data && !draft) setDraft(q.data.settings.status);
  }, [q.data, draft]);
  const save = useMutation({
    mutationFn: (v: StatusSettings) => api.patch<{ value: StatusSettings }>("/settings/status", v),
    onSuccess: (r) => {
      setDraft(r.value);
      void qc.invalidateQueries({ queryKey: ["settings"] });
      void qc.invalidateQueries({ queryKey: ["status"] });
      toast.ok("Settings saved");
    },
  });
  const removeSub = useMutation({
    mutationFn: (id: string) => api.delete(`/status/admin/subscribers/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["status-admin", "subscribers"] }),
  });

  const ready = !!draft && !!q.data;
  const base = q.data?.env.appUrl ?? "";
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast.ok("Copied"));

  return (
    <SettingsPage
      title="Settings"
      subtitle="Your public status page, embeds and subscribers."
      actions={isAdmin && draft ? <Button variant="primary" loading={save.isPending} onClick={() => save.mutate(draft)}>Save changes</Button> : undefined}
    >
      {!ready ? (
        q.error ? <Callout tone="danger" title="Couldn't load settings">{(q.error as Error).message}</Callout> : <PageLoader />
      ) : (
        <>
          {!isAdmin && <Callout>Only admins can change these settings.</Callout>}
          <SettingsSection title="Public page" description="How your status page introduces itself, and whether monitors open incidents on their own.">
            <fieldset disabled={!isAdmin} className="space-y-4">
              <Field label="Page title" hint="The heading on your public status page.">
                <Input value={draft!.title} onChange={(e) => setDraft({ ...draft!, title: e.target.value })} />
              </Field>
              <Toggle
                checked={draft!.autoIncidents}
                onChange={(v) => setDraft({ ...draft!, autoIncidents: v })}
                label="Open incidents automatically"
                description="When a monitor fails twice in a row, publish an incident and resolve it when the check passes again."
              />
              <Toggle
                checked={draft!.collapseGroups}
                onChange={(v) => setDraft({ ...draft!, collapseGroups: v })}
                label="Collapse component groups"
                description="Show each group as one row that visitors can open. A group with a problem opens on its own."
              />
              <Toggle
                checked={draft!.showUptime}
                onChange={(v) => setDraft({ ...draft!, showUptime: v })}
                label="Show uptime history"
                description="The 90-day bars and uptime percentage under each component that has uptime turned on. Off, components show just their current status."
              />
            </fieldset>
            <ErrorText error={save.error} />
          </SettingsSection>

          <SettingsSection title="Embed and integrate" description="Show your current status elsewhere, or follow it from a feed reader or your own code.">
            {[
              { label: "Status badge", value: `![Status](${base}/api/status/badge.svg)`, preview: true },
              { label: "RSS feed", value: `${base}/api/status/feed.rss` },
              { label: "JSON summary", value: `${base}/api/status/summary.json` },
            ].map((r) => (
              <div key={r.label}>
                <p className="mb-1.5 flex items-center gap-2 text-[13px] font-medium text-ink-2">
                  {r.label}
                  {r.preview && <img src="/api/status/badge.svg" alt="Current status badge" className="h-5" />}
                </p>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-paper px-2.5 py-1.5 font-mono text-xs">{r.value}</code>
                  <Button size="sm" variant="outline" onClick={() => copy(r.value)}><Copy /> Copy</Button>
                </div>
              </div>
            ))}
          </SettingsSection>

          <SettingsSection
            title="Email subscribers"
            description={subs.data ? `${subs.data.confirmed} confirmed. Visitors subscribe from the public status page and get incident and maintenance updates.` : "Visitors subscribe from the public status page."}
          >
            {!subs.data ? (
              <PageLoader />
            ) : subs.data.subscribers.length === 0 ? (
              <p className="text-sm text-muted">No one has subscribed yet. Visitors can subscribe from the public status page.</p>
            ) : (
              <List inset={false} className="max-h-96 overflow-y-auto rounded-lg border border-line">
                {subs.data.subscribers.map((s) => (
                  <ListRow key={s.id} className="px-3 py-2.5">
                    <span className="min-w-0 flex-1 truncate">{s.email}</span>
                    {s.confirmed ? (
                      <span className="text-xs text-muted" title={dateTime(s.createdAt)}>Subscribed {ago(s.createdAt)}</span>
                    ) : (
                      <StatusPill tone="warning">Awaiting confirmation</StatusPill>
                    )}
                    {isAdmin && (
                      <Button size="sm" variant="ghost" onClick={() => removeSub.mutate(s.id)}>Remove</Button>
                    )}
                  </ListRow>
                ))}
              </List>
            )}
          </SettingsSection>
        </>
      )}
    </SettingsPage>
  );
}

/** Paths are relative to /admin. */
export const statusAdminRoutes: RouteObject[] = [
  {
    path: "status",
    element: <StatusLayout />,
    children: [
      { index: true, element: <OverviewPage /> },
      { path: "components", element: <ComponentsPage /> },
      { path: "incidents", element: <IncidentsPage /> },
      { path: "incidents/new", element: <NewIncidentPage /> },
      { path: "incidents/:id", element: <IncidentDetailPage /> },
      { path: "maintenance", element: <MaintenancePage /> },
      { path: "maintenance/new", element: <NewMaintenancePage /> },
      { path: "settings", element: <StatusSettingsPage /> },
    ],
  },
];
