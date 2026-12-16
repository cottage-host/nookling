import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, ExternalLink, GitMerge, Mail, MessageCircle, MoreHorizontal, PenSquare, Tags, Trash2, UserRound, UserX } from "lucide-react";
import { api, qs } from "@/lib/api";
import { ago, dateTime, short } from "@/lib/format";
import { Avatar, Badge, Button, EmptyState, ErrorText, IconButton, Input, Menu, MenuItem, Modal, PageLoader, cx, toast } from "@/components/ui";
import {
  Card, DetailRow, DetailSection, DetailsSidebar, List, ListRow, ModuleLayout, Panel, PanelBody, PanelHeader, StatCard, StatusPill, type Tone,
} from "@/components/kit";
import { Attributes, EditableText, describeUserAgent } from "../inbox/ContactPanel";
import { ContactsNav } from "./ContactsNav";
import { ContactCompanies } from "../companies/ContactCompanies";
import { ContactEvents } from "./ContactEvents";
import type { ContactFull, Person, Status, Channel } from "../inbox/types";

type Detail = {
  contact: ContactFull;
  conversations: { id: string; number: number; subject: string | null; channel: Channel; status: Status; preview: string | null; lastMessageAt: string; createdAt: string; assignee: Person | null }[];
  feedback: { postsAuthored: number; votes: number; comments: number; posts: { id: string; title: string; slug: string; voteCount: number; createdAt: string }[] };
};

const STATUS_TONE: Record<Status, Tone> = { open: "success", snoozed: "warning", closed: "neutral" };

