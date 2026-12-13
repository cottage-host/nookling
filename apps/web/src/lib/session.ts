import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export type Me = {
  user: { id: string; name: string; email: string; role: "owner" | "admin" | "agent"; avatarUrl: string | null; away: boolean } | null;
  contact: { id: string; name: string | null; email: string | null; avatarUrl: string | null; kind: "lead" | "user" } | null;
};

export function useMe() {
  return useQuery({ queryKey: ["me"], queryFn: () => api.get<Me>("/auth/me"), staleTime: 60_000 });
}

export function useRefreshMe() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["me"] });
}

export type PublicSettings = {
  workspace: {
    name: string;
    logoUrl: string | null;
    brandColor: string;
    /** Portal pages to show (already off when their module is off). */
    modules: { help: boolean; feedback: boolean; roadmap: boolean; changelog: boolean; status: boolean };
    /** Modules in use; one that's off is hidden everywhere. */
    features: { help: boolean; feedback: boolean; changelog: boolean; status: boolean };
  };
  widget: Record<string, unknown> & { color: string; portal?: "everyone" | "signed-in" | "off" };
  feedback: { allowAnonymousVoting: boolean; defaultSort: "trending" | "top" | "new" };
  status: { title: string };
};

export function usePublicSettings() {
  return useQuery({ queryKey: ["settings", "public"], queryFn: () => api.get<PublicSettings>("/settings/public"), staleTime: 5 * 60_000 });
}
