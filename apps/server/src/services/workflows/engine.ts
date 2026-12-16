import { AsyncLocalStorage } from "node:async_hooks";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { onConversationUpdated, onMessageCreated } from "../conversations.js";
import { onEvent, type EventType } from "../webhooks/events.js";
import { actionMeta } from "./catalog.js";
import { matches } from "./conditions.js";
import { loadContext, pageOf, type Ctx, type Refs } from "./context.js";
import { childLists, definitionSchema, stepAt, walkSteps, type Definition, type Step } from "./definition.js";
import { formatMinutes, runAction, type RunInfo } from "./actions.js";
import { onCustomerMessage as aiOnCustomerMessage, teammateReplied as aiTeammateReplied } from "../ai/agent.js";

/**
 * Runs workflows. Triggers arrive from the conversation pipeline's hooks, the webhook event
 * bus and a timer; each matching live workflow gets a run that executes its steps in order.
 * A run that waits (for time, or for the customer's reply) is saved with a cursor and picked
 * up again later, with fresh data.
 *
 * As in Intercom, when several workflows match one event, every "background" workflow runs
 * but only the first customer-facing one (in the list's order) does, so a customer never gets
 * two bots talking at once.
 */

type Workflow = typeof schema.workflows.$inferSelect;
type Run = typeof schema.workflowRuns.$inferSelect;

/** Workflows a change came from, so a workflow can't set itself off and chains stay short. */
const chain = new AsyncLocalStorage<{
  depth: number;
  workflowIds: Set<string>;
}>();
const MAX_DEPTH = 4;
const MAX_STEPS_PER_SLICE = 200;
const MAX_LOG = 200;

export const parseDefinition = (raw: unknown): Definition => definitionSchema.parse(raw ?? {}) as Definition;
export const isCustomerFacing = (def: Definition) => [...walkSteps(def.steps)].some((s) => actionMeta(s.type)?.customerFacing);

const asList = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);

/** Trigger options (e.g. "changed to Closed") checked against the subject. */
function triggerMatches(def: Definition, ctx: Ctx) {
  const cfg = def.trigger.config ?? {};
  const pick = (key: string, actual: string | null | undefined) => {
    const wanted = asList(cfg[key]);
    return !wanted.length || (actual != null && wanted.includes(actual));
  };
  switch (def.trigger.type) {
    case "conversation.state_changed":
      return pick("states", ctx.conversation?.status);
    case "ticket.created":
      return pick("ticketTypeIds", ctx.conversation?.ticketTypeId);
    case "ticket.state_changed":
      return pick("states", ctx.conversation?.ticketState);
    case "feedback.post_status_changed":
      return pick("statusIds", ctx.post?.statusId);
    case "status.component_status_changed":
      return pick("statuses", ctx.component?.status);
    case "contact.event": {
      const wanted = String(cfg.event ?? "").trim().toLowerCase();
      return Boolean(wanted) && ctx.event?.name.trim().toLowerCase() === wanted;
    }
    case "contact.page_visit": {
      const page = pageOf(ctx);
      if (!page) return false;
      const seconds = Math.max(0, Math.round(Number(cfg.seconds) || 0));
      return page.seconds === seconds && urlMatches(String(cfg.match ?? "contains"), String(cfg.url ?? ""), page.url);
    }
    default:
      return true;
  }
}

/**
 * A page rule against a visited URL, case-insensitive. "Is" and patterns (where * is any text)
 * compare the whole URL or just its path, so "/pricing" works as well as the full address.
 */
