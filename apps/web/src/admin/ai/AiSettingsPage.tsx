import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useMutation } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, CheckCircle2, Plus, Trash2, XCircle } from "lucide-react";
import { Callout, SettingsPage, SettingsSection, Segmented, StatusPill } from "@/components/kit";
import { Button, Field, IconButton, Input, PageLoader, Select, Textarea, Toggle } from "@/components/ui";
import { api } from "@/lib/api";
import { useAiSettings, useSaveAiSettings, type AiPrompt, type AiSettings } from "./api";

/** OpenAI-compatible servers people commonly use; picking one fills in the base URL. */
const PRESETS = [
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "", keyNeeded: true },
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "", keyNeeded: true },
  { id: "ollama", label: "Ollama (on this server)", baseUrl: "http://localhost:11434/v1", model: "", keyNeeded: false },
  { id: "lmstudio", label: "LM Studio (on this server)", baseUrl: "http://localhost:1234/v1", model: "", keyNeeded: false },
] as const;

type Draft = Pick<AiSettings, "enabled" | "provider" | "baseUrl" | "model" | "instructions" | "features" | "prompts">;
const pick = (s: AiSettings): Draft => ({ enabled: s.enabled, provider: s.provider, baseUrl: s.baseUrl, model: s.model, instructions: s.instructions, features: s.features, prompts: s.prompts });

