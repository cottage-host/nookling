import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileUp, Trash2 } from "lucide-react";
import { Card, List, ListRow, SettingsPage, SettingsSection } from "@/components/kit";
import { api, qs } from "@/lib/api";
import { ago } from "@/lib/format";
import { Button, ErrorText, Field, IconButton, Input, PageLoader, cx, toast } from "@/components/ui";
import { TYPE_LABELS, type ExportDataset, type ImportJob, type ImportType, type UploadResponse } from "./types";
import { DownloadLink, StatusBadge } from "./JobProgress";

const TYPES = Object.keys(TYPE_LABELS) as ImportType[];

function StartImport() {
  const [type, setType] = useState<ImportType>("posts");
  const fileRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const upload = useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append("type", type);
      fd.append("file", file);
      return api.post<UploadResponse>("/imports", fd);
    },
    onSuccess: (r) => {
      qc.setQueryData(["imports", r.job.id], r.job);
      qc.setQueryData(["imports", r.job.id, "preview"], { headers: r.headers, preview: r.preview, rowCount: r.rowCount, delimiter: r.delimiter });
      void qc.invalidateQueries({ queryKey: ["imports", "list"] });
      navigate(r.job.id);
    },
  });
  return (
    <>
      <fieldset>
        <legend className="mb-2 text-[13px] font-medium text-ink-2">What are you importing?</legend>
        <Card padded={false}>
          <div className="divide-y divide-line">
          {TYPES.map((t) => (
            <label key={t} className={cx("flex cursor-pointer items-start gap-3 px-4 py-3", type === t && "bg-pine-wash/60")}>
              <input type="radio" name="import-type" value={t} checked={type === t} onChange={() => setType(t)} className="mt-1 accent-pine" />
              <span>
                <span className="block text-sm font-medium text-ink">{TYPE_LABELS[t].label}</span>
                <span className="block text-[13px] leading-snug text-muted">{TYPE_LABELS[t].description}</span>
              </span>
            </label>
          ))}
          </div>
        </Card>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
          className="sr-only"
          aria-label="CSV file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) upload.mutate(f);
          }}
        />
        <Button variant="primary" onClick={() => fileRef.current?.click()} loading={upload.isPending}>
          <FileUp /> Upload CSV file
        </Button>
        <span className="text-[13px] text-muted">Comma, semicolon or tab separated, up to 25 MB.</span>
      </div>
      <ErrorText error={upload.error} />
    </>
  );
}

