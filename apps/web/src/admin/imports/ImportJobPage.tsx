import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { Callout, Card, Panel, PanelBody, PanelHeader, SettingsPage, SettingsSection, Table, Td, Th } from "@/components/kit";
import { api, qs } from "@/lib/api";
import { Button, ErrorText, Field, PageLoader, Select, Toggle, cx } from "@/components/ui";
import { JobProgress, StatusBadge } from "./JobProgress";
import { TYPE_LABELS, type ColumnValue, type FieldDef, type FieldsResponse, type ImportJob, type ImportOptions, type Preview } from "./types";

type Board = { id: string; name: string };
type Status = { id: string; name: string; color: string; isDefault: boolean };
type Collection = { id: string; name: string };

const DEFAULT_OPTIONS: ImportOptions = {
  dryRun: true,
  dedupe: "skip",
  createMissing: true,
  defaultBoardId: null,
  defaultStatusId: null,
  defaultCollectionId: null,
  defaultPublishStatus: "published",
  valueMaps: { status: {}, board: {} },
  attributeColumns: [],
  conversationStatus: "closed",
  channel: "chat",
};

const MATCH_HINT: Record<ImportJob["type"], string> = {
  contacts: "Contacts match on external ID, then email.",
  companies: "Companies match on company ID, then the same name (for companies without an ID).",
  posts: "Posts match on source ID from an earlier import, then the same title on the same board.",
  articles: "Articles match on source ID, then slug, then title.",
  changelog: "Entries match on source ID, then slug, then title.",
  conversations: "Conversations match on the conversation ID from an earlier import. Updating replaces their messages.",
};

