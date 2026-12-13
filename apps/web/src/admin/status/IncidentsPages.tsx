import { useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { AlertTriangle, CalendarClock, ExternalLink, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import {
  Callout, Card, DetailRow, DetailSection, DetailsSidebar, FilterBar, List, ListRow, Panel, PanelBody, PanelHeader, ResultsBar, Segmented, StatusPill,
} from "@/components/kit";
import { api, ApiError } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import { RichTextarea, Badge, Button, EmptyState, ErrorText, Field, IconButton, Input, Markdown, MarkdownEditor, Menu, MenuItem, Modal, PageLoader, Select, Toggle, toast } from "@/components/ui";
import {
  IMPACT_COLOR,
  IMPACT_LABEL,
  INCIDENT_STATUS_LABEL,
  STATUS_COLOR,
  STATUS_LABEL,
  UpdateTimeline,
  maintenanceWindow,
  type ComponentStatus,
  type Incident,
  type IncidentImpact,
  type IncidentStatus,
  type IncidentUpdate,
} from "@/portal/status/shared";
import { COMPONENT_TONE, IMPACT_TONE, INCIDENT_TONE, statusKeys, useComponents, useIncidents, useIsAdmin } from "./api";

const IMPACTS: IncidentImpact[] = ["none", "minor", "major", "critical"];
const INCIDENT_STATUSES: IncidentStatus[] = ["investigating", "identified", "monitoring", "resolved"];
const MAINT_STATUSES: IncidentStatus[] = ["scheduled", "in_progress", "completed"];
const COMPONENT_STATUSES = Object.keys(STATUS_LABEL) as ComponentStatus[];

const STATUS_HINT: Partial<Record<IncidentStatus, string>> = {
  investigating: "You're aware and looking into it.",
  identified: "You've found the cause and are working on a fix.",
  monitoring: "A fix is out and you're watching the results.",
  resolved: "Everything is back to normal.",
};

/* ───────────── Lists ───────────── */

type ListState = "active" | "scheduled" | "resolved";

function IncidentList({ state, maintenance }: { state: ListState; maintenance?: boolean }) {
  const navigate = useNavigate();
  const q = useIncidents(state);
  const counts = q.data?.counts;
  const resolvedTab = !maintenance && (
    <FilterBar>
      <Segmented
        label="Incident state"
        value={state}
        onChange={(v) => navigate(v === "resolved" ? "/admin/status/incidents?state=resolved" : "/admin/status/incidents", { replace: true })}
        options={[
          { value: "active", label: <>Active {counts && <span className="text-faint tabular-nums">{counts.active}</span>}</> },
          { value: "resolved", label: <>Resolved {counts && <span className="text-faint tabular-nums">{counts.resolved}</span>}</> },
        ]}
      />
    </FilterBar>
  );
  return (
    <Panel className="flex-1">
      <PanelHeader
        title={maintenance ? "Maintenance" : "Incidents"}
        subtitle={maintenance ? "Upcoming maintenance windows. Completed maintenance moves to resolved incidents." : "Tell customers what's broken and what you're doing about it."}
        actions={
          maintenance ? (
            <Button variant="primary" onClick={() => navigate("/admin/status/maintenance/new")}>
              <CalendarClock /> Schedule maintenance
            </Button>
          ) : (
            <>
              <Button variant="secondary" onClick={() => navigate("/admin/status/maintenance/new")} title="Schedule maintenance">
                <CalendarClock /> <span className="max-sm:sr-only">Schedule maintenance</span>
              </Button>
              <Button variant="primary" onClick={() => navigate("/admin/status/incidents/new")}>
                <Plus /> Report incident
              </Button>
            </>
          )
        }
      />
      {resolvedTab}
      <PanelBody>
        {q.isLoading ? (
          <PageLoader />
        ) : !q.data ? (
          <div className="px-6 py-5"><Callout tone="danger" title="Couldn't load incidents">{(q.error as Error | null)?.message}</Callout></div>
        ) : q.data.incidents.length === 0 ? (
          <EmptyState
            icon={maintenance ? <CalendarClock className="size-8" /> : <AlertTriangle className="size-8" />}
            title={state === "active" ? "No active incidents" : state === "scheduled" ? "No maintenance scheduled" : "No resolved incidents yet"}
            body={
              state === "active"
                ? "Everything's quiet. When something breaks, report an incident so customers know you're on it."
                : state === "scheduled"
                  ? "Schedule maintenance ahead of time and subscribers get a heads-up."
                  : "Resolved incidents and completed maintenance appear here."
            }
            action={
              state === "active" ? (
                <Button variant="primary" onClick={() => navigate("/admin/status/incidents/new")}><Plus /> Report incident</Button>
              ) : state === "scheduled" ? (
                <Button variant="primary" onClick={() => navigate("/admin/status/maintenance/new")}><CalendarClock /> Schedule maintenance</Button>
              ) : undefined
            }
          />
        ) : (
          <>
            {maintenance && <div aria-hidden className="h-3" />}
            <ResultsBar count={q.data.incidents.length} noun={maintenance ? ["maintenance window", "maintenance windows"] : ["incident", "incidents"]} />
            <List>
              {q.data.incidents.map((i) => <IncidentRow key={i.id} i={i} />)}
            </List>
          </>
        )}
      </PanelBody>
    </Panel>
  );
}

export function IncidentsPage() {
  const [params] = useSearchParams();
  return <IncidentList state={params.get("state") === "resolved" ? "resolved" : "active"} />;
}

export function MaintenancePage() {
  return <IncidentList state="scheduled" maintenance />;
}

function IncidentRow({ i }: { i: Incident }) {
  const latest = i.updates[0];
  const color = i.isMaintenance ? STATUS_COLOR.maintenance : IMPACT_COLOR[i.impact];
  return (
    <ListRow to={`/admin/status/incidents/${i.id}`} className="items-start py-3.5">
      <span aria-hidden className="mt-1.5 size-2.5 shrink-0 rounded-full" style={{ background: color }} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium text-ink">{i.title}</p>
          <StatusPill tone={INCIDENT_TONE[i.status]}>{INCIDENT_STATUS_LABEL[i.status]}</StatusPill>
          {i.automated && <Badge>Automated</Badge>}
        </div>
        {latest && <p className="mt-0.5 truncate text-[13px] text-muted">{latest.body.replace(/[#*_`>[\]]/g, "").slice(0, 200)}</p>}
        <p className="mt-1 text-xs text-muted">
          {i.isMaintenance ? maintenanceWindow(i) : `${IMPACT_LABEL[i.impact]} impact · started ${ago(i.createdAt)}`}
          {i.components.length > 0 && ` · ${i.components.map((c) => c.name).join(", ")}`}
        </p>
      </div>
      <span className="shrink-0 text-xs text-muted">{latest ? ago(latest.createdAt) : ""}</span>
    </ListRow>
  );
}

/* ───────────── Component picker ───────────── */

type Picked = Record<string, ComponentStatus>;

function ComponentPicker({ value, onChange, maintenance, emptyHint }: { value: Picked; onChange: (v: Picked) => void; maintenance?: boolean; emptyHint?: string }) {
  const q = useComponents();
  const comps = q.data?.components ?? [];
  if (!comps.length) return <p className="text-sm text-muted">{emptyHint ?? "No components yet. Add some on the Components page."}</p>;
  return (
    <ul className="divide-y divide-line rounded-lg border border-line-2">
      {comps.map((c) => {
        const checked = c.id in value;
        return (
          <li key={c.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
            <label className="flex min-w-0 flex-[1_1_11rem] items-center gap-2.5 text-sm">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => {
                  const next = { ...value };
                  if (e.target.checked) next[c.id] = maintenance ? "maintenance" : "major_outage";
                  else delete next[c.id];
                  onChange(next);
                }}
                className="size-4 accent-pine"
              />
              <span className="truncate">{c.name}</span>
              {c.groupName && <span className="truncate text-xs text-faint">{c.groupName}</span>}
            </label>
            {!maintenance && (
              <Select
                aria-label={`New status for ${c.name}`}
                disabled={!checked}
                value={checked ? value[c.id] : c.status}
                onChange={(e) => onChange({ ...value, [c.id]: e.target.value as ComponentStatus })}
                className="h-8 w-48 text-[13px] disabled:opacity-50"
              >
                {COMPONENT_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
              </Select>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/* ───────────── Create incident ───────────── */

export function NewIncidentPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [impact, setImpact] = useState<IncidentImpact>("minor");
  const [status, setStatus] = useState<IncidentStatus>("investigating");
  const [picked, setPicked] = useState<Picked>({});
  const [message, setMessage] = useState("");
  const [notify, setNotify] = useState(true);
  const create = useMutation({
    mutationFn: () =>
      api.post<{ incident: Incident }>("/status/admin/incidents", {
        title,
        impact,
        status,
        message,
        notify,
        components: Object.entries(picked).map(([id, s]) => ({ id, status: s })),
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: statusKeys.all });
      toast.ok("Incident published");
      navigate(`../${r.incident.id}`, { relative: "path" });
    },
  });

  return (
    <FormPage
      title="Report an incident"
      back={{ to: "/admin/status/incidents", label: "Back to incidents" }}
      actions={
        <>
          <Button type="button" variant="ghost" onClick={() => navigate("..", { relative: "path" })}>Cancel</Button>
          <Button type="submit" form="new-incident" variant="primary" loading={create.isPending} disabled={!title.trim() || !message.trim()}>Publish incident</Button>
        </>
      }
    >
      <form
        id="new-incident"
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Field label="Title" hint="Describe what customers notice, e.g. “Delayed email notifications”.">
          <Input required value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Status" hint={STATUS_HINT[status]}>
            <Select value={status} onChange={(e) => setStatus(e.target.value as IncidentStatus)}>
              {INCIDENT_STATUSES.map((s) => <option key={s} value={s}>{INCIDENT_STATUS_LABEL[s]}</option>)}
            </Select>
          </Field>
          <Field label="Impact">
            <Select value={impact} onChange={(e) => setImpact(e.target.value as IncidentImpact)}>
              {IMPACTS.map((s) => <option key={s} value={s}>{IMPACT_LABEL[s]}</option>)}
            </Select>
          </Field>
        </div>
        <div>
          <p className="mb-1.5 text-[13px] font-medium text-ink-2">Affected components</p>
          <ComponentPicker value={picked} onChange={setPicked} />
        </div>
        <div>
          <p className="mb-1.5 text-[13px] font-medium text-ink-2">First update</p>
          <MarkdownEditor value={message} onChange={setMessage} minHeight={140} placeholder="We're investigating reports of…" />
        </div>
        <Toggle checked={notify} onChange={setNotify} label="Email subscribers" description="Send this update to everyone subscribed to the status page." />
        <ErrorText error={create.error} />
      </form>
    </FormPage>
  );
}

function FormPage({ title, back, actions, children }: { title: string; back: { to: string; label: string }; actions: ReactNode; children: ReactNode }) {
  return (
    <Panel className="flex-1">
      <PanelHeader title={title} back={back} actions={actions} />
      <PanelBody padded width="narrow">
        {children}
      </PanelBody>
    </Panel>
  );
}

/* ───────────── Schedule maintenance ───────────── */

const toLocalInput = (d: Date) => format(d, "yyyy-MM-dd'T'HH:mm");

export function NewMaintenancePage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const start = new Date(Date.now() + 24 * 3600_000);
  start.setMinutes(0, 0, 0);
  const [title, setTitle] = useState("");
  const [from, setFrom] = useState(toLocalInput(start));
  const [until, setUntil] = useState(toLocalInput(new Date(start.getTime() + 2 * 3600_000)));
  const [picked, setPicked] = useState<Picked>({});
  const [message, setMessage] = useState("");
  const [notify, setNotify] = useState(true);
  const create = useMutation({
    mutationFn: () =>
      api.post<{ incident: Incident }>("/status/admin/maintenance", {
        title,
        message,
        notify,
        scheduledFor: new Date(from).toISOString(),
        scheduledUntil: new Date(until).toISOString(),
        componentIds: Object.keys(picked),
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: statusKeys.all });
      toast.ok("Maintenance scheduled");
      navigate(`../../incidents/${r.incident.id}`, { relative: "path" });
    },
  });
  return (
    <FormPage
      title="Schedule maintenance"
      back={{ to: "/admin/status/maintenance", label: "Back to maintenance" }}
      actions={
        <>
          <Button type="button" variant="ghost" onClick={() => navigate("/admin/status/maintenance")}>Cancel</Button>
          <Button type="submit" form="new-maintenance" variant="primary" loading={create.isPending} disabled={!title.trim() || !message.trim()}>Schedule maintenance</Button>
        </>
      }
    >
      <form
        id="new-maintenance"
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Field label="Title">
          <Input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Database upgrade" autoFocus />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Starts" hint="Your local time.">
            <Input type="datetime-local" required value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="Ends">
            <Input type="datetime-local" required value={until} onChange={(e) => setUntil(e.target.value)} />
          </Field>
        </div>
        <p className="-mt-2 text-xs text-muted">
          Components switch to “Under maintenance” automatically when the window starts, and back when it ends.
        </p>
        <div>
          <p className="mb-1.5 text-[13px] font-medium text-ink-2">Components under maintenance</p>
          <ComponentPicker value={picked} onChange={setPicked} maintenance />
        </div>
        <div>
          <p className="mb-1.5 text-[13px] font-medium text-ink-2">Details</p>
          <MarkdownEditor value={message} onChange={setMessage} minHeight={120} placeholder="What's happening and what customers should expect." />
        </div>
        <Toggle checked={notify} onChange={setNotify} label="Email subscribers" description="Announce the maintenance now, and again when it starts." />
        <ErrorText error={create.error} />
      </form>
    </FormPage>
  );
}

/* ───────────── Incident detail ───────────── */

export function IncidentDetailPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const isAdmin = useIsAdmin();
  const q = useQuery({
    queryKey: statusKeys.incident(id!),
    queryFn: () => api.get<{ incident: Incident }>(`/status/admin/incidents/${id}`),
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2,
  });
  const [editOpen, setEditOpen] = useState(false);
  const [editingUpdate, setEditingUpdate] = useState<IncidentUpdate | null>(null);
  const del = useMutation({
    mutationFn: () => api.delete(`/status/admin/incidents/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: statusKeys.all });
      toast.ok("Incident deleted");
      navigate("..", { relative: "path" });
    },
    onError: (e) => toast.error((e as Error).message),
  });

  if (q.isLoading)
    return (
      <Panel className="flex-1">
        <PageLoader />
      </Panel>
    );
  if (!q.data)
    return (
      <Panel className="flex-1">
        <PanelHeader title="Incident not found" back={{ to: "/admin/status/incidents", label: "Back to incidents" }} />
        <PanelBody padded width="narrow">
          <Callout tone="danger" title="Couldn't open this incident">{(q.error as Error | null)?.message ?? "It may have been deleted."}</Callout>
        </PanelBody>
      </Panel>
    );
  const i = q.data.incident;
  const closed = i.status === "resolved" || i.status === "completed";
  const back = i.isMaintenance && !closed ? { to: "/admin/status/maintenance", label: "Back to maintenance" } : { to: closed ? "/admin/status/incidents?state=resolved" : "/admin/status/incidents", label: "Back to incidents" };

  return (
    <>
      <Panel className="flex-1">
        <PanelHeader
          back={back}
          title={i.title}
          subtitle={i.isMaintenance ? maintenanceWindow(i) : `Started ${format(new Date(i.createdAt), "MMM d, h:mm a")}`}
          actions={
            <>
              <Button variant="ghost" onClick={() => window.open(`/status/incidents/${i.id}`, "_blank")}>
                <ExternalLink /> Public page
              </Button>
              <Button variant="secondary" onClick={() => setEditOpen(true)}>
                <Pencil /> Edit details
              </Button>
              {isAdmin && (
                <Menu
                  align="right"
                  trigger={(t) => (
                    <IconButton label="More actions" onClick={t}>
                      <MoreHorizontal />
                    </IconButton>
                  )}
                >
                  {(close) => (
                    <MenuItem danger onClick={() => { close(); if (confirm("Delete this incident? It disappears from the status page and history.")) del.mutate(); }}>
                      <Trash2 /> Delete incident
                    </MenuItem>
                  )}
                </Menu>
              )}
            </>
          }
        />
        <PanelBody padded width="default">
          <div className="space-y-5">
            <PostUpdateForm incident={i} closed={closed} key={i.updates.length} />
            <Card title="Timeline">
              <div className="-my-2">
                <UpdateTimeline
                  updates={i.updates}
                  renderBody={(u) => (
                    <div className="group">
                      <Markdown source={u.body} className="text-sm" />
                      <button onClick={() => setEditingUpdate(u)} className="mt-1 inline-flex items-center gap-1 text-xs text-muted opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-ink">
                        <Pencil className="size-3" /> Edit text
                      </button>
                    </div>
                  )}
                />
              </div>
            </Card>
          </div>
        </PanelBody>
      </Panel>

      <DetailsSidebar title="Details">
        <DetailSection id="status-incident-details" title={i.isMaintenance ? "Maintenance" : "Incident"}>
          <dl>
            <DetailRow label="Status"><StatusPill tone={INCIDENT_TONE[i.status]}>{INCIDENT_STATUS_LABEL[i.status]}</StatusPill></DetailRow>
            {i.isMaintenance ? (
              <DetailRow label="Window">{maintenanceWindow(i)}</DetailRow>
            ) : (
              <DetailRow label="Impact"><StatusPill tone={IMPACT_TONE[i.impact]}>{IMPACT_LABEL[i.impact]}</StatusPill></DetailRow>
            )}
            <DetailRow label="Started">{dateTime(i.createdAt)}</DetailRow>
            {i.resolvedAt && <DetailRow label={i.isMaintenance ? "Completed" : "Resolved"}>{dateTime(i.resolvedAt)}</DetailRow>}
            <DetailRow label="Updates">{i.updates.length}</DetailRow>
            <DetailRow label="Opened by">{i.automated ? "Monitor" : "Your team"}</DetailRow>
          </dl>
        </DetailSection>
        <DetailSection id="status-incident-components" title={<>Affected components <span className="font-normal text-muted">{i.components.length}</span></>}>
          {i.components.length ? (
            <ul className="space-y-2 text-[13px]">
              {i.components.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">{c.name}</span>
                  <StatusPill tone={COMPONENT_TONE[c.currentStatus]}>{STATUS_LABEL[c.currentStatus]}</StatusPill>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-muted">No components are linked to this {i.isMaintenance ? "maintenance" : "incident"}.</p>
          )}
        </DetailSection>
      </DetailsSidebar>

      {editOpen && <EditIncidentModal incident={i} onClose={() => setEditOpen(false)} />}
      {editingUpdate && <EditUpdateModal incidentId={i.id} update={editingUpdate} onClose={() => setEditingUpdate(null)} />}
    </>
  );
}

function PostUpdateForm({ incident: i, closed }: { incident: Incident; closed: boolean }) {
  const qc = useQueryClient();
  const statuses = i.isMaintenance ? MAINT_STATUSES : INCIDENT_STATUSES;
  const [status, setStatus] = useState<IncidentStatus>(closed ? i.status : i.status === "investigating" ? "identified" : i.status === "identified" ? "monitoring" : i.status);
  const [message, setMessage] = useState("");
  const [picked, setPicked] = useState<Picked>(() => Object.fromEntries(i.components.map((c) => [c.id, c.status])));
  const [notify, setNotify] = useState(true);
  const post = useMutation({
    mutationFn: (override?: { status: IncidentStatus; message: string }) =>
      api.post(`/status/admin/incidents/${i.id}/updates`, {
        status: override?.status ?? status,
        message: override?.message ?? message,
        notify,
        components: override || i.isMaintenance ? [] : Object.entries(picked).map(([id, s]) => ({ id, status: s })),
      }),
    onSuccess: (_r, override) => {
      void qc.invalidateQueries({ queryKey: statusKeys.all });
      toast.ok(override ? (i.isMaintenance ? "Maintenance completed" : "Incident resolved") : "Update posted");
    },
  });
  const resolveStatus: IncidentStatus = i.isMaintenance ? "completed" : "resolved";

  return (
    <Card title={closed ? "Add a follow-up" : "Post an update"}>
      <div className="space-y-4">
      <Field label="Status" hint={STATUS_HINT[status]}>
        <Select value={status} onChange={(e) => setStatus(e.target.value as IncidentStatus)} className="max-w-xs">
          {statuses.map((s) => <option key={s} value={s}>{INCIDENT_STATUS_LABEL[s]}</option>)}
        </Select>
      </Field>
      <div>
        <p className="mb-1.5 text-[13px] font-medium text-ink-2">Message</p>
        <MarkdownEditor value={message} onChange={setMessage} minHeight={110} placeholder="What changed since the last update?" />
      </div>
      {!i.isMaintenance && status !== "resolved" && (
        <div>
          <p className="mb-1.5 text-[13px] font-medium text-ink-2">Component status</p>
          <ComponentPicker value={picked} onChange={setPicked} />
        </div>
      )}
      {status === resolveStatus && !closed && (
        <p className="text-xs text-muted">Affected components go back to operational unless their monitor says otherwise.</p>
      )}
      <Toggle checked={notify} onChange={setNotify} label="Email subscribers" />
      <ErrorText error={post.error} />
      <div className="flex flex-wrap justify-end gap-2">
        {!closed && status !== resolveStatus && (
          <Button
            onClick={() =>
              post.mutate({
                status: resolveStatus,
                message: message.trim() || (i.isMaintenance ? "This scheduled maintenance has been completed." : "This incident has been resolved."),
              })
            }
            loading={post.isPending && post.variables !== undefined}
          >
            {i.isMaintenance ? "Mark completed" : "Resolve incident"}
          </Button>
        )}
        <Button variant="primary" onClick={() => post.mutate(undefined)} loading={post.isPending && post.variables === undefined} disabled={!message.trim()}>
          Post update
        </Button>
      </div>
      </div>
    </Card>
  );
}

function EditIncidentModal({ incident: i, onClose }: { incident: Incident; onClose: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(i.title);
  const [impact, setImpact] = useState<IncidentImpact>(i.impact);
  const [from, setFrom] = useState(i.scheduledFor ? toLocalInput(new Date(i.scheduledFor)) : "");
  const [until, setUntil] = useState(i.scheduledUntil ? toLocalInput(new Date(i.scheduledUntil)) : "");
  const save = useMutation({
    mutationFn: () =>
      api.patch(`/status/admin/incidents/${i.id}`, {
        title,
        ...(i.isMaintenance ? { scheduledFor: new Date(from).toISOString(), scheduledUntil: new Date(until).toISOString() } : { impact }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: statusKeys.all });
      onClose();
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Edit details"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Save details</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Title">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        {i.isMaintenance ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Starts"><Input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="Ends"><Input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
          </div>
        ) : (
          <Field label="Impact">
            <Select value={impact} onChange={(e) => setImpact(e.target.value as IncidentImpact)}>
              {IMPACTS.map((s) => <option key={s} value={s}>{IMPACT_LABEL[s]}</option>)}
            </Select>
          </Field>
        )}
        <ErrorText error={save.error} />
      </div>
    </Modal>
  );
}

function EditUpdateModal({ incidentId, update, onClose }: { incidentId: string; update: IncidentUpdate; onClose: () => void }) {
  const qc = useQueryClient();
  const [body, setBody] = useState(update.body);
  const save = useMutation({
    mutationFn: () => api.patch(`/status/admin/incidents/${incidentId}/updates/${update.id}`, { body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: statusKeys.all });
      onClose();
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      width={600}
      title={`Edit “${INCIDENT_STATUS_LABEL[update.status]}” update`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()} disabled={!body.trim()}>Save text</Button>
        </>
      }
    >
      <p className="mb-3 text-[13px] text-muted">Fix typos or add detail. Subscribers aren't emailed again.</p>
      <RichTextarea value={body} onChange={setBody} minHeight={130} ariaLabel="Update text" autoFocus />
      <ErrorText error={save.error} />
    </Modal>
  );
}

