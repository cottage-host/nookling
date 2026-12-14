import { useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Clock, MessageCircle, X } from "lucide-react";
import { PanelBody, Segmented, StatusPill } from "@/components/kit";
import { Button, EmptyState, ErrorText, PageLoader, cx, toast } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import { actionOf, type Catalog, type Definition, type Run } from "./api";

type Filter = "all" | "active" | "completed" | "stopped" | "failed";

const TONE = {
  running: "info",
  waiting: "info",
  completed: "success",
  stopped: "neutral",
  failed: "danger",
} as const;

function statusText(r: Run) {
  if (r.status === "waiting") return r.waitingFor === "reply" ? "Waiting for a reply" : r.resumeAt ? `Waiting until ${dateTime(r.resumeAt)}` : "Waiting";
  return {
    running: "Running",
    completed: "Completed",
    stopped: "Stopped",
    failed: "Failed",
  }[r.status];
}

export function RunsPanel({ workflowId, catalog, readOnly }: { workflowId: string; catalog: Catalog; definition: Definition; readOnly: boolean }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<string | null>(null);
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["workflows", "runs", workflowId, filter],
    queryFn: () => api.get<{ runs: Run[] }>(`/workflows/${workflowId}/runs${filter === "all" ? "" : `?status=${filter}`}`),
    refetchInterval: 15_000,
  });
  const stop = useMutation({
    mutationFn: (runId: string) => api.post(`/workflows/${workflowId}/runs/${runId}/stop`),
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: ["workflows", "runs", workflowId],
      });
      toast.ok("Run stopped");
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't stop the run"),
  });

  return (
    <PanelBody padded width="narrow">
      <div className="mb-4 overflow-x-auto">
        <Segmented<Filter>
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "All" },
            { value: "active", label: "In progress" },
            { value: "completed", label: "Completed" },
            { value: "stopped", label: "Stopped" },
            { value: "failed", label: "Failed" },
          ]}
        />
      </div>
      {q.isLoading ? (
        <PageLoader />
      ) : q.error ? (
        <ErrorText error={q.error} />
      ) : !q.data?.runs.length ? (
        <EmptyState icon={<Clock />} title="No runs yet" body="Each time the workflow is triggered and its conditions match, the run shows up here with what it did." />
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {q.data.runs.map((r) => {
            const expanded = open === r.id;
            return (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setOpen(expanded ? null : r.id)}
                  aria-expanded={expanded}
                  className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-ink/[0.025]"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-ink">{r.subject?.label ?? "Run"}</span>
                    <span className="block truncate text-xs text-muted">
                      {r.contact && r.subject?.kind !== "contact" ? `${r.contact.name} · ` : ""}
                      {ago(r.startedAt)}
                    </span>
                  </span>
                  <StatusPill tone={TONE[r.status]}>{statusText(r)}</StatusPill>
                  <ChevronDown className={cx("size-4 shrink-0 text-faint transition", expanded && "rotate-180")} />
                </button>
                {expanded && (
                  <div className="border-t border-line bg-paper px-3 py-3">
                    <ol className="space-y-2">
                      {r.log.map((l, i) => (
                        <li key={i} className="flex gap-2 text-[13px]">
                          <span className={cx("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full", l.ok ? "bg-pine/15 text-pine" : "bg-danger/15 text-danger")}>
                            {l.type === "reply" ? <MessageCircle className="size-2.5" /> : l.ok ? <Check className="size-2.5" strokeWidth={3} /> : <X className="size-2.5" strokeWidth={3} />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="text-ink">{actionOf(catalog, l.type)?.label ?? (l.type === "trigger" ? "Triggered" : l.type === "run" ? "Workflow" : l.type)}</span>
                            {l.note && <span className="text-muted"> — {l.note}</span>}
                          </span>
                          <time className="shrink-0 text-xs text-faint" dateTime={l.at} title={dateTime(l.at)}>
                            {ago(l.at)}
                          </time>
                        </li>
                      ))}
                    </ol>
                    {r.error && <p className="mt-2 text-[13px] text-danger">{r.error}</p>}
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      {r.subject && (
                        <Link to={r.subject.url} className="text-[13px] font-medium text-pine hover:underline">
                          Open {r.subject.kind}
                        </Link>
                      )}
                      {!readOnly && (r.status === "waiting" || r.status === "running") && (
                        <Button size="sm" variant="ghost" className="text-danger" loading={stop.isPending && stop.variables === r.id} onClick={() => stop.mutate(r.id)}>
                          Stop this run
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </PanelBody>
  );
}