export function urlMatches(match: string, wanted: string, url: string) {
  const w = wanted.trim().toLowerCase();
  const u = url.trim().toLowerCase();
  if (!w) return false;
  if (match !== "is" && match !== "pattern") return u.includes(w);
  let path = u;
  try {
    const parsed = new URL(u);
    path = parsed.pathname + parsed.search;
  } catch {
    /* not a full URL: compare as given */
  }
  const trim = (x: string) => (x.length > 1 ? x.replace(/\/$/, "") : x);
  const candidates = [u, path, path.split("?")[0]!].map(trim);
  if (match === "is") return candidates.includes(trim(w));
  const re = new RegExp(`^${w.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  return candidates.some((c) => re.test(c)) || re.test(u);
}

/**
 * Seconds on a page that live "visits a page" workflows wait for (0: as soon as it opens). The
 * messenger reports those moments, and nothing at all when the list is empty.
 */
export async function pageDelays() {
  const list = await liveWorkflows("contact.page_visit");
  const out = new Set<number>();
  for (const w of list) {
    try {
      const seconds = Math.round(Number(parseDefinition(w.liveDefinition).trigger.config?.seconds) || 0);
      if (seconds >= 0 && seconds <= 3600) out.add(seconds);
    } catch {
      /* skip a broken definition */
    }
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * "How often per person" for event and page workflows, as a dedupe key: the run table holds one
 * run per workflow and key, so a second one in the same period doesn't start.
 */
export function frequencyKey(def: Definition, contactId: string | null | undefined, now = new Date()): string | undefined {
  if (def.trigger.type !== "contact.event" && def.trigger.type !== "contact.page_visit") return undefined;
  if (!contactId) return undefined;
  const f = String(def.trigger.config?.frequency ?? (def.trigger.type === "contact.event" ? "daily" : "once"));
  const day = Math.floor(now.getTime() / 86_400_000);
  if (f === "once") return `freq:${contactId}`;
  if (f === "daily") return `freq:${contactId}:d${day}`;
  // Weeks start on Monday (1970-01-01 was a Thursday).
  if (f === "weekly") return `freq:${contactId}:w${Math.floor((day + 3) / 7)}`;
  return undefined;
}

async function liveWorkflows(trigger: string) {
  return db
    .select()
    .from(schema.workflows)
    .where(and(eq(schema.workflows.trigger, trigger), eq(schema.workflows.status, "live")))
    .orderBy(asc(schema.workflows.position), asc(schema.workflows.createdAt));
}

/**
 * Something happened: start a run of every live workflow for `trigger` whose options and
 * conditions match. Returns the runs started. Never throws (errors are logged).
 */
export async function fireTrigger(trigger: string, refs: Refs, opts: { skipCustomerFacing?: boolean; dedupeKey?: string; vars?: Record<string, unknown> } = {}) {
  return (await fire(trigger, refs, opts)).started;
}

/** fireTrigger, also saying whether a customer-facing workflow started (the AI agent then stays out). */
async function fire(trigger: string, refs: Refs, opts: { skipCustomerFacing?: boolean; dedupeKey?: string; vars?: Record<string, unknown> } = {}): Promise<{ started: string[]; customerFacing: boolean }> {
  const none = { started: [] as string[], customerFacing: false };
  try {
    const store = chain.getStore();
    if (store && store.depth >= MAX_DEPTH) return none;
    const list = (await liveWorkflows(trigger)).filter((w) => !store?.workflowIds.has(w.id));
    if (!list.length) return none;
    const ctx = await loadContext(refs, opts.vars ?? {});
    if (ctx.conversation?.spam) return none;
    let customerFacingTaken = Boolean(opts.skipCustomerFacing);
    let customerFacing = false;
    const started: string[] = [];
    for (const w of list) {
      let def: Definition;
      try {
        def = parseDefinition(w.liveDefinition);
      } catch {
        continue;
      }
      const facing = isCustomerFacing(def);
      if (facing && customerFacingTaken) continue;
      if (!triggerMatches(def, ctx) || !(await matches(ctx, def.when))) continue;
      if (facing) customerFacingTaken = customerFacing = true;
      const run = await startRun(w, def, { ...refs }, { ...(opts.vars ?? {}) }, { dedupeKey: opts.dedupeKey ?? frequencyKey(def, ctx.contact?.id) });
      if (run) started.push(run);
    }
    return { started, customerFacing };
  } catch (err) {
    console.error(`workflow trigger ${trigger} failed`, err);
    return none;
  }
}

async function startRun(w: Workflow, def: Definition, refs: Refs, vars: Record<string, unknown>, opts: { dedupeKey?: string; parentRunId?: string } = {}) {
  const [run] = await db
    .insert(schema.workflowRuns)
    .values({
      workflowId: w.id,
      trigger: def.trigger.type,
      definition: def as unknown as Record<string, unknown>,
      subject: refs as Record<string, string | null>,
      conversationId: refs.conversationId ?? null,
      vars,
      status: "running",
      cursor: [0],
      dedupeKey: opts.dedupeKey ?? null,
      parentRunId: opts.parentRunId ?? null,
    })
    .onConflictDoNothing()
    .returning();
  if (!run) return null; // already ran for this moment (dedupe)
  await execute(run, w);
  return run.id;
}

const logEntry = (step: Step | null, ok: boolean, note: string) => ({
  at: new Date().toISOString(),
  stepId: step?.id ?? null,
  type: step?.type ?? "run",
  ok,
  note,
});

/** Next position after `path` in the same list. */
const next = (path: number[]) => [...path.slice(0, -1), path[path.length - 1]! + 1];

/**
 * Run steps from the run's cursor until the workflow ends or waits. `resume` carries what
 * woke a waiting run (the customer's reply, or the wait being over).
 */
async function execute(run: Run, workflow?: Workflow, resume?: { reply?: string }) {
  const w =
    workflow ??
    (await db.query.workflows.findFirst({
      where: eq(schema.workflows.id, run.workflowId),
    }));
  if (!w) return;
  const def = parseDefinition(run.definition);
  const refs = { ...(run.subject as Refs) };
  const vars = { ...run.vars };
  const log = [...run.log];
  const info: RunInfo = {
    workflowId: w.id,
    workflowName: w.name,
    runId: run.id,
    actorUserId: w.updatedById ?? w.createdById,
  };
  let path = run.cursor?.length ? [...run.cursor] : [0];
  const store = chain.getStore();
  const scope = {
    depth: (store?.depth ?? 0) + 1,
    workflowIds: new Set([...(store?.workflowIds ?? []), w.id]),
  };

  const save = (patch: Partial<typeof schema.workflowRuns.$inferInsert>) =>
    db
      .update(schema.workflowRuns)
      .set({
        vars,
        log: log.slice(-MAX_LOG),
        subject: refs as Record<string, string | null>,
        // A step can start a conversation; replies to it then reach this run.
        conversationId: refs.conversationId ?? null,
        ...patch,
      })
      .where(eq(schema.workflowRuns.id, run.id));

  await chain.run(scope, async () => {
    try {
      const ctx = await loadContext(refs, vars);
      if (ctx.conversation?.spam) {
        log.push(logEntry(null, true, "Stopped: the conversation was marked as spam"));
        return save({
          status: "stopped",
          finishedAt: new Date(),
          cursor: null,
          waitingFor: null,
          resumeAt: null,
        });
      }

      // Pick up where the run left off.
      if (resume) {
        const at = stepAt(def.steps, path);
        if (at) {
          if (resume.reply !== undefined && (at.step.type === "reply_buttons" || at.step.type === "collect_reply")) {
            vars.reply = resume.reply;
            ctx.vars = vars;
            if (at.step.type === "collect_reply") {
              const key = String(at.step.params?.saveTo ?? "").trim();
              if (key && ctx.contact) {
                const attributes = {
                  ...(ctx.contact.attributes ?? {}),
                  [key]: resume.reply,
                };
                await db.update(schema.contacts).set({ attributes }).where(eq(schema.contacts.id, ctx.contact.id));
                ctx.contact = { ...ctx.contact, attributes };
              }
              log.push(logEntry(at.step, true, key ? `Got a reply (saved as ${key})` : "Got a reply"));
              path = next(path);
            } else {
              const buttons = at.step.buttons ?? [];
              const pickedIndex = buttons.findIndex((b) => b.label.trim().toLowerCase() === resume.reply!.trim().toLowerCase());
              if (pickedIndex >= 0) {
                log.push(logEntry(at.step, true, `Customer chose “${buttons[pickedIndex]!.label}”`));
                path = [...path, pickedIndex, 0];
              } else if (at.step.otherwise) {
                log.push(logEntry(at.step, true, "Customer typed a reply instead"));
                path = [...path, buttons.length, 0];
              } else {
                log.push(logEntry(at.step, true, "Customer typed a reply instead; the workflow ends here"));
                return save({
                  status: "completed",
                  finishedAt: new Date(),
                  cursor: null,
                  waitingFor: null,
                  resumeAt: null,
                });
              }
            }
          } else {
            log.push(logEntry(at.step, true, "Wait over"));
            path = next(path);
          }
        }
      }

      for (let n = 0; n < MAX_STEPS_PER_SLICE; n++) {
        const at = stepAt(def.steps, path);
        if (!at) {
          log.push(logEntry(null, true, "Finished"));
          return save({
            status: "completed",
            finishedAt: new Date(),
            cursor: null,
            waitingFor: null,
            resumeAt: null,
          });
        }
        const step = at.step;

        if (step.type === "branches") {
          const branches = step.branches ?? [];
          let chosen = -1;
          for (let i = 0; i < branches.length; i++) {
            if (await matches(ctx, branches[i]!.when)) {
              chosen = i;
              break;
            }
          }
          if (chosen >= 0) {
            log.push(logEntry(step, true, `Took branch “${branches[chosen]!.name || `Branch ${chosen + 1}`}”`));
            path = [...path, chosen, 0];
          } else if (step.otherwise) {
            log.push(logEntry(step, true, "No branch matched: took “Otherwise”"));
            path = [...path, childLists(step).length - 1, 0];
          } else {
            log.push(logEntry(step, true, "No branch matched"));
            return save({
              status: "completed",
              finishedAt: new Date(),
              cursor: null,
              waitingFor: null,
              resumeAt: null,
            });
          }
          continue;
        }

        if (step.type === "run_workflow") {
          const target = await db.query.workflows.findFirst({
            where: eq(schema.workflows.id, String(step.params?.workflowId ?? "")),
          });
          if (!target || target.status !== "live" || target.trigger !== "reusable") {
            log.push(logEntry(step, false, "Skipped: that workflow isn't a live reusable workflow"));
          } else if (scope.workflowIds.has(target.id) || scope.depth >= MAX_DEPTH) {
            log.push(logEntry(step, false, `Skipped: “${target.name}” is already running in this chain`));
          } else {
            await startRun(target, parseDefinition(target.liveDefinition), refs, { ...vars }, { parentRunId: run.id });
            log.push(logEntry(step, true, `Ran “${target.name}”`));
          }
          path = next(path);
          continue;
        }

        let result;
        try {
          result = await runAction(ctx, step, info);
        } catch (err) {
          result = { ok: false, note: `Failed: ${(err as Error).message}` };
        }
        // Steps can create objects later steps use (e.g. a feedback post from a conversation).
        Object.assign(refs, ctx.refs);
        log.push(logEntry(step, result.ok !== false, result.note));
        if (result.stop) {
          return save({
            status: "completed",
            finishedAt: new Date(),
            cursor: null,
            waitingFor: null,
            resumeAt: null,
          });
        }

        if (result.wait?.kind === "time") {
          return save({
            status: "waiting",
            cursor: path,
            waitingFor: "time",
            resumeAt: result.wait.until,
          });
        }
        if (result.wait?.kind === "reply") {
          return save({
            status: "waiting",
            cursor: path,
            waitingFor: "reply",
            resumeAt: null,
          });
        }
        if (step.type === "reply_buttons") {
          // Couldn't ask (no buttons): end here rather than fall into the paths.
          return save({
            status: "completed",
            finishedAt: new Date(),
            cursor: null,
            waitingFor: null,
            resumeAt: null,
          });
        }
        path = next(path);
      }
      log.push(logEntry(null, false, `Stopped after ${MAX_STEPS_PER_SLICE} steps`));
      return save({
        status: "failed",
        error: "Too many steps",
        finishedAt: new Date(),
        cursor: null,
      });
    } catch (err) {
      console.error(`workflow run ${run.id} failed`, err);
      log.push(logEntry(null, false, `Failed: ${(err as Error).message}`));
      return save({
        status: "failed",
        error: (err as Error).message,
        finishedAt: new Date(),
        cursor: null,
      });
    }
  });
}

/** Claim waiting runs atomically, so two workers never resume the same one. */
async function claim(where: ReturnType<typeof and>) {
  return db
    .update(schema.workflowRuns)
    .set({ status: "running", waitingFor: null, resumeAt: null })
    .where(and(eq(schema.workflowRuns.status, "waiting"), where))
    .returning();
}

/** The customer answered: resume runs waiting for a reply in this conversation. True if any did. */
async function resumeWithReply(conversationId: string, reply: string) {
  const runs = await claim(and(eq(schema.workflowRuns.conversationId, conversationId), eq(schema.workflowRuns.waitingFor, "reply")));
  for (const run of runs) await execute(run, undefined, { reply });
  return runs.length > 0;
}

/** Whether a workflow is waiting for this conversation's customer to answer. */
async function waitingOnReply(conversationId: string) {
  const r = await db.query.workflowRuns.findFirst({
    where: and(eq(schema.workflowRuns.conversationId, conversationId), eq(schema.workflowRuns.status, "waiting"), eq(schema.workflowRuns.waitingFor, "reply")),
    columns: { id: true },
  });
  return Boolean(r);
}

/** A teammate stepped in: bots waiting on the customer stand down. */
async function stopWaitingForReply(conversationId: string, note: string) {
  const runs = await db
    .update(schema.workflowRuns)
    .set({
      status: "stopped",
      finishedAt: new Date(),
      cursor: null,
      waitingFor: null,
    })
    .where(and(eq(schema.workflowRuns.conversationId, conversationId), eq(schema.workflowRuns.status, "waiting"), eq(schema.workflowRuns.waitingFor, "reply")))
    .returning({ id: schema.workflowRuns.id, log: schema.workflowRuns.log });
  for (const r of runs) {
    await db
      .update(schema.workflowRuns)
      .set({ log: [...r.log, logEntry(null, true, note)].slice(-MAX_LOG) })
      .where(eq(schema.workflowRuns.id, r.id));
  }
}

/** Stop a workflow's waiting runs (it was paused or deleted). */
export async function stopRuns(workflowId: string, note: string) {
  const runs = await db
    .update(schema.workflowRuns)
    .set({
      status: "stopped",
      finishedAt: new Date(),
      cursor: null,
      waitingFor: null,
      resumeAt: null,
    })
    .where(and(eq(schema.workflowRuns.workflowId, workflowId), inArray(schema.workflowRuns.status, ["waiting", "running"])))
    .returning({ id: schema.workflowRuns.id, log: schema.workflowRuns.log });
  for (const r of runs) {
    await db
      .update(schema.workflowRuns)
      .set({ log: [...r.log, logEntry(null, true, note)].slice(-MAX_LOG) })
      .where(eq(schema.workflowRuns.id, r.id));
  }
  return runs.length;
}

/* ───────────── Hooks: where triggers come from ───────────── */

const detached = (fn: () => Promise<unknown>) => void fn().catch((err) => console.error("workflow hook failed", err));

let registered = false;
/** Wire workflows into the conversation pipeline and event bus. Called once at startup. */
export function registerWorkflowHooks() {
  if (registered) return;
  registered = true;

  onMessageCreated((msg, conv) => {
    if (msg.authorType === "system" || conv.spam) return;
    detached(async () => {
      const refs: Refs = {
        conversationId: conv.id,
        contactId: conv.contactId,
        messageId: msg.id,
      };
      if (msg.authorType === "contact" && !msg.isNote) {
        const answered = await resumeWithReply(conv.id, msg.body);
        const [{ n }] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(schema.messages)
          .where(and(eq(schema.messages.conversationId, conv.id), eq(schema.messages.authorType, "contact"), eq(schema.messages.isNote, false)));
        const first = Number(n) === 1;
        // Tickets submitted by customers have their own trigger; their first message isn't a "new conversation".
        const opened = first && !conv.ticketTypeId ? await fire("conversation.first_message", refs) : null;
        const replied = await fire("conversation.customer_message", refs, {
          skipCustomerFacing: answered || Boolean(opened?.customerFacing),
        });
        // Then the AI agent, unless a workflow is talking to the customer.
        const fresh = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, conv.id) });
        if (fresh) await aiOnCustomerMessage(fresh, msg, { claimed: answered || Boolean(opened?.customerFacing) || replied.customerFacing || (await waitingOnReply(conv.id)), first });
      } else if (msg.authorType === "agent" && !msg.isNote) {
        await aiTeammateReplied(conv);
        await stopWaitingForReply(conv.id, "Stopped: a teammate replied");
        await fireTrigger("conversation.teammate_message", refs);
      } else if (msg.authorType === "agent" && msg.isNote) {
        await fireTrigger("conversation.note", refs);
      }
    });
  });

  onConversationUpdated((conv, _change, _actor, before) => {
    if (conv.spam) return;
    detached(async () => {
      const refs: Refs = { conversationId: conv.id, contactId: conv.contactId };
      if (conv.status !== before.status) await fireTrigger("conversation.state_changed", refs);
      if (conv.assigneeId !== before.assigneeId) await fireTrigger("conversation.assigned", refs);
      if (conv.teamAssigneeId !== before.teamAssigneeId) await fireTrigger("conversation.team_assigned", refs);
    });
  });

  const BUS: Partial<Record<EventType, (data: Record<string, any>) => Promise<{ trigger: string; refs: Refs } | null>>> = {
    "ticket.created": async (d) => ({
      trigger: "ticket.created",
      refs: { conversationId: d.ticket?.id },
    }),
    "ticket.state_changed": async (d) => ({
      trigger: "ticket.state_changed",
      refs: { conversationId: d.ticket?.id },
    }),
    "contact.created": async (d) => ({
      trigger: "contact.created",
      refs: { contactId: d.contact?.id },
    }),
    "feedback.post_created": async (d) => postRefs("feedback.post_created", d.post?.id),
    "feedback.post_status_changed": async (d) => postRefs("feedback.post_status_changed", d.post?.id),
    "feedback.post_voted": async (d) => postRefs("feedback.post_voted", d.post?.id, d.voter?.id ?? null),
    "feedback.comment_created": async (d) => {
      const c = d.comment?.id
        ? await db.query.postComments.findFirst({
            where: eq(schema.postComments.id, d.comment.id),
          })
        : null;
      return c
        ? {
            trigger: "feedback.comment_created",
            refs: {
              postId: c.postId,
              commentId: c.id,
              contactId: c.authorContactId,
            },
          }
        : null;
    },
    "changelog.entry_published": async (d) => ({
      trigger: "changelog.entry_published",
      refs: { entryId: d.entry?.id },
    }),
    "status.incident_created": async (d) => ({
      trigger: "status.incident_created",
      refs: { incidentId: d.incident?.id },
    }),
    "status.incident_updated": async (d) => ({
      trigger: "status.incident_updated",
      refs: { incidentId: d.incident?.id },
    }),
    "status.incident_resolved": async (d) => ({
      trigger: "status.incident_resolved",
      refs: { incidentId: d.incident?.id },
    }),
    "status.component_status_changed": async (d) => ({
      trigger: "status.component_status_changed",
      refs: {
        componentId: d.component?.id,
        previousStatus: d.previous_status ?? null,
      },
    }),
  };

  onEvent({
    wants: (type) => type in BUS,
    handle: async (type, data) => {
      const target = await BUS[type]!(data);
      if (target && Object.values(target.refs).some(Boolean)) await fireTrigger(target.trigger, target.refs);
    },
  });
}

async function postRefs(trigger: string, postId: string | undefined, contactId?: string | null) {
  if (!postId) return null;
  const p = await db.query.posts.findFirst({
    where: eq(schema.posts.id, postId),
  });
  if (!p) return null;
  return {
    trigger,
    refs: {
      postId: p.id,
      contactId: contactId === undefined ? p.authorContactId : contactId,
      conversationId: p.sourceConversationId,
    },
  };
}

/* ───────────── Timer: waits and "unresponsive" triggers ───────────── */

/** Resume runs whose wait is over. */
export async function resumeDueRuns(now = new Date()) {
  const runs = await claim(and(eq(schema.workflowRuns.waitingFor, "time"), lte(schema.workflowRuns.resumeAt, now)));
  for (const run of runs) await execute(run, undefined, {});
  return runs.length;
}

/**
 * "Unresponsive" triggers: conversations where the customer (or the team) has been quiet for
 * the workflow's time. Each quiet spell fires once (the dedupe key is the moment it began),
 * and only deadlines that pass after the workflow went live count.
 */
export async function fireUnresponsive(now = new Date()) {
  const list = await db
    .select()
    .from(schema.workflows)
    .where(and(eq(schema.workflows.status, "live"), inArray(schema.workflows.trigger, ["conversation.customer_unresponsive", "conversation.teammate_unresponsive"])));
  let fired = 0;
  for (const w of list) {
    let def: Definition;
    try {
      def = parseDefinition(w.liveDefinition);
    } catch {
      continue;
    }
    const minutes = Math.max(1, Number(def.trigger.config?.minutes ?? 60) || 60);
    const cutoff = new Date(now.getTime() - minutes * 60_000);
    const liveSince = w.publishedAt ?? w.updatedAt;
    const earliest = new Date(liveSince.getTime() - minutes * 60_000);
    const C = schema.conversations;
    const customer = w.trigger === "conversation.customer_unresponsive";
    const since = customer ? C.lastMessageAt : C.waitingSince;
    const rows = await db
      .select({ id: C.id, contactId: C.contactId, since })
      .from(C)
      .where(
        and(
          eq(C.status, "open"),
          eq(C.spam, false),
          sql`${C.contactId} is not null`,
          customer ? sql`${C.waitingSince} is null` : sql`${C.waitingSince} is not null`,
          lte(since, cutoff),
          sql`${since} >= ${earliest.toISOString()}`,
          customer ? sql`exists (select 1 from ${schema.messages} m where m.conversation_id = ${C.id} and m.author_type in ('agent', 'bot') and not m.is_note)` : sql`true`,
          sql`not exists (select 1 from ${schema.workflowRuns} r where r.workflow_id = ${w.id} and r.dedupe_key = ${C.id} || ':' || to_char(${since} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS'))`,
        ),
      )
      .limit(100);
    for (const r of rows) {
      const ctx = await loadContext({
        conversationId: r.id,
        contactId: r.contactId,
      });
      if (!(await matches(ctx, def.when))) {
        // Remember it didn't match, so it isn't checked again every tick.
        await db
          .insert(schema.workflowRuns)
          .values({
            workflowId: w.id,
            trigger: w.trigger,
            definition: def as unknown as Record<string, unknown>,
            subject: { conversationId: r.id },
            conversationId: r.id,
            status: "stopped",
            dedupeKey: dedupe(r.id, r.since!),
            finishedAt: now,
            log: [logEntry(null, true, "Conditions didn't match")],
          })
          .onConflictDoNothing();
        continue;
      }
      const run = await startRun(w, def, { conversationId: r.id, contactId: r.contactId }, {}, { dedupeKey: dedupe(r.id, r.since!) });
      if (run) fired++;
    }
  }
  return fired;
}

const dedupe = (conversationId: string, since: Date) => `${conversationId}:${since.toISOString().slice(0, 23)}`;

let timer: NodeJS.Timeout | undefined;
let ticking = false;
export function startWorkflowJobs() {
  if (timer) return;
  const tick = async () => {
    if (ticking) return;
    ticking = true;
    try {
      await resumeDueRuns();
      await fireUnresponsive();
    } catch (err) {
      console.error("workflow jobs failed", err);
    } finally {
      ticking = false;
    }
  };
  setTimeout(() => void tick(), 8_000).unref?.();
  timer = setInterval(() => void tick(), 30_000);
  timer.unref?.();
}

export { formatMinutes };
