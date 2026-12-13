import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { config } from "../config.js";
import * as schema from "./schema.js";

export const sql = postgres(config.databaseUrl, { max: 10, onnotice: () => {} });
export const db = drizzle(sql, { schema, casing: undefined });
export type DB = typeof db;
export { schema };

/** Run pending migrations. Works both from src (tsx) and dist (bundled). */
export async function runMigrations() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(here, "../drizzle"), path.resolve(here, "../../drizzle"), path.resolve("drizzle")];
  const folder = candidates.find((p) => fs.existsSync(path.join(p, "meta/_journal.json")));
  if (!folder) throw new Error("Migrations folder not found");
  await migrate(db, { migrationsFolder: folder });
}
