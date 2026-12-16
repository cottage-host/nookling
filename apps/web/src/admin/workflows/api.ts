import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

/* Types mirror apps/server/src/services/workflows (catalog.ts, definition.ts) and routes/workflows.ts. */

export type Obj = "conversation" | "contact" | "message" | "post" | "comment" | "entry" | "incident" | "component" | "event" | "page";
export type Source = "users" | "teams" | "tags" | "ticketTypes" | "boards" | "postStatuses" | "components" | "workflows" | "slackChannels";
export type Option = { value: string; label: string };

export type ParamMeta = {
  key: string;
  label: string;
  kind: "text" | "markdown" | "number" | "minutes" | "select" | "multiselect" | "bool" | "url" | "email";
  options?: Option[];
  source?: Source;
  required?: boolean;
  placeholder?: string;
  help?: string;
  default?: unknown;
  showIf?: { key: string; equals: unknown };
};
export type TriggerMeta = {
  type: string;
  group: string;
  label: string;
  description: string;
  provides: Obj[];
  config?: ParamMeta[];
};
export type FieldType = "text" | "number" | "enum" | "bool" | "set" | "attribute";
export type FieldMeta = {
  key: string;
  label: string;
  group: string;
  type: FieldType;
  needs: Obj[];
  options?: Option[];
  source?: Source;
  hint?: string;
  /** The rule names something first (an attribute, an event). */
  keyed?: { label: string; placeholder: string };
};
export type ActionMeta = {
  type: string;
  label: string;
  group: string;
  description: string;
  needs: Obj[];
  params: ParamMeta[];
  customerFacing?: boolean;
  structure?: "branches" | "buttons";
  /** Objects the step creates for the steps after it (Start a conversation). */
  provides?: Obj[];
  /** Not offered in the step menu (e.g. AI is off). */
  hidden?: boolean;
};
export type OpMeta = { value: string; label: string; noValue?: boolean };
export type SourceOption = Option & {
  avatarUrl?: string | null;
  color?: string;
  icon?: string | null;
  category?: string;
  status?: string;
};

export type Catalog = {
  triggerGroups: string[];
  triggers: TriggerMeta[];
  fields: FieldMeta[];
  actions: ActionMeta[];
  ops: Record<FieldType, OpMeta[]>;
  placeholders: { key: string; label: string; needs: Obj[] }[];
  slackConnected: boolean;
  sources: Record<Exclude<Source, "slackChannels">, SourceOption[]>;
};

export type Rule = { field: string; op: string; value?: unknown; key?: string };
export type RuleGroup = { match: "all" | "any"; rules: Rule[] };
export type Step = {
  id: string;
  type: string;
  params?: Record<string, unknown>;
  branches?: { id: string; name?: string; when: RuleGroup; steps: Step[] }[];
  buttons?: { id: string; label: string; steps: Step[] }[];
  otherwise?: Step[];
};
export type Definition = {
  trigger: { type: string; config: Record<string, unknown> };
  when: RuleGroup;
  steps: Step[];
};

export type WorkflowStatus = "draft" | "live" | "paused";
export type Stats = {
  total: number;
  completed: number;
  active: number;
  failed: number;
  last30: number;
  lastRunAt: string | null;
};
export type WorkflowSummary = {
  id: string;
  name: string;
  description: string;
  trigger: string;
  draftTrigger: string;
  status: WorkflowStatus;
  position: number;
  customerFacing: boolean;
  steps: number;
  hasChanges: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  stats: Stats;
};
export type Problem = { stepId: string | null; message: string };
export type Person = { id: string; name: string; avatarUrl: string | null };
export type WorkflowDetail = WorkflowSummary & {
  definition: Definition;
  liveDefinition: Definition | null;
  problems: Problem[];
  createdBy: Person | null;
  updatedBy: Person | null;
};

export type RunLog = {
  at: string;
  stepId: string | null;
  type: string;
  ok: boolean;
  note: string;
};
export type Run = {
  id: string;
  status: "running" | "waiting" | "completed" | "stopped" | "failed";
  waitingFor: "time" | "reply" | null;
  resumeAt: string | null;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  subject: { kind: string; id: string; label: string; url: string } | null;
  contact: { id: string; name: string } | null;
  log: RunLog[];
};

export type Template = {
  id: string;
  group: string;
  name: string;
  description: string;
  trigger: string;
};

export const useCatalog = () =>
  useQuery({
    queryKey: ["workflows", "catalog"],
    queryFn: () => api.get<Catalog>("/workflows/catalog"),
    staleTime: 60_000,
  });
export const useWorkflows = () =>
  useQuery({
    queryKey: ["workflows", "list"],
    queryFn: () => api.get<{ workflows: WorkflowSummary[] }>("/workflows"),
  });
export const useTemplates = () =>
  useQuery({
    queryKey: ["workflows", "templates"],
    queryFn: () => api.get<{ templates: Template[] }>("/workflows/templates"),
    staleTime: Infinity,
  });
export const useSlackChannels = (enabled: boolean) =>
  useQuery({
    queryKey: ["slack", "channels"],
    queryFn: () =>
      api.get<{
        channels: {
          id: string;
          name: string;
          isPrivate: boolean;
          isMember: boolean;
        }[];
      }>("/integrations/slack/channels"),
    enabled,
    staleTime: 5 * 60_000,
  });

/** Random id for a new step, branch or button (unique within a workflow). */
export const newId = () => Math.random().toString(36).slice(2, 12);

export const triggerOf = (c: Catalog | undefined, type: string) => c?.triggers.find((t) => t.type === type);
export const actionOf = (c: Catalog | undefined, type: string) => c?.actions.find((a) => a.type === type);
export const fieldOf = (c: Catalog | undefined, key: string) => c?.fields.find((f) => f.key === key);

/** Objects a run of this trigger has, so pickers only offer what will work. */
export const providedBy = (c: Catalog | undefined, triggerType: string) => new Set<Obj>(triggerOf(c, triggerType)?.provides ?? []);

/**
 * What each step can use: the trigger's objects plus anything an earlier step created (a
 * conversation from "Start a conversation"). `step` is what a step sees; `end` is what a step
 * added at the end of a list (keyed like the canvas: "root", "<stepId>:branch:<id>", …) would.
 */
export type Availability = { step: Map<string, Set<Obj>>; end: Map<string, Set<Obj>> };
export function availability(c: Catalog | undefined, steps: Step[], base: Set<Obj>): Availability {
  const out: Availability = { step: new Map(), end: new Map() };
  const walk = (list: Step[], key: string, from: Set<Obj>) => {
    let have = from;
    for (const s of list) {
      out.step.set(s.id, have);
      const adds = actionOf(c, s.type)?.provides;
      if (adds?.length) have = new Set([...have, ...adds]);
      for (const b of s.branches ?? []) walk(b.steps, `${s.id}:branch:${b.id}`, have);
      for (const b of s.buttons ?? []) walk(b.steps, `${s.id}:button:${b.id}`, have);
      if (s.otherwise) walk(s.otherwise, `${s.id}:otherwise:x`, have);
    }
    out.end.set(key, have);
  };
  walk(steps, "root", base);
  return out;
}

export function formatMinutes(m: number) {
  if (!m) return "0 minutes";
  if (m % 1440 === 0) return `${m / 1440} day${m === 1440 ? "" : "s"}`;
  if (m % 60 === 0) return `${m / 60} hour${m === 60 ? "" : "s"}`;
  return `${m} minute${m === 1 ? "" : "s"}`;
}
