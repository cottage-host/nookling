import { useState } from "react";
import { Link, type To } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, EyeOff, GitMerge, Lightbulb, MessageCircle, MoreHorizontal, Pencil, Search, Trash2, X } from "lucide-react";
import { Callout, DetailRow, DetailSection, DetailsSidebar, Panel, PanelBody, PanelHeader } from "@/components/kit";
import { api, qs } from "@/lib/api";
import { ago, dateTime, fullDate } from "@/lib/format";
import { Avatar, Badge, Button, EmptyState, IconButton, Input, Markdown, MarkdownEditor, Menu, MenuItem, Modal, PageLoader, Select, Textarea, Toggle, cx, focusRing, toast } from "@/components/ui";
import { PostCompanies, type PostRevenueFields } from "../companies/PostRevenue";
import { fbKey, useBoards, useDebounced, usePost, useStatuses, type PostDetail, type PostPage } from "@/portal/feedback/lib";
import { CommentThread, StatusBadge, VoteButton } from "@/portal/feedback/components";
import { IssueLinks } from "../integrations/issues/IssueLinks";

type TeamUser = { id: string; name: string; avatarUrl: string | null };
type Voter = { id: string; name: string; email: string | null; avatarUrl: string | null; kind: "lead" | "user"; votedAt: string };

function useTeam() {
  return useQuery({ queryKey: ["team"], queryFn: () => api.get<{ users: TeamUser[] }>("/auth/team"), staleTime: 5 * 60_000 });
}

type Back = { to: To; label: string };

/** Post detail: the post and its activity in a panel, team controls in the details sidebar. */
export function PostPane({ slug, back, onClose, onOpen }: { slug: string; back: Back; onClose: () => void; onOpen: (slug: string) => void }) {
  const post = usePost(slug);
  if (post.isLoading)
    return (
      <Panel className="flex-1">
        <PageLoader />
      </Panel>
    );
  if (!post.data)
    return (
      <Panel className="flex-1">
        <PanelHeader title="Post not found" back={back} />
        <EmptyState icon={<Lightbulb className="size-8" />} title="Post not found" body={(post.error as Error | null)?.message ?? "This post no longer exists."} />
      </Panel>
    );
  return <PaneBody post={post.data} back={back} onClose={onClose} onOpen={onOpen} />;
}

function usePatch(postId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Record<string, unknown>) => api.patch(`/feedback/posts/${postId}`, patch),
    onSuccess: () => void qc.invalidateQueries({ queryKey: fbKey }),
    onError: (e) => toast.error((e as Error).message),
  });
}

