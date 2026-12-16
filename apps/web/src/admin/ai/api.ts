import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { toast } from "@/components/ui";

/* Types mirror apps/server/src/routes/ai.ts and lib/settings.ts (ai). */

export type AiPrompt = { id: string; title: string; prompt: string };
export type AgentSettings = {
  enabled: boolean;
  name: string;
  avatarUrl: string | null;
  channels: { chat: boolean; email: boolean };
  autoAnswer: boolean;
  instructions: string;
  guardrails: string;
  notice: string;
  tone: "friendly" | "professional" | "neutral" | "casual";
  length: "concise" | "balanced" | "detailed";
  languages: string[];
  handoff: boolean;
  handoffTeamId: string | null;
  citations: boolean;
  maxReplies: number;
  closeWhenResolved: boolean;
};
export type AiFeatures = { agent: boolean; compose: boolean; summarize: boolean; copilot: boolean };
export type AiSettings = {
  enabled: boolean;
  provider: "anthropic" | "openai";
  baseUrl: string;
  model: string;
  instructions: string;
  features: AiFeatures;
  prompts: AiPrompt[];
  agent: AgentSettings;
  hasKey: boolean;
  keyHint: string | null;
  envKey: boolean;
  claudeModels: readonly { id: string; label: string; detail: string }[];
};
export type AiSettingsPatch = Partial<Omit<AiSettings, "hasKey" | "keyHint" | "envKey" | "claudeModels" | "agent">> & { apiKey?: string | null; agent?: Partial<AgentSettings> };

export type AiStatus = {
  connected: boolean;
  agentSwitchedOn: boolean;
  features: AiFeatures;
  prompts: { id: string; title: string }[];
  agent: { name: string; avatarUrl: string | null };
};

export type Snippet = { id: string; title: string; body: string; enabled: boolean; createdAt: string; updatedAt: string };
export type Source = { kind?: "article" | "snippet"; title: string; url: string | null };

export const aiKeys = { status: ["ai", "status"], settings: ["ai", "settings"], knowledge: ["ai", "knowledge"], stats: (days: number) => ["ai", "stats", days] };

/** What AI the team can use right now (for showing or hiding AI buttons). */
export function useAiStatus() {
  return useQuery({ queryKey: aiKeys.status, queryFn: () => api.get<AiStatus>("/ai/status"), staleTime: 60_000, retry: false });
}

export function useAiSettings() {
  return useQuery({ queryKey: aiKeys.settings, queryFn: () => api.get<AiSettings>("/ai/settings") });
}

export function useSaveAiSettings(message = "AI settings saved") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: AiSettingsPatch) => api.patch<AiSettings>("/ai/settings", patch),
    onSuccess: (r) => {
      qc.setQueryData(aiKeys.settings, r);
      void qc.invalidateQueries({ queryKey: aiKeys.status });
      void qc.invalidateQueries({ queryKey: ["settings"] });
      toast.ok(message);
    },
    onError: (e) => toast.error((e as Error).message),
  });
}

export function useKnowledge() {
  return useQuery({ queryKey: aiKeys.knowledge, queryFn: () => api.get<{ articles: number; articlesExcluded: number; helpOn: boolean; snippets: Snippet[] }>("/ai/knowledge") });
}