export function ContactDetail() {
  const { contactId } = useParams();
  const id = contactId!;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ["contacts", "detail", id], queryFn: () => api.get<Detail>(`/contacts/${id}`) });
  const [dialog, setDialog] = useState<"merge" | "delete" | null>(null);

  const patch = useMutation({
    mutationFn: (body: Partial<Pick<ContactFull, "name" | "email" | "attributes" | "blocked">>) => api.patch(`/contacts/${id}`, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["contacts"] });
      void qc.invalidateQueries({ queryKey: ["inbox"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const del = useMutation({
    mutationFn: () => api.delete(`/contacts/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["contacts"] });
      void qc.invalidateQueries({ queryKey: ["inbox"] });
      toast.ok("Contact deleted");
      navigate("/admin/contacts");
    },
  });

  const back = { to: "/admin/contacts", label: "Back to contacts" };
  if (q.isLoading || q.isError || !q.data)
    return (
      <ModuleLayout id="contacts" nav={<ContactsNav />}>
        <Panel className="flex-1">
          <PanelHeader back={back} title={q.isLoading ? "Contact" : "Contact not found"} />
          {q.isLoading ? (
            <PageLoader />
          ) : (
            <EmptyState
              icon={<UserX className="size-8" />}
              title="Contact not found"
              body="They may have been merged into another contact or deleted."
              action={<Button variant="primary" onClick={() => navigate("/admin/contacts")}>Back to contacts</Button>}
            />
          )}
        </Panel>
      </ModuleLayout>
    );

  const { contact: ct, conversations, feedback } = q.data;
  const save = (body: Parameters<typeof patch.mutateAsync>[0]) => patch.mutateAsync(body);

  return (
    <ModuleLayout id="contacts" nav={<ContactsNav />}>
      <Panel className="flex-1">
        <PanelHeader
          back={back}
          icon={<Avatar name={ct.displayName} src={ct.avatarUrl} size={36} />}
          title={
            <span className="inline-flex max-w-full items-center gap-2">
              <span className="truncate">{ct.displayName}</span>
              <Badge>{ct.kind === "user" ? "User" : "Lead"}</Badge>
              {ct.blocked && <StatusPill tone="danger">Blocked</StatusPill>}
            </span>
          }
          subtitle={`${ct.email ?? "No email address"} · last seen ${ct.lastSeenAt ? ago(ct.lastSeenAt) : "never"}`}
          actions={
            <>
              <Menu
                align="right"
                trigger={(t) => (
                  <IconButton label="More actions" onClick={t}>
                    <MoreHorizontal />
                  </IconButton>
                )}
              >
                {(close) => (
                  <>
                    <MenuItem onClick={() => { close(); patch.mutate({ blocked: !ct.blocked }, { onSuccess: () => toast.ok(ct.blocked ? "Contact unblocked" : "Contact blocked") }); }}>
                      <Ban /> {ct.blocked ? "Unblock" : "Block"}
                    </MenuItem>
                    <MenuItem onClick={() => { close(); setDialog("merge"); }}><GitMerge /> Merge into another contact</MenuItem>
                    <MenuItem danger onClick={() => { close(); setDialog("delete"); }}><Trash2 /> Delete contact</MenuItem>
                  </>
                )}
              </Menu>
              <Button variant="primary" onClick={() => navigate(`/admin/inbox/new?contact=${ct.id}`)} disabled={!ct.email}>
                <PenSquare /> New message
              </Button>
            </>
          }
        />
        <PanelBody padded>
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <StatCard label="Conversations" value={conversations.length} />
              <StatCard label="Feedback posts" value={feedback.postsAuthored} />
              <StatCard label="Votes" value={feedback.votes} />
              <StatCard label="Comments" value={feedback.comments} />
            </div>

            <Card title={<>Conversations <span className="font-normal text-muted">{conversations.length}</span></>} padded={false}>
              {conversations.length === 0 ? (
                <EmptyState
                  icon={<MessageCircle className="size-8" />}
                  title="No conversations yet"
                  body={ct.email ? "Start one and it'll arrive in their inbox." : "Add an email address to start a conversation."}
                  action={ct.email && <Button variant="outline" onClick={() => navigate(`/admin/inbox/new?contact=${ct.id}`)}>Send a message</Button>}
                />
              ) : (
                <List inset={false} className="mt-3 border-t border-line">
                  {conversations.map((c) => (
                    <ListRow key={c.id} to={`/admin/inbox/all/${c.id}?status=${c.status}`} className="px-5">
                      {c.channel === "email" ? <Mail className="size-4 shrink-0 text-faint" /> : <MessageCircle className="size-4 shrink-0 text-faint" />}
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{c.subject || c.preview || "No messages"}</p>
                        {c.subject && c.preview && <p className="truncate text-[13px] text-muted">{c.preview}</p>}
                      </div>
                      <StatusPill tone={STATUS_TONE[c.status] ?? "neutral"}><span className="capitalize">{c.status}</span></StatusPill>
                      {c.assignee && <Avatar name={c.assignee.name} src={c.assignee.avatarUrl} size={20} />}
                      <span className="w-12 shrink-0 text-right text-xs text-muted">{short(c.lastMessageAt)}</span>
                    </ListRow>
                  ))}
                </List>
              )}
            </Card>

            <ContactEvents contactId={ct.id} name={ct.displayName} />

            <Card title={<>Feedback posts <span className="font-normal text-muted">{feedback.posts.length}</span></>} padded={false}>
              {feedback.posts.length === 0 ? (
                <p className="px-5 pt-1 pb-5 text-[13px] text-muted">{ct.displayName} hasn't posted feedback yet.</p>
              ) : (
                <List inset={false} className="mt-3 border-t border-line">
                  {feedback.posts.map((p) => (
                    <li key={p.id}>
                      <a href={`/p/${p.slug}`} target="_blank" rel="noreferrer" className="flex items-center gap-3 px-5 py-3 text-sm hover:bg-ink/[0.025]">
                        <span className="w-10 shrink-0 text-right font-semibold tabular-nums" title={`${p.voteCount} votes`}>{p.voteCount}</span>
                        <span className="min-w-0 flex-1 truncate">{p.title}</span>
                        <ExternalLink className="size-3.5 shrink-0 text-faint" />
                      </a>
                    </li>
                  ))}
                </List>
              )}
            </Card>
          </div>
        </PanelBody>
      </Panel>

      <DetailsSidebar title="Details">
        <DetailSection id="contact-profile" icon={<UserRound />} title="Profile">
          <dl>
            <DetailRow label="Name"><EditableText value={ct.name ?? ""} placeholder="Add a name" label="Name" onSave={(v) => save({ name: v || null })} /></DetailRow>
            <DetailRow label="Email"><EditableText value={ct.email ?? ""} placeholder="Add an email" label="Email" type="email" onSave={(v) => save({ email: v || null })} /></DetailRow>
            {ct.externalId && <DetailRow label="User ID"><span className="font-mono text-xs">{ct.externalId}</span></DetailRow>}
            <DetailRow label="Signed up">{dateTime(ct.createdAt)}</DetailRow>
            <DetailRow label="Last seen">{ct.lastSeenAt ? dateTime(ct.lastSeenAt) : "Never"}</DetailRow>
            {ct.lastSeenUrl && (
              <DetailRow label="Page">
                <a href={ct.lastSeenUrl} target="_blank" rel="noreferrer" className="break-all text-pine hover:underline">{ct.lastSeenUrl.replace(/^https?:\/\//, "")}</a>
              </DetailRow>
            )}
            {ct.userAgent && <DetailRow label="Browser"><span title={ct.userAgent}>{describeUserAgent(ct.userAgent)}</span></DetailRow>}
          </dl>
        </DetailSection>
        <ContactCompanies contactId={ct.id} contactName={ct.displayName} />
        <DetailSection id="contact-attributes" icon={<Tags />} title="Attributes">
          <div className="space-y-2">
            <Attributes attributes={ct.attributes} onSave={(attributes) => save({ attributes })} />
          </div>
        </DetailSection>
      </DetailsSidebar>

      <MergeModal open={dialog === "merge"} onClose={() => setDialog(null)} from={ct} />
      <Modal
        open={dialog === "delete"}
        onClose={() => setDialog(null)}
        title="Delete contact"
        width={440}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="danger" loading={del.isPending} onClick={() => del.mutate()}>Delete contact</Button>
          </>
        }
      >
        <p className="text-sm text-ink-2">
          This permanently deletes {ct.displayName} and their {conversations.length} conversation{conversations.length === 1 ? "" : "s"}. Their feedback posts stay, without an author.
        </p>
        <ErrorText error={del.error} />
      </Modal>
    </ModuleLayout>
  );
}

type Hit = { id: string; displayName: string; email: string | null; avatarUrl: string | null; kind: "lead" | "user" };

function MergeModal({ open, onClose, from }: { open: boolean; onClose: () => void; from: ContactFull }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [into, setInto] = useState<Hit | null>(null);
  const hits = useQuery({
    queryKey: ["contacts", "search", search],
    queryFn: () => api.get<{ contacts: Hit[] }>(`/contacts${qs({ q: search, limit: 8 })}`),
    enabled: open && search.trim().length > 1,
  });
  const merge = useMutation({
    mutationFn: () => api.post<{ contact: ContactFull }>(`/contacts/${from.id}/merge`, { intoId: into!.id }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["contacts"] });
      void qc.invalidateQueries({ queryKey: ["inbox"] });
      toast.ok(`Merged into ${r.contact.displayName}`);
      onClose();
      navigate(`/admin/contacts/${r.contact.id}`, { replace: true });
    },
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Merge ${from.displayName}`}
      width={500}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!into} loading={merge.isPending} onClick={() => merge.mutate()}>Merge contacts</Button>
        </>
      }
    >
      <p className="text-sm text-ink-2">
        Moves {from.displayName}'s conversations, feedback and votes to another contact, then removes {from.displayName}. Missing profile details are copied over.
      </p>
      <label className="mt-4 block text-[13px] font-medium text-ink-2">
        Merge into
        <Input className="mt-1.5" value={search} onChange={(e) => { setSearch(e.target.value); setInto(null); }} placeholder="Search by name or email" autoFocus />
      </label>
      <ul className="mt-2 max-h-60 space-y-0.5 overflow-y-auto">
        {hits.data?.contacts.filter((h) => h.id !== from.id).map((h) => (
          <li key={h.id}>
            <button
              onClick={() => setInto(h)}
              className={cx("flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm", into?.id === h.id ? "bg-pine-wash" : "hover:bg-ink/5")}
            >
              <Avatar name={h.displayName} src={h.avatarUrl} size={24} />
              <span className="min-w-0 flex-1 truncate">{h.displayName} <span className="text-muted">{h.email ?? "no email"}</span></span>
              <span className="text-xs text-muted">{h.kind === "user" ? "User" : "Lead"}</span>
            </button>
          </li>
        ))}
        {search.trim().length > 1 && hits.data && hits.data.contacts.filter((h) => h.id !== from.id).length === 0 && <li className="px-2 py-1.5 text-[13px] text-muted">No other contacts match.</li>}
      </ul>
      <ErrorText error={merge.error} />
    </Modal>
  );
}
