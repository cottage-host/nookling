import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { addDays, nextMonday, set } from "date-fns";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import type { Counts, SavedReply, TagWithCount, Team, TeamMember, TicketState, TicketType } from "./types";

export const inboxKeys = {
  all: ["inbox"] as const,
  counts: ["inbox", "counts"] as const,
  list: ["inbox", "list"] as const,
  conversation: (id: string) => ["inbox", "conversation", id] as const,
  tags: ["inbox", "tags"] as const,
  savedReplies: ["inbox", "saved-replies"] as const,
  ticketTypes: ["inbox", "ticket-types"] as const,
};

export function useTicketTypes() {
  return useQuery({
    queryKey: inboxKeys.ticketTypes,
    queryFn: () => api.get<{ ticketTypes: TicketType[] }>("/inbox/ticket-types"),
    select: (d) => d.ticketTypes,
    staleTime: 30_000,
  });
}

export const TICKET_STATES: { id: TicketState; label: string; customerLabel: string; color: string }[] = [
  { id: "submitted", label: "Submitted", customerLabel: "Submitted", color: "#2f6fb3" },
  { id: "in_progress", label: "In progress", customerLabel: "In progress", color: "#b8860b" },
  { id: "waiting_on_customer", label: "Waiting on customer", customerLabel: "Waiting on you", color: "#7a3e9d" },
  { id: "resolved", label: "Resolved", customerLabel: "Resolved", color: "#1f5e4a" },
];
export const ticketStateInfo = (s: TicketState) => TICKET_STATES.find((x) => x.id === s) ?? TICKET_STATES[0];

export function useTeam() {
  return useQuery({
    queryKey: ["team"],
    queryFn: () => api.get<{ users: TeamMember[] }>("/auth/team"),
    staleTime: 60_000,
    select: (d) => d.users,
  });
}

export function useTeams() {
  return useQuery({ queryKey: ["teams"], queryFn: () => api.get<{ teams: Team[] }>("/teams"), select: (d) => d.teams, staleTime: 60_000 });
}

export function useTags() {
  return useQuery({ queryKey: inboxKeys.tags, queryFn: () => api.get<{ tags: TagWithCount[] }>("/inbox/tags"), select: (d) => d.tags, staleTime: 30_000 });
}

export function useSavedReplies() {
  return useQuery({
    queryKey: inboxKeys.savedReplies,
    queryFn: () => api.get<{ savedReplies: SavedReply[] }>("/inbox/saved-replies"),
    select: (d) => d.savedReplies,
    staleTime: 30_000,
  });
}

export function useCounts() {
  const me = useMe();
  return useQuery({
    queryKey: inboxKeys.counts,
    queryFn: () => api.get<Counts>("/inbox/counts"),
    enabled: !!me.data?.user,
    refetchInterval: 120_000,
  });
}

/** Coalesces bursts of realtime events into one call. */
export function useThrottled(fn: () => void, ms = 400) {
  const ref = useRef(fn);
  ref.current = fn;
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return () => {
    if (timer.current !== undefined) return;
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      ref.current();
    }, ms);
  };
}

export function useInvalidateInbox() {
  const qc = useQueryClient();
  return (conversationId?: string) => {
    void qc.invalidateQueries({ queryKey: inboxKeys.list });
    void qc.invalidateQueries({ queryKey: inboxKeys.counts });
    if (conversationId) void qc.invalidateQueries({ queryKey: inboxKeys.conversation(conversationId) });
  };
}

/* The conversation that is open in this tab (used to suppress notifications for it). */
let openConversationId: string | null = null;
export const setOpenConversation = (id: string | null) => void (openConversationId = id);
export const getOpenConversation = () => openConversationId;

/* Snooze presets, like Intercom. */
export function snoozePresets(now = new Date()) {
  const nine = (d: Date) => set(d, { hours: 9, minutes: 0, seconds: 0, milliseconds: 0 });
  const laterToday = new Date(now.getTime() + 3 * 3600_000);
  const presets: { label: string; until: Date }[] = [];
  if (laterToday.getDate() === now.getDate()) presets.push({ label: "Later today", until: laterToday });
  presets.push({ label: "Tomorrow", until: nine(addDays(now, 1)) });
  presets.push({ label: "Next Monday", until: nine(nextMonday(now)) });
  presets.push({ label: "In one week", until: nine(addDays(now, 7)) });
  return presets;
}

/** Short human channel label. */
export const channelLabel = (c: string) => (c === "email" ? "Email" : c === "portal" ? "Portal" : "Chat");