function History() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["imports", "list"],
    queryFn: () => api.get<ImportJob[]>("/imports"),
    refetchInterval: (query) => (query.state.data?.some((j) => j.status === "running" || j.status === "queued") ? 2000 : false),
  });
  const del = useMutation({
    mutationFn: (id: string) => api.delete(`/imports/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["imports", "list"] }),
    onError: (e) => toast.error((e as Error).message),
  });
  if (q.isLoading) return <PageLoader />;
  if (q.error) return <ErrorText error={q.error} />;
  const jobs = q.data ?? [];
  if (!jobs.length) return <p className="text-sm text-muted">Nothing imported yet. Your imports and test runs will show up here.</p>;
  return (
    <List inset={false} className="-mx-2">
      {jobs.map((j) => (
        <ListRow key={j.id}>
          <Link to={j.id} className="min-w-0 flex-1 rounded focus-visible:outline-2 focus-visible:outline-pine">
            <span className="flex items-center gap-2">
              <span className="truncate text-sm font-medium text-ink">{j.filename}</span>
              <StatusBadge job={j} />
            </span>
            <span className="mt-0.5 block truncate text-[13px] text-muted">
              {TYPE_LABELS[j.type]?.label ?? j.type}
              {j.status === "pending"
                ? ` · ${j.totalRows.toLocaleString()} rows, not started`
                : ` · ${j.created.toLocaleString()} created, ${j.updated.toLocaleString()} updated, ${j.skipped.toLocaleString()} skipped, ${j.failed.toLocaleString()} failed`}
              {" · "}
              {j.createdBy?.name ?? "Someone"}, {ago(j.createdAt)}
            </span>
          </Link>
          <IconButton
            label={`Delete import ${j.filename}`}
            disabled={j.status === "running" || j.status === "queued"}
            onClick={() => {
              if (confirm(`Delete the import record for ${j.filename}? Imported data stays.`)) del.mutate(j.id);
            }}
          >
            <Trash2 />
          </IconButton>
        </ListRow>
      ))}
    </List>
  );
}

const EXPORTS: { key: ExportDataset; label: string; description: string; dated: boolean }[] = [
  { key: "contacts", label: "Contacts", description: "Every contact with email, external ID and custom attributes as columns.", dated: true },
  { key: "companies", label: "Companies", description: "Every company with plan, monthly spend, people count and custom attributes. Re-imports as companies.", dated: true },
  { key: "conversations", label: "Conversations", description: "One row per conversation: contact, status, assignee, tags, rating, timings.", dated: true },
  { key: "messages", label: "Conversation messages", description: "One row per message. Re-imports as conversations.", dated: true },
  { key: "tickets", label: "Tickets", description: "Ticket type, state, attributes and contact.", dated: true },
  { key: "posts", label: "Feedback posts", description: "Board, status, vote and comment counts, tags, ETA.", dated: true },
  { key: "comments", label: "Feedback comments", description: "Comments with their post and author.", dated: true },
  { key: "articles", label: "Help articles", description: "Markdown body, collection and status.", dated: true },
  { key: "changelog", label: "Changelog entries", description: "Title, date, categories and Markdown body.", dated: true },
  { key: "incidents", label: "Status incidents", description: "Incidents and maintenance with affected components and updates.", dated: true },
];

function Exports() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [voters, setVoters] = useState(false);
  const href = (d: ExportDataset, dated: boolean) => `/api/imports/export/${d}${qs({ from: dated ? from : null, to: dated ? to : null, voters: d === "posts" && voters ? 1 : null })}`;
  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Created from" className="w-44">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="Created until" className="w-44">
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        {(from || to) && (
          <Button variant="ghost" onClick={() => { setFrom(""); setTo(""); }}>Clear dates</Button>
        )}
      </div>
      <List inset={false} className="-mx-2">
        {EXPORTS.map((e) => (
          <ListRow key={e.key} className="flex-wrap gap-x-4 gap-y-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-ink">{e.label}</p>
              <p className="text-[13px] text-muted">{e.description}</p>
              {e.key === "posts" && (
                <label className="mt-1.5 inline-flex items-center gap-2 text-[13px] text-ink-2">
                  <input type="checkbox" checked={voters} onChange={(ev) => setVoters(ev.target.checked)} className="accent-pine" />
                  Include voter emails
                </label>
              )}
            </div>
            <DownloadLink href={href(e.key, e.dated)}>Download CSV</DownloadLink>
          </ListRow>
        ))}
        <ListRow className="flex-wrap gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-ink">Full backup</p>
            <p className="text-[13px] text-muted">Every table as JSON, without passwords, sessions, tokens or secrets. Ignores the dates above.</p>
          </div>
          <DownloadLink href="/api/imports/export/backup.json">Download JSON</DownloadLink>
        </ListRow>
      </List>
      <p className="text-[13px] text-muted">CSV files are UTF-8 and open directly in Excel, Numbers and Google Sheets.</p>
    </>
  );
}

export function ImportExportPage() {
  return (
    <SettingsPage title="Import & export" subtitle="Move your data in from another tool, or take a copy out, any time.">
      <SettingsSection title="Import" description="Bring your data over from Featurebase, Canny, Quackback, Intercom, UserVoice or any spreadsheet. You'll match columns and can test the import before anything is saved.">
        <StartImport />
      </SettingsSection>
      <SettingsSection title="Import history" description="Test runs and imports from the last while. Open one to see its errors or run it again." layout="stack">
        <History />
      </SettingsSection>
      <SettingsSection title="Export" description="Download your data as CSV, any time. Pick dates to export only records created in that range." layout="stack">
        <Exports />
      </SettingsSection>
    </SettingsPage>
  );
}
