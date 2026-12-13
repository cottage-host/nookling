import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, ChevronLeft, GitMerge, Link2, MessageSquare, Pencil, Plus, Trash2 } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { fullDate, dateTime, ago } from "@/lib/format";
import { usePublicSettings } from "@/lib/session";
import { Avatar, Badge, Button, Input, Markdown, MarkdownEditor, PageLoader, toast } from "@/components/ui";
import type React from "react";
import { NotFound } from "@/components/NotFound";
import { Callout, PortalCard, PortalContainer } from "@/components/kit";
import { fbKey, usePost, type PostDetail } from "./lib";
import { CommentThread, StatusBadge, VoteButton, useSignInGate } from "./components";

/** /p/:slug — public post page. */
export function PostPage() {
  const { slug } = useParams();
  const post = usePost(slug);
  const settings = usePublicSettings();
  const [params, setParams] = useSearchParams();

  useEffect(() => {
    if (params.get("unsubscribed") === "1") {
      toast.ok("You won't get emails about this post anymore.");
      setParams((p) => { const n = new URLSearchParams(p); n.delete("unsubscribed"); return n; }, { replace: true });
    }
  }, [params, setParams]);

  useEffect(() => {
    if (post.data) document.title = `${post.data.title} · ${settings.data?.workspace.name ?? ""}`;
  }, [post.data, settings.data]);

  if (post.isLoading) return <PageLoader />;
  if (post.error)
    return (post.error as ApiError).status === 404 ? (
      <NotFound />
    ) : (
      <PortalContainer>
        <Callout tone="danger">{(post.error as Error).message}</Callout>
      </PortalContainer>
    );
  if (!post.data) return null;
  return <PostView post={post.data} />;
}

