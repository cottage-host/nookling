import { Hono } from "hono";
import { desc, eq } from "drizzle-orm";
import { stringify } from "csv-stringify/sync";
import { z } from "zod";
import { db, schema } from "../db/index.js";
import { type AppEnv, requireAdmin } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { MAX_IMPORT_BYTES, deleteImportFile, parseCsv, readImportCsv, saveImportFile } from "../services/imports/csv.js";
import { IMPORT_FIELDS, IMPORT_TYPES, suggestMapping, type ImportType } from "../services/imports/fields.js";
import { columnValues, importOptionsSchema } from "../services/imports/importers.js";
import { isActive, reconcile, requestCancel, startImport, type ImportJob } from "../services/imports/runner.js";
import { EXPORT_DATASETS, exportCsv, jsonBackup, type ExportDataset } from "../services/imports/exports.js";

/** Settings → Import & export. Admins only. */
export const importsRoutes = new Hono<AppEnv>();
importsRoutes.use("*", requireAdmin);

const J = schema.importJobs;
const PREVIEW_ROWS = 20;

async function jobDTO(job: ImportJob) {
  const j = await reconcile(job);
  const by = j.createdById ? await db.query.users.findFirst({ where: eq(schema.users.id, j.createdById), columns: { id: true, name: true } }) : null;
  return {
    id: j.id,
    type: j.type,
    filename: j.filename,
    status: j.status,
    dryRun: j.dryRun,
    headers: j.headers,
    mapping: j.mapping,
    options: j.options,
    totalRows: j.totalRows,
    processedRows: j.processedRows,
    created: j.created,
    updated: j.updated,
    skipped: j.skipped,
    failed: j.failed,
    errors: j.errors.slice(0, 100),
    errorCount: j.errors.length,
    error: j.error,
    createdBy: by ?? null,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
    createdAt: j.createdAt,
  };
}

async function loadJob(id: string) {
  const job = await db.query.importJobs.findFirst({ where: eq(J.id, id) });
  if (!job) throw notFound("Import not found");
  return job;
}

importsRoutes.get("/fields", (c) => c.json({ types: IMPORT_TYPES, fields: IMPORT_FIELDS, exports: EXPORT_DATASETS }));

importsRoutes.get("/", async (c) => {
  const rows = await db.select().from(J).orderBy(desc(J.createdAt)).limit(50);
  return c.json(await Promise.all(rows.map(jobDTO)));
});

/** Upload a CSV for a target type → headers, preview rows, row count and a suggested mapping. */
importsRoutes.post("/", async (c) => {
  const len = Number(c.req.header("content-length") ?? 0);
  if (len > MAX_IMPORT_BYTES + 64 * 1024) throw badRequest("That file is larger than 25 MB. Split it into smaller files and import them one by one.");
  const form = await c.req.formData();
  const type = z.enum(IMPORT_TYPES).parse(form.get("type"));
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest("Choose a CSV file to upload");
  if (file.size > MAX_IMPORT_BYTES) throw badRequest("That file is larger than 25 MB. Split it into smaller files and import them one by one.");
  const data = Buffer.from(await file.arrayBuffer());
  if (data.subarray(0, 4).toString("binary") === "PK\u0003\u0004") throw badRequest("That looks like an Excel file. Save it as CSV (UTF-8) and upload again.");
  let parsed;
  try {
    parsed = parseCsv(data);
  } catch (e) {
    throw badRequest(`Couldn't read that CSV: ${(e as Error).message}`);
  }
  if (!parsed.headers.length) throw badRequest("That file is empty");
  if (!parsed.rows.length) throw badRequest("That file has a header row but no data rows");
  const { mapping, attributeColumns } = suggestMapping(type, parsed.headers);
  const [job] = await db
    .insert(J)
    .values({
      type,
      filename: (file.name || "import.csv").slice(0, 200),
      headers: parsed.headers,
      mapping,
      options: { attributeColumns },
      totalRows: parsed.rows.length,
      createdById: c.get("user")!.id,
    })
    .returning();
  await saveImportFile(job.id, data);
  return c.json(
    {
      job: await jobDTO(job),
      headers: parsed.headers,
      preview: parsed.rows.slice(0, PREVIEW_ROWS),
      rowCount: parsed.rows.length,
      delimiter: parsed.delimiter,
      suggestedMapping: mapping,
      attributeColumns,
    },
    201,
  );
});

importsRoutes.get("/:id", async (c) => c.json(await jobDTO(await loadJob(c.req.param("id")))));

/** Headers + preview rows again (when reopening a pending import). */
importsRoutes.get("/:id/preview", async (c) => {
  const job = await loadJob(c.req.param("id"));
  const parsed = await readImportCsv(job.id).catch(() => null);
  if (!parsed) throw notFound("The uploaded file is gone. Upload it again.");
  return c.json({ headers: parsed.headers, preview: parsed.rows.slice(0, PREVIEW_ROWS), rowCount: parsed.rows.length, delimiter: parsed.delimiter });
});

