import { useMemo, useRef, useState, type ReactNode } from "react";
import { Braces, Check, ChevronDown, Plus, Trash2 } from "lucide-react";
import { Segmented } from "@/components/kit";
import { SearchPicker } from "@/components/search-picker";
import { Button, IconButton, Input, Menu, MenuItem, MenuLabel, Select, Textarea, Toggle, cx, field } from "@/components/ui";
import { fieldOf, formatMinutes, useSlackChannels, type Catalog, type FieldMeta, type Obj, type Option, type ParamMeta, type Rule, type RuleGroup, type Source } from "./api";

/* ── Options from the catalog's sources ── */

export function useSourceOptions(catalog: Catalog | undefined, source: Source | undefined, inline?: Option[]): Option[] {
  const slack = useSlackChannels(source === "slackChannels" && !!catalog?.slackConnected);
  if (inline) return inline;
  if (!source || !catalog) return [];
  if (source === "slackChannels")
    return (slack.data?.channels ?? []).map((c) => ({
      value: c.id,
      label: `#${c.name}`,
    }));
  return catalog.sources[source] ?? [];
}

export const labelFor = (opts: Option[], v: unknown) => opts.find((o) => o.value === String(v))?.label;

/* ── A multi-select dropdown with checkboxes ── */

export function MultiPick({ options, value, onChange, placeholder = "Any", label }: { options: Option[]; value: string[]; onChange: (v: string[]) => void; placeholder?: string; label: string }) {
  const chosen = options.filter((o) => value.includes(o.value));
  return (
    <Menu
      panelClassName="max-h-72 w-64 overflow-y-auto"
      trigger={(toggle) => (
        <button type="button" onClick={toggle} aria-label={label} className={cx(field, "flex min-h-9 w-full items-center gap-1.5 text-left")}>
          <span className={cx("min-w-0 flex-1 truncate", !chosen.length && "text-faint")}>{chosen.length ? chosen.map((o) => o.label).join(", ") : placeholder}</span>
          <ChevronDown className="size-4 shrink-0 text-muted" />
        </button>
      )}
    >
      {() =>
        options.length ? (
          options.map((o) => {
            const on = value.includes(o.value);
            return (
              <MenuItem key={o.value} active={on} onClick={() => onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value])}>
                <span className={cx("flex size-4 shrink-0 items-center justify-center rounded border", on ? "border-pine bg-pine text-on-pine" : "border-line-2")}>
                  {on && <Check className="size-3" strokeWidth={3} />}
                </span>
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
              </MenuItem>
            );
          })
        ) : (
          <p className="px-3 py-2 text-sm text-muted">Nothing to choose from yet.</p>
        )
      }
    </Menu>
  );
}

/* ── Minutes, shown as minutes / hours / days ── */

const UNITS = [
  { value: "1", label: "minutes" },
  { value: "60", label: "hours" },
  { value: "1440", label: "days" },
];

export function MinutesInput({ value, onChange, label }: { value: number; onChange: (v: number) => void; label: string }) {
  const unit = value && value % 1440 === 0 ? 1440 : value && value % 60 === 0 ? 60 : 1;
  const [u, setU] = useState(unit);
  const amount = value ? value / u : "";
  return (
    <div className="flex gap-2">
      <Input
        type="number"
        min={1}
        aria-label={label}
        value={Number.isInteger(amount) || amount === "" ? amount : Number(amount).toFixed(2)}
        onChange={(e) => onChange(Math.max(1, Math.round(Number(e.target.value || 0) * u)))}
        className="w-24"
      />
      <Select
        aria-label={`${label} unit`}
        value={String(u)}
        onChange={(e) => {
          const nu = Number(e.target.value);
          setU(nu);
          onChange(Math.max(1, Math.round((value / u || 1) * nu)));
        }}
        className="w-32"
      >
        {UNITS.map((x) => (
          <option key={x.value} value={x.value}>
            {x.label}
          </option>
        ))}
      </Select>
    </div>
  );
}