function PostView({ post }: { post: PostDetail }) {
  const [editing, setEditing] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.delete(`/feedback/posts/${post.id}`),
    onSuccess: () => {
      toast.ok("Post deleted");
      void qc.invalidateQueries({ queryKey: fbKey });
      navigate(`/feedback/${post.board.slug}`);
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const aside = (
    <aside className="min-w-0 space-y-6 lg:sticky lg:top-20 lg:self-start">
      <SubscribeToggle post={post} />
      <dl className="space-y-3.5 rounded-2xl border border-line bg-card p-5 text-sm">
        <InfoRow label="Board">
          <Link to={`/feedback/${post.board.slug}`} className="font-medium text-ink hover:underline">{post.board.name}</Link>
        </InfoRow>
        <InfoRow label="Status">{post.status ? <StatusBadge status={post.status} /> : <span className="text-muted">None yet</span>}</InfoRow>
        {post.eta && <InfoRow label="Expected">{fullDate(post.eta)}</InfoRow>}
        <InfoRow label="Created by">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Avatar name={post.author.name} src={post.author.avatarUrl} size={18} />
            <span className="truncate font-medium text-ink">{post.author.name}</span>
          </span>
        </InfoRow>
        <InfoRow label="Date">
          <time dateTime={post.createdAt} title={dateTime(post.createdAt)}>{fullDate(post.createdAt)}</time>
        </InfoRow>
        {post.tags.length > 0 && (
          <InfoRow label="Tags">
            <span className="flex flex-wrap justify-end gap-1">
              {post.tags.map((t) => <Badge key={t}>{t}</Badge>)}
            </span>
          </InfoRow>
        )}
      </dl>
      <div className="px-1">
        <h2 className="mb-2 text-sm font-semibold">Actions</h2>
        <ul className="space-y-0.5 text-[15px] text-ink-2">
          <li>
            <Link to="/feedback?new=1" className="flex h-9 items-center gap-2.5 rounded-lg hover:text-ink [&>svg]:size-4 [&>svg]:text-faint">
              <Plus aria-hidden /> New post
            </Link>
          </li>
          <li>
            <button
              onClick={() => navigator.clipboard.writeText(location.href).then(() => toast.ok("Link copied"))}
              className="flex h-9 items-center gap-2.5 rounded-lg hover:text-ink [&>svg]:size-4 [&>svg]:text-faint"
            >
              <Link2 aria-hidden /> Copy link
            </button>
          </li>
          {post.isAuthor && post.canEdit && !editing && (
            <>
              <li>
                <button onClick={() => setEditing(true)} className="flex h-9 items-center gap-2.5 rounded-lg hover:text-ink [&>svg]:size-4 [&>svg]:text-faint">
                  <Pencil aria-hidden /> Edit post
                </button>
              </li>
              <li>
                <button
                  onClick={() => confirm("Delete this post? Votes and comments are deleted too.") && remove.mutate()}
                  disabled={remove.isPending}
                  className="flex h-9 items-center gap-2.5 rounded-lg text-danger hover:opacity-80 [&>svg]:size-4"
                >
                  <Trash2 aria-hidden /> Delete post
                </button>
              </li>
            </>
          )}
        </ul>
      </div>
    </aside>
  );

  return (
    <PortalContainer>
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <article className="min-w-0">
          <Link to={`/feedback`} className="mb-5 inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
            <ChevronLeft className="size-4" aria-hidden /> Back to all posts
          </Link>
          {post.mergedInto && (
            <div className="mb-6">
              <Callout icon={<GitMerge />}>
                This post was merged into{" "}
                <Link to={`/p/${post.mergedInto.slug}`} className="font-medium text-brand underline underline-offset-2">{post.mergedInto.title}</Link>.
                Votes and comments now live there.
              </Callout>
            </div>
          )}

          {editing ? (
            <div className="mb-8">
              <EditPost post={post} onDone={() => setEditing(false)} />
            </div>
          ) : (
            <>
              <h1 className="text-2xl font-semibold tracking-[-0.02em] text-balance">{post.title}</h1>
              {!post.approved && <Badge className="mt-2 bg-brass-wash! text-brass!">Awaiting approval</Badge>}
              <div className="mt-4">
                {post.body.trim() ? <Markdown source={post.body} className="text-[15.5px] text-ink-2" /> : <p className="text-sm text-muted">No description.</p>}
              </div>
            </>
          )}

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <StatusBadge status={post.status} className="h-8 rounded-full! border border-line px-3!" />
            {post.commentCount > 0 && (
              <a href="#comments" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
                <MessageSquare className="size-4" aria-hidden /> {post.commentCount}
                <span className="sr-only">{post.commentCount === 1 ? "comment" : "comments"}</span>
              </a>
            )}
            <span className="ml-auto">
              <VoteButton post={post} size="pill" />
            </span>
          </div>

          {post.mergedPosts.length > 0 && (
            <PortalCard className="mt-8">
              <p className="text-sm font-medium">Merged into this post</p>
              <ul className="mt-2 space-y-1 text-sm">
                {post.mergedPosts.map((m) => (
                  <li key={m.id} className="flex gap-2">
                    <GitMerge className="mt-0.5 size-3.5 shrink-0 text-faint" aria-hidden />
                    <Link to={`/p/${m.slug}`} className="text-ink-2 hover:text-ink hover:underline">{m.title}</Link>
                    <span className="text-faint">{ago(m.createdAt)}</span>
                  </li>
                ))}
              </ul>
            </PortalCard>
          )}

          {!post.mergedInto && (
            <div id="comments" className="mt-8 scroll-mt-20">
              <CommentThread
                postId={post.id}
                header={<h2 className="mb-4 text-[15px] font-semibold">Comments {post.commentCount > 0 && <span className="font-normal text-faint">{post.commentCount}</span>}</h2>}
              />
            </div>
          )}
        </article>
        {aside}
      </div>
    </PortalContainer>
  );
}

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 text-right text-ink">{children}</dd>
    </div>
  );
}

function SubscribeToggle({ post }: { post: PostDetail }) {
  const gate = useSignInGate();
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: () => api.post<{ subscribed: boolean }>(`/feedback/posts/${post.id}/subscription`, { subscribed: !post.subscribed }),
    onSuccess: (r) => {
      toast.ok(r.subscribed ? "You'll get an email when this post is updated." : "You won't get emails about this post anymore.");
      void qc.invalidateQueries({ queryKey: [...fbKey, "post"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  if (post.mergedInto) return null;
  return (
    <Button
      variant={post.subscribed ? "outline" : "brand"}
      loading={toggle.isPending}
      onClick={() => (gate.signedIn ? toggle.mutate() : gate.toLogin())}
      aria-pressed={post.subscribed}
      className="h-11 w-full justify-start rounded-xl px-4 text-[15px]"
    >
      {post.subscribed ? <BellOff aria-hidden /> : <Bell aria-hidden />}
      {post.subscribed ? "Following this post" : "Follow this post"}
    </Button>
  );
}

function EditPost({ post, onDone }: { post: PostDetail; onDone: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(post.title);
  const [body, setBody] = useState(post.body);
  const save = useMutation({
    mutationFn: () => api.patch(`/feedback/posts/${post.id}`, { title, body }),
    onSuccess: () => {
      toast.ok("Post updated");
      void qc.invalidateQueries({ queryKey: fbKey });
      onDone();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <Input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" className="h-10 text-base font-semibold" maxLength={200} />
      <MarkdownEditor value={body} onChange={setBody} minHeight={160} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" variant="brand" loading={save.isPending} disabled={title.trim().length < 3}>Save post</Button>
      </div>
    </form>
  );
}