/** Distinct values of a column (for mapping source statuses/boards to Nookling ones). */
importsRoutes.get("/:id/values", async (c) => {
  const job = await loadJob(c.req.param("id"));
  const q = z.object({ column: z.string(), kind: z.enum(["status", "board"]) }).parse(c.req.query());
  const parsed = await readImportCsv(job.id).catch(() => null);
  if (!parsed) throw notFound("The uploaded file is gone. Upload it again.");
  const i = parsed.headers.indexOf(q.column);
  if (i < 0) throw badRequest(`No column named "${q.column}"`);
  return c.json(await columnValues(q.kind, parsed.rows.map((r) => r[i] ?? "")));
});

const runBody = z.object({
  mapping: z.record(z.string(), z.string()),
  options: importOptionsSchema,
});

/** Start (or re-run) an import with the confirmed mapping. Dry runs save nothing. */
importsRoutes.post("/:id/run", async (c) => {
  const job = await reconcile(await loadJob(c.req.param("id")));
  if (job.status === "running" || job.status === "queued" || isActive(job.id)) throw badRequest("This import is already running");
  const body = runBody.parse(await c.req.json());
  const type = job.type as ImportType;
  const mapping = Object.fromEntries(Object.entries(body.mapping).filter(([field, header]) => header && IMPORT_FIELDS[type].some((f) => f.key === field)));
  for (const [field, header] of Object.entries(mapping)) if (!job.headers.includes(header)) throw badRequest(`Column "${header}" isn't in the file`);
  const missing = IMPORT_FIELDS[type].filter((f) => f.required && !mapping[f.key]);
  if (missing.length) throw badRequest(`Choose a column for ${missing.map((f) => f.label).join(", ")}`);
  if (type === "contacts" && !mapping.email && !mapping.externalId) throw badRequest("Choose a column for Email or External ID");
  if (type === "posts" && !mapping.board && !body.options.defaultBoardId) throw badRequest("Choose a Board column or a default board");
  body.options.attributeColumns = body.options.attributeColumns.filter((h) => job.headers.includes(h) && !Object.values(mapping).includes(h));
  if (!(await readImportCsv(job.id).catch(() => null))) throw badRequest("The uploaded file is gone. Upload it again.");

  const [queued] = await db
    .update(J)
    .set({ mapping, options: body.options, dryRun: body.options.dryRun, status: "queued", processedRows: 0, created: 0, updated: 0, skipped: 0, failed: 0, errors: [], error: null, finishedAt: null })
    .where(eq(J.id, job.id))
    .returning();
  startImport(queued);
  return c.json(await jobDTO(queued), 202);
});

importsRoutes.post("/:id/cancel", async (c) => {
  const job = await loadJob(c.req.param("id"));
  if (!requestCancel(job.id)) throw badRequest("This import isn't running");
  return c.json({ ok: true });
});

importsRoutes.delete("/:id", async (c) => {
  const job = await loadJob(c.req.param("id"));
  if (isActive(job.id)) throw badRequest("Cancel the import before deleting it");
  await db.delete(J).where(eq(J.id, job.id));
  await deleteImportFile(job.id);
  return c.json({ ok: true });
});

/** Row errors as CSV: row number, message, then the original row so it can be fixed and re-imported. */
importsRoutes.get("/:id/errors.csv", async (c) => {
  const job = await loadJob(c.req.param("id"));
  const parsed = await readImportCsv(job.id).catch(() => null);
  const lines: unknown[][] = [["Row", "Error", ...(parsed?.headers ?? [])]];
  for (const e of job.errors) lines.push([e.row, e.message, ...(parsed?.rows[e.row - 2] ?? [])]);
  const base = job.filename.replace(/\.[^.]+$/, "");
  return c.body("﻿" + stringify(lines, { record_delimiter: "windows" }), 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${encodeURIComponent(`${base}-errors.csv`)}"`,
  });
});

/* ───────────── Exports ───────────── */

function streamed(iter: AsyncIterable<string>, filename: string, contentType: string) {
  const enc = new TextEncoder();
  const body = ReadableStream.from(
    (async function* () {
      for await (const chunk of iter) yield enc.encode(chunk);
    })(),
  );
  return new Response(body, {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

const stamp = () => new Date().toISOString().slice(0, 10);

const exportQuery = z.object({
  from: z.coerce.date().optional(),
  /** Inclusive end day: YYYY-MM-DD covers that whole day. */
  to: z.string().optional(),
  voters: z.enum(["1", "true", "0", "false"]).optional(),
});

importsRoutes.get("/export/backup.json", () => streamed(jsonBackup(), `nookling-backup-${stamp()}.json`, "application/json; charset=utf-8"));

importsRoutes.get("/export/:dataset", (c) => {
  const name = c.req.param("dataset").replace(/\.csv$/, "");
  const dataset = z.enum(EXPORT_DATASETS).parse(name) as ExportDataset;
  const q = exportQuery.parse(c.req.query());
  let to: Date | null = null;
  if (q.to) {
    to = new Date(q.to);
    if (Number.isNaN(to.getTime())) throw badRequest("to: invalid date");
    if (/^\d{4}-\d{2}-\d{2}$/.test(q.to)) to = new Date(to.getTime() + 86400_000);
  }
  return streamed(
    exportCsv(dataset, { from: q.from ?? null, to, voters: q.voters === "1" || q.voters === "true" }),
    `nookling-${dataset}-${stamp()}.csv`,
    "text/csv; charset=utf-8",
  );
});
