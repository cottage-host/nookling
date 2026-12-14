import { describe, expect, it } from "vitest";
import { testValue } from "./conditions.js";
import { localTime } from "./context.js";
import { stepAt, type Definition } from "./definition.js";
import { TEMPLATES } from "./templates.js";
import { catalogIsConsistent, validateDefinition } from "./validate.js";

describe("conditions", () => {
  it("compares text without caring about case or surrounding spaces", () => {
    expect(testValue("text", "is", " Hello ", "hello")).toBe(true);
    expect(testValue("text", "contains", "My invoice is wrong", "INVOICE")).toBe(true);
    expect(testValue("text", "not_contains", "All good", "invoice")).toBe(true);
    expect(testValue("text", "starts_with", "Re: billing", "re:")).toBe(true);
    expect(testValue("text", "contains", "anything", "")).toBe(false);
    expect(testValue("text", "is_set", "", undefined)).toBe(false);
    expect(testValue("text", "is_unset", null, undefined)).toBe(true);
  });

  it("compares numbers, and never matches a missing number", () => {
    expect(testValue("number", "gte", 1000, "1000")).toBe(true);
    expect(testValue("number", "lt", 2, 3)).toBe(true);
    expect(testValue("number", "gt", null, 0)).toBe(false);
    expect(testValue("number", "eq", 5, "")).toBe(false);
  });

  it("treats enums as any-of / none-of lists", () => {
    expect(testValue("enum", "is", "chat", ["chat", "email"])).toBe(true);
    expect(testValue("enum", "is_not", "portal", ["chat", "email"])).toBe(true);
    expect(testValue("enum", "is", null, ["chat"])).toBe(false);
    expect(testValue("enum", "is_unset", null, undefined)).toBe(true);
  });

  it("checks sets (tags, categories)", () => {
    expect(testValue("set", "includes", ["a", "VIP"], "vip")).toBe(true);
    expect(testValue("set", "excludes", ["a"], "vip")).toBe(true);
    expect(testValue("set", "is_empty", [], undefined)).toBe(true);
  });

  it("never matches data the run doesn't have, except the 'absent' operators", () => {
    expect(testValue("text", "is", undefined, "x")).toBe(false);
    expect(testValue("text", "not_contains", undefined, "x")).toBe(false);
    expect(testValue("bool", "is_true", undefined, undefined)).toBe(false);
    expect(testValue("bool", "is_false", undefined, undefined)).toBe(true);
    expect(testValue("text", "is_unset", undefined, undefined)).toBe(true);
  });
});

describe("workspace time", () => {
  it("reads the weekday and hour in the workspace's time zone", () => {
    // Monday 2026-12-14 02:30 UTC is still Sunday evening in New York.
    const at = new Date("2026-12-14T02:30:00Z");
    expect(localTime(at, "UTC")).toEqual({ weekday: 1, hour: 2 });
    expect(localTime(at, "America/New_York")).toEqual({ weekday: 7, hour: 21 });
  });
  it("falls back to UTC for an unknown zone", () => {
    expect(localTime(new Date("2026-12-14T02:30:00Z"), "Not/AZone")).toEqual({
      weekday: 1,
      hour: 2,
    });
  });
});

describe("definitions", () => {
  const def: Definition = {
    trigger: { type: "conversation.first_message", config: {} },
    when: { match: "all", rules: [] },
    steps: [
      { id: "a", type: "add_note", params: { body: "hi" } },
      {
        id: "b",
        type: "reply_buttons",
        params: { body: "Pick one" },
        buttons: [
          {
            id: "b1",
            label: "Yes",
            steps: [{ id: "c", type: "close", params: {} }],
          },
          { id: "b2", label: "No", steps: [] },
        ],
        otherwise: [{ id: "d", type: "add_note", params: { body: "typed" } }],
      },
    ],
  };

  it("finds steps by path through buttons and 'otherwise'", () => {
    expect(stepAt(def.steps, [0])?.step.id).toBe("a");
    expect(stepAt(def.steps, [1, 0, 0])?.step.id).toBe("c");
    expect(stepAt(def.steps, [1, 2, 0])?.step.id).toBe("d");
    expect(stepAt(def.steps, [1, 1, 0])).toBeNull();
    expect(stepAt(def.steps, [2])).toBeNull();
  });

  it("accepts a complete workflow", () => {
    expect(validateDefinition(def)).toEqual([]);
  });

  it("reports missing values, steps the trigger can't do and steps after a branch", () => {
    const bad: Definition = {
      trigger: { type: "changelog.entry_published", config: {} },
      when: {
        match: "all",
        rules: [{ field: "contact.email", op: "contains", value: "" }],
      },
      steps: [
        {
          id: "x",
          type: "branches",
          branches: [{ id: "x1", when: { match: "all", rules: [] }, steps: [] }],
        },
        { id: "y", type: "send_message", params: { body: "" } },
      ],
    };
    const messages = validateDefinition(bad).map((p) => p.message);
    expect(messages).toContain("Conditions: “Email” isn't available for this trigger");
    expect(messages).toContain("Conditions: give “Email” a value");
    expect(messages).toContain("Branch 1: add a condition");
    expect(messages).toContain("Nothing can follow “Branches”: add steps inside its paths instead");
    expect(messages.some((m) => m.startsWith("“Send a message” needs a conversation"))).toBe(true);
  });

  it("builds every template into a definition the catalog understands", () => {
    expect(catalogIsConsistent()).toBe(true);
    for (const t of TEMPLATES) {
      const d = t.build({ doneStatusId: "status_done" });
      // Templates may leave teams, boards and tags to fill in, but nothing else should be wrong.
      const problems = validateDefinition(d).filter((p) => !/fill in “(Team|Board|Tag|Channel|To|Teammate)”/.test(p.message));
      expect(problems, t.id).toEqual([]);
    }
  });
});
