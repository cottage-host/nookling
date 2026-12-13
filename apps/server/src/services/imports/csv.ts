import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { config } from "../../config.js";

export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;

export const importDir = () => path.resolve(config.dataDir, "imports");
export const importFile = (jobId: string) => path.join(importDir(), `${jobId}.csv`);

export async function saveImportFile(jobId: string, data: Buffer) {
  await fs.mkdir(importDir(), { recursive: true });
  await fs.writeFile(importFile(jobId), data);
}

export async function deleteImportFile(jobId: string) {
  await fs.rm(importFile(jobId), { force: true });
}

/** Pick the delimiter (comma, semicolon or tab) that appears most often outside quotes in the first lines. */
export function detectDelimiter(text: string): string {
  const sample = text.slice(0, 64 * 1024);
  const counts: Record<string, number> = { ",": 0, ";": 0, "\t": 0 };
  let inQuotes = false;
  let lines = 0;
  for (let i = 0; i < sample.length && lines < 20; i++) {
    const ch = sample[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes) {
      if (ch === "\n") lines++;
      else if (ch in counts) counts[ch]++;
    }
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ",";
}

export type ParsedCsv = { headers: string[]; rows: string[][]; delimiter: string };

/** Parse a whole CSV file: BOM stripped, quoted multiline fields, ragged rows padded, duplicate headers made unique. */
export function parseCsv(data: Buffer | string): ParsedCsv {
  let text = typeof data === "string" ? data : data.toString("utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const delimiter = detectDelimiter(text);
  const records = parse(text, {
    delimiter,
    bom: true,
    relax_column_count: true,
    relax_quotes: true,
    skip_empty_lines: true,
    skip_records_with_empty_values: true,
  }) as string[][];
  if (!records.length) return { headers: [], rows: [], delimiter };
  const seen = new Map<string, number>();
  const headers = records[0].map((h, i) => {
    const base = h.trim() || `Column ${i + 1}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n > 1 ? `${base} (${n})` : base;
  });
  const rows = records.slice(1).map((r) => headers.map((_, i) => (r[i] ?? "").trim()));
  return { headers, rows, delimiter };
}

export async function readImportCsv(jobId: string) {
  return parseCsv(await fs.readFile(importFile(jobId)));
}
