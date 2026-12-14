import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Copy, MoreHorizontal, Pause, Play, Plus, Search, Trash2, Workflow as WorkflowIcon, Zap } from "lucide-react";
import { List, ListRow, PanelBody, PanelHeader, Panel, Segmented, StatusPill } from "@/components/kit";
import { Button, EmptyState, ErrorText, IconButton, Input, Menu, MenuItem, MenuSeparator, Modal, PageLoader, cx, toast } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { ago } from "@/lib/format";
import { useMe } from "@/lib/session";
import { triggerOf, useCatalog, useTemplates, useWorkflows, type Catalog, type WorkflowStatus, type WorkflowSummary } from "./api";

export function StateBadge({ status, hasChanges }: { status: WorkflowStatus; hasChanges?: boolean }) {
  if (status === "live") return <StatusPill tone="success">{hasChanges ? "Live · unpublished changes" : "Live"}</StatusPill>;
  if (status === "paused") return <StatusPill tone="warning">Paused</StatusPill>;
  return <StatusPill tone="neutral">Draft</StatusPill>;
}

type Filter = "all" | WorkflowStatus;

export function WorkflowsList() {
  const list = useWorkflows();
  const catalog = useCatalog();
  const me = useMe().data?.user;
  const isAdmin = me?.role !== "agent";
  const [params, setParams] = useSearchParams();
  const filter = (params.get("status") as Filter) || "all";
  const [creating, setCreating] = useState(params.get("new") === "1");
  const [q, setQ] = useState("");
  const qc = useQueryClient();
  const navigate = useNavigate();

  const act = useMutation({
    mutationFn: async ({ w, kind }: { w: WorkflowSummary; kind: "publish" | "pause" | "duplicate" | "delete" }) => {
      if (kind === "delete") return api.delete(`/workflows/${w.id}`);
      return api.post<{ id: string }>(`/workflows/${w.id}/${kind}`);
    },
    onSuccess: (res, { kind }) => {
      void qc.invalidateQueries({ queryKey: ["workflows"] });
      if (kind === "duplicate") navigate(`/admin/workflows/${(res as { id: string }).id}`);
      else toast.ok(kind === "publish" ? "Workflow is live" : kind === "pause" ? "Workflow paused" : "Workflow deleted");
    },
    onError: (e, { w, kind }) => {
      if (kind === "publish") {
        toast.error("It has problems to fix first");
        navigate(`/admin/workflows/${w.id}`);
      } else toast.error(e instanceof ApiError ? e.message : "Something went wrong");
    },
  });

  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.post("/workflows/reorder", { ids }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["workflows", "list"] }),
  });

  const all = list.data?.workflows ?? [];
  const counts = { all: all.length, live: 0, draft: 0, paused: 0 } as Record<Filter, number>;
  for (const w of all) counts[w.status]++;
  const shown = all.filter((w) => (filter === "all" || w.status === filter) && (!q || w.name.toLowerCase().includes(q.toLowerCase())));

  // Customer-facing workflows compete: the first match in this order wins. Show them first, in order.
  const facing = shown.filter((w) => w.customerFacing);
  const background = shown.filter((w) => !w.customerFacing);

  const move = (w: WorkflowSummary, d: -1 | 1) => {
    const ordered = all.filter((x) => x.customerFacing).map((x) => x.id);
    const i = ordered.indexOf(w.id);
    const j = i + d;
    if (j < 0 || j >= ordered.length) return;
    [ordered[i], ordered[j]] = [ordered[j]!, ordered[i]!];
    const ids = [...ordered, ...all.filter((x) => !x.customerFacing).map((x) => x.id)];
    qc.setQueryData(["workflows", "list"], {
      workflows: ids.map((id) => all.find((x) => x.id === id)!),
    });
    reorder.mutate(ids);
  };

  return (
    <Panel className="flex-1">
      <PanelHeader
        title="Workflows"
        subtitle="Automate the inbox, feedback, changelog and status page"
        icon={<WorkflowIcon />}
        actions={
          isAdmin && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Plus /> New workflow
            </Button>
          )
        }
      />
      <PanelBody padded width="default">
        {list.isLoading || catalog.isLoading ? (
          <PageLoader />
        ) : list.error ? (
          <ErrorText error={list.error} />
        ) : !all.length ? (
          <EmptyState
            icon={<Zap />}
            title="No workflows yet"
            body="Greet new conversations, route them to the right team, close the loop on feedback and tell people about incidents — automatically."
            action={
              isAdmin && (
                <Button variant="primary" onClick={() => setCreating(true)}>
                  <Plus /> Start from a template
                </Button>
              )
            }
          />
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <Segmented<Filter>
                label="Show"
                value={filter}
                onChange={(v) => setParams(v === "all" ? {} : { status: v }, { replace: true })}
                options={[
                  { value: "all", label: `All ${counts.all}` },
                  { value: "live", label: `Live ${counts.live}` },
                  { value: "draft", label: `Drafts ${counts.draft}` },
                  { value: "paused", label: `Paused ${counts.paused}` },
                ]}
              />
              <label className="relative ml-auto w-full sm:w-64">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
                <Input aria-label="Search workflows" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" />
              </label>
            </div>
            {!shown.length && <p className="py-10 text-center text-sm text-muted">No workflows match.</p>}
            {facing.length > 0 && (
              <Group title="Customer-facing" hint="Only one of these runs per conversation: the first one whose trigger and conditions match, top to bottom.">
                {facing.map((w, i) => (
                  <Row
                    key={w.id}
                    w={w}
                    catalog={catalog.data}
                    isAdmin={isAdmin}
                    act={(kind) => act.mutate({ w, kind })}
                    order={
                      filter === "all" && !q
                        ? {
                            n: i + 1,
                            up: i > 0 ? () => move(w, -1) : undefined,
                            down: i < facing.length - 1 ? () => move(w, 1) : undefined,
                          }
                        : undefined
                    }
                  />
                ))}
              </Group>
            )}
            {background.length > 0 && (
              <Group title="Background" hint="These all run whenever their trigger and conditions match.">
                {background.map((w) => (
                  <Row key={w.id} w={w} catalog={catalog.data} isAdmin={isAdmin} act={(kind) => act.mutate({ w, kind })} />
                ))}
              </Group>
            )}
          </>
        )}
      </PanelBody>
      {creating && (
        <NewWorkflowModal
          catalog={catalog.data}
          onClose={() => {
            setCreating(false);
            if (params.get("new")) setParams({}, { replace: true });
          }}
        />
      )}
    </Panel>
  );
}

