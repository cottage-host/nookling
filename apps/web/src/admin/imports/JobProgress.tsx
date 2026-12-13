import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { api } from "@/lib/api";
import { dateTime } from "@/lib/format";
import type { ReactNode } from "react";
import { Callout, Card, StatCard, StatusPill } from "@/components/kit";
import { Button, toast } from "@/components/ui";
import { TYPE_LABELS, isFinished, type ImportJob } from "./types";

export function StatusBadge({ job }: { job: Pick<ImportJob, "status" | "dryRun"> }) {
  const test = job.dryRun && job.status !== "pending" ? " (test run)" : "";
  switch (job.status) {
    case "pending": return <StatusPill>Not started</StatusPill>;
    case "queued": return <StatusPill tone="info">Starting{test}</StatusPill>;
    case "running": return <StatusPill tone="info">Running{test}</StatusPill>;
    case "done": return <StatusPill tone={job.dryRun ? "warning" : "success"}>{job.dryRun ? "Test run finished" : "Imported"}</StatusPill>;
    case "failed": return <StatusPill tone="danger">Failed{test}</StatusPill>;
    case "cancelled": return <StatusPill>Cancelled{test}</StatusPill>;
  }
}

/** A file download styled as a small outline button (keeps the native `download` link). */
export function DownloadLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      download
      className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-line-2 bg-card px-3 text-[13px] font-medium whitespace-nowrap text-ink hover:bg-paper focus-visible:outline-2 focus-visible:outline-pine"
    >
      <Download className="size-3.5" />
      {children}
    </a>
  );
}

/** Live progress of a running import, then its results. */
export function JobProgress({ job, onRunForReal, onEdit }: { job: ImportJob; onRunForReal: () => void; onEdit: () => void }) {
  const qc = useQueryClient();
  const cancel = useMutation({
    mutationFn: () => api.post(`/imports/${job.id}/cancel`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["imports", job.id] }),
    onError: (e) => toast.error((e as Error).message),
  });
  const pct = job.totalRows ? Math.min(100, Math.round((job.processedRows / job.totalRows) * 100)) : 0;
  const finished = isFinished(job.status);
  const noun = TYPE_LABELS[job.type].noun;

  return (
    <div className="space-y-6">
      <div>
        <div className="mb-2 flex items-baseline justify-between gap-4 text-sm">
          <span className="font-medium text-ink">
            {job.status === "running" || job.status === "queued"
              ? job.dryRun ? "Checking your file…" : `Importing ${noun}…`
              : job.status === "done"
                ? job.dryRun ? "Test run finished. Nothing was saved." : "Import finished."
                : job.status === "cancelled" ? "Cancelled." : "The import stopped."}
          </span>
          <span className="tabular-nums text-muted">
            {job.processedRows.toLocaleString()} of {job.totalRows.toLocaleString()} rows
          </span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-ink/8" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Import progress">
          <div className={`h-full rounded-full transition-[width] duration-500 ${job.status === "failed" ? "bg-danger" : "bg-pine"}`} style={{ width: `${finished && job.status === "done" ? 100 : pct}%` }} />
        </div>
        {job.status === "cancelled" && job.dryRun && <p className="mt-2 text-[13px] text-muted">Test runs save nothing, even when cancelled.</p>}
        {job.status === "cancelled" && !job.dryRun && <p className="mt-2 text-[13px] text-muted">Rows processed before cancelling were saved. Run it again with "skip existing" to continue where it stopped.</p>}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label={job.dryRun ? "Would be created" : "Created"} value={job.created.toLocaleString()} />
        <StatCard label={job.dryRun ? "Would be updated" : "Updated"} value={job.updated.toLocaleString()} />
        <StatCard label={job.dryRun ? "Would be skipped" : "Skipped"} value={job.skipped.toLocaleString()} />
        <StatCard label="Failed" value={<span className={job.failed ? "text-danger" : undefined}>{job.failed.toLocaleString()}</span>} />
      </div>
      {job.type === "conversations" && <p className="-mt-3 text-[13px] text-muted">Counts are per conversation; rows are grouped by conversation ID.</p>}

      {job.error && <Callout tone="danger">{job.error}</Callout>}

      {job.errorCount > 0 && (
        <Card title="Rows that couldn't be imported" actions={<DownloadLink href={`/api/imports/${job.id}/errors.csv`}>Download error report</DownloadLink>}>
          <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-lg border border-line text-sm">
            {job.errors.map((e, i) => (
              <li key={i} className="flex gap-3 px-3 py-2">
                <span className="w-16 shrink-0 tabular-nums text-muted">Row {e.row}</span>
                <span className="text-ink-2">{e.message}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[13px] text-muted">
            {job.errorCount > job.errors.length ? `Showing the first ${job.errors.length} of ${job.errorCount}. ` : ""}
            The report has each failed row with its original values: fix them, then import that file.
          </p>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {!finished && (
          <Button variant="danger" onClick={() => cancel.mutate()} loading={cancel.isPending}>Cancel import</Button>
        )}
        {finished && job.dryRun && job.status === "done" && (
          <Button variant="primary" onClick={onRunForReal}>Import {(job.created + job.updated).toLocaleString()} {job.created + job.updated === 1 ? TYPE_LABELS[job.type].one : noun} for real</Button>
        )}
        {finished && (
          <Button onClick={onEdit}>Change mapping or options</Button>
        )}
        {job.finishedAt && <span className="ml-auto text-[13px] text-muted">Finished {dateTime(job.finishedAt)}</span>}
      </div>
    </div>
  );
}
