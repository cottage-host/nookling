import { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AppEnv } from "../lib/auth.js";
import { getSetting } from "../lib/settings.js";

/**
 * GET /feedback-widget.js — the embeddable feedback loader (plain JS, no build step).
 * Source: src/static/feedback-widget.js. The workspace brand color is injected at serve time.
 */
export const feedbackWidget = new Hono<AppEnv>();

const here = path.dirname(fileURLToPath(import.meta.url));
const candidates = [
  path.resolve(here, "../static/feedback-widget.js"), // tsx: src/routes → src/static
  path.resolve(here, "../src/static/feedback-widget.js"), // bundled: dist → src/static
  path.resolve(process.cwd(), "src/static/feedback-widget.js"),
];
let cached: string | null = null;
function source() {
  if (cached !== null) return cached;
  const file = candidates.find((f) => fs.existsSync(f));
  const text = file ? fs.readFileSync(file, "utf8") : null;
  if (text && process.env.NODE_ENV === "production") cached = text;
  return text;
}

feedbackWidget.get("/feedback-widget.js", async (c) => {
  const js = source();
  const headers = {
    "Content-Type": "application/javascript; charset=utf-8",
    "Cache-Control": "public, max-age=300",
    "Access-Control-Allow-Origin": "*",
  };
  if (!js) return c.body("// feedback widget source missing", 404, headers);
  const ws = await getSetting("workspace");
  const color = /^#[0-9a-fA-F]{3,8}$/.test(ws.brandColor) ? ws.brandColor : "#2563eb";
  return c.body(js.replace("__NOOKLING_BRAND__", color), 200, headers);
});
