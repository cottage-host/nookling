import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { ZodError } from "zod";
import { type AppEnv, loadIdentity } from "./lib/auth.js";
import { auth } from "./routes/auth.js";
import { portalAuth } from "./routes/portal-auth.js";
import { settingsRoutes } from "./routes/settings.js";
import { uploads } from "./routes/uploads.js";
import { inbox } from "./routes/inbox.js";
import { contactsRoutes } from "./routes/contacts.js";
import { companiesRoutes } from "./routes/companies.js";
import { widget } from "./routes/widget.js";
import { emailInbound } from "./routes/email-inbound.js";
import { help } from "./routes/help.js";
import { feedback } from "./routes/feedback.js";
import { changelog } from "./routes/changelog.js";
import { status } from "./routes/status.js";
import { notificationsRoutes } from "./routes/notifications.js";
import { feedbackWidget } from "./routes/feedback-widget.js";
import { teamsRoutes } from "./routes/teams.js";
import { searchRoutes } from "./routes/search.js";
import { reportsRoutes } from "./routes/reports.js";
import { apiV1 } from "./routes/api-v1/index.js";
import { developers } from "./routes/developers.js";
import { importsRoutes } from "./routes/imports.js";
import { slackRoutes } from "./routes/integrations-slack.js";
import { githubRoutes, issueLinkRoutes, linearRoutes } from "./routes/integrations-issues.js";
import { domainsRoutes, health } from "./routes/domains.js";
import { pushRoutes } from "./routes/push.js";
import { workflowsRoutes } from "./routes/workflows.js";
import { aiRoutes } from "./routes/ai.js";
import { registerWorkflowHooks } from "./services/workflows/engine.js";
import { ensureDomains } from "./lib/domains.js";
import { featureOn } from "./lib/settings.js";

export function createApp() {
  registerWorkflowHooks();
  const app = new Hono<AppEnv>();
  void ensureDomains(); // custom-domain cache, used by publicUrl() in emails/feeds

  app.use("*", secureHeaders({ xFrameOptions: false, crossOriginResourcePolicy: false, crossOriginOpenerPolicy: false }));
  app.use("*", loadIdentity);

  app.onError((err, c) => {
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return c.json({ error: first ? `${first.path.join(".") || "input"}: ${first.message}` : "Invalid input", issues: err.issues }, 400);
    }
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    if (err instanceof SyntaxError) return c.json({ error: "Invalid JSON" }, 400);
    console.error(err);
    return c.json({ error: "Something went wrong" }, 500);
  });

  app.get("/healthz", (c) => c.json({ ok: true }));
  app.route("/", feedbackWidget);

  const api = new Hono<AppEnv>();
  // A module that's turned off answers 404 to everyone but the team, who can still reach its
  // data (it comes back intact when the module is turned on again).
  for (const [path, feature] of [["/help", "help"], ["/feedback", "feedback"], ["/changelog", "changelog"], ["/status", "status"]] as const) {
    api.use(`${path}/*`, async (c, next) => {
      if (!c.get("user") && !(await featureOn(feature))) return c.json({ error: "Not found" }, 404);
      await next();
    });
  }
  api.route("/auth", auth);
  api.route("/portal/auth", portalAuth);
  api.route("/settings", settingsRoutes);
  api.route("/ai", aiRoutes);
  api.route("/uploads", uploads);
  api.route("/inbox", inbox);
  api.route("/contacts", contactsRoutes);
  api.route("/companies", companiesRoutes);
  api.route("/widget", widget);
  api.route("/email", emailInbound);
  api.route("/help", help);
  api.route("/feedback", feedback);
  api.route("/changelog", changelog);
  api.route("/status", status);
  api.route("/notifications", notificationsRoutes);
  api.route("/teams", teamsRoutes);
  api.route("/search", searchRoutes);
  api.route("/reports", reportsRoutes);
  api.route("/imports", importsRoutes);
  api.route("/v1", apiV1);
  api.route("/developers", developers);
  api.route("/integrations/slack", slackRoutes);
  api.route("/integrations/github", githubRoutes);
  api.route("/integrations/linear", linearRoutes);
  api.route("/integrations/issues", issueLinkRoutes);
  api.get("/health", health);
  api.route("/domains", domainsRoutes);
  api.route("/push", pushRoutes);
  api.route("/workflows", workflowsRoutes);
  api.all("*", (c) => c.json({ error: "Not found" }, 404));
  app.route("/api", api);

  return app;
}
