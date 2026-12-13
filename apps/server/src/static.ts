import type { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import type { AppEnv } from "./lib/auth.js";
import { customHostPages } from "./routes/domains.js";

/**
 * Serves the built frontends:
 *   /widget.js, /widget/*   the messenger (loader + iframe app)
 *   everything else         the web app (portal + /admin), SPA fallback to index.html
 */
export function mountStatic(app: Hono<AppEnv>) {
  const webRoot = path.resolve(config.webDist);
  const widgetRoot = path.resolve(config.widgetDist);

  app.get("/widget.js", (c) => {
    const file = path.join(widgetRoot, "widget.js");
    if (!fs.existsSync(file)) return c.text("// widget not built", 404);
    return c.body(fs.readFileSync(file), 200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "Access-Control-Allow-Origin": "*",
    });
  });
  app.use("/widget/*", serveStatic({ root: path.relative(process.cwd(), widgetRoot), rewriteRequestPath: (p) => p.replace(/^\/widget/, "") }));

  // Custom domains (help.acme.com, status.acme.com, …): redirects + index.html with the host's area injected.
  const indexFile = path.join(webRoot, "index.html");
  app.use("*", customHostPages(() => (fs.existsSync(indexFile) ? fs.readFileSync(indexFile, "utf8") : null)));

  app.use("/assets/*", serveStatic({ root: path.relative(process.cwd(), webRoot) }));
  app.use("*", serveStatic({ root: path.relative(process.cwd(), webRoot) }));
  app.get("*", (c) => {
    const index = path.join(webRoot, "index.html");
    if (!fs.existsSync(index)) return c.text("Web app not built. Run `pnpm build`, or use the Vite dev server on :5173.", 404);
    return c.html(fs.readFileSync(index, "utf8"));
  });
}