export function AiSettingsPage() {
  const q = useAiSettings();
  const save = useSaveAiSettings();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [key, setKey] = useState("");
  useEffect(() => {
    if (q.data && !draft) setDraft(pick(q.data));
  }, [q.data, draft]);
  const s = q.data;
  if (!s || !draft)
    return (
      <SettingsPage title="AI">
        <PageLoader />
      </SettingsPage>
    );
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const dirty = JSON.stringify(pick(s)) !== JSON.stringify(draft) || key.trim() !== "";
  const onSave = () =>
    save.mutate(
      { ...draft, ...(key.trim() ? { apiKey: key.trim() } : {}) },
      {
        onSuccess: (r) => {
          setKey("");
          setDraft(pick(r));
        },
      },
    );
  const claude = draft.provider === "anthropic";
  const customModel = claude && !s.claudeModels.some((m) => m.id === draft.model);
  const connected = claude ? s.hasKey || s.envKey : Boolean(s.baseUrl);

  return (
    <SettingsPage
      title="AI"
      subtitle="Ollie, an AI agent for your customers, and AI tools for your team. Everything here is optional."
      actions={
        <Button variant="primary" onClick={onSave} loading={save.isPending} disabled={!dirty}>
          Save
        </Button>
      }
    >
      <SettingsSection title="Use AI" description="Turns every AI feature on or off at once. Nothing is sent to an AI provider while this is off.">
        <Toggle label="AI features" description={draft.enabled ? (connected ? "On" : "On, once a provider is connected below") : "Off"} checked={draft.enabled} onChange={(v) => set({ enabled: v })} />
      </SettingsSection>

      <SettingsSection
        title="Provider"
        description={
          <>
            Nookling sends conversation text and the matching help articles to this provider when an AI feature runs. Use Claude from Anthropic, or any server that speaks the OpenAI API, including
            models you run yourself with Ollama or LM Studio.
          </>
        }
      >
        <Segmented
          label="Provider"
          value={draft.provider}
          onChange={(v) => set({ provider: v, model: v === s.provider ? s.model : v === "anthropic" ? "claude-opus-5-5" : "" })}
          options={[
            { value: "anthropic", label: "Claude (Anthropic)" },
            { value: "openai", label: "OpenAI-compatible" },
          ]}
        />
        {claude ? (
          <>
            <KeyField
              saved={s.provider === "anthropic" && s.hasKey ? s.keyHint : null}
              env={s.envKey}
              value={key}
              onChange={setKey}
              onRemove={() => save.mutate({ apiKey: null })}
              hint={
                <>
                  {s.envKey && !s.hasKey ? "The server's ANTHROPIC_API_KEY is used unless you paste a key here. " : ""}Create one in the{" "}
                  <a className="text-pine hover:underline" href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer">
                    Claude Console
                  </a>
                  . It's stored encrypted and never shown again.
                </>
              }
            />
            <Field label="Model">
              <Select value={customModel ? "custom" : draft.model} onChange={(e) => set({ model: e.target.value === "custom" ? "" : e.target.value })}>
                {s.claudeModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}: {m.detail}
                  </option>
                ))}
                <option value="custom">Another model…</option>
              </Select>
            </Field>
            {customModel && (
              <Field label="Model id" hint="As listed in Anthropic's model docs, e.g. claude-sonnet-5-5.">
                <Input value={draft.model} onChange={(e) => set({ model: e.target.value })} placeholder="claude-…" />
              </Field>
            )}
          </>
        ) : (
          <>
            <Field label="Preset" hint="Fills in the base URL. You can still edit it.">
              <Select value={PRESETS.find((p) => p.baseUrl === draft.baseUrl)?.id ?? ""} onChange={(e) => set({ baseUrl: PRESETS.find((p) => p.id === e.target.value)?.baseUrl ?? draft.baseUrl })}>
                <option value="">Custom</option>
                {PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Base URL" hint="The address before /chat/completions.">
              <Input value={draft.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
            </Field>
            <KeyField
              saved={s.provider === "openai" && s.hasKey ? s.keyHint : null}
              value={key}
              onChange={setKey}
              onRemove={() => save.mutate({ apiKey: null })}
              hint="Leave empty for local servers that don't need one. Stored encrypted."
              optional
            />
            <Field label="Model" hint="The model's id on that server, e.g. gpt-5.2, llama4 or qwen3.">
              <Input value={draft.model} onChange={(e) => set({ model: e.target.value })} placeholder="Model id" />
            </Field>
          </>
        )}
        <TestConnection draft={draft} apiKey={key} />
      </SettingsSection>

      <SettingsSection title="Features" description="Pick the parts you want. Each one only shows up for your team when it's on.">
        <div className="divide-y divide-line rounded-xl border border-line px-4">
          <Toggle
            label="Ollie AI agent"
            description="Answers customers from your help center and snippets, and hands over to your team when it can't help."
            checked={draft.features.agent}
            onChange={(v) => set({ features: { ...draft.features, agent: v } })}
          />
          <Toggle
            label="Writing tools"
            description="An AI button in the reply box: the writing actions below, and Generate reply."
            checked={draft.features.compose}
            onChange={(v) => set({ features: { ...draft.features, compose: v } })}
          />
          <Toggle
            label="Summaries"
            description="Summarize a conversation into an internal note."
            checked={draft.features.summarize}
            onChange={(v) => set({ features: { ...draft.features, summarize: v } })}
          />
          <Toggle
            label="Copilot"
            description="A panel beside each conversation for asking questions about it and your knowledge."
            checked={draft.features.copilot}
            onChange={(v) => set({ features: { ...draft.features, copilot: v } })}
          />
        </div>
        {draft.features.agent && (
          <Link to="/admin/settings/ai-agent" className="inline-block text-[13px] text-pine hover:underline">
            Set up Ollie →
          </Link>
        )}
      </SettingsSection>

      <SettingsSection title="Instructions" description="Added to every AI request, for the agent and the team's tools alike. Use it for things like your product's name, spelling or tone.">
        <Textarea
          rows={4}
          value={draft.instructions}
          maxLength={4000}
          onChange={(e) => set({ instructions: e.target.value })}
          placeholder="We're Acme, a bike repair shop. Write in British English. Never mention competitors."
        />
      </SettingsSection>

      <SettingsSection title="Writing actions" description="The actions in the reply box's AI menu. Each one rewrites the teammate's draft following its instruction.">
        <PromptsEditor prompts={draft.prompts} onChange={(prompts) => set({ prompts })} />
      </SettingsSection>
    </SettingsPage>
  );
}

