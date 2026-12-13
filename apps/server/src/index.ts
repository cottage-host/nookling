import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { config } from "./config.js";
import { runMigrations } from "./db/index.js";
import { createApp } from "./app.js";
import { startWorkers } from "./workers.js";

if (process.env.SKIP_MIGRATIONS !== "true") await runMigrations();

const app = createApp();
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
const { mountWs } = await import("./routes/ws.js");
mountWs(app, upgradeWebSocket);
const { mountStatic } = await import("./static.js");
mountStatic(app);

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`Nookling listening on http://localhost:${info.port} (public URL ${config.appUrl})`);
});
injectWebSocket(server);

if (!config.disableWorkers) startWorkers();

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    server.close();
    process.exit(0);
  });
}
