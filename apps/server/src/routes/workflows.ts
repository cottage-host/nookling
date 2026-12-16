import { Hono } from "hono";
import { z } from "zod";
import { and, asc, desc, eq, inArray, max, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "../db/index.js";
import { type AppEnv, publicUser, requireAdmin, requireUser } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { getInstall, isConnected } from "../services/integrations/slack/store.js";
import { contactDisplayName } from "../services/contacts.js";
import { ACTIONS, FIELDS, OPS, PLACEHOLDERS, TRIGGERS, TRIGGER_GROUPS, triggerMeta } from "../services/workflows/catalog.js";
import { definitionSchema, emptyGroup, walkSteps, type Definition, type Step } from "../services/workflows/definition.js";
import { isCustomerFacing, parseDefinition, stopRuns } from "../services/workflows/engine.js";
import { buildTemplate, templateList } from "../services/workflows/templates.js";
import { validateDefinition } from "../services/workflows/validate.js";
import { aiSettings } from "../services/ai/client.js";

/**
 * Workflows (automation), as in Intercom. Everyone on the team can look; admins build.
 *
 *   GET    /                list, with run counts
 *   GET    /catalog         triggers, conditions, steps and the lists their pickers need
 *   GET    /templates       starting points
 *   POST   /                new draft (from a trigger or a template)
 *   POST   /reorder         order within a trigger (decides which customer-facing one wins)
 *   GET    /:id             one workflow, its draft and live definitions
 *   PATCH  /:id             save the draft (name, description, definition)
 *   POST   /:id/publish     set live, or publish draft changes to the live version
 *   POST   /:id/pause       stop it starting new runs; waiting runs stop
 *   POST   /:id/discard     throw away draft changes
 *   POST   /:id/duplicate
 *   DELETE /:id
 *   GET    /:id/runs        recent runs with their logs
 */
export const workflowsRoutes = new Hono<AppEnv>();
workflowsRoutes.use("*", requireUser);

const W = schema.workflows;
const R = schema.workflowRuns;

/** Unresponsive checks whose conditions didn't match are bookkeeping, not runs anyone needs to see. */
const realRun = sql`not (${R.status} = 'stopped' and ${R.log} @> '[{"note":"Conditions didn''t match"}]')`;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function summary(w: typeof W.$inferSelect) {
  let def: Definition | null = null;
  try {
    def = parseDefinition(w.definition);
  } catch {
    def = null;
  }
  return {
    id: w.id,
    name: w.name,
    description: w.description,
    trigger: w.trigger,
    draftTrigger: def?.trigger.type ?? w.trigger,
    status: w.status,
    position: w.position,
    customerFacing: def ? isCustomerFacing(def) : false,
    steps: def ? [...walkSteps(def.steps)].length : 0,
    hasChanges: w.status !== "draft" && !same(w.definition, w.liveDefinition),
    publishedAt: w.publishedAt,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  };
}

async function runStats(ids: string[]) {
  if (!ids.length)
    return new Map<
      string,
      {
        total: number;
        completed: number;
        active: number;
        failed: number;
        last30: number;
        lastRunAt: Date | null;
      }
    >();
  const since = new Date(Date.now() - 30 * 86400_000);
  const rows = await db
    .select({
      id: R.workflowId,
      total: sql<number>`count(*)::int`,
      completed: sql<number>`count(*) filter (where ${R.status} = 'completed')::int`,
      active: sql<number>`count(*) filter (where ${R.status} in ('running', 'waiting'))::int`,
      failed: sql<number>`count(*) filter (where ${R.status} = 'failed')::int`,
      last30: sql<number>`count(*) filter (where ${R.startedAt} >= ${since.toISOString()})::int`,
      lastRunAt: max(R.startedAt),
    })
    .from(R)
    .where(and(inArray(R.workflowId, ids), realRun))
    .groupBy(R.workflowId);
  return new Map(
    rows.map((r) => [
      r.id,
      {
        total: Number(r.total),
        completed: Number(r.completed),
        active: Number(r.active),
        failed: Number(r.failed),
        last30: Number(r.last30),
        lastRunAt: r.lastRunAt,
      },
    ]),
  );
}

const empty = {
  total: 0,
  completed: 0,
  active: 0,
  failed: 0,
  last30: 0,
  lastRunAt: null,
};

workflowsRoutes.get("/", async (c) => {
  const list = await db.select().from(W).orderBy(asc(W.trigger), asc(W.position), asc(W.createdAt));
  const stats = await runStats(list.map((w) => w.id));
  return c.json({
    workflows: list.map((w) => ({
      ...summary(w),
      stats: stats.get(w.id) ?? empty,
    })),
  });
});

/**
 * The steps with AI left out, for workspaces that haven't turned on AI and the AI agent: no
 * "Let Ollie answer" in the step menu (steps already in a workflow still show) and no Ollie as a
 * sender.
 */
function withoutAi() {
  return ACTIONS.map((a) => {
    if (a.type === "ai_agent") return { ...a, hidden: true };
    if (a.type !== "start_conversation") return a;
    return {
      ...a,
      description: "Message the person in the messenger first, as your workspace or a teammate. Later steps (buttons, assign) carry on in the new conversation.",
      params: a.params.map((p) => (p.key === "from" ? { ...p, options: p.options?.filter((o) => o.value !== "ai") } : p)),
    };
  });
}

workflowsRoutes.get("/catalog", async (c) => {
  const [users, teams, tags, ticketTypes, boards, postStatuses, components, reusable, slack] = await Promise.all([
    db.select().from(schema.users).orderBy(asc(schema.users.name)),
    db
      .select({
        id: schema.teams.id,
        name: schema.teams.name,
        icon: schema.teams.icon,
      })
      .from(schema.teams)
      .orderBy(asc(schema.teams.name)),
    db
      .select({
        id: schema.tags.id,
        name: schema.tags.name,
        color: schema.tags.color,
      })
      .from(schema.tags)
      .orderBy(asc(schema.tags.name)),
    db
      .select({
        id: schema.ticketTypes.id,
        name: schema.ticketTypes.name,
        category: schema.ticketTypes.category,
        archived: schema.ticketTypes.archived,
      })
      .from(schema.ticketTypes)
      .orderBy(asc(schema.ticketTypes.name)),
    db.select({ id: schema.boards.id, name: schema.boards.name }).from(schema.boards).orderBy(asc(schema.boards.position)),
    db
      .select({
        id: schema.postStatuses.id,
        name: schema.postStatuses.name,
        color: schema.postStatuses.color,
      })
      .from(schema.postStatuses)
      .orderBy(asc(schema.postStatuses.position)),
    db
      .select({
        id: schema.statusComponents.id,
        name: schema.statusComponents.name,
      })
      .from(schema.statusComponents)
      .orderBy(asc(schema.statusComponents.position)),
    db.select({ id: W.id, name: W.name, status: W.status }).from(W).where(eq(W.trigger, "reusable")).orderBy(asc(W.name)),
    getInstall(),
  ]);
  const ai = await aiSettings();
  return c.json({
    triggerGroups: TRIGGER_GROUPS,
    triggers: TRIGGERS,
    fields: FIELDS,
    actions: ai.enabled && ai.features.agent ? ACTIONS : withoutAi(),
    ops: OPS,
    placeholders: PLACEHOLDERS,
    slackConnected: isConnected(slack),
    sources: {
      users: users.map((u) => ({
        value: u.id,
        label: u.name,
        avatarUrl: u.avatarUrl,
      })),
      teams: teams.map((t) => ({ value: t.id, label: t.name, icon: t.icon })),
      tags: tags.map((t) => ({ value: t.id, label: t.name, color: t.color })),
      ticketTypes: ticketTypes.filter((t) => !t.archived).map((t) => ({ value: t.id, label: t.name, category: t.category })),
      boards: boards.map((b) => ({ value: b.id, label: b.name })),
      postStatuses: postStatuses.map((s) => ({
        value: s.id,
        label: s.name,
        color: s.color,
      })),
      components: components.map((x) => ({ value: x.id, label: x.name })),
      workflows: reusable.map((w) => ({
        value: w.id,
        label: w.name,
        status: w.status,
      })),
    },
  });
});

workflowsRoutes.get("/templates", (c) => c.json({ templates: templateList() }));

async function nextPosition(trigger: string) {
  const [{ n }] = await db
    .select({ n: sql<number>`coalesce(max(${W.position}), -1)::int` })
    .from(W)
    .where(eq(W.trigger, trigger));
  return Number(n) + 1;
}

const createBody = z.object({
  name: z.string().trim().max(120).optional(),
  trigger: z.string().optional(),
  template: z.string().optional(),
});

workflowsRoutes.post("/", requireAdmin, async (c) => {
  const user = c.get("user")!;
  const body = createBody.parse(await c.req.json());
  let name = body.name || "Untitled workflow";
  let description = "";
  let definition: Definition;
  if (body.template) {
    const t = await buildTemplate(body.template);
    if (!t) throw badRequest("Unknown template");
    name = body.name || t.name;
    description = t.description;
    definition = t.definition;
  } else {
    const meta = triggerMeta(body.trigger ?? "");
    if (!meta) throw badRequest("Choose a trigger");
    const config = Object.fromEntries((meta.config ?? []).filter((p) => p.default !== undefined).map((p) => [p.key, p.default]));
    definition = {
      trigger: { type: meta.type, config },
      when: emptyGroup(),
      steps: [],
    };
  }
  const [w] = await db
    .insert(W)
    .values({
      name,
      description,
      trigger: definition.trigger.type,
      definition: definition as unknown as Record<string, unknown>,
      position: await nextPosition(definition.trigger.type),
      createdById: user.id,
      updatedById: user.id,
    })
    .returning();
  return c.json(summary(w!), 201);
});

workflowsRoutes.post("/reorder", requireAdmin, async (c) => {
  const { ids } = z.object({ ids: z.array(z.string()).min(1).max(500) }).parse(await c.req.json());
  await db.transaction(async (tx) => {
    for (const [i, id] of ids.entries()) await tx.update(W).set({ position: i }).where(eq(W.id, id));
  });
  return c.json({ ok: true });
});

async function load(id: string) {
  const w = await db.query.workflows.findFirst({ where: eq(W.id, id) });
  if (!w) throw notFound("Workflow not found");
  return w;
}

async function reusableIds() {
  const rows = await db.select({ id: W.id }).from(W).where(eq(W.trigger, "reusable"));
  return new Set(rows.map((r) => r.id));
}

async function detail(w: typeof W.$inferSelect) {
  const [stats, people] = await Promise.all([
    runStats([w.id]),
    db
      .select()
      .from(schema.users)
      .where(inArray(schema.users.id, [w.createdById, w.updatedById].filter(Boolean) as string[])),
  ]);
  const byId = new Map(people.map((u) => [u.id, publicUser(u)]));
  const def = parseDefinition(w.definition);
  return {
    ...summary(w),
    definition: def,
    liveDefinition: w.liveDefinition ? parseDefinition(w.liveDefinition) : null,
    problems: validateDefinition(def, { reusableIds: await reusableIds() }),
    createdBy: w.createdById ? (byId.get(w.createdById) ?? null) : null,
    updatedBy: w.updatedById ? (byId.get(w.updatedById) ?? null) : null,
    stats: stats.get(w.id) ?? empty,
  };
}

workflowsRoutes.get("/:id", async (c) => c.json(await detail(await load(c.req.param("id")))));

const patchBody = z.object({
  name: z.string().trim().min(1, "Give the workflow a name").max(120).optional(),
  description: z.string().trim().max(500).optional(),
  definition: definitionSchema.optional(),
});

/** New ids for every step and path, so a copy never shares ids with its original. */
function freshIds(steps: Step[]): Step[] {
  return steps.map((s) => ({
    ...s,
    id: nanoid(10),
    branches: s.branches?.map((b) => ({
      ...b,
      id: nanoid(10),
      steps: freshIds(b.steps),
    })),
    buttons: s.buttons?.map((b) => ({
      ...b,
      id: nanoid(10),
      steps: freshIds(b.steps),
    })),
    otherwise: s.otherwise ? freshIds(s.otherwise) : undefined,
  }));
}

workflowsRoutes.patch("/:id", requireAdmin, async (c) => {
  const w = await load(c.req.param("id"));
  const body = patchBody.parse(await c.req.json());
  const patch: Partial<typeof W.$inferInsert> = {
    updatedById: c.get("user")!.id,
  };
  if (body.name !== undefined) patch.name = body.name;
  if (body.description !== undefined) patch.description = body.description;
  if (body.definition) {
    const ids = [...walkSteps(body.definition.steps as Step[])].map((s) => s.id);
    if (new Set(ids).size !== ids.length) throw badRequest("Two steps share an id");
    patch.definition = body.definition as unknown as Record<string, unknown>;
    // A draft's trigger can change freely; a live workflow keeps running on its live trigger until published.
    if (w.status === "draft" && body.definition.trigger.type !== w.trigger) {
      patch.trigger = body.definition.trigger.type;
      patch.position = await nextPosition(body.definition.trigger.type);
    }
  }
  const [updated] = await db.update(W).set(patch).where(eq(W.id, w.id)).returning();
  return c.json(await detail(updated!));
});

workflowsRoutes.post("/:id/publish", requireAdmin, async (c) => {
  const w = await load(c.req.param("id"));
  const def = parseDefinition(w.definition);
  const problems = validateDefinition(def, {
    reusableIds: await reusableIds(),
  });
  if (problems.length) return c.json({ error: "Fix these before setting the workflow live", problems }, 400);
  const moved = def.trigger.type !== w.trigger;
  const [updated] = await db
    .update(W)
    .set({
      status: "live",
      liveDefinition: def as unknown as Record<string, unknown>,
      trigger: def.trigger.type,
      publishedAt: new Date(),
      updatedById: c.get("user")!.id,
      ...(moved ? { position: await nextPosition(def.trigger.type) } : {}),
    })
    .where(eq(W.id, w.id))
    .returning();
  return c.json(await detail(updated!));
});

workflowsRoutes.post("/:id/pause", requireAdmin, async (c) => {
  const w = await load(c.req.param("id"));
  if (w.status !== "live") throw badRequest("Only a live workflow can be paused");
  const [updated] = await db
    .update(W)
    .set({ status: "paused", updatedById: c.get("user")!.id })
    .where(eq(W.id, w.id))
    .returning();
  const stopped = await stopRuns(w.id, "Stopped: the workflow was paused");
  return c.json({ ...(await detail(updated!)), stoppedRuns: stopped });
});

workflowsRoutes.post("/:id/discard", requireAdmin, async (c) => {
  const w = await load(c.req.param("id"));
  if (!w.liveDefinition) throw badRequest("There's no live version to go back to");
  const [updated] = await db
    .update(W)
    .set({ definition: w.liveDefinition, updatedById: c.get("user")!.id })
    .where(eq(W.id, w.id))
    .returning();
  return c.json(await detail(updated!));
});

workflowsRoutes.post("/:id/duplicate", requireAdmin, async (c) => {
  const w = await load(c.req.param("id"));
  const user = c.get("user")!;
  const def = parseDefinition(w.definition);
  const copy: Definition = { ...def, steps: freshIds(def.steps) };
  const [created] = await db
    .insert(W)
    .values({
      name: `${w.name} (copy)`.slice(0, 120),
      description: w.description,
      trigger: copy.trigger.type,
      definition: copy as unknown as Record<string, unknown>,
      position: await nextPosition(copy.trigger.type),
      createdById: user.id,
      updatedById: user.id,
    })
    .returning();
  return c.json(summary(created!), 201);
});

workflowsRoutes.delete("/:id", requireAdmin, async (c) => {
  const w = await load(c.req.param("id"));
  await stopRuns(w.id, "Stopped: the workflow was deleted");
  await db.delete(W).where(eq(W.id, w.id));
  return c.json({ ok: true });
});

/* ───────────── Runs ───────────── */

workflowsRoutes.get("/:id/runs", async (c) => {
  const w = await load(c.req.param("id"));
  const status = c.req.query("status");
  const where = and(
    eq(R.workflowId, w.id),
    status === "active" ? inArray(R.status, ["running", "waiting"]) : status && ["completed", "stopped", "failed"].includes(status) ? eq(R.status, status as "completed") : undefined,
    realRun,
  );
  const runs = await db.select().from(R).where(where).orderBy(desc(R.startedAt)).limit(50);

  // Name what each run was about.
  const subj = (k: string) => [...new Set(runs.map((r) => r.subject?.[k]).filter(Boolean) as string[])];
  const [convs, contacts, posts, entries, incidents, components] = await Promise.all([
    subj("conversationId").length
      ? db
          .select({
            id: schema.conversations.id,
            number: schema.conversations.number,
            subject: schema.conversations.subject,
            ticketTitle: schema.conversations.ticketTitle,
            contactId: schema.conversations.contactId,
          })
          .from(schema.conversations)
          .where(inArray(schema.conversations.id, subj("conversationId")))
      : [],
    subj("contactId").length
      ? db
          .select()
          .from(schema.contacts)
          .where(inArray(schema.contacts.id, subj("contactId")))
      : [],
    subj("postId").length
      ? db
          .select({ id: schema.posts.id, title: schema.posts.title })
          .from(schema.posts)
          .where(inArray(schema.posts.id, subj("postId")))
      : [],
    subj("entryId").length
      ? db
          .select({
            id: schema.changelogEntries.id,
            title: schema.changelogEntries.title,
          })
          .from(schema.changelogEntries)
          .where(inArray(schema.changelogEntries.id, subj("entryId")))
      : [],
    subj("incidentId").length
      ? db
          .select({ id: schema.incidents.id, title: schema.incidents.title })
          .from(schema.incidents)
          .where(inArray(schema.incidents.id, subj("incidentId")))
      : [],
    subj("componentId").length
      ? db
          .select({
            id: schema.statusComponents.id,
            name: schema.statusComponents.name,
          })
          .from(schema.statusComponents)
          .where(inArray(schema.statusComponents.id, subj("componentId")))
      : [],
  ]);
  const cv = new Map(convs.map((x) => [x.id, x]));
  const ct = new Map(contacts.map((x) => [x.id, x]));
  const ps = new Map(posts.map((x) => [x.id, x]));
  const en = new Map(entries.map((x) => [x.id, x]));
  const inc = new Map(incidents.map((x) => [x.id, x]));
  const cmp = new Map(components.map((x) => [x.id, x]));

  return c.json({
    runs: runs.map((r) => {
      const s = r.subject ?? {};
      const conv = s.conversationId ? cv.get(s.conversationId) : undefined;
      const contact = s.contactId ? ct.get(s.contactId) : conv?.contactId ? ct.get(conv.contactId) : undefined;
      const post = s.postId ? ps.get(s.postId) : undefined;
      const entry = s.entryId ? en.get(s.entryId) : undefined;
      const incident = s.incidentId ? inc.get(s.incidentId) : undefined;
      const component = s.componentId ? cmp.get(s.componentId) : undefined;
      const subject = conv
        ? {
            kind: "conversation",
            id: conv.id,
            label: `#${conv.number} ${conv.ticketTitle ?? conv.subject ?? ""}`.trim(),
            url: `/admin/inbox/all/${conv.id}`,
          }
        : post
          ? {
              kind: "post",
              id: post.id,
              label: post.title,
              url: `/admin/feedback?post=${post.id}`,
            }
          : entry
            ? {
                kind: "entry",
                id: entry.id,
                label: entry.title,
                url: `/admin/changelog/${entry.id}`,
              }
            : incident
              ? {
                  kind: "incident",
                  id: incident.id,
                  label: incident.title,
                  url: `/admin/status/incidents/${incident.id}`,
                }
              : component
                ? {
                    kind: "component",
                    id: component.id,
                    label: component.name,
                    url: "/admin/status/components",
                  }
                : contact
                  ? {
                      kind: "contact",
                      id: contact.id,
                      label: contactDisplayName(contact),
                      url: `/admin/contacts/${contact.id}`,
                    }
                  : null;
      return {
        id: r.id,
        status: r.status,
        waitingFor: r.waitingFor,
        resumeAt: r.resumeAt,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
        error: r.error,
        subject,
        contact: contact ? { id: contact.id, name: contactDisplayName(contact) } : null,
        log: r.log,
      };
    }),
  });
});

workflowsRoutes.post("/:id/runs/:runId/stop", requireAdmin, async (c) => {
  const run = await db.query.workflowRuns.findFirst({
    where: and(eq(R.id, c.req.param("runId")), eq(R.workflowId, c.req.param("id"))),
  });
  if (!run) throw notFound("Run not found");
  if (run.status !== "waiting" && run.status !== "running") throw badRequest("This run has already finished");
  await db
    .update(R)
    .set({
      status: "stopped",
      finishedAt: new Date(),
      cursor: null,
      waitingFor: null,
      resumeAt: null,
      log: [
        ...run.log,
        {
          at: new Date().toISOString(),
          stepId: null,
          type: "run",
          ok: true,
          note: `Stopped by ${c.get("user")!.name}`,
        },
      ],
    })
    .where(eq(R.id, run.id));
  return c.json({ ok: true });
});