function KeyField({
  saved,
  env,
  value,
  onChange,
  onRemove,
  hint,
  optional,
}: {
  saved: string | null;
  env?: boolean;
  value: string;
  onChange: (v: string) => void;
  onRemove: () => void;
  hint: ReactNode;
  optional?: boolean;
}) {
  return (
    <Field label={optional ? "API key (optional)" : "API key"} hint={hint}>
      <div className="flex gap-2">
        <Input
          type="password"
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={saved ? `Saved (${saved})` : env ? "Using ANTHROPIC_API_KEY" : "Paste your API key"}
          title={saved ? "Type a new key to replace the saved one" : env ? "Using ANTHROPIC_API_KEY from the server's environment" : undefined}
        />
        {saved && (
          <Button variant="ghost" onClick={onRemove}>
            Remove
          </Button>
        )}
      </div>
    </Field>
  );
}

function TestConnection({ draft, apiKey }: { draft: Draft; apiKey: string }) {
  const test = useMutation({
    mutationFn: () =>
      api.post<{ ok: boolean; reply: string; ms: number }>("/ai/test", { provider: draft.provider, baseUrl: draft.baseUrl, model: draft.model, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) }),
  });
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="secondary" onClick={() => test.mutate()} loading={test.isPending}>
        Test connection
      </Button>
      {test.isSuccess && (
        <span className="inline-flex items-center gap-1.5 text-[13px] text-ink-2">
          <CheckCircle2 className="size-4 text-emerald-600" /> Connected. The model answered in {(test.data.ms / 1000).toFixed(1)}s.
        </span>
      )}
      {test.isError && (
        <span className="inline-flex items-center gap-1.5 text-[13px] text-danger">
          <XCircle className="size-4 shrink-0" /> {(test.error as Error).message}
        </span>
      )}
    </div>
  );
}

function PromptsEditor({ prompts, onChange }: { prompts: AiPrompt[]; onChange: (p: AiPrompt[]) => void }) {
  const update = (i: number, patch: Partial<AiPrompt>) => onChange(prompts.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...prompts];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    onChange(next);
  };
  return (
    <div className="space-y-3">
      {prompts.length === 0 && <Callout>No writing actions. Generate reply still works in the reply box.</Callout>}
      {prompts.map((p, i) => (
        <div key={p.id} className="rounded-xl border border-line p-3">
          <div className="flex items-center gap-2">
            <Input aria-label="Action name" value={p.title} maxLength={60} onChange={(e) => update(i, { title: e.target.value })} placeholder="Make it friendlier" className="font-medium" />
            <IconButton label="Move up" size="sm" disabled={i === 0} onClick={() => move(i, -1)}>
              <ArrowUp className="size-4" />
            </IconButton>
            <IconButton label="Move down" size="sm" disabled={i === prompts.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown className="size-4" />
            </IconButton>
            <IconButton label="Delete action" size="sm" onClick={() => onChange(prompts.filter((_, j) => j !== i))}>
              <Trash2 className="size-4" />
            </IconButton>
          </div>
          <Textarea
            aria-label="Instruction"
            rows={2}
            className="mt-2"
            value={p.prompt}
            maxLength={2000}
            onChange={(e) => update(i, { prompt: e.target.value })}
            placeholder="Rewrite the text in a warm, friendly tone while keeping its meaning."
          />
        </div>
      ))}
      {prompts.length < 30 && (
        <Button variant="secondary" size="sm" onClick={() => onChange([...prompts, { id: `p${Date.now().toString(36)}`, title: "", prompt: "" }])}>
          <Plus className="size-4" /> Add action
        </Button>
      )}
      {prompts.some((p) => !p.title.trim() || !p.prompt.trim()) && <p className="text-xs text-danger">Every action needs a name and an instruction.</p>}
    </div>
  );
}

export const aiStatusPill = (s: Pick<AiSettings, "enabled" | "hasKey" | "envKey" | "provider" | "baseUrl">) =>
  !s.enabled ? (
    <StatusPill>Off</StatusPill>
  ) : (s.provider === "anthropic" ? s.hasKey || s.envKey : s.baseUrl) ? (
    <StatusPill tone="success">On</StatusPill>
  ) : (
    <StatusPill tone="warning">Not connected</StatusPill>
  );