function Group({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <section className="mb-6">
      <h2 className="text-[13px] font-semibold text-ink">{title}</h2>
      <p className="mb-1 text-xs text-muted">{hint}</p>
      <List inset={false} className="rounded-xl border border-line">
        {children}
      </List>
    </section>
  );
}

function Row({
  w,
  catalog,
  isAdmin,
  act,
  order,
}: {
  w: WorkflowSummary;
  catalog?: Catalog;
  isAdmin: boolean;
  act: (k: "publish" | "pause" | "duplicate" | "delete") => void;
  order?: { n: number; up?: () => void; down?: () => void };
}) {
  const t = triggerOf(catalog, w.trigger);
  return (
    <div className="flex items-center gap-1 pr-2">
      {order && isAdmin && (
        <div className="flex shrink-0 flex-col pl-1.5 max-sm:hidden">
          <button type="button" aria-label="Move up" disabled={!order.up} onClick={order.up} className="rounded p-0.5 text-faint hover:text-ink disabled:opacity-30">
            <ArrowUp className="size-3.5" />
          </button>
          <button type="button" aria-label="Move down" disabled={!order.down} onClick={order.down} className="rounded p-0.5 text-faint hover:text-ink disabled:opacity-30">
            <ArrowDown className="size-3.5" />
          </button>
        </div>
      )}
      <div className="min-w-0 flex-1">
        <ListRow to={`/admin/workflows/${w.id}`} className="rounded-lg">
          {order && <span className="w-5 shrink-0 text-center text-xs text-faint tabular-nums">{order.n}</span>}
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="truncate font-medium text-ink">{w.name}</span>
              <StateBadge status={w.status} hasChanges={w.hasChanges} />
            </span>
            <span className="mt-0.5 block truncate text-xs text-muted">
              {t?.label ?? w.trigger} · {w.steps} step{w.steps === 1 ? "" : "s"}
            </span>
          </span>
          <span className="shrink-0 text-right text-xs text-muted max-sm:hidden">
            <span className="block tabular-nums">
              {w.stats.last30} run{w.stats.last30 === 1 ? "" : "s"} in 30 days
            </span>
            <span className="block text-faint">{w.stats.lastRunAt ? `Last ${ago(w.stats.lastRunAt)}` : `Edited ${ago(w.updatedAt)}`}</span>
          </span>
        </ListRow>
      </div>
      {isAdmin && (
        <Menu
          align="right"
          trigger={(toggle) => (
            <IconButton label={`Actions for ${w.name}`} size="sm" onClick={toggle}>
              <MoreHorizontal />
            </IconButton>
          )}
        >
          {(close) => {
            const run = (k: "publish" | "pause" | "duplicate" | "delete") => () => {
              close();
              if (k === "delete" && !confirm(`Delete “${w.name}”? Runs in progress stop.`)) return;
              act(k);
            };
            return (
              <>
                {w.status === "live" ? (
                  <MenuItem onClick={run("pause")}>
                    <Pause className="size-4" /> Pause
                  </MenuItem>
                ) : (
                  <MenuItem onClick={run("publish")}>
                    <Play className="size-4" /> Set live
                  </MenuItem>
                )}
                <MenuItem onClick={run("duplicate")}>
                  <Copy className="size-4" /> Duplicate
                </MenuItem>
                <MenuSeparator />
                <MenuItem danger onClick={run("delete")}>
                  <Trash2 className="size-4" /> Delete
                </MenuItem>
              </>
            );
          }}
        </Menu>
      )}
    </div>
  );
}

