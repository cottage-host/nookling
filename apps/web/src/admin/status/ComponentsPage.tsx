import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Boxes, Check as CheckIcon, MoreHorizontal, Pencil, Play, Plus } from "lucide-react";
import { Callout, CellTitle, Panel, PanelBody, PanelHeader, ResultsBar, StatusPill, Table, Td, Th, Tr } from "@/components/kit";
import { format } from "date-fns";
import { api } from "@/lib/api";
import { ago } from "@/lib/format";
import { Button, EmptyState, ErrorText, Field, IconButton, Input, Menu, MenuItem, MenuSeparator, Modal, PageLoader, Select, Textarea, Toggle, cx, toast } from "@/components/ui";
import { NO_DATA_COLOR, STATUS_COLOR, STATUS_LABEL, StatusDot, dayLevel, fmtPct, type ComponentStatus } from "@/portal/status/shared";
import { COMPONENT_TONE, statusKeys, useComponents, useIsAdmin, type AdminComponent, type Check } from "./api";

const STATUSES = Object.keys(STATUS_LABEL) as ComponentStatus[];

export function ComponentsPage() {
  const q = useComponents();
  const isAdmin = useIsAdmin();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<AdminComponent | "new" | null>(null);

  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: ComponentStatus }) => api.patch(`/status/admin/components/${id}`, { status }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: statusKeys.all });
      toast.ok("Status updated");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.post("/status/admin/components/reorder", { ids }),
    onSettled: () => qc.invalidateQueries({ queryKey: statusKeys.components }),
  });

  const header = (sub?: string) => (
    <PanelHeader
      title="Components"
      subtitle={sub}
      actions={
        isAdmin ? (
          <Button variant="primary" onClick={() => setEditing("new")}>
            <Plus /> Add component
          </Button>
        ) : undefined
      }
    />
  );
  if (q.isLoading)
    return (
      <Panel className="flex-1">
        {header()}
        <PageLoader />
      </Panel>
    );
  if (!q.data)
    return (
      <Panel className="flex-1">
        {header()}
        <PanelBody padded>
          <Callout tone="danger" title="Couldn't load components">{(q.error as Error | null)?.message}</Callout>
        </PanelBody>
      </Panel>
    );
  const comps = q.data.components;

  // Display order: by position, grouped by first appearance of the group.
  const groups: { name: string | null; items: AdminComponent[] }[] = [];
  for (const c of comps) {
    let g = groups.find((x) => x.name === (c.groupName || null));
    if (!g) groups.push((g = { name: c.groupName || null, items: [] }));
    g.items.push(c);
  }
  const flat = groups.flatMap((g) => g.items);
  const move = (id: string, dir: -1 | 1) => {
    const g = groups.find((x) => x.items.some((c) => c.id === id))!;
    const i = g.items.findIndex((c) => c.id === id);
    const j = i + dir;
    if (j < 0 || j >= g.items.length) return;
    const items = [...g.items];
    [items[i], items[j]] = [items[j]!, items[i]!];
    const ids = groups.flatMap((x) => (x === g ? items : x.items)).map((c) => c.id);
    qc.setQueryData(statusKeys.components, { components: ids.map((id2, k) => ({ ...flat.find((c) => c.id === id2)!, position: k })) });
    reorder.mutate(ids);
  };

  const monitored = comps.filter((c) => c.monitorUrl);
  const down = comps.filter((c) => c.status !== "operational");

  return (
    <Panel className="flex-1">
      {header(`${comps.length} ${comps.length === 1 ? "component" : "components"} · ${monitored.length} monitored · ${down.length ? `${down.length} not operational` : "all operational"}`)}
      <PanelBody>
        {comps.length === 0 ? (
          <EmptyState
            icon={<Boxes className="size-8" />}
            title="Add your first component"
            body="Components are the parts of your product people care about, like your API or dashboard. Add a URL to monitor one automatically."
            action={isAdmin ? <Button variant="primary" onClick={() => setEditing("new")}><Plus /> Add component</Button> : undefined}
          />
        ) : (
          <>
            <div aria-hidden className="h-3" />
            <ResultsBar count={comps.length} noun={["component", "components"]} end={<span className="text-xs text-muted">Click a row to {isAdmin ? "edit the component and its monitor" : "see its monitor"}.</span>} />
            <Table>
              <thead>
                <tr>
                  <Th>Component</Th>
                  <Th className="w-36 sm:w-44">Status</Th>
                  <Th className="hidden lg:table-cell">Monitor</Th>
                  <Th className="hidden w-52 xl:table-cell">Latency, 24 hours</Th>
                  <Th className="hidden w-40 sm:table-cell" align="right">Uptime, 90 days</Th>
                  <Th className="w-12"><span className="sr-only">Actions</span></Th>
                </tr>
              </thead>
              {groups.map((g) => (
                <tbody key={g.name ?? "_"}>
                  {g.name && (
                    <tr>
                      <th colSpan={6} scope="colgroup" className="h-12 border-b border-line px-2 pt-5 pb-2 text-left align-bottom text-[13px] font-semibold text-ink-2">
                        {g.name}
                      </th>
                    </tr>
                  )}
                  {g.items.map((c, i) => (
                    <Tr key={c.id} onClick={() => setEditing(c)}>
                      <Td className="max-w-0">
                        <CellTitle leading={<StatusDot status={c.status} />} title={c.name} subtitle={c.description ?? undefined} />
                      </Td>
                      <Td><StatusPill tone={COMPONENT_TONE[c.status]}>{STATUS_LABEL[c.status]}</StatusPill></Td>
                      <Td className="hidden lg:table-cell"><MonitorCell c={c} /></Td>
                      <Td className="hidden xl:table-cell">{c.monitorUrl ? <Sparkline componentId={c.id} timeoutMs={c.monitorTimeoutMs} /> : <span className="text-xs text-faint">Manual only</span>}</Td>
                      <Td align="right" className="hidden sm:table-cell">
                        <p className="font-medium">{fmtPct(c.uptimePct)}</p>
                        <MiniBars days={c.uptime.slice(-30)} />
                      </Td>
                      <Td>
                        <span onClick={(e) => e.stopPropagation()} className="flex justify-end">
                          <Menu
                            align="right"
                            trigger={(t) => (
                              <IconButton label={`Options for ${c.name}`} onClick={t}>
                                <MoreHorizontal />
                              </IconButton>
                            )}
                          >
                            {(close) => (
                              <>
                                <MenuItem onClick={() => { close(); setEditing(c); }}><Pencil /> {isAdmin ? "Edit" : "View"}</MenuItem>
                                {isAdmin && i > 0 && <MenuItem onClick={() => { close(); move(c.id, -1); }}><ArrowUp /> Move up</MenuItem>}
                                {isAdmin && i < g.items.length - 1 && <MenuItem onClick={() => { close(); move(c.id, 1); }}><ArrowDown /> Move down</MenuItem>}
                                <MenuSeparator />
                                <p className="px-2.5 pt-1 pb-1 text-xs text-muted">Set status</p>
                                {STATUSES.map((st) => (
                                  <MenuItem
                                    key={st}
                                    active={c.status === st}
                                    onClick={() => {
                                      close();
                                      if (c.status !== st) setStatus.mutate({ id: c.id, status: st });
                                    }}
                                  >
                                    <StatusDot status={st} /> <span className="flex-1">{STATUS_LABEL[st]}</span>
                                    {c.status === st && <CheckIcon aria-label="Current" />}
                                  </MenuItem>
                                ))}
                              </>
                            )}
                          </Menu>
                        </span>
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              ))}
            </Table>
          </>
        )}
      </PanelBody>

      {editing && (
        <ComponentEditor
          key={editing === "new" ? "new" : editing.id}
          component={editing === "new" ? null : (comps.find((c) => c.id === editing.id) ?? editing)}
          groups={[...new Set(comps.map((c) => c.groupName).filter(Boolean) as string[])]}
          readOnly={!isAdmin}
          onClose={() => setEditing(null)}
        />
      )}
    </Panel>
  );
}

function MonitorCell({ c }: { c: AdminComponent }) {
  if (!c.monitorUrl) return <span className="text-xs text-faint">No monitor</span>;
  const l = c.lastCheck;
  return (
    <div className="min-w-0 max-w-64">
      <p className="truncate font-mono text-xs text-ink-2" title={c.monitorUrl}>
        {c.monitorMethod} {c.monitorUrl.replace(/^https?:\/\//, "")}
      </p>
      {l ? (
        <p className={cx("mt-0.5 truncate text-xs", l.ok ? "text-muted" : "text-danger")} title={l.error ?? undefined}>
          {l.ok ? `${l.statusCode} · ${l.latencyMs} ms` : (l.error ?? "Failed")} · {ago(l.checkedAt)}
        </p>
      ) : (
        <p className="mt-0.5 text-xs text-faint">Waiting for first check</p>
      )}
    </div>
  );
}

export function MiniBars({ days }: { days: AdminComponent["uptime"] }) {
  return (
    <div aria-hidden className="mt-1 ml-auto flex h-3 w-[120px] gap-px">
      {days.map((d) => {
        const lvl = dayLevel(d);
        return <span key={d.day} className="flex-1 rounded-[1px]" style={{ background: lvl ? STATUS_COLOR[lvl] : NO_DATA_COLOR }} />;
      })}
    </div>
  );
}

/** 24h latency sparkline: line for response time, red ticks where checks failed. */
export function Sparkline({ componentId, timeoutMs, width = 150, height = 32 }: { componentId: string; timeoutMs: number; width?: number; height?: number }) {
  const q = useQuery({
    queryKey: statusKeys.checks(componentId),
    queryFn: () => api.get<{ checks: Check[] }>(`/status/admin/components/${componentId}/checks?hours=24`),
    refetchInterval: 60_000,
  });
  const data = useMemo(() => bucket(q.data?.checks ?? [], 96), [q.data]);
  if (!q.data) return <div style={{ width, height }} className="animate-pulse rounded bg-ink/5" />;
  if (!data.length) return <span className="text-xs text-faint">No checks yet</span>;
  const t0 = Date.now() - 24 * 3600_000;
  const x = (t: number) => ((t - t0) / (24 * 3600_000)) * width;
  const maxLat = Math.max(...data.map((d) => d.latency ?? 0), 1);
  const y = (v: number) => height - 4 - (v / maxLat) * (height - 8);
  const okPoints = data.filter((d) => d.latency != null);
  const path = okPoints.map((d, i) => `${i ? "L" : "M"}${x(d.t).toFixed(1)},${y(d.latency!).toFixed(1)}`).join("");
  const avg = okPoints.length ? Math.round(okPoints.reduce((a, d) => a + d.latency!, 0) / okPoints.length) : null;
  const failures = data.filter((d) => d.failed > 0);
  const slow = 0.8 * timeoutMs;
  const label = `Last 24 hours: average ${avg ?? "—"} ms, peak ${Math.round(maxLat)} ms, ${failures.reduce((a, d) => a + d.failed, 0)} failed checks`;
  return (
    <div className="flex items-center gap-2">
      <svg width={width} height={height} role="img" aria-label={label} className="shrink-0 overflow-visible">
        <title>{label}</title>
        <line x1={0} x2={width} y1={height - 0.5} y2={height - 0.5} stroke="#e3e6e2" />
        {slow < maxLat && <line x1={0} x2={width} y1={y(slow)} y2={y(slow)} stroke={STATUS_COLOR.degraded} strokeDasharray="2 3" strokeWidth={1} />}
        {path && <path d={path} fill="none" stroke="#1f5e4a" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />}
        {failures.map((d) => (
          <rect key={d.t} x={x(d.t) - 1} y={0} width={2} height={height} fill={STATUS_COLOR.major_outage} opacity={0.75} />
        ))}
      </svg>
      <span className="text-xs text-muted">{avg != null ? `${avg} ms` : "—"}</span>
    </div>
  );
}

/** Average checks into fixed time buckets so long histories stay light. */
function bucket(checks: Check[], n: number) {
  if (checks.length <= n * 1.5) return checks.map((c) => ({ t: new Date(c.checkedAt).getTime(), latency: c.ok ? c.latencyMs : null, failed: c.ok ? 0 : 1 }));
  const t0 = Date.now() - 24 * 3600_000;
  const size = (24 * 3600_000) / n;
  const out: { t: number; latency: number | null; failed: number }[] = [];
  const bins = new Map<number, { sum: number; cnt: number; failed: number }>();
  for (const c of checks) {
    const k = Math.floor((new Date(c.checkedAt).getTime() - t0) / size);
    const b = bins.get(k) ?? { sum: 0, cnt: 0, failed: 0 };
    if (c.ok && c.latencyMs != null) {
      b.sum += c.latencyMs;
      b.cnt++;
    }
    if (!c.ok) b.failed++;
    bins.set(k, b);
  }
  for (const [k, b] of [...bins.entries()].sort((a, b2) => a[0] - b2[0])) out.push({ t: t0 + (k + 0.5) * size, latency: b.cnt ? b.sum / b.cnt : null, failed: b.failed });
  return out;
}

/* ───────────── Editor ───────────── */

const INTERVALS = [
  [30, "Every 30 seconds"],
  [60, "Every minute"],
  [120, "Every 2 minutes"],
  [300, "Every 5 minutes"],
  [600, "Every 10 minutes"],
  [1800, "Every 30 minutes"],
  [3600, "Every hour"],
] as const;

type Draft = {
  name: string;
  description: string;
  groupName: string;
  showUptime: boolean;
  monitored: boolean;
  monitorUrl: string;
  monitorMethod: "GET" | "HEAD";
  monitorExpectedStatus: number;
  monitorIntervalSeconds: number;
  monitorTimeoutSec: number;
  monitorKeyword: string;
};

function ComponentEditor({ component: c, groups, readOnly, onClose }: { component: AdminComponent | null; groups: string[]; readOnly: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>(() => ({
    name: c?.name ?? "",
    description: c?.description ?? "",
    groupName: c?.groupName ?? "",
    showUptime: c?.showUptime ?? true,
    monitored: Boolean(c?.monitorUrl),
    monitorUrl: c?.monitorUrl ?? "https://",
    monitorMethod: c?.monitorMethod ?? "GET",
    monitorExpectedStatus: c?.monitorExpectedStatus ?? 200,
    monitorIntervalSeconds: c?.monitorIntervalSeconds ?? 60,
    monitorTimeoutSec: (c?.monitorTimeoutMs ?? 10_000) / 1000,
    monitorKeyword: c?.monitorKeyword ?? "",
  }));
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const [lastResult, setLastResult] = useState<Check | null>(null);
  useEffect(() => setLastResult(null), [c?.id]);

  const body = () => ({
    name: d.name,
    description: d.description,
    groupName: d.groupName,
    showUptime: d.showUptime,
    monitorUrl: d.monitored ? d.monitorUrl.trim() : null,
    monitorMethod: d.monitorMethod,
    monitorExpectedStatus: Number(d.monitorExpectedStatus),
    monitorIntervalSeconds: Number(d.monitorIntervalSeconds),
    monitorTimeoutMs: Math.round(Number(d.monitorTimeoutSec) * 1000),
    monitorKeyword: d.monitorKeyword,
  });

  const save = useMutation({
    mutationFn: () => (c ? api.patch(`/status/admin/components/${c.id}`, body()) : api.post("/status/admin/components", body())),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: statusKeys.all });
      toast.ok(c ? "Component saved" : "Component added");
      onClose();
    },
  });
  const runCheck = useMutation({
    mutationFn: async () => {
      // Save monitor changes first so the check uses what's on screen.
      if (c && !readOnly) await api.patch(`/status/admin/components/${c.id}`, body());
      return api.post<{ check: Check }>(`/status/admin/components/${c!.id}/check`);
    },
    onSuccess: (r) => {
      setLastResult(r.check);
      void qc.invalidateQueries({ queryKey: statusKeys.all });
    },
  });
  const del = useMutation({
    mutationFn: () => api.delete(`/status/admin/components/${c!.id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: statusKeys.all });
      toast.ok("Component deleted");
      onClose();
    },
  });

  return (
    <Modal
      open
      onClose={onClose}
      width={600}
      title={c ? (readOnly ? c.name : `Edit ${c.name}`) : "Add component"}
      footer={
        readOnly ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            {c && (
              <Button
                variant="ghost"
                className="mr-auto text-danger"
                loading={del.isPending}
                onClick={() => confirm(`Delete ${c.name}? Its uptime history will be removed too.`) && del.mutate()}
              >
                Delete
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
              {c ? "Save component" : "Add component"}
            </Button>
          </>
        )
      }
    >
      <fieldset disabled={readOnly} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name">
            <Input value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="API" autoFocus />
          </Field>
          <Field label="Group" hint="Components with the same group are shown together.">
            <Input value={d.groupName} onChange={(e) => set({ groupName: e.target.value })} list="status-groups" placeholder="None" />
            <datalist id="status-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
          </Field>
        </div>
        <Field label="Description" hint="Shown under the name on the public page.">
          <Textarea rows={2} value={d.description} onChange={(e) => set({ description: e.target.value })} />
        </Field>
        <Toggle checked={d.showUptime} onChange={(v) => set({ showUptime: v })} label="Show uptime bars" description="Display the 90-day history for this component publicly." />

        <div className="rounded-lg border border-line">
          <div className="px-4 py-1">
            <Toggle
              checked={d.monitored}
              onChange={(v) => set({ monitored: v })}
              label="Monitor with HTTP checks"
              description="We'll request this URL on a schedule and mark the component down after two failures in a row."
            />
          </div>
          {d.monitored && (
            <div className="space-y-4 border-t border-line px-4 py-4">
              <div className="grid gap-3 sm:grid-cols-[100px_1fr]">
                <Field label="Method">
                  <Select value={d.monitorMethod} onChange={(e) => set({ monitorMethod: e.target.value as "GET" | "HEAD" })}>
                    <option>GET</option>
                    <option>HEAD</option>
                  </Select>
                </Field>
                <Field label="URL">
                  <Input type="url" value={d.monitorUrl} onChange={(e) => set({ monitorUrl: e.target.value })} placeholder="https://api.example.com/health" />
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Expected status">
                  <Input type="number" min={100} max={599} value={d.monitorExpectedStatus} onChange={(e) => set({ monitorExpectedStatus: Number(e.target.value) })} />
                </Field>
                <Field label="Check">
                  <Select value={d.monitorIntervalSeconds} onChange={(e) => set({ monitorIntervalSeconds: Number(e.target.value) })}>
                    {INTERVALS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </Select>
                </Field>
                <Field label="Timeout (seconds)">
                  <Input type="number" min={1} max={60} value={d.monitorTimeoutSec} onChange={(e) => set({ monitorTimeoutSec: Number(e.target.value) })} />
                </Field>
              </div>
              <Field label="Response must contain" hint={d.monitorMethod === "HEAD" ? "Keyword checks need GET requests." : "Optional. The check fails if this text is missing from the body."}>
                <Input value={d.monitorKeyword} onChange={(e) => set({ monitorKeyword: e.target.value })} placeholder="e.g. ok" />
              </Field>
              {c?.monitorUrl && (
                <div className="flex flex-wrap items-center gap-3 rounded-md bg-paper px-3 py-2.5">
                  <Button size="sm" onClick={() => runCheck.mutate()} loading={runCheck.isPending}>
                    <Play /> Run check now
                  </Button>
                  <CheckResultText check={lastResult ?? c.lastCheck} fresh={Boolean(lastResult)} />
                </div>
              )}
              {runCheck.error && <ErrorText error={runCheck.error} />}
            </div>
          )}
        </div>
        <ErrorText error={save.error ?? del.error} />
      </fieldset>
    </Modal>
  );
}

function CheckResultText({ check, fresh }: { check: Check | null; fresh: boolean }) {
  if (!check) return <span className="text-[13px] text-muted">No checks yet.</span>;
  return (
    <span className={cx("text-[13px]", check.ok ? "text-ink-2" : "text-danger")} role={fresh ? "status" : undefined}>
      {check.ok ? `Passed: HTTP ${check.statusCode} in ${check.latencyMs} ms` : `Failed: ${check.error ?? "unknown error"}`}
      <span className="text-muted"> · {fresh ? "just now" : format(new Date(check.checkedAt), "MMM d, h:mm:ss a")}</span>
    </span>
  );
}
