import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Bell,
  CircleCheck,
  Clock,
  Copy,
  GitBranch,
  Inbox,
  Lightbulb,
  Megaphone,
  MessageSquare,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Ticket,
  Trash2,
  User,
  Workflow as WorkflowIcon,
  X,
  Zap,
} from "lucide-react";
import { Callout, Panel, PanelHeader, Tabs } from "@/components/kit";
import { Button, IconButton, Input, Menu, MenuItem, MenuLabel, MenuSeparator, MenuNote, PageLoader, Select, cx, toast } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { useBreakpoint } from "@/lib/media";
import { actionOf, availability, newId, providedBy, triggerOf, type Availability, useCatalog, type ActionMeta, type Catalog, type Definition, type Obj, type Problem, type Step, type WorkflowDetail } from "./api";
import { ParamField, RuleGroupEditor, TextWithData, formatMinutes, groupText, labelFor, useSourceOptions } from "./fields";
import { RunsPanel } from "./RunsPanel";
import { StateBadge } from "./WorkflowsList";

/* ───────────── Editing the step tree ───────────── */

/** A list of steps in the tree: the top list, or one path of a branching step. */
type ListKey = "root" | `${string}:${"branch" | "button" | "otherwise"}:${string}`;

function editList(steps: Step[], key: ListKey, fn: (list: Step[]) => Step[]): Step[] {
  if (key === "root") return fn(steps);
  const [pid, kind, cid] = key.split(":") as [string, "branch" | "button" | "otherwise", string];
  return steps.map((s) => {
    if (s.id === pid) {
      if (kind === "branch")
        return {
          ...s,
          branches: s.branches?.map((b) => (b.id === cid ? { ...b, steps: fn(b.steps) } : b)),
        };
      if (kind === "button")
        return {
          ...s,
          buttons: s.buttons?.map((b) => (b.id === cid ? { ...b, steps: fn(b.steps) } : b)),
        };
      return { ...s, otherwise: fn(s.otherwise ?? []) };
    }
    if (!s.branches && !s.buttons && !s.otherwise) return s;
    return {
      ...s,
      branches: s.branches?.map((b) => ({
        ...b,
        steps: editList(b.steps, key, fn),
      })),
      buttons: s.buttons?.map((b) => ({
        ...b,
        steps: editList(b.steps, key, fn),
      })),
      otherwise: s.otherwise ? editList(s.otherwise, key, fn) : undefined,
    };
  });
}

function mapSteps(steps: Step[], fn: (s: Step) => Step): Step[] {
  return steps.map((s) => {
    const t = fn(s);
    return {
      ...t,
      branches: t.branches?.map((b) => ({
        ...b,
        steps: mapSteps(b.steps, fn),
      })),
      buttons: t.buttons?.map((b) => ({ ...b, steps: mapSteps(b.steps, fn) })),
      otherwise: t.otherwise ? mapSteps(t.otherwise, fn) : undefined,
    };
  });
}

function findStep(steps: Step[], id: string): Step | null {
  for (const s of steps) {
    if (s.id === id) return s;
    for (const list of [...(s.branches ?? []).map((b) => b.steps), ...(s.buttons ?? []).map((b) => b.steps), s.otherwise ?? []]) {
      const f = findStep(list, id);
      if (f) return f;
    }
  }
  return null;
}

function removeStep(steps: Step[], id: string): Step[] {
  return steps
    .filter((s) => s.id !== id)
    .map((s) => ({
      ...s,
      branches: s.branches?.map((b) => ({
        ...b,
        steps: removeStep(b.steps, id),
      })),
      buttons: s.buttons?.map((b) => ({
        ...b,
        steps: removeStep(b.steps, id),
      })),
      otherwise: s.otherwise ? removeStep(s.otherwise, id) : undefined,
    }));
}

function withFreshIds(s: Step): Step {
  return {
    ...s,
    id: newId(),
    branches: s.branches?.map((b) => ({
      ...b,
      id: newId(),
      steps: b.steps.map(withFreshIds),
    })),
    buttons: s.buttons?.map((b) => ({
      ...b,
      id: newId(),
      steps: b.steps.map(withFreshIds),
    })),
    otherwise: s.otherwise?.map(withFreshIds),
  };
}

function newStep(meta: ActionMeta): Step {
  const params = Object.fromEntries(meta.params.filter((p) => p.default !== undefined).map((p) => [p.key, p.default]));
  const s: Step = { id: newId(), type: meta.type, params };
  if (meta.structure === "branches") {
    s.branches = [
      {
        id: newId(),
        name: "Branch 1",
        when: { match: "all", rules: [] },
        steps: [],
      },
    ];
    s.otherwise = [];
  }
  if (meta.structure === "buttons") {
    s.buttons = [
      { id: newId(), label: "Yes", steps: [] },
      { id: newId(), label: "No", steps: [] },
    ];
  }
  return s;
}

/* ───────────── Looks ───────────── */