function Steps({ step }: { step: "map" | "options" | "run" }) {
  const items = [
    { key: "map", label: "Match columns" },
    { key: "options", label: "Choose options" },
    { key: "run", label: "Import" },
  ] as const;
  const at = items.findIndex((i) => i.key === step);
  return (
    <ol className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm" aria-label="Import steps">
      {items.map((i, idx) => (
        <li key={i.key} className="flex items-center gap-3">
          {idx > 0 && <span className="h-px w-8 bg-line-2" aria-hidden />}
          <span aria-current={idx === at ? "step" : undefined} className={cx("inline-flex items-center gap-2", idx === at ? "font-medium text-ink" : idx < at ? "text-ink-2" : "text-faint")}>
            <span
              aria-hidden
              className={cx(
                "inline-flex size-6 items-center justify-center rounded-full text-xs font-semibold tabular-nums",
                idx === at ? "bg-pine text-on-pine" : idx < at ? "bg-pine-wash text-pine" : "bg-ink/[0.055] text-muted",
              )}
            >
              {idx < at ? <Check className="size-3.5" /> : idx + 1}
            </span>
            {i.label}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Source value → Nookling status/board table. */
function ValueMapper({
  jobId, column, kind, value, onChange, targets, createLabel, defaultLabel,
}: {
  jobId: string; column: string; kind: "status" | "board"; value: Record<string, string>; onChange: (v: Record<string, string>) => void;
  targets: { id: string; name: string }[]; createLabel: string; defaultLabel: string;
}) {
  const q = useQuery({
    queryKey: ["imports", jobId, "values", kind, column],
    queryFn: () => api.get<ColumnValue[]>(`/imports/${jobId}/values${qs({ kind, column })}`),
  });
  // Fill in our guesses for values the user hasn't decided on yet.
  useEffect(() => {
    if (!q.data) return;
    const missing = q.data.filter((v) => !(v.value in value));
    if (missing.length) onChange({ ...value, ...Object.fromEntries(missing.map((v) => [v.value, v.suggestion ?? "__create"])) });
  }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps
  if (q.isLoading) return <p className="text-[13px] text-muted">Reading values…</p>;
  if (q.error) return <ErrorText error={q.error} />;
  if (!q.data?.length) return <p className="text-[13px] text-muted">This column is empty in every row.</p>;
  return (
    <Table flush>
        <thead>
          <tr>
            <Th>In your file</Th>
            <Th className="w-20" align="right">Rows</Th>
            <Th>In Nookling</Th>
          </tr>
        </thead>
        <tbody>
          {q.data.map((v) => (
            <tr key={v.value}>
              <Td className="font-medium text-ink">{v.value}</Td>
              <Td align="right" muted>{v.count}</Td>
              <Td>
                <Select aria-label={`${kind === "status" ? "Status" : "Board"} for ${v.value}`} value={value[v.value] ?? "__create"} onChange={(e) => onChange({ ...value, [v.value]: e.target.value })} className="h-8">
                  {targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  <option value="__create">{createLabel.replace("{}", v.value)}</option>
                  <option value="__default">{defaultLabel}</option>
                </Select>
              </Td>
            </tr>
          ))}
        </tbody>
    </Table>
  );
}

function MappingStep({
  job, preview, fields, mapping, setMapping, options, setOptions, statuses, boards,
}: {
  job: ImportJob; preview: Preview; fields: FieldDef[]; mapping: Record<string, string>; setMapping: (m: Record<string, string>) => void;
  options: ImportOptions; setOptions: (o: ImportOptions) => void; statuses: Status[]; boards: Board[];
}) {
  const used = new Set(Object.values(mapping).filter(Boolean));
  const sample = (header: string | undefined) => {
    if (!header) return "";
    const i = preview.headers.indexOf(header);
    const v = preview.preview.map((r) => r[i]).find(Boolean) ?? "";
    return v.length > 60 ? v.slice(0, 60) + "…" : v;
  };
  const mappedFields = fields.filter((f) => mapping[f.key]);
  const unmapped = preview.headers.filter((h) => !used.has(h));

  return (
    <>
      <SettingsSection
        title="Match your columns"
        description={'We matched what we could from the column names. Check each field; anything set to "Don\'t import" is left out.'}
        layout="stack"
      >
        <div className="-mx-2 divide-y divide-line">
          {fields.map((f) => (
            <div key={f.key} className="grid gap-x-4 gap-y-1.5 px-2 py-3 sm:grid-cols-[220px_1fr]">
              <div>
                <label htmlFor={`map-${f.key}`} className="text-sm font-medium text-ink">
                  {f.label}
                  {f.required && <span className="ml-1.5 text-[12px] font-normal text-danger">Required</span>}
                </label>
                {f.hint && <p className="text-[12px] leading-snug text-muted">{f.hint}</p>}
              </div>
              <div className="min-w-0">
                <Select id={`map-${f.key}`} value={mapping[f.key] ?? ""} onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value })}>
                  <option value="">Don't import</option>
                  {preview.headers.map((h) => (
                    <option key={h} value={h} disabled={used.has(h) && mapping[f.key] !== h}>{h}</option>
                  ))}
                </Select>
                {mapping[f.key] && <p className="mt-1 truncate text-[12px] text-muted">e.g. {sample(mapping[f.key]) || <em>empty in the first rows</em>}</p>}
              </div>
            </div>
          ))}
        </div>
      </SettingsSection>

      {(job.type === "contacts" || job.type === "companies") && (
        <SettingsSection
          title="Custom attributes"
          layout="stack"
          description={
            job.type === "companies"
              ? "Other columns you'd like to keep on each company, like industry or region. They show on the company page."
              : "Other columns you'd like to keep on each contact, like role or plan. They show in the contact's details."
          }
        >
          {unmapped.length ? (
            <div className="flex flex-wrap gap-2">
              {unmapped.map((h) => {
                const on = options.attributeColumns.includes(h);
                return (
                  <label key={h} className={cx("inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-[13px]", on ? "border-pine/40 bg-pine-wash text-ink" : "border-line-2 bg-card text-ink-2")}>
                    <input
                      type="checkbox"
                      className="accent-pine"
                      checked={on}
                      onChange={(e) => setOptions({ ...options, attributeColumns: e.target.checked ? [...options.attributeColumns, h] : options.attributeColumns.filter((x) => x !== h) })}
                    />
                    {h}
                  </label>
                );
              })}
            </div>
          ) : (
            <p className="text-[13px] text-muted">Every column is already matched to a field.</p>
          )}
        </SettingsSection>
      )}

      {job.type === "posts" && mapping.status && (
        <SettingsSection title="Statuses" description="Choose the Nookling status for each status in your file." layout="stack">
          <ValueMapper
            jobId={job.id} column={mapping.status} kind="status" targets={statuses}
            value={options.valueMaps.status} onChange={(status) => setOptions({ ...options, valueMaps: { ...options.valueMaps, status } })}
            createLabel={'Create status "{}"'} defaultLabel="Use the default status"
          />
        </SettingsSection>
      )}
      {job.type === "posts" && mapping.board && (
        <SettingsSection title="Boards" description="Choose the board each post goes to." layout="stack">
          <ValueMapper
            jobId={job.id} column={mapping.board} kind="board" targets={boards}
            value={options.valueMaps.board} onChange={(board) => setOptions({ ...options, valueMaps: { ...options.valueMaps, board } })}
            createLabel={'Create board "{}"'} defaultLabel="Use the default board"
          />
        </SettingsSection>
      )}

      <SettingsSection title="Preview" description={`The first rows of ${preview.rowCount.toLocaleString()}, as they'll be read.`} layout="stack">
        {mappedFields.length ? (
          <Table flush>
              <thead>
                <tr>{mappedFields.map((f) => <Th key={f.key}>{f.label}</Th>)}</tr>
              </thead>
              <tbody>
                {preview.preview.slice(0, 5).map((row, r) => (
                  <tr key={r}>
                    {mappedFields.map((f) => {
                      const v = row[preview.headers.indexOf(mapping[f.key])] ?? "";
                      return <Td key={f.key} className="max-w-56 truncate text-ink-2"><span title={v}>{v || <span className="text-faint">—</span>}</span></Td>;
                    })}
                  </tr>
                ))}
              </tbody>
          </Table>
        ) : (
          <p className="text-[13px] text-muted">Match at least one column to see a preview.</p>
        )}
      </SettingsSection>
    </>
  );
}

function OptionsStep({
  job, mapping, options, setOptions, statuses, boards, collections,
}: {
  job: ImportJob; mapping: Record<string, string>; options: ImportOptions; setOptions: (o: ImportOptions) => void; statuses: Status[]; boards: Board[]; collections: Collection[];
}) {
  const set = (patch: Partial<ImportOptions>) => setOptions({ ...options, ...patch });
  return (
    <SettingsSection title="Import options" description="Imports never send emails or notifications to your customers or subscribers.">
      <Card padded={false}><div className="divide-y divide-line px-4">
        <Toggle
          label="Test run first"
          description="Checks every row and shows what would happen, without saving anything. You can import for real right after."
          checked={options.dryRun}
          onChange={(dryRun) => set({ dryRun })}
        />
        {(job.type === "posts" || job.type === "articles") && (
          <Toggle
            label={job.type === "posts" ? "Create missing boards and statuses" : "Create missing collections"}
            description="Otherwise rows use the defaults below."
            checked={options.createMissing}
            onChange={(createMissing) => set({ createMissing })}
          />
        )}
      </div></Card>

      <Field label="When a record already exists" hint={MATCH_HINT[job.type]}>
        <Select value={options.dedupe} onChange={(e) => set({ dedupe: e.target.value as ImportOptions["dedupe"] })}>
          <option value="skip">Skip it and keep what's in Nookling</option>
          <option value="update">Update it with the values from the file</option>
        </Select>
      </Field>

      {job.type === "posts" && (
        <>
          <Field label="Default board" hint={mapping.board ? "For rows with no board, or values set to the default board." : "Your file has no board column, so every post goes here."}>
            <Select value={options.defaultBoardId ?? ""} onChange={(e) => set({ defaultBoardId: e.target.value || null })}>
              <option value="">{mapping.board ? "None: fail those rows" : "Choose a board…"}</option>
              {boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <Field label="Default status" hint="For rows with no status, or values set to the default status.">
            <Select value={options.defaultStatusId ?? ""} onChange={(e) => set({ defaultStatusId: e.target.value || null })}>
              <option value="">Workspace default ({statuses.find((s) => s.isDefault)?.name ?? "first status"})</option>
              {statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        </>
      )}

      {job.type === "articles" && (
        <Field label="Default collection" hint="For articles with no collection.">
          <Select value={options.defaultCollectionId ?? ""} onChange={(e) => set({ defaultCollectionId: e.target.value || null })}>
            <option value="">No collection</option>
            {collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
      )}

      {(job.type === "articles" || job.type === "changelog") && !mapping.status && (
        <Field label="Status" hint="Your file has no status column.">
          <Select value={options.defaultPublishStatus} onChange={(e) => set({ defaultPublishStatus: e.target.value as ImportOptions["defaultPublishStatus"] })}>
            <option value="published">Publish everything</option>
            <option value="draft">Import as drafts</option>
          </Select>
        </Field>
      )}

      {job.type === "conversations" && (
        <>
          <Field label="Conversation status" hint={mapping.status ? "Used when the status cell is empty." : "Closed keeps imported history out of your open inbox."}>
            <Select value={options.conversationStatus} onChange={(e) => set({ conversationStatus: e.target.value as ImportOptions["conversationStatus"] })}>
              <option value="closed">Closed</option>
              <option value="open">Open</option>
            </Select>
          </Field>
          <Field label="Channel">
            <Select value={options.channel} onChange={(e) => set({ channel: e.target.value as ImportOptions["channel"] })}>
              <option value="chat">Chat</option>
              <option value="email">Email</option>
            </Select>
          </Field>
        </>
      )}
    </SettingsSection>
  );
}

export function ImportJobPage() {
  const { jobId = "" } = useParams();
  const qc = useQueryClient();
  const fieldsQ = useQuery({ queryKey: ["imports", "fields"], queryFn: () => api.get<FieldsResponse>("/imports/fields"), staleTime: Infinity });
  const jobQ = useQuery({
    queryKey: ["imports", jobId],
    queryFn: () => api.get<ImportJob>(`/imports/${jobId}`),
    refetchInterval: (q) => (q.state.data && (q.state.data.status === "running" || q.state.data.status === "queued") ? 800 : false),
  });
  const previewQ = useQuery({ queryKey: ["imports", jobId, "preview"], queryFn: () => api.get<Preview>(`/imports/${jobId}/preview`), retry: false });
  const job = jobQ.data;
  const needsLookups = job?.type === "posts" || job?.type === "articles";
  const statusesQ = useQuery({ queryKey: ["feedback", "statuses"], queryFn: () => api.get<Status[]>("/feedback/statuses"), enabled: needsLookups });
  const boardsQ = useQuery({ queryKey: ["feedback", "boards"], queryFn: () => api.get<Board[]>("/feedback/boards"), enabled: needsLookups });
  const collectionsQ = useQuery({ queryKey: ["help", "collections", "all"], queryFn: () => api.get<Collection[]>("/help/collections?all=1"), enabled: job?.type === "articles" });

  const [step, setStep] = useState<"map" | "options" | "run" | null>(null);
  const [mapping, setMapping] = useState<Record<string, string> | null>(null);
  const [options, setOptions] = useState<ImportOptions | null>(null);

  useEffect(() => {
    if (!job) return;
    if (!mapping) setMapping(job.mapping);
    if (!options) setOptions({ ...DEFAULT_OPTIONS, ...job.options, valueMaps: { ...DEFAULT_OPTIONS.valueMaps, ...job.options.valueMaps } });
    if (!step) setStep(job.status === "pending" ? "map" : "run");
  }, [job]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = useMutation({
    mutationFn: (body: { mapping: Record<string, string>; options: ImportOptions }) => api.post<ImportJob>(`/imports/${jobId}/run`, body),
    onSuccess: (j) => {
      qc.setQueryData(["imports", jobId], j);
      void qc.invalidateQueries({ queryKey: ["imports", "list"] });
      setStep("run");
    },
  });

  const fields = useMemo(() => (job && fieldsQ.data ? fieldsQ.data.fields[job.type] : []), [job, fieldsQ.data]);

  const back = { to: "/admin/settings/import-export", label: "Import & export" };
  if (jobQ.error)
    return (
      <Panel className="flex-1">
        <PanelHeader title="Import" back={back} />
        <PanelBody padded>
          <ErrorText error={jobQ.error} />
        </PanelBody>
      </Panel>
    );
  if (!job || !fieldsQ.data || !mapping || !options || !step)
    return (
      <Panel className="flex-1">
        <PanelHeader title="Import" back={back} />
        <PageLoader />
      </Panel>
    );

  const missingRequired = fields.filter((f) => f.required && !mapping[f.key]);
  const contactKeyMissing = job.type === "contacts" && !mapping.email && !mapping.externalId;
  const boardMissing = job.type === "posts" && !mapping.board && !options.defaultBoardId;
  const canContinue = !missingRequired.length && !contactKeyMissing;

  const actions =
    step === "map" && previewQ.data ? (
      <>
        <Button variant="primary" disabled={!canContinue} onClick={() => setStep("options")}>Continue</Button>
      </>
    ) : step === "options" ? (
      <>
        <Button variant="ghost" onClick={() => setStep("map")}>Back to columns</Button>
        <Button variant="primary" disabled={boardMissing} loading={run.isPending} onClick={() => run.mutate({ mapping, options })}>
          {options.dryRun ? "Start test run" : `Import ${job.totalRows.toLocaleString()} rows`}
        </Button>
      </>
    ) : undefined;

  return (
    <SettingsPage
      back={back}
      title={
        <span className="inline-flex items-center gap-2.5">
          Import {TYPE_LABELS[job.type].label.toLowerCase()} <StatusBadge job={job} />
        </span>
      }
      subtitle={`${job.filename} · ${job.totalRows.toLocaleString()} rows`}
      actions={actions}
    >
      <Steps step={step} />

      {step === "map" &&
        (previewQ.error ? (
          <ErrorText error={previewQ.error} />
        ) : !previewQ.data ? (
          <PageLoader />
        ) : (
          <>
            {!canContinue && (
              <Callout tone="danger">
                {contactKeyMissing ? "Match a column to Email or External ID." : `Match a column to ${missingRequired.map((f) => f.label).join(", ")}.`}
              </Callout>
            )}
            <MappingStep
              job={job} preview={previewQ.data} fields={fields} mapping={mapping} setMapping={setMapping} options={options} setOptions={setOptions}
              statuses={statusesQ.data ?? []} boards={boardsQ.data ?? []}
            />
          </>
        ))}

      {step === "options" && (
        <>
          {boardMissing && <Callout tone="danger">Choose a default board.</Callout>}
          <OptionsStep job={job} mapping={mapping} options={options} setOptions={setOptions} statuses={statusesQ.data ?? []} boards={boardsQ.data ?? []} collections={collectionsQ.data ?? []} />
          <ErrorText error={run.error} />
        </>
      )}

      {step === "run" && (
        <SettingsSection title="Progress" layout="stack">
          <JobProgress
            job={job}
            onRunForReal={() => {
              const next = { ...options, dryRun: false };
              setOptions(next);
              run.mutate({ mapping, options: next });
            }}
            onEdit={() => setStep("map")}
          />
          <ErrorText error={run.error} />
        </SettingsSection>
      )}
    </SettingsPage>
  );
}