/* ── Placeholders ── */

export function PlaceholderMenu({ catalog, provides, onInsert }: { catalog: Catalog; provides: Set<Obj>; onInsert: (token: string) => void }) {
  const items = catalog.placeholders.filter((p) => p.needs.every((o) => provides.has(o)));
  return (
    <Menu
      align="right"
      panelClassName="max-h-80 w-60 overflow-y-auto"
      trigger={(toggle) => (
        <Button type="button" size="sm" variant="ghost" onClick={toggle}>
          <Braces /> Insert data
        </Button>
      )}
    >
      {(close) => (
        <>
          <MenuLabel>Placeholders</MenuLabel>
          {items.map((p) => (
            <MenuItem
              key={p.key}
              onClick={() => {
                onInsert(p.key === "first_name" ? "{first_name|there}" : `{${p.key}}`);
                close();
              }}
            >
              <span className="flex-1">{p.label}</span>
              <code className="text-[11px] text-faint">{p.key}</code>
            </MenuItem>
          ))}
        </>
      )}
    </Menu>
  );
}

/** Textarea with a placeholder menu that inserts at the cursor. */
export function TextWithData({
  value,
  onChange,
  catalog,
  provides,
  placeholder,
  rows = 4,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  catalog: Catalog;
  provides: Set<Obj>;
  placeholder?: string;
  rows?: number;
  label: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <div className="space-y-1">
      <Textarea ref={ref} rows={rows} value={value} aria-label={label} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      <div className="flex justify-end">
        <PlaceholderMenu
          catalog={catalog}
          provides={provides}
          onInsert={(token) => {
            const el = ref.current;
            const start = el?.selectionStart ?? value.length;
            const end = el?.selectionEnd ?? value.length;
            onChange(value.slice(0, start) + token + value.slice(end));
            requestAnimationFrame(() => {
              el?.focus();
              el?.setSelectionRange(start + token.length, start + token.length);
            });
          }}
        />
      </div>
    </div>
  );
}

/* ── One step or trigger setting ── */

export function ParamField({ meta, value, onChange, catalog, provides }: { meta: ParamMeta; value: unknown; onChange: (v: unknown) => void; catalog: Catalog; provides: Set<Obj> }) {
  const options = useSourceOptions(catalog, meta.source, meta.options);
  const id = `p-${meta.key}`;
  const control = (() => {
    switch (meta.kind) {
      case "markdown":
        return <TextWithData label={meta.label} value={typeof value === "string" ? value : ""} onChange={onChange} catalog={catalog} provides={provides} placeholder={meta.placeholder} />;
      case "bool":
        return null;
      case "minutes":
        return <MinutesInput label={meta.label} value={Number(value ?? meta.default ?? 60)} onChange={onChange} />;
      case "number":
        return <Input id={id} type="number" value={value == null ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} />;
      case "select":
        if (meta.source === "slackChannels" && !catalog.slackConnected) return <p className="text-sm text-muted">Connect Slack in Settings → Integrations first.</p>;
        return (
          <Select id={id} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} placeholder={meta.placeholder ?? "Choose…"}>
            {!meta.required && <option value="">{meta.placeholder ?? "None"}</option>}
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        );
      case "multiselect":
        return <MultiPick label={meta.label} options={options} value={Array.isArray(value) ? value.map(String) : []} onChange={onChange} />;
      default:
        return (
          <Input
            id={id}
            type={meta.kind === "email" ? "email" : meta.kind === "url" ? "url" : "text"}
            value={typeof value === "string" ? value : ""}
            placeholder={meta.placeholder}
            onChange={(e) => onChange(e.target.value)}
          />
        );
    }
  })();
  if (meta.kind === "bool") return <Toggle label={meta.label} description={meta.help} checked={value === undefined ? meta.default !== false : value === true} onChange={onChange} />;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-[13px] font-medium text-ink">
        {meta.label}
        {meta.required && <span className="text-danger"> *</span>}
      </label>
      {control}
      {meta.help && <p className="text-xs text-muted">{meta.help}</p>}
    </div>
  );
}