function PaneBody({ post, back, onClose, onOpen }: { post: PostDetail; back: Back; onClose: () => void; onOpen: (slug: string) => void }) {
  const qc = useQueryClient();
  const patch = usePatch(post.id);
  const boards = useBoards();
  const team = useTeam();
  const [editing, setEditing] = useState(false);
  const [merging, setMerging] = useState(false);

  const remove = useMutation({
    mutationFn: () => api.delete(`/feedback/posts/${post.id}`),
    onSuccess: () => {
      toast.ok("Post deleted");
      void qc.invalidateQueries({ queryKey: fbKey });
      onClose();
    },
    onError: (e) => toast.error((e as Error).message),
  });

  return (
    <>
      <Panel className="flex-1">
        <PanelHeader
          back={back}
          title={post.title}
          subtitle={`#${post.number} · ${post.board.name}`}
          actions={
            <>
              <Button variant="ghost" onClick={() => window.open(`/p/${post.slug}`, "_blank")}>
                <ExternalLink /> <span className="max-sm:sr-only">Open in portal</span>
              </Button>
              {!post.mergedInto && (
                <Button variant="secondary" onClick={() => setMerging(true)}>
                  <GitMerge /> <span className="max-sm:sr-only">Merge into…</span>
                </Button>
              )}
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
                    <MenuItem onClick={() => { close(); setEditing(true); }}>
                      <Pencil /> Edit title and description
                    </MenuItem>
                    {post.approved && (
                      <MenuItem onClick={() => { close(); patch.mutate({ approved: false }, { onSuccess: () => toast.ok("Post hidden until approved") }); }}>
                        <EyeOff /> Unapprove
                      </MenuItem>
                    )}
                    <MenuItem danger onClick={() => { close(); if (confirm(`Delete "${post.title}"? Votes and comments are deleted too.`)) remove.mutate(); }}>
                      <Trash2 /> Delete post
                    </MenuItem>
                  </>
                )}
              </Menu>
              {!post.approved && (
                <Button variant="primary" loading={patch.isPending} onClick={() => patch.mutate({ approved: true }, { onSuccess: () => toast.ok("Post approved") })}>
                  Approve post
                </Button>
              )}
            </>
          }
        />
        <PanelBody padded>
          <div className="space-y-5">
            {!post.approved && <Callout tone="warning" title="Waiting for approval">This post isn't public yet. Approve it to show it on your portal.</Callout>}
            {post.mergedInto && (
              <Callout icon={<GitMerge />}>
                Merged into{" "}
                <button className="font-medium text-pine underline underline-offset-2" onClick={() => onOpen(post.mergedInto!.slug)}>{post.mergedInto.title}</button>
              </Callout>
            )}
            <div className="flex gap-4">
              <VoteButton post={post} tone="pine" />
              <div className="min-w-0 flex-1">
                {editing ? (
                  <EditPost post={post} onDone={() => setEditing(false)} />
                ) : (
                  <>
                    <h2 className="text-xl leading-snug font-semibold tracking-[-0.015em]">{post.title}</h2>
                    <p className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-muted">
                      <Avatar name={post.author.name} src={post.author.avatarUrl} size={18} />
                      <span className="text-ink-2">{post.author.name}</span>
                      {post.author.isTeam && <Badge className="bg-pine-wash! text-pine!">Team</Badge>}
                      <time dateTime={post.createdAt} title={dateTime(post.createdAt)}>{ago(post.createdAt)}</time>
                    </p>
                    {post.body.trim() ? <Markdown source={post.body} className="mt-3 text-sm text-ink-2" /> : <p className="mt-3 text-sm text-faint">No description.</p>}
                    <Button variant="ghost" size="sm" className="mt-2 -ml-3" onClick={() => setEditing(true)}>
                      <Pencil /> Edit
                    </Button>
                  </>
                )}
              </div>
            </div>
            <section className="border-t border-line pt-5">
              <CommentThread postId={post.id} team tone="pine" header={<h3 className="mb-2 text-[15px] font-semibold">Activity</h3>} />
            </section>
          </div>
        </PanelBody>
      </Panel>

      <DetailsSidebar title="Details">
        <DetailSection id="fb-post-properties" title="Properties">
          <dl>
            <StatusControl post={post} />
            <DetailRow label="Board">
              <Select value={post.board.id} onChange={(e) => patch.mutate({ boardId: e.target.value })} className="h-8! text-[13px]" aria-label="Board">
                {boards.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            </DetailRow>
            <DetailRow label="Owner">
              <Select value={post.owner?.id ?? ""} onChange={(e) => patch.mutate({ ownerId: e.target.value || null })} className="h-8! text-[13px]" aria-label="Owner">
                <option value="">Unassigned</option>
                {team.data?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </Select>
            </DetailRow>
            <DetailRow label="ETA">
              <Input
                type="date"
                className="h-8! text-[13px]"
                value={post.eta ? post.eta.slice(0, 10) : ""}
                onChange={(e) => patch.mutate({ eta: e.target.value ? new Date(`${e.target.value}T12:00:00Z`).toISOString() : null })}
                aria-label="Estimated delivery date"
              />
            </DetailRow>
            <DetailRow label="Tags"><TagEditor post={post} /></DetailRow>
            <DetailRow label="Votes"><span className="tabular-nums">{post.voteCount}</span></DetailRow>
            <DetailRow label="Author">
              <span className="inline-flex items-center gap-1.5">
                <Avatar name={post.author.name} src={post.author.avatarUrl} size={18} />
                <span className="truncate">{post.author.name}</span>
              </span>
            </DetailRow>
            <DetailRow label="Created">{dateTime(post.createdAt)}</DetailRow>
            {post.sourceConversationId && (
              <DetailRow label="Source">
                <Link to={`/admin/inbox/all/${post.sourceConversationId}`} className="inline-flex items-center gap-1.5 text-pine hover:underline">
                  <MessageCircle className="size-3.5" aria-hidden /> Open conversation
                </Link>
              </DetailRow>
            )}
          </dl>
          <Toggle checked={post.pinned} onChange={(v) => patch.mutate({ pinned: v })} label="Pin to top" description="Pinned posts show first on the board." />
        </DetailSection>

        {/* Shared sections from other modules carry their own heading; strip their pane margins. */}
        <div className="[&>section]:mx-0 [&>section]:border-0 [&>section]:px-5 [&>section]:py-4">
          <PostCompanies post={post as PostRevenueFields} />
        </div>
        <div className="[&>section]:mx-0 [&>section]:border-0 [&>section]:px-5 [&>section]:py-4">
          <IssueLinks target={{ postId: post.id }} variant="panel" />
        </div>

        <Voters post={post} />

        {post.mergedPosts.length > 0 && (
          <DetailSection id="fb-post-merged" title={<>Merged posts <span className="font-normal text-muted">{post.mergedPosts.length}</span></>}>
            <ul className="space-y-1 text-[13px]">
              {post.mergedPosts.map((m) => (
                <li key={m.id}><button className="text-left text-ink-2 hover:text-ink hover:underline" onClick={() => onOpen(m.slug)}>{m.title}</button></li>
              ))}
            </ul>
          </DetailSection>
        )}
      </DetailsSidebar>
      <MergeModal open={merging} post={post} onClose={() => setMerging(false)} onMerged={onOpen} />
    </>
  );
}

function StatusControl({ post }: { post: PostDetail }) {
  const statuses = useStatuses();
  const qc = useQueryClient();
  const [next, setNext] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [notify, setNotify] = useState(true);
  const change = useMutation({
    mutationFn: () => api.post(`/feedback/posts/${post.id}/status`, { statusId: next, message, notify }),
    onSuccess: () => {
      toast.ok("Status updated");
      setNext(null);
      setMessage("");
      void qc.invalidateQueries({ queryKey: fbKey });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const target = statuses.data?.find((s) => s.id === next);
  return (
    <>
      <DetailRow label="Status">
        <Select value={next ?? post.status?.id ?? ""} onChange={(e) => setNext(e.target.value === post.status?.id ? null : e.target.value)} className="h-8! text-[13px]" aria-label="Status">
          {!post.status && <option value="">No status</option>}
          {statuses.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
      </DetailRow>
      {next && target && (
        <div className="my-2 rounded-lg border border-line bg-paper p-3">
          <p className="text-[13px] text-ink-2">
            Mark as <StatusBadge status={target} />
          </p>
          <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={2} placeholder="Add a note for voters (optional)" className="mt-2" aria-label="Status update message" />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label className="mr-auto inline-flex items-center gap-1.5 text-[13px] text-ink-2">
              <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="accent-pine" />
              Email subscribers
            </label>
            <Button size="sm" variant="ghost" onClick={() => setNext(null)}>Cancel</Button>
            <Button size="sm" variant="primary" loading={change.isPending} onClick={() => change.mutate()}>Update status</Button>
          </div>
        </div>
      )}
    </>
  );
}

function TagEditor({ post }: { post: PostDetail }) {
  const patch = usePatch(post.id);
  const [input, setInput] = useState("");
  const all = useQuery({ queryKey: [...fbKey, "tags"], queryFn: () => api.get<string[]>("/feedback/tags") });
  const save = (tags: string[]) => patch.mutate({ tags });
  const add = () => {
    const t = input.trim().replace(/,$/, "");
    if (t && !post.tags.includes(t)) save([...post.tags, t]);
    setInput("");
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {post.tags.map((t) => (
        <Badge key={t}>
          {t}
          <button aria-label={`Remove tag ${t}`} onClick={() => save(post.tags.filter((x) => x !== t))} className="-mr-0.5 text-faint hover:text-ink">
            <X className="size-3" />
          </button>
        </Badge>
      ))}
      <input
        list={`tags-${post.id}`}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            add();
          }
        }}
        onBlur={add}
        placeholder="Add tag"
        aria-label="Add tag"
        className={`h-7 min-w-20 flex-1 rounded-md border border-transparent bg-transparent px-1.5 text-sm placeholder:text-faint hover:border-line-2 ${focusRing}`}
      />
      <datalist id={`tags-${post.id}`}>
        {all.data?.filter((t) => !post.tags.includes(t)).map((t) => <option key={t} value={t} />)}
      </datalist>
    </div>
  );
}

function EditPost({ post, onDone }: { post: PostDetail; onDone: () => void }) {
  const patch = usePatch(post.id);
  const [title, setTitle] = useState(post.title);
  const [body, setBody] = useState(post.body);
  return (
    <div className="space-y-2">
      <Input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" className="font-semibold" />
      <MarkdownEditor value={body} onChange={setBody} minHeight={120} />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button size="sm" variant="primary" loading={patch.isPending} disabled={title.trim().length < 3} onClick={() => patch.mutate({ title, body }, { onSuccess: onDone })}>Save post</Button>
      </div>
    </div>
  );
}

function Voters({ post }: { post: PostDetail }) {
  const qc = useQueryClient();
  const voters = useQuery({ queryKey: [...fbKey, "voters", post.id], queryFn: () => api.get<Voter[]>(`/feedback/posts/${post.id}/voters`) });
  const [email, setEmail] = useState("");
  const [showAll, setShowAll] = useState(false);
  const add = useMutation({
    mutationFn: () => api.post(`/feedback/posts/${post.id}/voters`, { email }),
    onSuccess: () => {
      toast.ok("Vote added");
      setEmail("");
      void qc.invalidateQueries({ queryKey: fbKey });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (contactId: string) => api.delete(`/feedback/posts/${post.id}/voters/${contactId}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: fbKey }),
    onError: (e) => toast.error((e as Error).message),
  });
  const list = voters.data ?? [];
  const shown = showAll ? list : list.slice(0, 6);
  return (
    <DetailSection id="fb-post-voters" title={<>Voters <span className="font-normal text-muted">{list.length}</span></>}>
      {shown.length > 0 && (
        <ul className="space-y-1.5">
          {shown.map((v) => (
            <li key={v.id} className="group flex items-center gap-2.5 text-sm">
              <Avatar name={v.name} src={v.avatarUrl} size={22} />
              <span className="min-w-0 flex-1">
                <Link to={`/admin/contacts/${v.id}`} className="block truncate text-[13px] text-ink hover:underline">{v.name}</Link>
                {v.email && <span className="block truncate text-xs text-muted">{v.email}</span>}
              </span>
              <span className="shrink-0 text-xs text-faint">{fullDate(v.votedAt)}</span>
              <button aria-label={`Remove vote from ${v.name}`} className="text-faint opacity-0 group-hover:opacity-100 hover:text-danger focus:opacity-100" onClick={() => remove.mutate(v.id)}>
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {list.length > 6 && (
        <button className="mt-1 text-xs font-medium text-muted hover:text-ink" onClick={() => setShowAll((s) => !s)}>
          {showAll ? "Show fewer" : `Show all ${list.length}`}
        </button>
      )}
      <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (email.trim()) add.mutate(); }}>
        <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="customer@example.com" aria-label="Voter email" className="h-8" />
        <Button size="sm" type="submit" loading={add.isPending} disabled={!email.trim()}>Add voter</Button>
      </form>
      <p className="mt-1 text-xs text-muted">Vote on behalf of a customer who asked for this elsewhere. They'll get status updates.</p>
    </DetailSection>
  );
}

function MergeModal({ open, post, onClose, onMerged }: { open: boolean; post: PostDetail; onClose: () => void; onMerged: (slug: string) => void }) {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 250);
  const [target, setTarget] = useState<{ id: string; title: string; slug: string } | null>(null);
  const results = useQuery({
    queryKey: [...fbKey, "merge-search", q],
    queryFn: () => api.get<PostPage>(`/feedback/posts${qs({ q, sort: "top", limit: 10 })}`),
    enabled: open,
  });
  const merge = useMutation({
    mutationFn: () => api.post<{ into: { slug: string } }>(`/feedback/posts/${post.id}/merge`, { intoId: target!.id }),
    onSuccess: (r) => {
      toast.ok("Posts merged");
      void qc.invalidateQueries({ queryKey: fbKey });
      onClose();
      onMerged(r.into.slug);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const options = (results.data?.posts ?? []).filter((p) => p.id !== post.id);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Merge into another post"
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!target} loading={merge.isPending} onClick={() => merge.mutate()}>Merge posts</Button>
        </>
      }
    >
      <p className="text-sm text-muted">
        Votes and comments from <span className="font-medium text-ink">{post.title}</span> move to the post you pick. Voters are only counted once.
      </p>
      <div className="relative mt-3">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" aria-hidden />
        <Input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search for the post to keep" aria-label="Search posts" className="pl-8" />
      </div>
      <ul role="listbox" aria-label="Posts" className="mt-2 max-h-72 divide-y divide-line overflow-y-auto rounded-md border border-line">
        {options.map((p) => (
          <li key={p.id}>
            <button
              role="option"
              aria-selected={target?.id === p.id}
              onClick={() => setTarget(p)}
              className={cx("flex w-full items-center gap-3 px-3 py-2 text-left text-sm", target?.id === p.id ? "bg-pine-wash" : "hover:bg-paper")}
            >
              <span className="w-8 shrink-0 text-right text-xs font-semibold text-muted tabular-nums">{p.voteCount}</span>
              <span className="min-w-0 flex-1 truncate">{p.title}</span>
              <span className="shrink-0 text-xs text-muted">{p.board.name}</span>
            </button>
          </li>
        ))}
        {!options.length && <li className="px-3 py-4 text-center text-sm text-muted">{results.isLoading ? "Searching…" : "No posts found"}</li>}
      </ul>
    </Modal>
  );
}
