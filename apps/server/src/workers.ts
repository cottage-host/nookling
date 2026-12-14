import { startOutboxWorker } from "./services/email.js";
import { startEmailWorkers } from "./services/email-channel.js";
import { startInboxJobs } from "./services/inbox-jobs.js";
import { startMonitorWorker } from "./services/monitor.js";
import { startWebhookWorker } from "./services/webhooks/delivery.js";
import { startPushDispatcher } from "./services/push.js";
import { startIssueSyncWorker } from "./services/integrations/issues/service.js";
import { startChangelogScheduler } from "./services/content/changelog-notify.js";
import { startWorkflowJobs } from "./services/workflows/engine.js";

/** Background jobs, run in-process alongside the HTTP server. */
export function startWorkers() {
  startOutboxWorker();
  startEmailWorkers();
  startInboxJobs();
  startMonitorWorker();
  startWebhookWorker();
  startIssueSyncWorker();
  startPushDispatcher();
  startChangelogScheduler();
  startWorkflowJobs();
}