/* ── Conditions ── */

/** Fields this trigger's runs can test, grouped for the picker. */
export function useFieldOptions(catalog: Catalog, provides: Set<Obj>) {
  return useMemo(() => catalog.fields.filter((f) => f.needs.every((o) => provides.has(o))), [catalog, provides]);
}

function FieldPicker({ fields, value, onPick, children }: { fields: FieldMeta[]; value?: string; onPick: (key: string) => void; children: (toggle: () => void) => ReactNode }) {
  const [q, setQ] = useState("");
  const options = fields
    .filter((f) => !q || `${f.group} ${f.label}`.toLowerCase().includes(q.toLowerCase()))
    .map((f) => ({
      id: f.key,
      label: f.label,
      hint: f.group,
      done: f.key === value && false,
    }));
  return <SearchPicker trigger={(toggle) => children(toggle)} query={q} onQuery={setQ} options={options} onPick={(id) => onPick(id)} placeholder="Search data" label="Data" width={300} />;
}

function defaultRule(f: FieldMeta, catalog: Catalog): Rule {
  const op = catalog.ops[f.type][0]!.value;
  return {
    field: f.key,
    op,
    value: f.type === "enum" ? [] : f.type === "bool" ? undefined : "",
  };
}

function RuleValue({ rule, meta, catalog, onChange }: { rule: Rule; meta: FieldMeta; catalog: Catalog; onChange: (r: Rule) => void }) {
  const options = useSourceOptions(catalog, meta.source, meta.options);
  const op = catalog.ops[meta.type].find((o) => o.value === rule.op);
  if (!op || op.noValue) return null;
  if (meta.type === "enum")
    return (
      <MultiPick
        label={`${meta.label} values`}
        options={options}
        value={Array.isArray(rule.value) ? rule.value.map(String) : rule.value ? [String(rule.value)] : []}
        onChange={(v) => onChange({ ...rule, value: v })}
        placeholder="Choose…"
      />
    );
  if (meta.type === "set" && options.length)
    return (
      <Select aria-label={`${meta.label} value`} value={String(rule.value ?? "")} onChange={(e) => onChange({ ...rule, value: e.target.value })} placeholder="Choose…">
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    );
  return (
    <Input
      aria-label={`${meta.label} value`}
      type={meta.type === "number" ? "number" : "text"}
      value={rule.value == null ? "" : String(rule.value)}
      onChange={(e) =>
        onChange({
          ...rule,
          value: meta.type === "number" ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value,
        })
      }
      placeholder={meta.hint}
    />
  );
}

