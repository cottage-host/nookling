import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import type { ImportRowError } from "../../db/schema.js";
import { readImportCsv } from "./csv.js";
import type { ImportType } from "./fields.js";
import { conversationUnits, importers, importOptionsSchema, RowError, type ImportContext, type Tx, type Unit } from "./importers.js";

export type ImportJob = typeof schema.importJobs.$inferSelect;

const BATCH = 100;
const MAX_ERRORS = 500;

/** Jobs running in this process. A "running" job that isn't here was interrupted by a restart. */
const active = new Map<string, { cancel: boolean }>();

export const isActive = (jobId: string) => active.has(jobId);

export function requestCancel(jobId: string) {
  const a = active.get(jobId);
  if (a) a.cancel = true;
  return Boolean(a);
}

/** Mark jobs left "running"/"queued" by a previous process as failed. */
export async function reconcile(job: ImportJob): Promise<ImportJob> {
  if ((job.status === "running" || job.status === "queued") && !active.has(job.id)) {
    const [j] = await db
      .update(schema.importJobs)
      .set({ status: "failed", error: "The import was interrupted (the server restarted). Run it again.", finishedAt: new Date() })
      .where(eq(schema.importJobs.id, job.id))
      .returning();
    return j;
  }
  return job;
}

class DryRunRollback extends Error {}

export function startImport(job: ImportJob) {
  active.set(job.id, { cancel: false });
  void runImport(job)
    .catch(async (err) => {
      console.error("import failed", job.id, err);
      await db
        .update(schema.importJobs)
        .set({ status: "failed", error: err instanceof Error ? err.message : String(err), finishedAt: new Date() })
        .where(eq(schema.importJobs.id, job.id));
    })
    .finally(() => active.delete(job.id));
}

async function runImport(job: ImportJob) {
  const type = job.type as ImportType;
  const options = importOptionsSchema.parse(job.options);
  const { headers, rows } = await readImportCsv(job.id);
  const index = new Map(headers.map((h, i) => [h, i]));
  const col = new Map(Object.entries(job.mapping).map(([field, header]) => [field, index.get(header) ?? -1]));
  const get = (r: number, field: string) => {
    const i = col.get(field) ?? -1;
    return i >= 0 ? (rows[r][i] ?? "") : "";
  };
  const cell = (r: number, header: string) => {
    const i = index.get(header) ?? -1;
    return i >= 0 ? (rows[r][i] ?? "") : "";
  };
  const units: Unit[] = type === "conversations" ? conversationUnits(rows.length, get) : rows.map((_, r) => ({ rows: [r] }));
  const importer = importers[type];
  const cache = new Map<string, unknown>();
  const counts = { created: 0, updated: 0, skipped: 0, failed: 0, processedRows: 0 };
  const errors: ImportRowError[] = [];
  const state = active.get(job.id)!;

  await db
    .update(schema.importJobs)
    .set({ status: "running", totalRows: rows.length, processedRows: 0, created: 0, updated: 0, skipped: 0, failed: 0, errors: [], error: null, startedAt: new Date(), finishedAt: null })
    .where(eq(schema.importJobs.id, job.id));

  const processBatch = async (tx: Tx, batch: Unit[]) => {
    for (const unit of batch) {
      const ctx: ImportContext = { tx, options, jobId: job.id, userId: job.createdById, get, cell, cache };
      try {
        // Savepoint per unit: a bad row rolls back only itself.
        const outcome = await tx.transaction((sp) => importer({ ...ctx, tx: sp }, unit));
        counts[outcome]++;
      } catch (err) {
        counts.failed++;
        cache.clear();
        if (errors.length < MAX_ERRORS) {
          const message = err instanceof RowError ? err.message : `Couldn't save: ${(err as Error).message?.split("\n")[0] ?? "unknown error"}`;
          errors.push({ row: unit.rows[0] + 2, message });
        }
      }
      counts.processedRows += unit.rows.length;
    }
  };

  const progress = () => db.update(schema.importJobs).set({ ...counts, errors }).where(eq(schema.importJobs.id, job.id));
  let cancelled = false;

  if (options.dryRun) {
    // Everything happens inside one transaction that is always rolled back, so the counts are exact
    // (duplicates within the file, records created by earlier rows) but nothing is saved.
    await db
      .transaction(async (tx) => {
        for (let i = 0; i < units.length; i += BATCH) {
          if (state.cancel) {
            cancelled = true;
            break;
          }
          await processBatch(tx, units.slice(i, i + BATCH));
          await progress();
        }
        throw new DryRunRollback();
      })
      .catch((e) => {
        if (!(e instanceof DryRunRollback)) throw e;
      });
  } else {
    for (let i = 0; i < units.length; i += BATCH) {
      if (state.cancel) {
        cancelled = true;
        break;
      }
      await db.transaction((tx) => processBatch(tx, units.slice(i, i + BATCH)));
      await progress();
    }
  }

  await db
    .update(schema.importJobs)
    .set({ ...counts, errors, status: cancelled ? "cancelled" : "done", finishedAt: new Date() })
    .where(eq(schema.importJobs.id, job.id));
}
