import type { ReactNode } from "react";
import { Link } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { Avatar, Menu, MenuItem, MenuLabel, toast } from "@/components/ui";
import { inboxKeys, useInvalidateInbox, useTags, useTeam, useTeams } from "./hooks";
import type { ConversationDetail, Status } from "./types";

export type ConversationPatch = { status?: Status; assigneeId?: string | null; teamAssigneeId?: string | null; priority?: boolean; snoozedUntil?: string; spam?: boolean };

/** Status, assignee, team, priority, snooze and spam changes for one conversation. */
export function useConversationPatch(conversationId: string) {
  const invalidate = useInvalidateInbox();
  return useMutation({
    mutationFn: (body: ConversationPatch) => api.patch(`/inbox/conversations/${conversationId}`, body),
    onSuccess: () => invalidate(conversationId),
    onError: (e) => toast.error((e as Error).message),
  });
}

/** Replace a conversation's tags. */
export function useSetConversationTags(conversationId: string) {
  const qc = useQueryClient();
  const invalidate = useInvalidateInbox();
  return useMutation({
    mutationFn: (tagIds: string[]) => api.put<{ tags: ConversationDetail["tags"] }>(`/inbox/conversations/${conversationId}/tags`, { tagIds }),
    onSuccess: (r) => {
      qc.setQueryData<ConversationDetail>(inboxKeys.conversation(conversationId), (old) => (old ? { ...old, tags: r.tags } : old));
      invalidate();
      void qc.invalidateQueries({ queryKey: inboxKeys.tags });
    },
    onError: (e) => toast.error((e as Error).message),
  });
}

/**
 * Assign to a teammate and/or a team. `show` limits the menu to teammates or teams
 * (the details sidebar has one row for each); the header shows both.
 */
export function AssigneeMenu({ d, trigger, show = "both", align = "right" }: { d: ConversationDetail; trigger: (toggle: () => void) => ReactNode; show?: "both" | "people" | "teams"; align?: "left" | "right" }) {
  const c = d.conversation;
  const me = useMe();
  const team = useTeam();
  const teams = useTeams();
  const patch = useConversationPatch(c.id);
  const people = show !== "teams";
  const teamList = show !== "people";
  return (
    <Menu align={align} trigger={trigger}>
      {(close) => (
        <div className="max-h-72 overflow-y-auto">
          {people && (
            <>
              {team.data?.map((u) => (
                <MenuItem key={u.id} active={u.id === c.assigneeId} onClick={() => { close(); patch.mutate({ assigneeId: u.id }); }}>
                  <Avatar name={u.name} src={u.avatarUrl} size={20} />
                  <span className="flex-1">{u.id === me.data?.user?.id ? `${u.name} (you)` : u.name}</span>
                  {u.away && <span className="text-xs text-muted">Away</span>}
                  {u.id === c.assigneeId && <Check className="text-pine" />}
                </MenuItem>
              ))}
              {c.assigneeId && <MenuItem onClick={() => { close(); patch.mutate({ assigneeId: null }); }}>Unassign</MenuItem>}
            </>
          )}
          {teamList && !!teams.data?.length && (
            <>
              {people && <MenuLabel separated>Teams</MenuLabel>}
              {teams.data.map((t) => (
                <MenuItem key={t.id} active={t.id === c.teamAssigneeId} onClick={() => { close(); patch.mutate({ teamAssigneeId: t.id }); }}>
                  <span aria-hidden className="w-5 text-center">{t.icon}</span>
                  <span className="flex-1">{t.name}</span>
                  {t.id === c.teamAssigneeId && <Check className="text-pine" />}
                </MenuItem>
              ))}
              {c.teamAssigneeId && <MenuItem onClick={() => { close(); patch.mutate({ teamAssigneeId: null }); }}>Remove from team</MenuItem>}
            </>
          )}
          {teamList && !people && !teams.data?.length && (
            <p className="px-2.5 py-2 text-[13px] text-muted">
              No teams yet. <Link to="/admin/settings/teams" className="text-pine hover:underline">Create one in Settings</Link>.
            </p>
          )}
        </div>
      )}
    </Menu>
  );
}

/** Toggle tags on a conversation. */
export function TagMenu({ d, trigger, align = "right" }: { d: ConversationDetail; trigger: (toggle: () => void) => ReactNode; align?: "left" | "right" }) {
  const tags = useTags();
  const setTags = useSetConversationTags(d.conversation.id);
  const tagIds = d.tags.map((t) => t.id);
  return (
    <Menu align={align} trigger={trigger}>
      {() => (
        <div className="max-h-72 w-56 overflow-y-auto">
          {tags.data?.length ? (
            tags.data.map((t) => {
              const on = tagIds.includes(t.id);
              return (
                <MenuItem key={t.id} onClick={() => setTags.mutate(on ? tagIds.filter((x) => x !== t.id) : [...tagIds, t.id])}>
                  <span className="size-2.5 rounded-full" style={{ background: t.color }} />
                  <span className="flex-1">{t.name}</span>
                  {on && <Check className="text-pine" />}
                </MenuItem>
              );
            })
          ) : (
            <p className="px-2.5 py-2 text-[13px] text-muted">No tags yet. Create them in Settings → Tags.</p>
          )}
        </div>
      )}
    </Menu>
  );
}

/** Tag in its own colour, used on list rows, the conversation header and the details sidebar. */
export function TagPill({ tag }: { tag: { name: string; color: string } }) {
  return (
    <span className="inline-flex items-center rounded-full px-2 text-[11px] leading-[18px] font-medium" style={{ background: `${tag.color}1a`, color: tag.color }}>
      {tag.name}
    </span>
  );
}
