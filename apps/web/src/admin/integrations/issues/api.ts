import { useQuery } from "@tanstack/react-query";
import { api, qs } from "@/lib/api";

/* Mirrors apps/server/src/services/integrations/issues/* and routes/integrations-issues.ts */
export type ProviderId = "github" | "linear";
export type IssueState = "open" | "in_progress" | "completed" | "canceled";
export type Target = { id: string; name: string };
export type IssueTarget = { postId: string } | { conversationId: string };

export type IssueLink = {
  id: string;
  provider: ProviderId;
  key: string;
  title: string;
  url: string;
  state: IssueState;
  stateName: string | null;
  postId: string | null;
  conversationId: string | null;
  createdById: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
};
export type FoundIssue = { externalId: string; key: string; title: string; url: string; state: IssueState; stateName: string };
export type ProviderStatus = { id: ProviderId; label: string; connected: boolean; defaultTarget: Target | null };

export type ProviderSettingsData = {
  provider: ProviderId;
  connected: boolean;
  tokenHint: string | null;
  account: string | null;
  defaultTarget: Target | null;
  statusMap: Record<IssueState, string | null>;
  poll: boolean;
  noteOnClose: boolean;
  connectedAt: string | null;
  lastSyncAt: string | null;
  webhookUrl: string;
  /** GitHub only (Linear's is write-only). */
  webhookSecret: string;
  webhookSecretSet: boolean;
};

export const issueKeys = {
  all: ["issue-links"] as const,
  links: (t: IssueTarget) => ["issue-links", "links", t] as const,
  settings: (p: ProviderId) => ["issue-links", "settings", p] as const,
};

export const targetQuery = (t: IssueTarget) => qs("postId" in t ? { postId: t.postId } : { conversationId: t.conversationId });

export function useIssueLinks(t: IssueTarget) {
  return useQuery({
    queryKey: issueKeys.links(t),
    queryFn: () => api.get<{ links: IssueLink[]; providers: ProviderStatus[] }>(`/integrations/issues/links${targetQuery(t)}`),
  });
}

export const PROVIDER_LABEL: Record<ProviderId, string> = { github: "GitHub", linear: "Linear" };

export const STATE_LABEL: Record<IssueState, string> = { open: "Open", in_progress: "In progress", completed: "Completed", canceled: "Canceled" };
