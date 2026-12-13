import { Hono } from "hono";
import fs from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import type { AppEnv } from "../lib/auth.js";
import { badRequest, notFound, unauthorized } from "../lib/errors.js";
import { nanoid } from "nanoid";

export const uploads = new Hono<AppEnv>();

const MAX = 20 * 1024 * 1024;
const uploadDir = () => path.resolve(config.dataDir, "uploads");

export async function saveUpload(filename: string, contentType: string, data: Buffer) {
  if (data.length > MAX) throw badRequest("File is too large (max 20 MB)");
  const id = nanoid(20);
  const dir = uploadDir();
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, id);
  await fs.writeFile(file, data);
  const [row] = await db
    .insert(schema.uploads)
    .values({ id, filename: filename.slice(0, 200) || "file", contentType: contentType || "application/octet-stream", size: data.length, path: id })
    .returning();
  return { id: row.id, filename: row.filename, contentType: row.contentType, size: row.size, url: `${config.appUrl}/api/uploads/${row.id}` };
}

/** Team members and identified contacts (widget/portal) can upload. */
uploads.post("/", async (c) => {
  if (!c.get("user") && !c.get("contact")) throw unauthorized();
  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest("No file");
  return c.json(await saveUpload(file.name, file.type, Buffer.from(await file.arrayBuffer())));
});

uploads.get("/:id", async (c) => {
  const row = await db.query.uploads.findFirst({ where: eq(schema.uploads.id, c.req.param("id")) });
  if (!row) throw notFound();
  const data = await fs.readFile(path.join(uploadDir(), row.path)).catch(() => null);
  if (!data) throw notFound();
  const inline = /^(image|video|audio)\//.test(row.contentType) && row.contentType !== "image/svg+xml";
  return c.body(data, 200, {
    "Content-Type": row.contentType,
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${encodeURIComponent(row.filename)}"`,
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
  });
});
