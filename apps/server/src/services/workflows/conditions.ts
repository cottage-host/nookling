import { fieldMeta } from "./catalog.js";
import { fieldValue, type Ctx } from "./context.js";
import type { Rule, RuleGroup } from "./definition.js";

const lower = (v: unknown) => (v == null ? "" : String(v)).toLowerCase();
const isEmpty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0);
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v == null || v === "" ? [] : [String(v)]);

/**
 * Does one value pass one rule? Pure, so it's easy to test. A rule on data the run doesn't
 * have (undefined) never passes, except "is not set"/"is empty"/"is false", which it does.
 */
export function testValue(type: string, op: string, actual: unknown, expected: unknown): boolean {
  if (actual === undefined) return op === "is_unset" || op === "is_empty" || op === "is_false";
  switch (type) {
    case "bool":
      return op === "is_true" ? actual === true : op === "is_false" ? actual !== true : false;
    case "number": {
      if (op === "is_set") return actual != null;
      if (op === "is_unset") return actual == null;
      if (actual == null || expected === "" || expected == null) return false;
      const a = Number(actual);
      const e = Number(expected);
      if (Number.isNaN(a) || Number.isNaN(e)) return false;
      return op === "eq" ? a === e : op === "ne" ? a !== e : op === "gt" ? a > e : op === "gte" ? a >= e : op === "lt" ? a < e : op === "lte" ? a <= e : false;
    }
    case "enum": {
      if (op === "is_set") return !isEmpty(actual);
      if (op === "is_unset") return isEmpty(actual);
      const wanted = list(expected);
      const hit = actual != null && wanted.includes(String(actual));
      return op === "is" ? hit : op === "is_not" ? !hit : false;
    }
    case "set": {
      const values = list(actual).map((s) => s.toLowerCase());
      if (op === "is_empty") return values.length === 0;
      if (op === "is_not_empty") return values.length > 0;
      const wanted = list(expected).map((s) => s.toLowerCase());
      const hit = wanted.some((w) => values.includes(w));
      return op === "includes" ? hit : op === "excludes" ? !hit : false;
    }
    default: {
      // text and custom attributes
      if (op === "is_set") return !isEmpty(actual);
      if (op === "is_unset") return isEmpty(actual);
      const a = lower(actual).trim();
      const e = lower(expected).trim();
      switch (op) {
        case "is":
          return a === e;
        case "is_not":
          return a !== e;
        case "contains":
          return e !== "" && a.includes(e);
        case "not_contains":
          return e === "" || !a.includes(e);
        case "starts_with":
          return e !== "" && a.startsWith(e);
        case "ends_with":
          return e !== "" && a.endsWith(e);
        default:
          return false;
      }
    }
  }
}

export async function testRule(ctx: Ctx, rule: Rule) {
  const meta = fieldMeta(rule.field);
  if (!meta) return false;
  const actual = await fieldValue(ctx, rule.field, rule.key);
  return testValue(meta.type, rule.op, actual, rule.value);
}

/** An empty group always matches. */
export async function matches(ctx: Ctx, group: RuleGroup | undefined) {
  const rules = group?.rules ?? [];
  if (!rules.length) return true;
  if (group!.match === "any") {
    for (const r of rules) if (await testRule(ctx, r)) return true;
    return false;
  }
  for (const r of rules) if (!(await testRule(ctx, r))) return false;
  return true;
}
