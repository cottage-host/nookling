import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, ExternalLink, Mail, MessageCircle, MoreHorizontal, Plus, Tags, Trash2, Users } from "lucide-react";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { ago, dateTime, short } from "@/lib/format";
import { Avatar, Badge, Button, EmptyState, ErrorText, IconButton, Menu, MenuItem, Modal, PageLoader, toast } from "@/components/ui";
import {
  Card, CellTitle, DetailRow, DetailSection, DetailsSidebar, List, ListRow, ModuleLayout, Panel, PanelBody, PanelHeader, StatCard, StatusPill, type Tone,
} from "@/components/kit";
import { Attributes, EditableText } from "../inbox/ContactPanel";
import type { Status } from "../inbox/types";
import { ContactsNav } from "../contacts/ContactsNav";
import { companyKeys, money, websiteHref, type CompanyDetail as Detail } from "./lib";
import { AddPeoplePicker, CompanyMark } from "./modals";

const STATUS_TONE: Record<Status, Tone> = { open: "success", snoozed: "warning", closed: "neutral" };

export function CompanyDetail() {
  const { companyId } = useParams();
  const id = companyId!;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useMe();
  const isAdmin = me.data?.user?.role === "owner" || me.data?.user?.role === "admin";
  const q = useQuery({ queryKey: companyKeys.detail(id), queryFn: () => api.get<Detail>(`/companies/${id}`) });
  const [dialog, setDialog] = useState<"delete" | null>(null);

  const invalidate = () => void qc.invalidateQueries({ queryKey: companyKeys.all });
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch(`/companies/${id}`, body),
    onSuccess: invalidate,
    onError: (e) => toast.error((e as Error).message),
  });
  /** Saves one field from the sidebar or header; rejects (keeping the field open) when it fails. */
  const save = (body: Record<string, unknown>) => patch.mutateAsync(body);
  const people = useMutation({
    mutationFn: (a: { contactId: string; remove?: boolean; primary?: boolean }) =>
      a.remove ? api.delete(`/companies/${id}/people/${a.contactId}`) : api.patch(`/companies/${id}/people/${a.contactId}`, { primary: a.primary }),
    onSuccess: (_r, a) => {
      invalidate();
      toast.ok(a.remove ? "Removed from the company" : "Primary company updated");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const del = useMutation({
    mutationFn: () => api.delete(`/companies/${id}`),
    onSuccess: () => {
      invalidate();
      toast.ok("Company deleted");
      navigate("/admin/contacts/companies");
    },
  });

  const back = { to: "/admin/contacts/companies", label: "Back to companies" };
  if (q.isLoading || q.isError || !q.data)
    return (
      <ModuleLayout id="contacts" nav={<ContactsNav />}>
        <Panel className="flex-1">
          <PanelHeader back={back} title={q.isLoading ? "Company" : "Company not found"} />
          {q.isLoading ? (
            <PageLoader />
          ) : (
            <EmptyState
              icon={<Building2 className="size-8" />}
              title="Company not found"
              body="It may have been deleted."
              action={<Button variant="primary" onClick={() => navigate("/admin/contacts/companies")}>Back to companies</Button>}
            />
          )}
        </Panel>
      </ModuleLayout>
    );

  const { company: co, people: members, conversations, stats, posts } = q.data;
  const memberIds = new Set(members.map((m) => m.id));
  const spend = money(co.monthlySpend);
  const inboxLink = `/admin/inbox/all?company=${co.id}`;

  return (
    <ModuleLayout id="contacts" nav={<ContactsNav />}>
      <Panel className="flex-1">
        <PanelHeader
          back={back}
          icon={<CompanyMark name={co.name} size={36} className="rounded-lg" />}
          title={
            <span className="inline-flex max-w-full items-center gap-2">
              <EditableText
                value={co.name}
                placeholder="Company name"
                label="Company name"
                onSave={(v) => (v ? save({ name: v }) : Promise.reject(toast.error("A company needs a name")))}
                className="truncate"
                inputClassName="h-8 w-72 text-base font-semibold"
              />
              {co.plan && <Badge>{co.plan}</Badge>}
            </span>
          }
          subtitle={[spend && `${spend} a month`, `${stats.people} ${stats.people === 1 ? "person" : "people"}`, `last seen ${co.lastSeenAt ? ago(co.lastSeenAt) : "never"}`].filter(Boolean).join(" · ")}
          actions={
            <>
              {isAdmin && (
                <Menu
                  align="right"
                  trigger={(t) => (
                    <IconButton label="More actions" onClick={t}>
                      <MoreHorizontal />
                    </IconButton>
                  )}
                >
                  {(close) => <MenuItem danger onClick={() => { close(); setDialog("delete"); }}><Trash2 /> Delete company</MenuItem>}
                </Menu>
              )}
              <AddPeoplePicker company={co} existing={memberIds} align="end" trigger={(toggle) => <Button variant="primary" onClick={toggle}><Plus /> Add people</Button>} />
            </>
          }
        />
        <PanelBody padded>
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <StatCard label="People" value={stats.people} />
              <StatCard label="Monthly spend" value={spend ?? "—"} />
              <StatCard label="Conversations" value={stats.conversations} hint={stats.openConversations > 0 ? `${stats.openConversations} open` : undefined} />
              <StatCard label="Feedback posts" value={posts.length} />
            </div>

            <Card
              title={<>People <span className="font-normal text-muted">{members.length}</span></>}
              padded={false}
            >
              {members.length === 0 ? (
                <EmptyState
                  icon={<Users className="size-8" />}
                  title="Nobody here yet"
                  body="People join when the messenger identifies them with this company, or you can add them."
                  action={<AddPeoplePicker company={co} existing={memberIds} trigger={(toggle) => <Button variant="outline" onClick={toggle}><Plus /> Add people</Button>} />}
                />
              ) : (
                <List inset={false} className="mt-3 border-t border-line">
                  {members.map((p) => (
                    <li key={p.id} className="flex items-center gap-3 px-5 py-2.5 hover:bg-ink/[0.025]">
                      <Link to={`/admin/contacts/${p.id}`} className="min-w-0 flex-1">
                        <CellTitle
                          leading={<Avatar name={p.displayName} src={p.avatarUrl} size={32} />}
                          title={
                            <span className="inline-flex max-w-full items-center gap-2">
                              <span className="truncate">{p.displayName}</span>
                              {!p.isPrimary && <span className="text-xs font-normal text-muted">other company is primary</span>}
                            </span>
                          }
                          subtitle={p.email ?? (p.kind === "lead" ? "Lead" : "No email")}
                        />
                      </Link>
                      <span className="hidden w-24 shrink-0 text-right text-xs text-muted sm:block">{p.lastSeenAt ? ago(p.lastSeenAt) : "Never seen"}</span>
                      <Menu
                        align="right"
                        trigger={(toggle) => (
                          <IconButton label={`Options for ${p.displayName}`} size="sm" onClick={toggle}>
                            <MoreHorizontal />
                          </IconButton>
                        )}
                      >
                        {(close) => (
                          <>
                            {!p.isPrimary && (
                              <MenuItem onClick={() => { close(); people.mutate({ contactId: p.id, primary: true }); }}>Make this their primary company</MenuItem>
                            )}
                            <MenuItem danger onClick={() => { close(); people.mutate({ contactId: p.id, remove: true }); }}>Remove from {co.name}</MenuItem>
                          </>
                        )}
                      </Menu>
                    </li>
                  ))}
                </List>
              )}
            </Card>

            <Card
              title={<>Conversations <span className="font-normal text-muted">{stats.conversations}{stats.openConversations > 0 && ` · ${stats.openConversations} open`}</span></>}
              actions={stats.conversations > 0 && <Link to={inboxLink} className="text-[13px] font-medium text-pine hover:underline">Open in inbox</Link>}
              padded={false}
            >
              {conversations.length === 0 ? (
                <p className="px-5 pt-1 pb-5 text-[13px] text-muted">No one from {co.name} has written in yet.</p>
              ) : (
                <List inset={false} className="mt-3 border-t border-line">
                  {conversations.map((c) => (
                    <ListRow key={c.id} to={`/admin/inbox/all/${c.id}?status=${c.status}`} className="px-5">
                      {c.channel === "email" ? <Mail className="size-4 shrink-0 text-faint" /> : <MessageCircle className="size-4 shrink-0 text-faint" />}
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{c.subject || c.preview || "No messages"}</p>
                        <p className="truncate text-[13px] text-muted">{c.contact.displayName}{c.subject && c.preview ? ` · ${c.preview}` : ""}</p>
                      </div>
                      <StatusPill tone={STATUS_TONE[c.status] ?? "neutral"}><span className="capitalize">{c.status}</span></StatusPill>
                      {c.assignee && <Avatar name={c.assignee.name} src={c.assignee.avatarUrl} size={20} />}
                      <span className="w-12 shrink-0 text-right text-xs text-muted">{short(c.lastMessageAt)}</span>
                    </ListRow>
                  ))}
                </List>
              )}
            </Card>

            <Card title={<>Feedback <span className="font-normal text-muted">{posts.length}</span></>} description="Posts their people wrote or voted for." padded={false}>
              {posts.length === 0 ? (
                <p className="px-5 pt-1 pb-5 text-[13px] text-muted">No feedback from {co.name} yet.</p>
              ) : (
                <List inset={false} className="mt-3 border-t border-line">
                  {posts.map((p) => (
                    <ListRow key={p.id} to={`/admin/feedback?post=${encodeURIComponent(p.slug)}`} className="px-5">
                      <span className="w-10 shrink-0 text-right font-semibold text-ink tabular-nums" title={`${p.voteCount} votes in total`}>{p.voteCount}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ink">{p.title}</span>
                        <span className="text-xs text-muted">
                          {p.authored ? "Requested by them" : ""}
                          {p.authored && p.companyVotes > 0 ? " · " : ""}
                          {p.companyVotes > 0 && `${p.companyVotes} ${p.companyVotes === 1 ? "vote" : "votes"} from ${co.name}`}
                        </span>
                      </span>
                      {p.status && (
                        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-ink/[0.05] px-2 py-0.5 text-xs font-medium text-ink-2">
                          <span aria-hidden className="size-1.5 rounded-full" style={{ background: p.status.color }} />
                          {p.status.name}
                        </span>
                      )}
                    </ListRow>
                  ))}
                </List>
              )}
            </Card>
          </div>
        </PanelBody>
      </Panel>

      <DetailsSidebar title="Details">
        <DetailSection id="company-details" icon={<Building2 />} title="Company">
          <dl>
            <DetailRow label="Company ID">
              <EditableText value={co.externalId ?? ""} placeholder="Add ID" label="Company ID" onSave={(v) => save({ externalId: v || null })} className="font-mono text-xs" inputClassName="font-mono text-xs" />
            </DetailRow>
            <DetailRow label="Website">
              <span className="flex min-w-0 items-center gap-1">
                <EditableText value={co.website ?? ""} placeholder="Add website" label="Website" inputMode="url" onSave={(v) => save({ website: v || null })} className="min-w-0" />
                {co.website && (
                  <a href={websiteHref(co.website)} target="_blank" rel="noreferrer" aria-label={`Open ${co.website}`} title="Open website" className="shrink-0 rounded p-0.5 text-faint hover:text-pine">
                    <ExternalLink className="size-3" />
                  </a>
                )}
              </span>
            </DetailRow>
            <DetailRow label="Plan">
              <EditableText value={co.plan ?? ""} placeholder="Add plan" label="Plan" onSave={(v) => save({ plan: v || null })} />
            </DetailRow>
            <DetailRow label="Spend">
              <span className="flex min-w-0 items-center gap-1">
              <EditableText
                value={spend ?? ""}
                placeholder="Add monthly spend"
                label="Monthly spend in dollars"
                inputMode="decimal"
                className="tabular-nums"
                onSave={(v) => {
                  if (!v) return save({ monthlySpend: null });
                  const n = Number(v.replace(/[$,\s]/g, ""));
                  if (!Number.isFinite(n) || n < 0) return Promise.reject(toast.error("Enter an amount like 49 or 1299.50"));
                  return save({ monthlySpend: Math.round(n * 100) });
                }}
              />
              {spend && <span className="shrink-0 text-muted">a month</span>}
              </span>
            </DetailRow>
            <DetailRow label="Employees">
              <EditableText
                value={co.size?.toLocaleString() ?? ""}
                placeholder="Add size"
                label="Employees"
                inputMode="numeric"
                className="tabular-nums"
                onSave={(v) => {
                  if (!v) return save({ size: null });
                  const n = Number(v.replace(/[,\s]/g, ""));
                  if (!Number.isInteger(n) || n < 0) return Promise.reject(toast.error("Enter a whole number of employees"));
                  return save({ size: n });
                }}
              />
            </DetailRow>
            {co.remoteCreatedAt && <DetailRow label="Signed up">{dateTime(co.remoteCreatedAt)}</DetailRow>}
            <DetailRow label="Last seen">{co.lastSeenAt ? dateTime(co.lastSeenAt) : "Never"}</DetailRow>
            <DetailRow label="Added">{dateTime(co.createdAt)}</DetailRow>
          </dl>
        </DetailSection>
        <DetailSection id="company-attributes" icon={<Tags />} title="Custom attributes">
          <div className="space-y-2">
            <Attributes attributes={co.customAttributes} onSave={(customAttributes) => patch.mutateAsync({ customAttributes })} />
          </div>
        </DetailSection>
      </DetailsSidebar>

      <Modal
        open={dialog === "delete"}
        onClose={() => setDialog(null)}
        title="Delete company"
        width={440}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="danger" loading={del.isPending} onClick={() => del.mutate()}>Delete company</Button>
          </>
        }
      >
        <p className="text-sm text-ink-2">
          This deletes {co.name}. Its {stats.people} {stats.people === 1 ? "person stays" : "people stay"} in your contacts with their conversations and feedback. If the messenger identifies them with this company again, it comes back.
        </p>
        <ErrorText error={del.error} />
      </Modal>
    </ModuleLayout>
  );
}
