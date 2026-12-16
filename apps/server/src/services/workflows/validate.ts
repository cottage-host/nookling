import { ACTIONS, FIELDS, OPS, TRIGGERS, actionMeta, fieldMeta, triggerMeta, type Obj, type ParamMeta } from "./catalog.js";
import type { Definition, RuleGroup, Step } from "./definition.js";

export type Problem = { stepId: string | null; message: string };

/** Objects a trigger can give a run. Post triggers only sometimes have a conversation. */
export function available(triggerType: string): Set<Obj> {
  return new Set(triggerMeta(triggerType)?.provides ?? []);
}

const blank = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0);

export function paramShown(p: ParamMeta, params: Record<string, unknown>) {
  if (!p.showIf) return true;
  return (params[p.showIf.key] ?? null) === p.showIf.equals;
}

function checkRules(group: RuleGroup, have: Set<Obj>, stepId: string | null, where: string, out: Problem[]) {
  for (const r of group.rules) {
    const f = fieldMeta(r.field);
    if (!f) {
      out.push({ stepId, message: `${where}: unknown condition “${r.field}”` });
      continue;
    }
    if (f.needs.some((o) => !have.has(o)))
      out.push({
        stepId,
        message: `${where}: “${f.label}” isn't available for this trigger`,
      });
    const op = OPS[f.type].find((o) => o.value === r.op);
    if (!op)
      out.push({
        stepId,
        message: `${where}: choose how to compare “${f.label}”`,
      });
    else if (!op.noValue && blank(r.value)) out.push({ stepId, message: `${where}: give “${f.label}” a value` });
    if ((f.keyed || f.type === "attribute") && !r.key?.trim()) out.push({ stepId, message: `${where}: fill in “${f.keyed?.label ?? "Attribute name"}”` });
  }
}

/**
 * Everything that stops a workflow from going live, in builder order. Drafts may be
 * incomplete; this runs when it's set live or its changes are published.
 */
export function validateDefinition(def: Definition, opts: { reusableIds?: Set<string> } = {}): Problem[] {
  const out: Problem[] = [];
  const trigger = triggerMeta(def.trigger.type);
  if (!trigger) return [{ stepId: null, message: "Choose a trigger" }];
  const start = available(trigger.type);
  if (trigger.config) {
    for (const p of trigger.config) if (p.required && blank(def.trigger.config?.[p.key]) && blank(p.default)) out.push({ stepId: null, message: `Trigger: fill in “${p.label}”` });
  }
  checkRules(def.when, start, null, "Conditions", out);
  if (!def.steps.length) out.push({ stepId: null, message: "Add at least one step" });

  // Steps after one that creates an object (Start a conversation) can use it.
  const walk = (steps: Step[], from: Set<Obj>) => {
    let have = from;
    steps.forEach((s, i) => {
      const meta = actionMeta(s.type);
      if (!meta) {
        out.push({ stepId: s.id, message: `Unknown step “${s.type}”` });
        return;
      }
      const missing = meta.needs.filter((o) => !have.has(o));
      if (missing.length)
        out.push({
          stepId: s.id,
          message: `“${meta.label}” needs a ${missing.join(" and ")}, which this trigger doesn't have`,
        });
      if (meta.structure && i !== steps.length - 1)
        out.push({
          stepId: s.id,
          message: `Nothing can follow “${meta.label}”: add steps inside its paths instead`,
        });
      if (meta.provides?.length) have = new Set([...have, ...meta.provides]);
      const params = s.params ?? {};
      for (const p of meta.params) {
        if (p.required && paramShown(p, params) && blank(params[p.key]) && blank(p.default))
          out.push({
            stepId: s.id,
            message: `${meta.label}: fill in “${p.label}”`,
          });
      }
      if (s.type === "branches") {
        const branches = s.branches ?? [];
        if (!branches.length) out.push({ stepId: s.id, message: "Branches: add a branch" });
        branches.forEach((b, bi) => {
          const name = b.name?.trim() || `Branch ${bi + 1}`;
          if (!b.when.rules.length) out.push({ stepId: s.id, message: `${name}: add a condition` });
          checkRules(b.when, have, s.id, name, out);
          walk(b.steps, have);
        });
        if (s.otherwise) walk(s.otherwise, have);
      } else if (s.type === "reply_buttons") {
        const buttons = s.buttons ?? [];
        if (!buttons.length) out.push({ stepId: s.id, message: "Reply buttons: add a button" });
        const labels = buttons.map((b) => b.label.trim().toLowerCase());
        if (labels.some((l) => !l))
          out.push({
            stepId: s.id,
            message: "Reply buttons: every button needs a label",
          });
        if (new Set(labels).size !== labels.length)
          out.push({
            stepId: s.id,
            message: "Reply buttons: two buttons have the same label",
          });
        for (const b of buttons) walk(b.steps, have);
        if (s.otherwise) walk(s.otherwise, have);
      } else if (s.type === "run_workflow" && opts.reusableIds && s.params?.workflowId && !opts.reusableIds.has(String(s.params.workflowId))) {
        out.push({
          stepId: s.id,
          message: "Run another workflow: choose a reusable workflow",
        });
      }
    });
  };
  walk(def.steps, start);
  return out;
}

/** Sanity check that the catalog's own references hold (used by tests). */
export const catalogIsConsistent = () => TRIGGERS.every((t) => t.provides.length > 0) && ACTIONS.every((a) => a.params.every((p) => p.key)) && FIELDS.every((f) => OPS[f.type].length > 0);