const GROUP_ICON: Record<string, typeof Zap> = {
  Messages: MessageSquare,
  Conversation: Inbox,
  Tickets: Ticket,
  People: User,
  Feedback: Lightbulb,
  Changelog: Megaphone,
  Notify: Bell,
  Flow: GitBranch,
};
const GROUP_TINT: Record<string, string> = {
  Messages: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
  Conversation: "bg-pine/12 text-pine",
  Tickets: "bg-violet-500/12 text-violet-700 dark:text-violet-300",
  People: "bg-teal-500/12 text-teal-700 dark:text-teal-300",
  Feedback: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  Changelog: "bg-rose-500/12 text-rose-700 dark:text-rose-300",
  Notify: "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300",
  Flow: "bg-ink/[0.07] text-ink-2",
};

const excerpt = (v: unknown, n = 90) => {
  const s = String(v ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

/** One line under a step's title on the canvas. */
function useStepSummary(step: Step, catalog: Catalog): string | null {
  const meta = actionOf(catalog, step.type);
  const p = step.params ?? {};
  const src = meta?.params.find((x) => x.source)?.source;
  const opts = useSourceOptions(catalog, src, meta?.params.find((x) => x.options)?.options);
  const named = (key: string, empty: string) => {
    const v = p[key];
    return v ? (labelFor(opts, v) ?? "(removed)") : empty;
  };
  switch (step.type) {
    case "start_conversation":
    case "send_message":
    case "add_note":
    case "collect_reply":
    case "reply_buttons":
    case "comment_on_post":
    case "comment_on_linked_posts":
    case "reply_to_source_conversation":
      return excerpt(p.body) || null;
    case "assign_teammate":
      return named("userId", "Unassign");
    case "assign_team":
      return named("teamId", "Remove the team");
    case "tag_conversation":
    case "untag_conversation":
      return named("tagId", "Choose a tag");
    case "set_priority":
      return p.priority === false ? "Remove priority" : "Priority";
    case "snooze":
    case "wait":
      return formatMinutes(Number(p.minutes ?? 60));
    case "convert_to_ticket":
      return named("ticketTypeId", "Choose a type");
    case "set_ticket_state":
      return named("state", "Choose a state");
    case "set_contact_attribute":
      return p.key ? `${String(p.key)} = ${String(p.value ?? "") || "(cleared)"}` : null;
    case "create_post":
      return named("boardId", "Choose a board");
    case "set_post_status":
    case "set_linked_posts_status":
      return named("statusId", "Choose a status");
    case "set_post_owner":
      return named("userId", "No owner");
    case "tag_post":
      return p.tag ? String(p.tag) : null;
    case "notify_teammate":
      return p.userId ? named("userId", "") : "The assignee or post owner";
    case "send_email":
      return p.to ? String(p.to) : null;
    case "slack_message":
      return named("channelId", "Choose a channel");
    case "webhook":
      return p.url ? String(p.url).replace(/^https?:\/\//, "") : null;
    case "run_workflow":
      return named("workflowId", "Choose a workflow");
    case "branches":
      return `${step.branches?.length ?? 0} branch${step.branches?.length === 1 ? "" : "es"}${step.otherwise ? " + otherwise" : ""}`;
    default:
      return null;
  }
}

/* ───────────── Canvas ───────────── */

type CanvasCtx = {
  catalog: Catalog;
  provides: Set<Obj>;
  /** What each place in the tree can use (later steps also get what earlier ones created). */
  at: Availability;
  selected: string | null;
  select: (id: string) => void;
  problems: Map<string, Problem[]>;
  readOnly: boolean;
  insert: (key: ListKey, index: number, step: Step) => void;
};

function Connector({ short }: { short?: boolean }) {
  return <div aria-hidden className={cx("mx-auto w-px bg-line-2", short ? "h-3" : "h-5")} />;
}

function AddStepButton({ ctx, listKey, index, atEnd, before, label = "Add step" }: { ctx: CanvasCtx; listKey: ListKey; index: number; atEnd: boolean; before?: Step; label?: string }) {
  if (ctx.readOnly) return null;
  const provides = (before ? ctx.at.step.get(before.id) : ctx.at.end.get(listKey)) ?? ctx.provides;
  return (
    <div className="flex justify-center">
      <StepMenu catalog={ctx.catalog} provides={provides} allowStructure={atEnd} onPick={(meta) => ctx.insert(listKey, index, newStep(meta))}>
        {(toggle) => (
          <button
            type="button"
            onClick={toggle}
            aria-label={label}
            title={label}
            className="flex size-6 items-center justify-center rounded-full border border-line-2 bg-card text-muted shadow-sm transition hover:scale-110 hover:border-pine hover:text-pine"
          >
            <Plus className="size-3.5" strokeWidth={2.4} />
          </button>
        )}
      </StepMenu>
    </div>
  );
}

function StepMenu({
  catalog,
  provides,
  allowStructure,
  onPick,
  children,
}: {
  catalog: Catalog;
  provides: Set<Obj>;
  allowStructure: boolean;
  onPick: (m: ActionMeta) => void;
  children: (toggle: () => void) => ReactNode;
}) {
  const usable = catalog.actions.filter((a) => !a.hidden && a.needs.every((o) => provides.has(o)) && (allowStructure || !a.structure));
  const groups = [...new Set(usable.map((a) => a.group))];
  return (
    <Menu panelClassName="max-h-[min(28rem,70vh)] w-72 overflow-y-auto" trigger={children}>
      {(close) => (
        <>
          {groups.map((g, gi) => {
            const Icon = GROUP_ICON[g] ?? Zap;
            return (
              <Fragment key={g}>
                <MenuLabel separated={gi > 0}>{g}</MenuLabel>
                {usable
                  .filter((a) => a.group === g)
                  .map((a) => (
                    <MenuItem
                      key={a.type}
                      onClick={() => {
                        onPick(a);
                        close();
                      }}
                    >
                      <span className={cx("flex size-6 shrink-0 items-center justify-center rounded-md [&_svg]:size-3.5", GROUP_TINT[g])}>
                        <Icon />
                      </span>
                      <span className="min-w-0 flex-1 truncate">{a.label}</span>
                    </MenuItem>
                  ))}
              </Fragment>
            );
          })}
          {!allowStructure && <MenuNote>Branches and reply buttons can only be the last step of a path.</MenuNote>}
        </>
      )}
    </Menu>
  );
}

function StepCard({ step, ctx }: { step: Step; ctx: CanvasCtx }) {
  const meta = actionOf(ctx.catalog, step.type);
  const summary = useStepSummary(step, ctx.catalog);
  const group = meta?.group ?? "Flow";
  const Icon = step.type === "wait" ? Clock : (GROUP_ICON[group] ?? Zap);
  const problems = ctx.problems.get(step.id);
  const selected = ctx.selected === step.id;
  return (
    <button
      type="button"
      onClick={() => ctx.select(step.id)}
      className={cx(
        "relative mx-auto flex w-[min(19rem,100%)] items-start gap-2.5 rounded-2xl border bg-card px-3 py-2.5 text-left shadow-[0_1px_2px_rgba(23,32,27,0.06)] transition",
        selected ? "border-pine ring-2 ring-pine/25" : problems ? "border-danger/50" : "border-line hover:border-line-2",
      )}
    >
      <span className={cx("mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg [&_svg]:size-4", GROUP_TINT[group])}>
        <Icon />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-[13.5px] font-medium text-ink">
          <span className="truncate">{meta?.label ?? step.type}</span>
          {meta?.customerFacing && <span className="rounded bg-sky-500/10 px-1 text-[10.5px] font-medium text-sky-700 dark:text-sky-300">Customer</span>}
        </span>
        {summary && <span className="mt-0.5 line-clamp-2 block text-[12.5px] leading-snug text-muted">{summary}</span>}
      </span>
      {problems && <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-label={`${problems.length} problem${problems.length === 1 ? "" : "s"}`} />}
    </button>
  );
}

function PathColumns({ step, ctx }: { step: Step; ctx: CanvasCtx }) {
  const cols: {
    key: ListKey;
    title: ReactNode;
    steps: Step[];
    tone?: "muted";
  }[] = [];
  for (const b of step.branches ?? []) {
    const cond = groupText(b.when, ctx.catalog);
    cols.push({
      key: `${step.id}:branch:${b.id}`,
      title: <PathLabel name={b.name || "Branch"} detail={cond ?? "Add a condition"} />,
      steps: b.steps,
    });
  }
  for (const b of step.buttons ?? [])
    cols.push({
      key: `${step.id}:button:${b.id}`,
      title: <PathLabel name={b.label || "Button"} detail="Customer chose this" />,
      steps: b.steps,
    });
  if (step.otherwise)
    cols.push({
      key: `${step.id}:otherwise:x`,
      title: <PathLabel name={step.type === "reply_buttons" ? "Typed a reply" : "Otherwise"} detail={step.type === "reply_buttons" ? "Instead of a button" : "No branch matched"} />,
      steps: step.otherwise,
      tone: "muted",
    });
  if (!cols.length) return null;
  return (
    <div className="flex items-start justify-center gap-4">
      {cols.map((col, i) => (
        <div key={col.key} className="relative min-w-[16rem] flex-1 pt-5">
          {cols.length > 1 && (
            <span
              aria-hidden
              className="absolute top-0 h-px bg-line-2"
              style={{
                left: i === 0 ? "50%" : 0,
                right: i === cols.length - 1 ? "50%" : 0,
              }}
            />
          )}
          <span aria-hidden className="absolute top-0 left-1/2 h-5 w-px bg-line-2" />
          <div className={cx("mx-auto w-fit max-w-[17rem] rounded-full border px-3 py-1 text-center", col.tone === "muted" ? "border-dashed border-line-2 bg-paper" : "border-line bg-paper")}>
            {col.title}
          </div>
          <StepList steps={col.steps} listKey={col.key} ctx={ctx} />
        </div>
      ))}
    </div>
  );
}

function PathLabel({ name, detail }: { name: string; detail: string }) {
  return (
    <span className="block">
      <span className="block truncate text-[12.5px] font-medium text-ink">{name}</span>
      <span className="block truncate text-[11.5px] text-muted">{detail}</span>
    </span>
  );
}

function StepList({ steps, listKey, ctx }: { steps: Step[]; listKey: ListKey; ctx: CanvasCtx }) {
  const last = steps[steps.length - 1];
  const endsInStructure = !!last && !!actionOf(ctx.catalog, last.type)?.structure;
  return (
    <div>
      {steps.map((s, i) => {
        const structural = !!actionOf(ctx.catalog, s.type)?.structure;
        return (
          <Fragment key={s.id}>
            <Connector short />
            <AddStepButton ctx={ctx} listKey={listKey} index={i} atEnd={false} before={s} label="Insert a step here" />
            <Connector short />
            <StepCard step={s} ctx={ctx} />
            {structural && <PathColumns step={s} ctx={ctx} />}
          </Fragment>
        );
      })}
      {!endsInStructure && (
        <>
          <Connector />
          <AddStepButton ctx={ctx} listKey={listKey} index={steps.length} atEnd />
          {!steps.length && listKey !== "root" && <p className="mt-1 text-center text-[11.5px] text-faint">Nothing happens on this path</p>}
        </>
      )}
    </div>
  );
}

/** The trigger's own options, in a line: which event, which page, how often. */
function triggerDetail(def: Definition, catalog: Catalog): string | null {
  const cfg = def.trigger.config ?? {};
  const often = labelFor(triggerOf(catalog, def.trigger.type)?.config?.find((p) => p.key === "frequency")?.options ?? [], cfg.frequency);
  const tail = often && cfg.frequency !== "always" ? ` · ${often.toLowerCase()}` : "";
  if (def.trigger.type === "contact.event") return `${String(cfg.event ?? "").trim() || "Name the event"}${tail}`;
  if (def.trigger.type === "contact.page_visit") {
    const url = String(cfg.url ?? "").trim();
    const how = cfg.match === "is" ? "is" : cfg.match === "pattern" ? "matches" : "contains";
    const secs = Number(cfg.seconds) || 0;
    return `${url ? `URL ${how} ${url}` : "Choose a page"}${secs ? `, after ${secs}s` : ""}${tail}`;
  }
  return null;
}

function TriggerCard({ def, ctx }: { def: Definition; ctx: CanvasCtx }) {
  const t = triggerOf(ctx.catalog, def.trigger.type);
  const cond = groupText(def.when, ctx.catalog);
  const problems = ctx.problems.get("trigger");
  const detail = triggerDetail(def, ctx.catalog);
  return (
    <button
      type="button"
      onClick={() => ctx.select("trigger")}
      className={cx(
        "mx-auto flex w-[min(21rem,100%)] items-start gap-2.5 rounded-2xl border bg-card px-3.5 py-3 text-left shadow-[0_1px_2px_rgba(23,32,27,0.06)]",
        ctx.selected === "trigger" ? "border-pine ring-2 ring-pine/25" : problems ? "border-danger/50" : "border-line hover:border-line-2",
      )}
    >
      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-brass-wash text-brass [&_svg]:size-4">
        <Zap />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] font-medium tracking-wide text-muted uppercase">Trigger</span>
        <span className="block text-[13.5px] font-medium text-ink">{t?.label ?? "Choose a trigger"}</span>
        {detail && <span className="mt-0.5 block truncate text-[12.5px] text-ink-2">{detail}</span>}
        <span className="mt-1 block text-[12.5px] leading-snug text-muted">{cond ? `Only when ${cond}` : "Every time"}</span>
      </span>
      {problems && <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" />}
    </button>
  );
}

/* ───────────── Inspector ───────────── */

function Section({ title, children, hint }: { title: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <section className="space-y-2.5 border-t border-line px-4 py-4 first:border-t-0">
      <div>
        <h3 className="text-[13px] font-semibold text-ink">{title}</h3>
        {hint && <p className="text-xs text-muted">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function TriggerInspector({ def, setDef, catalog, provides, status }: { def: Definition; setDef: (d: Definition) => void; catalog: Catalog; provides: Set<Obj>; status: string }) {
  const t = triggerOf(catalog, def.trigger.type);
  return (
    <>
      <Section title="Trigger" hint={t?.description}>
        <Select
          aria-label="Trigger"
          value={def.trigger.type}
          onChange={(e) => {
            const nt = triggerOf(catalog, e.target.value);
            const config = Object.fromEntries((nt?.config ?? []).filter((p) => p.default !== undefined).map((p) => [p.key, p.default]));
            setDef({ ...def, trigger: { type: e.target.value, config } });
          }}
        >
          {catalog.triggerGroups.map((g) => (
            <optgroup key={g} label={g}>
              {catalog.triggers
                .filter((x) => x.group === g)
                .map((x) => (
                  <option key={x.type} value={x.type}>
                    {x.label}
                  </option>
                ))}
            </optgroup>
          ))}
        </Select>
        {status !== "draft" && <p className="text-xs text-muted">The live version keeps its trigger until you publish your changes.</p>}
        {(t?.config ?? []).map((p) => (
          <ParamField
            key={p.key}
            meta={p}
            value={def.trigger.config?.[p.key]}
            onChange={(v) =>
              setDef({
                ...def,
                trigger: {
                  ...def.trigger,
                  config: { ...def.trigger.config, [p.key]: v },
                },
              })
            }
            catalog={catalog}
            provides={provides}
          />
        ))}
      </Section>
      <Section title="Only run when" hint="Leave empty to run every time the trigger happens.">
        <RuleGroupEditor group={def.when} onChange={(when) => setDef({ ...def, when })} catalog={catalog} provides={provides} />
      </Section>
    </>
  );
}

function StepInspector({ step, update, catalog, provides }: { step: Step; update: (s: Step) => void; catalog: Catalog; provides: Set<Obj> }) {
  const meta = actionOf(catalog, step.type);
  if (!meta) return <p className="p-4 text-sm text-muted">This step type no longer exists.</p>;
  const params = step.params ?? {};
  const set = (key: string, v: unknown) => update({ ...step, params: { ...params, [key]: v } });
  return (
    <>
      <Section title={meta.label} hint={meta.description || undefined}>
        {meta.params
          .filter((p) => !p.showIf || params[p.showIf.key] === p.showIf.equals)
          .map((p) =>
            p.kind === "markdown" ? (
              <div key={p.key} className="space-y-1.5">
                <span className="block text-[13px] font-medium text-ink">
                  {p.label}
                  {p.required && <span className="text-danger"> *</span>}
                </span>
                <TextWithData label={p.label} value={String(params[p.key] ?? "")} onChange={(v) => set(p.key, v)} catalog={catalog} provides={provides} placeholder={p.placeholder} />
              </div>
            ) : (
              <ParamField key={p.key} meta={p} value={params[p.key]} onChange={(v) => set(p.key, v)} catalog={catalog} provides={provides} />
            ),
          )}
        {!meta.params.length && !meta.structure && <p className="text-sm text-muted">Nothing to set up.</p>}
      </Section>
      {meta.structure === "buttons" && <ButtonsEditor step={step} update={update} />}
      {meta.structure === "branches" && <BranchesEditor step={step} update={update} catalog={catalog} provides={provides} />}
    </>
  );
}

function ButtonsEditor({ step, update }: { step: Step; update: (s: Step) => void }) {
  const buttons = step.buttons ?? [];
  return (
    <Section title="Buttons" hint="Each button continues on its own path. Up to 4.">
      {buttons.map((b, i) => (
        <div key={b.id} className="flex items-center gap-2">
          <Input
            aria-label={`Button ${i + 1}`}
            value={b.label}
            maxLength={60}
            onChange={(e) =>
              update({
                ...step,
                buttons: buttons.map((x) => (x.id === b.id ? { ...x, label: e.target.value } : x)),
              })
            }
          />
          <IconButton label="Remove button" size="sm" disabled={buttons.length <= 1} onClick={() => update({ ...step, buttons: buttons.filter((x) => x.id !== b.id) })}>
            <Trash2 />
          </IconButton>
        </div>
      ))}
      {buttons.length < 4 && (
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            update({
              ...step,
              buttons: [
                ...buttons,
                {
                  id: newId(),
                  label: `Option ${buttons.length + 1}`,
                  steps: [],
                },
              ],
            })
          }
        >
          <Plus /> Add button
        </Button>
      )}
      <label className="flex items-start gap-2 pt-1 text-sm">
        <input type="checkbox" className="mt-0.5 accent-[var(--color-pine)]" checked={!!step.otherwise} onChange={(e) => update({ ...step, otherwise: e.target.checked ? [] : undefined })} />
        <span>
          Add a path for when the customer types instead
          <span className="block text-xs text-muted">Without it, the workflow ends and the team takes over.</span>
        </span>
      </label>
    </Section>
  );
}

function BranchesEditor({ step, update, catalog, provides }: { step: Step; update: (s: Step) => void; catalog: Catalog; provides: Set<Obj> }) {
  const branches = step.branches ?? [];
  const setBranches = (b: typeof branches) => update({ ...step, branches: b });
  const move = (i: number, d: -1 | 1) => {
    const b = [...branches];
    [b[i], b[i + d]] = [b[i + d]!, b[i]!];
    setBranches(b);
  };
  return (
    <Section title="Branches" hint="Checked top to bottom: the first branch whose conditions match runs.">
      {branches.map((b, i) => (
        <div key={b.id} className="space-y-2 rounded-xl border border-line p-3">
          <div className="flex items-center gap-1.5">
            <Input
              aria-label="Branch name"
              value={b.name ?? ""}
              placeholder={`Branch ${i + 1}`}
              onChange={(e) => setBranches(branches.map((x) => (x.id === b.id ? { ...x, name: e.target.value } : x)))}
            />
            <IconButton label="Move up" size="sm" disabled={i === 0} onClick={() => move(i, -1)}>
              <ArrowUp />
            </IconButton>
            <IconButton label="Move down" size="sm" disabled={i === branches.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown />
            </IconButton>
            <IconButton label="Remove branch" size="sm" disabled={branches.length <= 1} onClick={() => setBranches(branches.filter((x) => x.id !== b.id))}>
              <Trash2 />
            </IconButton>
          </div>
          <RuleGroupEditor
            group={b.when}
            onChange={(when) => setBranches(branches.map((x) => (x.id === b.id ? { ...x, when } : x)))}
            catalog={catalog}
            provides={provides}
            empty="Add a condition for this branch."
          />
        </div>
      ))}
      {branches.length < 10 && (
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            setBranches([
              ...branches,
              {
                id: newId(),
                name: `Branch ${branches.length + 1}`,
                when: { match: "all", rules: [] },
                steps: [],
              },
            ])
          }
        >
          <Plus /> Add branch
        </Button>
      )}
      <label className="flex items-start gap-2 pt-1 text-sm">
        <input type="checkbox" className="mt-0.5 accent-[var(--color-pine)]" checked={!!step.otherwise} onChange={(e) => update({ ...step, otherwise: e.target.checked ? [] : undefined })} />
        <span>
          “Otherwise” path
          <span className="block text-xs text-muted">Runs when no branch matches.</span>
        </span>
      </label>
    </Section>
  );
}

/* ───────────── Page ───────────── */

export function WorkflowEditor() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useMe().data?.user;
  const readOnly = me?.role === "agent";
  const wide = useBreakpoint("lg");
  const catalogQ = useCatalog();
  const q = useQuery({
    queryKey: ["workflows", "detail", id],
    queryFn: () => api.get<WorkflowDetail>(`/workflows/${id}`),
  });
  const [def, setDefState] = useState<Definition | null>(null);
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string | null>(() => (window.matchMedia("(min-width: 1024px)").matches ? "trigger" : null));
  const [tab, setTab] = useState("build");
  const [saving, setSaving] = useState<"idle" | "pending" | "saving" | "error">("idle");
  const [showProblems, setShowProblems] = useState(false);
  const dirty = useRef(false);
  const canvasRef = useRef<HTMLDivElement>(null);
  const centred = useRef(false);
  const loadedFor = useRef<string | null>(null);

  // Take the server's copy once per workflow; after that the local draft leads and autosaves.
  useEffect(() => {
    if (q.data && loadedFor.current !== q.data.id) {
      loadedFor.current = q.data.id;
      setDefState(q.data.definition);
      setName(q.data.name);
    }
  }, [q.data]);

  // A wide tree opens centred on the trigger rather than at its left edge.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || centred.current || !def) return;
    centred.current = true;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
  });

  const setDef = (d: Definition) => {
    dirty.current = true;
    setSaving("pending");
    setDefState(d);
  };

  const save = useMutation({
    mutationFn: (body: { definition?: Definition; name?: string }) => api.patch<WorkflowDetail>(`/workflows/${id}`, body),
    onSuccess: (d) => {
      qc.setQueryData(["workflows", "detail", id], d);
      void qc.invalidateQueries({ queryKey: ["workflows", "list"] });
      setSaving(dirty.current ? "pending" : "idle");
    },
    onError: (e) => {
      setSaving("error");
      toast.error(e instanceof ApiError ? e.message : "Couldn't save the workflow");
    },
  });

  useEffect(() => {
    if (!def || !dirty.current || readOnly) return;
    const t = setTimeout(() => {
      dirty.current = false;
      setSaving("saving");
      save.mutate({ definition: def });
    }, 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def]);

  // Don't lose an edit made just before leaving.
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (dirty.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  const action = useMutation({
    mutationFn: async (kind: "publish" | "pause" | "discard" | "duplicate" | "delete") => {
      if (kind === "delete") return api.delete(`/workflows/${id}`);
      if (kind === "duplicate") return api.post<{ id: string }>(`/workflows/${id}/duplicate`);
      if (dirty.current && def) {
        dirty.current = false;
        await api.patch(`/workflows/${id}`, { definition: def });
      }
      return api.post<WorkflowDetail>(`/workflows/${id}/${kind}`);
    },
    onSuccess: (res, kind) => {
      void qc.invalidateQueries({ queryKey: ["workflows", "list"] });
      if (kind === "delete") {
        toast.ok("Workflow deleted");
        navigate("/admin/workflows");
        return;
      }
      if (kind === "duplicate") {
        navigate(`/admin/workflows/${(res as { id: string }).id}`);
        loadedFor.current = null;
        return;
      }
      const d = res as WorkflowDetail;
      qc.setQueryData(["workflows", "detail", id], d);
      if (kind === "discard") setDefState(d.definition);
      setSaving("idle");
      setShowProblems(false);
      toast.ok(kind === "publish" ? "Workflow is live" : kind === "pause" ? "Workflow paused" : "Changes discarded");
    },
    onError: (e, kind) => {
      if (kind === "publish") {
        setShowProblems(true);
        void qc.invalidateQueries({ queryKey: ["workflows", "detail", id] });
      }
      toast.error(e instanceof ApiError ? e.message : "Something went wrong");
    },
  });

  const catalog = catalogQ.data;
  const provides = useMemo(() => providedBy(catalog, def?.trigger.type ?? ""), [catalog, def?.trigger.type]);
  const at = useMemo(() => availability(catalog, def?.steps ?? [], provides), [catalog, def?.steps, provides]);
  const detail = q.data;
  const problems = useMemo(() => {
    const m = new Map<string, Problem[]>();
    for (const p of detail?.problems ?? []) {
      const key = p.stepId ?? "trigger";
      m.set(key, [...(m.get(key) ?? []), p]);
    }
    return m;
  }, [detail?.problems]);

  if (q.isLoading || catalogQ.isLoading || !def || !detail || !catalog)
    return (
      <Panel className="flex-1">
        <PageLoader />
      </Panel>
    );

  const selStep = selected && selected !== "trigger" ? findStep(def.steps, selected) : null;
  const updateStep = (s: Step) =>
    setDef({
      ...def,
      steps: mapSteps(def.steps, (x) => (x.id === s.id ? s : x)),
    });
  const ctx: CanvasCtx = {
    catalog,
    provides,
    at,
    selected,
    select: setSelected,
    problems,
    readOnly,
    insert: (key, index, step) => {
      setDef({
        ...def,
        steps: editList(def.steps, key, (list) => [...list.slice(0, index), step, ...list.slice(index)]),
      });
      setSelected(step.id);
    },
  };

  const status = detail.status;
  const live = status === "live";
  const primaryLabel = live ? "Publish changes" : "Set live";
  const canPublish = !live || detail.hasChanges || saving === "pending" || saving === "saving";

  const saveName = () => {
    const n = name.trim();
    if (!n || n === detail.name || readOnly) return setName(detail.name);
    save.mutate({ name: n });
  };

  const inspector = (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {readOnly && (
        <div className="p-4 pb-0">
          <Callout tone="info">Only admins can edit workflows.</Callout>
        </div>
      )}
      <fieldset disabled={readOnly} className="min-w-0">
        {selected === "trigger" || !selStep ? (
          <TriggerInspector def={def} setDef={setDef} catalog={catalog} provides={provides} status={status} />
        ) : (
          <StepInspector step={selStep} update={updateStep} catalog={catalog} provides={at.step.get(selStep.id) ?? provides} />
        )}
      </fieldset>
      {selStep && !readOnly && (
        <div className="flex flex-wrap gap-2 border-t border-line px-4 py-3">
          {!actionOf(catalog, selStep.type)?.structure && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const copy = withFreshIds(selStep);
                const containing = (list: Step[]): boolean => list.some((s) => s.id === selStep.id);
                // Insert the copy right after the original, in whichever list holds it.
                const insertAfter = (steps: Step[]): Step[] => {
                  if (containing(steps)) {
                    const i = steps.findIndex((s) => s.id === selStep.id);
                    return [...steps.slice(0, i + 1), copy, ...steps.slice(i + 1)];
                  }
                  return steps.map((s) => ({
                    ...s,
                    branches: s.branches?.map((b) => ({
                      ...b,
                      steps: insertAfter(b.steps),
                    })),
                    buttons: s.buttons?.map((b) => ({
                      ...b,
                      steps: insertAfter(b.steps),
                    })),
                    otherwise: s.otherwise ? insertAfter(s.otherwise) : undefined,
                  }));
                };
                setDef({ ...def, steps: insertAfter(def.steps) });
                setSelected(copy.id);
              }}
            >
              <Copy /> Duplicate
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="text-danger hover:text-danger"
            onClick={() => {
              const structural = !!actionOf(catalog, selStep.type)?.structure;
              if (structural && !confirm("Delete this step and every step on its paths?")) return;
              setDef({ ...def, steps: removeStep(def.steps, selStep.id) });
              setSelected("trigger");
            }}
          >
            <Trash2 /> Delete step
          </Button>
        </div>
      )}
    </div>
  );

  const problemList = detail.problems;

  return (
    <Panel className="flex-1">
      <PanelHeader
        back={{ to: "/admin/workflows", label: "All workflows" }}
        navToggle={false}
        title={
          <input
            aria-label="Workflow name"
            value={name}
            readOnly={readOnly}
            onChange={(e) => setName(e.target.value)}
            onBlur={saveName}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            className="-ml-1 w-full max-w-[32rem] truncate rounded-md bg-transparent px-1 outline-none hover:bg-ink/[0.04] focus:bg-ink/[0.04]"
          />
        }
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <StateBadge status={status} hasChanges={detail.hasChanges} />
            {!readOnly && <span className="text-xs text-faint">{saving === "saving" || saving === "pending" ? "Saving…" : saving === "error" ? "Not saved" : "Draft saved"}</span>}
          </span>
        }
        subtitleClip={false}
        actions={
          !readOnly && (
            <>
              {live && detail.hasChanges && (
                <Button variant="ghost" onClick={() => confirm("Throw away your changes and go back to the live version?") && action.mutate("discard")} title="Discard changes">
                  <RotateCcw /> <span className="max-sm:sr-only">Discard</span>
                </Button>
              )}
              {live && (
                <Button variant="secondary" onClick={() => action.mutate("pause")} loading={action.isPending && action.variables === "pause"}>
                  <Pause /> Pause
                </Button>
              )}
              <Button variant="primary" disabled={!canPublish} loading={action.isPending && action.variables === "publish"} onClick={() => action.mutate("publish")}>
                {live ? <CircleCheck /> : <Play />} {live && !canPublish ? "Live" : primaryLabel}
              </Button>
              <Menu
                align="right"
                trigger={(toggle) => (
                  <IconButton label="More" onClick={toggle} filled>
                    <MoreHorizontal />
                  </IconButton>
                )}
              >
                {(close) => (
                  <>
                    <MenuItem
                      onClick={() => {
                        close();
                        action.mutate("duplicate");
                      }}
                    >
                      <Copy className="size-4" /> Duplicate
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem
                      danger
                      onClick={() => {
                        close();
                        if (confirm(`Delete “${detail.name}”? Runs in progress stop.`)) action.mutate("delete");
                      }}
                    >
                      <Trash2 className="size-4" /> Delete
                    </MenuItem>
                  </>
                )}
              </Menu>
            </>
          )
        }
        tabs={
          <Tabs
            value={tab}
            onChange={setTab}
            items={[
              { value: "build", label: "Build" },
              {
                value: "runs",
                label: "Runs",
                count: detail.stats.total || null,
              },
            ]}
          />
        }
      />
      {tab === "runs" ? (
        <RunsPanel workflowId={id} catalog={catalog} definition={detail.liveDefinition ?? def} readOnly={readOnly} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div ref={canvasRef} className="min-h-0 min-w-0 flex-1 overflow-auto bg-paper [background-image:radial-gradient(var(--color-line-2)_1px,transparent_1px)] [background-size:18px_18px]">
            {showProblems && problemList.length > 0 && (
              <div className="sticky top-0 left-0 z-10 p-3">
                <Callout tone="danger" title="Fix these before setting it live" onDismiss={() => setShowProblems(false)}>
                  <ul className="mt-1 space-y-0.5">
                    {problemList.slice(0, 8).map((p, i) => (
                      <li key={i}>
                        <button type="button" className="text-left underline-offset-2 hover:underline" onClick={() => setSelected(p.stepId ?? "trigger")}>
                          {p.message}
                        </button>
                      </li>
                    ))}
                    {problemList.length > 8 && <li>…and {problemList.length - 8} more</li>}
                  </ul>
                </Callout>
              </div>
            )}
            <div className="mx-auto w-max min-w-full px-4 py-6 md:px-8">
              <TriggerCard def={def} ctx={ctx} />
              <StepList steps={def.steps} listKey="root" ctx={ctx} />
              <div className="mx-auto mt-3 w-fit rounded-full bg-ink/[0.05] px-3 py-1 text-[11.5px] text-muted">
                <WorkflowIcon className="mr-1 inline size-3" /> End
              </div>
            </div>
          </div>
          {wide ? (
            <aside className="flex w-[24rem] shrink-0 flex-col border-l border-line bg-card xl:w-[26rem]" aria-label="Step settings">
              {inspector}
            </aside>
          ) : (
            selected && (
              <MobileSheet title={selStep ? "Step settings" : "Trigger settings"} onClose={() => setSelected(null)}>
                {inspector}
              </MobileSheet>
            )
          )}
        </div>
      )}
    </Panel>
  );
}

/** Below lg: the settings slide up over the canvas. */
function MobileSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex flex-col justify-end" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="Close" tabIndex={-1} onClick={onClose} className="absolute inset-0 bg-black/40" />
      <div className="relative flex max-h-[85dvh] flex-col rounded-t-2xl bg-card pb-[env(safe-area-inset-bottom)] shadow-[var(--shadow-pop)]">
        <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          <IconButton label="Close" onClick={onClose}>
            <X />
          </IconButton>
        </div>
        {children}
      </div>
    </div>
  );
}
