import { z } from "zod";

/**
 * The shape of a workflow, as the builder saves it.
 *
 *   trigger   what starts it, with options (e.g. which states, how many minutes)
 *   when      conditions the subject must meet for it to run ("Only run when …")
 *   steps     a tree: actions run in order; "branches" and "reply buttons" end a path and
 *             continue in one of their own paths, as in Intercom's builder
 */

export type Rule = { field: string; op: string; value?: unknown; key?: string };
export type RuleGroup = { match: "all" | "any"; rules: Rule[] };

export type Step = {
  id: string;
  type: string;
  params?: Record<string, unknown>;
  /** "branches": the first branch whose conditions match runs; otherwise `otherwise`. */
  branches?: { id: string; name?: string; when: RuleGroup; steps: Step[] }[];
  /** "reply_buttons": the path for the button the customer picks. */
  buttons?: { id: string; label: string; steps: Step[] }[];
  /** Branches: when nothing matched. Reply buttons: when the customer typed instead. */
  otherwise?: Step[];
};

export type Definition = {
  trigger: { type: string; config: Record<string, unknown> };
  when: RuleGroup;
  steps: Step[];
};

const rule = z.object({
  field: z.string().min(1).max(80),
  op: z.string().min(1).max(30),
  value: z.unknown().optional(),
  key: z.string().max(100).optional(),
});
export const ruleGroupSchema = z.object({
  match: z.enum(["all", "any"]).default("all"),
  rules: z.array(rule).max(30).default([]),
});

const stepId = z.string().min(1).max(40);
export const stepSchema: z.ZodType<Step> = z.lazy(() =>
  z.object({
    id: stepId,
    type: z.string().min(1).max(40),
    params: z.record(z.string(), z.unknown()).optional(),
    branches: z
      .array(
        z.object({
          id: stepId,
          name: z.string().max(80).optional(),
          when: ruleGroupSchema,
          steps: z.array(stepSchema).max(100),
        }),
      )
      .max(10)
      .optional(),
    buttons: z
      .array(
        z.object({
          id: stepId,
          label: z.string().max(60),
          steps: z.array(stepSchema).max(100),
        }),
      )
      .max(4)
      .optional(),
    otherwise: z.array(stepSchema).max(100).optional(),
  }),
);

export const definitionSchema = z.object({
  trigger: z.object({
    type: z.string().min(1).max(60),
    config: z.record(z.string(), z.unknown()).default({}),
  }),
  when: ruleGroupSchema.default({ match: "all", rules: [] }),
  steps: z.array(stepSchema).max(100).default([]),
});

export const emptyGroup = (): RuleGroup => ({ match: "all", rules: [] });

/** Every step in the tree, depth first. */
export function* walkSteps(steps: Step[]): Generator<Step> {
  for (const s of steps) {
    yield s;
    for (const b of s.branches ?? []) yield* walkSteps(b.steps);
    for (const b of s.buttons ?? []) yield* walkSteps(b.steps);
    if (s.otherwise) yield* walkSteps(s.otherwise);
  }
}

/**
 * A step's position as a path of numbers: [index] in the top list, then for a step inside a
 * branch or button, [index of the branching step, child list number, index in that list, …].
 * Child list numbers: branches and buttons in order, then `otherwise` last.
 */
export function childLists(s: Step): Step[][] {
  return [...(s.branches ?? []).map((b) => b.steps), ...(s.buttons ?? []).map((b) => b.steps), ...(s.otherwise ? [s.otherwise] : [])];
}

export function stepAt(steps: Step[], path: number[]): { step: Step; list: Step[]; index: number } | null {
  let list = steps;
  for (let i = 0; i < path.length; i += 2) {
    const index = path[i]!;
    const step = list[index];
    if (!step) return null;
    if (i + 1 >= path.length) return { step, list, index };
    const child = childLists(step)[path[i + 1]!];
    if (!child) return null;
    list = child;
  }
  return null;
}