function NewWorkflowModal({ catalog, onClose }: { catalog?: Catalog; onClose: () => void }) {
  const templates = useTemplates();
  const [tab, setTab] = useState<"templates" | "scratch">("templates");
  const navigate = useNavigate();
  const qc = useQueryClient();
  const create = useMutation({
    mutationFn: (body: { template?: string; trigger?: string }) => api.post<{ id: string }>("/workflows", body),
    onSuccess: (w) => {
      void qc.invalidateQueries({ queryKey: ["workflows", "list"] });
      navigate(`/admin/workflows/${w.id}`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't create the workflow"),
  });
  const tplGroups = useMemo(() => [...new Set((templates.data?.templates ?? []).map((t) => t.group))], [templates.data]);

  return (
    <Modal open onClose={onClose} title="New workflow" width={720}>
      <div className="mb-4">
        <Segmented
          label="Start from"
          value={tab}
          onChange={setTab}
          options={[
            { value: "templates", label: "Templates" },
            { value: "scratch", label: "Choose a trigger" },
          ]}
        />
      </div>
      <div className="max-h-[60dvh] space-y-5 overflow-y-auto pr-1">
        {tab === "templates"
          ? tplGroups.map((g) => (
              <section key={g}>
                <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">{g}</h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  {templates
                    .data!.templates.filter((t) => t.group === g)
                    .map((t) => (
                      <Choice
                        key={t.id}
                        title={t.name}
                        body={t.description}
                        meta={triggerOf(catalog, t.trigger)?.label}
                        disabled={create.isPending}
                        onClick={() => create.mutate({ template: t.id })}
                      />
                    ))}
                </div>
              </section>
            ))
          : catalog?.triggerGroups.map((g) => (
              <section key={g}>
                <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">{g}</h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  {catalog.triggers
                    .filter((t) => t.group === g)
                    .map((t) => (
                      <Choice key={t.type} title={t.label} body={t.description} disabled={create.isPending} onClick={() => create.mutate({ trigger: t.type })} />
                    ))}
                </div>
              </section>
            ))}
      </div>
    </Modal>
  );
}

function Choice({ title, body, meta, onClick, disabled }: { title: string; body: string; meta?: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className={cx("rounded-xl border border-line p-3 text-left transition hover:border-pine hover:bg-pine-wash/40 disabled:opacity-60")}>
      <span className="block text-sm font-medium text-ink">{title}</span>
      <span className="mt-0.5 block text-xs leading-snug text-muted">{body}</span>
      {meta && <span className="mt-1.5 block text-[11px] text-faint">{meta}</span>}
    </button>
  );
}