function RuleRow({ rule, catalog, fields, onChange, onRemove }: { rule: Rule; catalog: Catalog; fields: FieldMeta[]; onChange: (r: Rule) => void; onRemove: () => void }) {
  const meta = fieldOf(catalog, rule.field);
  if (!meta) return null;
  const ops = catalog.ops[meta.type];
  return (
    <div className="space-y-2 rounded-xl border border-line bg-paper/60 p-2.5">
      <div className="flex items-center gap-2">
        <FieldPicker fields={fields} value={rule.field} onPick={(key) => onChange(defaultRule(fieldOf(catalog, key)!, catalog))}>
          {(toggle) => (
            <button type="button" onClick={toggle} className="inline-flex min-w-0 flex-1 items-center gap-1 rounded-lg px-1.5 py-1 text-left text-sm font-medium hover:bg-ink/5">
              <span className="truncate">
                <span className="font-normal text-muted">{meta.group} · </span>
                {meta.label}
              </span>
              <ChevronDown className="size-3.5 shrink-0 text-muted" />
            </button>
          )}
        </FieldPicker>
        <IconButton label="Remove condition" size="sm" onClick={onRemove}>
          <Trash2 />
        </IconButton>
      </div>
      {(meta.keyed || meta.type === "attribute") && (
        <Input
          aria-label={meta.keyed?.label ?? "Attribute name"}
          placeholder={meta.keyed?.placeholder ?? "Attribute name, e.g. plan"}
          value={rule.key ?? ""}
          onChange={(e) => onChange({ ...rule, key: e.target.value })}
        />
      )}
      <div className="grid gap-2 sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)]">
        <Select aria-label="Comparison" value={rule.op} onChange={(e) => onChange({ ...rule, op: e.target.value })}>
          {ops.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
        <RuleValue rule={rule} meta={meta} catalog={catalog} onChange={onChange} />
      </div>
      {meta.hint && <p className="px-1 text-xs text-muted">{meta.hint}</p>}
    </div>
  );
}

export function RuleGroupEditor({
  group,
  onChange,
  catalog,
  provides,
  empty = "Runs every time.",
}: {
  group: RuleGroup;
  onChange: (g: RuleGroup) => void;
  catalog: Catalog;
  provides: Set<Obj>;
  empty?: string;
}) {
  const fields = useFieldOptions(catalog, provides);
  const rules = group.rules;
  return (
    <div className="space-y-2">
      {rules.length > 1 && (
        <div className="flex items-center gap-2 text-sm text-muted">
          Match
          <Segmented
            label="Match"
            value={group.match}
            onChange={(m) => onChange({ ...group, match: m })}
            options={[
              { value: "all", label: "all" },
              { value: "any", label: "any" },
            ]}
          />
          of these
        </div>
      )}
      {!rules.length && <p className="text-sm text-muted">{empty}</p>}
      {rules.map((r, i) => (
        <RuleRow
          key={i}
          rule={r}
          catalog={catalog}
          fields={fields}
          onChange={(nr) =>
            onChange({
              ...group,
              rules: rules.map((x, j) => (j === i ? nr : x)),
            })
          }
          onRemove={() => onChange({ ...group, rules: rules.filter((_, j) => j !== i) })}
        />
      ))}
      <FieldPicker
        fields={fields}
        onPick={(key) =>
          onChange({
            ...group,
            rules: [...rules, defaultRule(fieldOf(catalog, key)!, catalog)],
          })
        }
      >
        {(toggle) => (
          <Button type="button" size="sm" variant="outline" onClick={toggle}>
            <Plus /> Add condition
          </Button>
        )}
      </FieldPicker>
    </div>
  );
}

/* ── Summaries for the canvas ── */

export function ruleText(rule: Rule, catalog: Catalog): string {
  const meta = fieldOf(catalog, rule.field);
  if (!meta) return "Unknown condition";
  const op = catalog.ops[meta.type].find((o) => o.value === rule.op);
  const name = meta.type === "attribute" ? `${rule.key || meta.keyed?.label.toLowerCase() || "attribute"}` : meta.keyed ? `${meta.label} “${rule.key || "…"}”` : meta.label;
  if (!op) return name;
  if (op.noValue) return `${name} ${op.label}`;
  const opts = meta.options ?? (meta.source && meta.source !== "slackChannels" ? catalog.sources[meta.source] : []) ?? [];
  const vals = Array.isArray(rule.value) ? rule.value : rule.value == null || rule.value === "" ? [] : [rule.value];
  const shown = vals.map((v) => labelFor(opts, v) ?? String(v));
  return `${name} ${op.label} ${shown.length ? shown.join(" or ") : "…"}`;
}

export function groupText(group: RuleGroup, catalog: Catalog) {
  if (!group.rules.length) return null;
  return group.rules.map((r) => ruleText(r, catalog)).join(group.match === "any" ? " or " : " and ");
}

export { formatMinutes };
