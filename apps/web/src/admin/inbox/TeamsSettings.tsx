import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { Mail, MoreHorizontal, Pencil, Plus, Trash2, UsersRound } from "lucide-react";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { CellTitle, Panel, PanelBody, PanelHeader, ResultsBar, StatusPill, Table, Td, Th, Tr } from "@/components/kit";
import { Avatar, Button, EmptyState, ErrorText, Field, IconButton, Input, Menu, MenuItem, Modal, PageLoader, Toggle, cx, toast } from "@/components/ui";
import { inboxKeys, useTeam, useTeams } from "./hooks";
import type { Team } from "./types";

const ICONS = ["👥", "💳", "🛠️", "🚀", "💼", "🎧", "🐛", "📦", "🌍", "⭐", "🔒", "📣"];

/** Settings → Teams: teams get their own inbox, like Intercom. */
export function TeamsSettings() {
  const teams = useTeams();
  const me = useMe();
  const isAdmin = me.data?.user?.role !== "agent";
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Team | "new" | null>(null);
  const [deleting, setDeleting] = useState<Team | null>(null);
  const navigate = useNavigate();
  const del = useMutation({
    mutationFn: (id: string) => api.delete(`/teams/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["teams"] });
      void qc.invalidateQueries({ queryKey: inboxKeys.all });
      setDeleting(null);
      toast.ok("Team deleted");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const newTeam = () => setEditing("new");
  return (
    <Panel className="flex-1">
      <PanelHeader
        title="Teams"
        subtitle="Each team gets its own inbox. Assign a conversation to a team and a teammate independently, so Billing can own a conversation while one person works on it."
        actions={isAdmin && <Button variant="primary" onClick={newTeam}><Plus /> New team</Button>}
      />
      <PanelBody>
        {!teams.data ? (
          <PageLoader />
        ) : teams.data.length === 0 ? (
          <EmptyState
            icon={<UsersRound className="size-8" />}
            title="No teams yet"
            body={isAdmin ? "Create teams like “Billing” or “Technical support” to give them a shared inbox." : "Only admins can create or change teams."}
            action={isAdmin ? <Button variant="primary" onClick={newTeam}><Plus /> New team</Button> : undefined}
          />
        ) : (
          <>
            <div className="pt-3">
              <ResultsBar count={teams.data.length} noun={["team", "teams"]} end={!isAdmin ? <span className="text-[13px] text-muted">Only admins can create or change teams.</span> : undefined} />
            </div>
            <Table>
              <thead>
                <tr>
                  <Th>Team</Th>
                  <Th className="hidden w-40 md:table-cell">Members</Th>
                  <Th className="w-28" align="right">Open</Th>
                  <Th className="hidden lg:table-cell">Email</Th>
                  <Th className="hidden w-40 lg:table-cell">Assignment</Th>
                  {isAdmin && <Th className="w-12"><span className="sr-only">Actions</span></Th>}
                </tr>
              </thead>
              <tbody>
                {teams.data.map((t) => (
                  <Tr key={t.id} onClick={isAdmin ? () => setEditing(t) : undefined}>
                    <Td>
                      <CellTitle
                        leading={<span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-paper text-lg">{t.icon}</span>}
                        title={t.name}
                        subtitle={
                          <>
                            {t.members.length ? `${t.members.length} member${t.members.length === 1 ? "" : "s"}` : "No members yet"}
                            {/* The Email column shows it on wide screens. */}
                            {t.email && <span className="lg:hidden"> · {t.email.address}</span>}
                          </>
                        }
                      />
                    </Td>
                    <Td className="hidden md:table-cell">
                      <div className="flex -space-x-1.5">
                        {t.members.slice(0, 5).map((m) => (
                          <span key={m.id} title={m.name} className="rounded-full ring-2 ring-card">
                            <Avatar name={m.name} src={m.avatarUrl} size={24} />
                          </span>
                        ))}
                      </div>
                    </Td>
                    <Td align="right">{t.openCount}</Td>
                    <Td className="hidden lg:table-cell">
                      {isAdmin ? (
                        <Link to={`/admin/settings/teams/${t.id}/email`} onClick={(e) => e.stopPropagation()} className={cx("inline-flex max-w-full items-center gap-1.5 hover:underline", t.email ? "text-ink" : "text-pine")}>
                          {t.email ? <span className="truncate">{t.email.address}</span> : "Set up"}
                          {t.email?.problem && <StatusPill tone="danger">Problem</StatusPill>}
                        </Link>
                      ) : (
                        <span className="text-muted">{t.email?.address ?? "—"}</span>
                      )}
                    </Td>
                    <Td className="hidden lg:table-cell">{t.roundRobin ? <StatusPill tone="success">Round-robin</StatusPill> : <span className="text-muted">Manual</span>}</Td>
                    {isAdmin && (
                      <Td align="right">
                        <span onClick={(e) => e.stopPropagation()}>
                          <Menu
                            align="right"
                            trigger={(o) => (
                              <IconButton label={`Options for ${t.name}`} onClick={o}>
                                <MoreHorizontal />
                              </IconButton>
                            )}
                          >
                            {(close) => (
                              <>
                                <MenuItem onClick={() => { close(); setEditing(t); }}><Pencil /> Edit</MenuItem>
                                <MenuItem onClick={() => { close(); navigate(`/admin/settings/teams/${t.id}/email`); }}><Mail /> Email address</MenuItem>
                                <MenuItem danger onClick={() => { close(); setDeleting(t); }}><Trash2 /> Delete</MenuItem>
                              </>
                            )}
                          </Menu>
                        </span>
                      </Td>
                    )}
                  </Tr>
                ))}
              </tbody>
            </Table>
          </>
        )}
      </PanelBody>
      {editing && <TeamModal team={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      <Modal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete team"
        width={420}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="danger" loading={del.isPending} onClick={() => deleting && del.mutate(deleting.id)}>Delete team</Button>
          </>
        }
      >
        <p className="text-sm text-ink-2">
          The {deleting?.name} inbox goes away. Its {deleting?.openCount ?? 0} open conversation{deleting?.openCount === 1 ? "" : "s"} stay where they are, just without a team.
        </p>
      </Modal>
    </Panel>
  );
}

function TeamModal({ team, onClose }: { team: Team | null; onClose: () => void }) {
  const people = useTeam();
  const qc = useQueryClient();
  const [name, setName] = useState(team?.name ?? "");
  const [icon, setIcon] = useState(team?.icon ?? "👥");
  const [members, setMembers] = useState<string[]>(team?.members.map((m) => m.id) ?? []);
  const [roundRobin, setRoundRobin] = useState(team?.roundRobin ?? false);
  const save = useMutation({
    mutationFn: () => {
      const body = { name, icon, memberIds: members, roundRobin };
      return team ? api.patch(`/teams/${team.id}`, body) : api.post("/teams", body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["teams"] });
      void qc.invalidateQueries({ queryKey: inboxKeys.counts });
      toast.ok(team ? "Team saved" : "Team created");
      onClose();
    },
  });
  const toggle = (id: string) => setMembers((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));

  return (
    <Modal
      open
      onClose={onClose}
      title={team ? `Edit ${team.name}` : "New team"}
      width={500}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            {team ? "Save team" : "Create team"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Billing" autoFocus maxLength={60} />
        </Field>
        <div>
          <span className="mb-1.5 block text-[13px] font-medium text-ink-2">Icon</span>
          <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Team icon">
            {ICONS.map((e) => (
              <button
                key={e}
                type="button"
                role="radio"
                aria-checked={icon === e}
                onClick={() => setIcon(e)}
                className={cx("flex size-9 items-center justify-center rounded-lg border text-lg", icon === e ? "border-pine bg-pine-wash" : "border-line-2 hover:bg-paper")}
              >
                {e}
              </button>
            ))}
            <span className="w-20">
              <Input aria-label="Custom emoji" value={ICONS.includes(icon) ? "" : icon} onChange={(e) => setIcon(e.target.value.trim() || "👥")} placeholder="Other" className="h-9 text-center" maxLength={16} />
            </span>
          </div>
        </div>
        <div>
          <span className="mb-1.5 block text-[13px] font-medium text-ink-2">Members</span>
          {!people.data ? (
            <PageLoader />
          ) : (
            <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-lg border border-line">
              {people.data.map((u) => (
                <li key={u.id}>
                  <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 hover:bg-paper">
                    <input type="checkbox" checked={members.includes(u.id)} onChange={() => toggle(u.id)} className="size-4 accent-[var(--color-pine)]" />
                    <Avatar name={u.name} src={u.avatarUrl} size={22} />
                    <span className="flex-1 text-sm">{u.name}</span>
                    {u.away && <span className="text-xs text-muted">Away</span>}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="rounded-lg border border-line px-3">
          <Toggle
            label="Round-robin assignment"
            description="When a conversation lands in this team's inbox without an assignee, give it to the next member who isn't away."
            checked={roundRobin}
            onChange={setRoundRobin}
          />
        </div>
        {save.isError && <ErrorText error={save.error} />}
      </div>
    </Modal>
  );
}
