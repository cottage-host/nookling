import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronUp, MessageSquare, Pin, Lock } from "lucide-react";
import { api } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import { useMe, usePublicSettings } from "@/lib/session";
import { RichTextarea, Avatar, Badge, Button, Markdown, Spinner, cx, focusWithinRing, toast } from "@/components/ui";
import { fbKey, useComments, type Comment, type Post, type StatusRef } from "./lib";

export type Tone = "brand" | "pine";

/** Returns a guard that sends signed-out visitors to the login page. */
export function useSignInGate() {
  const me = useMe();
  const settings = usePublicSettings();
  const navigate = useNavigate();
  const location = useLocation();
  const signedIn = Boolean(me.data?.contact || me.data?.user);
  return {
    signedIn,
    /** Anonymous voting creates a lead contact on the server. */
    canVote: signedIn || Boolean(settings.data?.feedback.allowAnonymousVoting),
    toLogin: () => navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`),
  };
}

export function StatusBadge({ status, className }: { status: StatusRef | null | undefined; className?: string }) {
  if (!status) return null;
  return (
    <Badge color={status.color} className={className}>
      <span aria-hidden className="size-1.5 rounded-full" style={{ background: status.color }} />
      {status.name}
    </Badge>
  );
}

/** Vertical upvote button with count. Voted state fills with the accent. */
export function VoteButton({ post, tone = "brand", size = "md" }: { post: Pick<Post, "id" | "voteCount" | "voted" | "mergedIntoId">; tone?: Tone; size?: "sm" | "md" | "pill" }) {
  const qc = useQueryClient();
  const gate = useSignInGate();
  const [state, setState] = useState({ voted: post.voted, count: post.voteCount });
  useEffect(() => setState({ voted: post.voted, count: post.voteCount }), [post.voted, post.voteCount]);

  const vote = useMutation({
    mutationFn: () => api.post<{ voted: boolean; voteCount: number }>(`/feedback/posts/${post.id}/vote`),
    onMutate: () => setState((s) => ({ voted: !s.voted, count: s.count + (s.voted ? -1 : 1) })),
    onSuccess: (r) => {
      setState({ voted: r.voted, count: r.voteCount });
      if (!gate.signedIn) void qc.invalidateQueries({ queryKey: ["me"] });
      void qc.invalidateQueries({ queryKey: fbKey });
    },
    onError: (e) => {
      setState({ voted: post.voted, count: post.voteCount });
      toast.error((e as Error).message);
    },
  });

  const on = state.voted;
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on ? `Remove your vote (${state.count} votes)` : `Upvote (${state.count} votes)`}
      disabled={Boolean(post.mergedIntoId) || vote.isPending}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!gate.canVote) return gate.toLogin();
        vote.mutate();
      }}
      className={cx(
        "flex shrink-0 items-center justify-center border font-semibold tabular-nums transition-colors disabled:cursor-default",
        size === "pill" ? "h-8 min-w-16 gap-1.5 rounded-full px-3 text-sm" : "flex-col rounded-lg",
        size === "md" ? "h-14 w-12 text-sm" : size === "sm" && "h-11 w-10 text-[13px]",
        on
          ? tone === "brand" ? "border-brand bg-brand text-on-brand" : "border-pine bg-pine text-on-pine"
          : cx("border-line-2 bg-card text-ink-2", tone === "brand" ? "hover:border-brand hover:text-brand" : "hover:border-pine hover:text-pine"),
      )}
    >
      <ChevronUp className={size === "md" ? "size-4.5" : "size-4"} strokeWidth={2.4} aria-hidden />
      <span className={cx("leading-none", size !== "pill" && "-mt-0.5")}>{state.count}</span>
    </button>
  );
}

/** One row in the portal's post list: status, title, excerpt, byline, with the vote pill on the right. */
export function PostRow({ post, href, showBoard }: { post: Post; href: string; showBoard?: boolean }) {
  return (
    <li className="relative flex gap-4 py-5 [&+&]:border-t [&+&]:border-line">
      <div className="min-w-0 flex-1">
        {post.status && post.status.category !== "open" && <StatusBadge status={post.status} className="mb-2" />}
        <div className="flex items-start gap-2">
          <Link to={href} className="min-w-0 text-[15.5px] leading-snug font-semibold tracking-[-0.01em] text-ink after:absolute after:inset-0 hover:underline hover:underline-offset-2">
            {post.title}
          </Link>
          {post.pinned && <Pin className="mt-1 size-3.5 shrink-0 text-faint" aria-label="Pinned" />}
        </div>
        {post.excerpt && <p className="mt-1.5 line-clamp-2 text-[14.5px] leading-relaxed text-muted">{post.excerpt}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-muted">
          <Avatar name={post.author.name} src={post.author.avatarUrl} size={20} />
          <span className="font-medium text-ink-2">{post.author.name}</span>
          {post.author.isTeam && <Badge className="bg-brand/10! text-brand!">Team</Badge>}
          {showBoard && (
            <>
              <span>in</span>
              <span className="font-medium text-ink-2">{post.board.name}</span>
            </>
          )}
          <time className="text-faint" dateTime={post.createdAt} title={dateTime(post.createdAt)}>{ago(post.createdAt)}</time>
          {!post.approved && <Badge className="ml-1 bg-brass-wash! text-brass!">Awaiting approval</Badge>}
          {post.commentCount > 0 && (
            <span className="ml-auto inline-flex items-center gap-1">
              <MessageSquare className="size-3.5" aria-hidden />
              {post.commentCount}
              <span className="sr-only">{post.commentCount === 1 ? "comment" : "comments"}</span>
            </span>
          )}
        </div>
      </div>
      {/* Above the stretched title link so it stays clickable. */}
      <div className="relative z-10 shrink-0">
        <VoteButton post={post} size="pill" />
      </div>
    </li>
  );
}

/* ───────────── Comments ───────────── */

function Composer({
  postId,
  parentId,
  team,
  tone,
  autoFocus,
  placeholder = "Leave a comment",
  onDone,
}: {
  postId: string;
  parentId?: string;
  team?: boolean;
  tone: Tone;
  autoFocus?: boolean;
  placeholder?: string;
  onDone?: () => void;
}) {
  const qc = useQueryClient();
  const [body, setBody] = useState("");
  const [internal, setInternal] = useState(false);
  const send = useMutation({
    mutationFn: () => api.post(`/feedback/posts/${postId}/comments`, { body, parentId, isInternal: internal }),
    onSuccess: () => {
      setBody("");
      setInternal(false);
      void qc.invalidateQueries({ queryKey: fbKey });
      onDone?.();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (body.trim()) send.mutate();
      }}
      className={cx("rounded-lg border bg-card transition-shadow", internal ? "border-brass/50 bg-brass-wash focus-within:border-brass focus-within:ring-2 focus-within:ring-brass/20" : cx("border-line-2", focusWithinRing))}
    >
      <RichTextarea
        bare
        id={`composer-${parentId ?? "root"}`}
        ariaLabel={placeholder}
        autoFocus={autoFocus}
        value={body}
        onChange={setBody}
        onSubmit={() => body.trim() && send.mutate()}
        placeholder={internal ? "Write an internal note — only your team sees this" : placeholder}
        minHeight={parentId ? 56 : 76}
      />
      <div className="flex items-center justify-end gap-2 px-2 pb-2">
        {team && (
          <label className="mr-auto inline-flex cursor-pointer items-center gap-1.5 pl-1 text-[13px] text-ink-2">
            <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} className="accent-brass" />
            Internal note
          </label>
        )}
        {onDone && (
          <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
        )}
        <Button type="submit" size="sm" variant={tone === "brand" ? "brand" : "primary"} loading={send.isPending} disabled={!body.trim()}>
          {internal ? "Add note" : parentId ? "Post reply" : "Post comment"}
        </Button>
      </div>
    </form>
  );
}

function CommentItem({ c, postId, team, tone, canReply, onReplyBlocked }: { c: Comment; postId: string; team?: boolean; tone: Tone; canReply: boolean; onReplyBlocked: () => void }) {
  const qc = useQueryClient();
  const [replying, setReplying] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(c.body);
  const refresh = () => qc.invalidateQueries({ queryKey: fbKey });
  const save = useMutation({
    mutationFn: () => api.patch(`/feedback/comments/${c.id}`, { body: draft }),
    onSuccess: () => { setEditing(false); void refresh(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/feedback/comments/${c.id}`),
    onSuccess: () => { toast.ok("Comment deleted"); void refresh(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const pin = useMutation({
    mutationFn: () => api.post(`/feedback/comments/${c.id}/pin`, { pinned: !c.pinned }),
    onSuccess: () => void refresh(),
    onError: (e) => toast.error((e as Error).message),
  });

  if (c.status) {
    return (
      <li className="py-3">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted">
          <Avatar name={c.author.name} src={c.author.avatarUrl} size={22} />
          <span className="font-medium text-ink">{c.author.name}</span>
          <span>marked this as</span>
          <StatusBadge status={c.status} />
          <time className="text-faint" dateTime={c.createdAt} title={dateTime(c.createdAt)}>· {ago(c.createdAt)}</time>
          {team && c.canDelete && (
            <button onClick={() => confirm("Remove this status update from the activity?") && remove.mutate()} className="ml-auto text-xs text-faint hover:text-danger">Remove</button>
          )}
        </div>
        {c.body && (
          <div className="mt-2 ml-7 rounded-lg border-l-2 bg-card px-3 py-2 text-sm" style={{ borderColor: c.status.color }}>
            <Markdown source={c.body} />
          </div>
        )}
      </li>
    );
  }

  return (
    <li className="py-4">
      <div className="flex gap-3">
        <Avatar name={c.author.name} src={c.author.avatarUrl} size={32} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="font-semibold text-ink">{c.author.name}</span>
            {c.isTeam && <Badge className={tone === "brand" ? "bg-brand/10! text-brand!" : "bg-pine-wash! text-pine!"}>Team</Badge>}
            {c.isInternal && (
              <Badge className="bg-brass-wash! text-brass!"><Lock className="size-3" aria-hidden /> Internal</Badge>
            )}
            {c.pinned && (
              <span className="inline-flex items-center gap-1 text-xs text-muted"><Pin className="size-3" aria-hidden /> Pinned</span>
            )}
            <time className="text-xs text-faint" dateTime={c.createdAt} title={dateTime(c.createdAt)}>{ago(c.createdAt)}</time>
          </div>
          {editing ? (
            <div className="mt-2 space-y-2">
              <RichTextarea value={draft} onChange={setDraft} ariaLabel="Edit comment" autoFocus onSubmit={() => draft.trim() && save.mutate()} />
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setDraft(c.body); }}>Cancel</Button>
                <Button size="sm" variant={tone === "brand" ? "brand" : "primary"} loading={save.isPending} disabled={!draft.trim()} onClick={() => save.mutate()}>Save comment</Button>
              </div>
            </div>
          ) : (
            <div className={cx("mt-1 text-[15px] text-ink-2", c.isInternal && "rounded-md bg-brass-wash px-3 py-2")}>
              <Markdown source={c.body} />
            </div>
          )}
          {!editing && (
            <div className="mt-1.5 flex flex-wrap gap-3 text-xs font-medium text-muted">
              {!c.parentId && (
                <button className="hover:text-ink" onClick={() => (canReply ? setReplying((r) => !r) : onReplyBlocked())}>Reply</button>
              )}
              {c.canEdit && <button className="hover:text-ink" onClick={() => setEditing(true)}>Edit</button>}
              {team && !c.parentId && <button className="hover:text-ink" onClick={() => pin.mutate()}>{c.pinned ? "Unpin" : "Pin"}</button>}
              {c.canDelete && (
                <button className="hover:text-danger" onClick={() => confirm("Delete this comment? Replies to it are deleted too.") && remove.mutate()}>Delete</button>
              )}
            </div>
          )}
          {c.replies.length > 0 && (
            <ul className="mt-1 border-l border-line pl-4">
              {c.replies.map((r) => (
                <CommentItem key={r.id} c={r} postId={postId} team={team} tone={tone} canReply={canReply} onReplyBlocked={onReplyBlocked} />
              ))}
            </ul>
          )}
          {replying && (
            <div className="mt-3">
              <Composer postId={postId} parentId={c.id} team={team} tone={tone} autoFocus placeholder={`Reply to ${c.author.name}`} onDone={() => setReplying(false)} />
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

/** Comment composer + threaded activity (comments, replies, status changes). */
export function CommentThread({ postId, team, tone = "brand", header }: { postId: string; team?: boolean; tone?: Tone; header?: ReactNode }) {
  const comments = useComments(postId);
  const gate = useSignInGate();
  const canComment = team || gate.signedIn;
  return (
    <section aria-label="Comments">
      {header}
      {canComment ? (
        <Composer postId={postId} team={team} tone={tone} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line-2 bg-card px-4 py-3 text-sm text-muted">
          Sign in to join the conversation.
          <Button size="sm" variant="brand" onClick={gate.toLogin}>Sign in to comment</Button>
        </div>
      )}
      {comments.isLoading ? (
        <div className="py-8 text-center"><Spinner /></div>
      ) : comments.data?.length ? (
        <ul className="mt-2 divide-y divide-line">
          {comments.data.map((c) => (
            <CommentItem key={c.id} c={c} postId={postId} team={team} tone={tone} canReply={canComment} onReplyBlocked={gate.toLogin} />
          ))}
        </ul>
      ) : (
        <p className="py-8 text-center text-sm text-muted">No comments yet. Share how this would help you.</p>
      )}
    </section>
  );
}
