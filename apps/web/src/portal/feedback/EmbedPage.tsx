import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronUp, X } from "lucide-react";
import { ApiError, qs } from "@/lib/api";
import type { Me, PublicSettings } from "@/lib/session";
import { RichTextarea, Button, IconButton, Input, Select, Spinner, cx } from "@/components/ui";
import { onBrandColor } from "@/components/kit";
import { useDebounced, type Board, type Post } from "./lib";
import { StatusBadge } from "./components";
import { usePortalTheme, type ThemePref } from "./theme";
import { useBrandPalette } from "@/lib/accent";

/**
 * /embed/feedback — compact feedback form loaded in an iframe by /feedback-widget.js.
 * Rendered outside PortalLayout (no header). Identity: the portal cookie when the
 * browser sends it; otherwise a contact token kept in this frame's localStorage and
 * sent as `Authorization: Contact <token>` (obtained by signing in through a popup
 * or by posting/voting anonymously when the board allows it).
 */

const TOKEN_KEY = "nookling-feedback-token";
const MSG_TOKEN = "nookling:feedback-token";

function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}
function setToken(token: string) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* storage blocked: the token lives for this page view only */
  }
  memToken = token;
}
let memToken: string | null = null;

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = memToken ?? getToken();
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Contact ${token}`;
  const res = await fetch(`/api${path}`, { method, credentials: "include", headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = res.headers.get("content-type")?.includes("application/json") ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`);
  if (data && typeof data === "object" && typeof data.contactToken === "string") setToken(data.contactToken);
  return data as T;
}

const closeEmbed = () => window.parent !== window && window.parent.postMessage({ type: "nookling:feedback-close" }, "*");

export function EmbedPage() {
  const [params] = useSearchParams();
  const themeParam = params.get("theme");
  const theme = usePortalTheme(themeParam === "light" || themeParam === "dark" || themeParam === "system" ? (themeParam as ThemePref) : null);
  void theme;

  return (
    <div className="portal min-h-dvh bg-card text-ink">
      {params.get("connect") === "1" ? <Connect /> : <EmbedForm boardSlug={params.get("board")} />}
    </div>
  );
}

/** Popup handoff after signing in on the portal: give the iframe a contact token. */
function Connect() {
  const [state, setState] = useState<"working" | "done" | "no-opener" | "error">("working");
  useEffect(() => {
    const opener = window.opener as Window | null;
    if (!opener) return setState("no-opener");
    fetch("/api/feedback/embed-token", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("not signed in"))))
      .then((d: { token: string }) => {
        opener.postMessage({ type: MSG_TOKEN, token: d.token }, location.origin);
        setState("done");
        setTimeout(() => window.close(), 600);
      })
      .catch(() => setState("error"));
  }, []);
  return (
    <div className="mx-auto max-w-sm px-6 py-16 text-center">
      {state === "working" && <Spinner />}
      {state === "done" && <p className="text-sm text-ink-2">You're signed in. Head back to the feedback form.</p>}
      {state === "no-opener" && <p className="text-sm text-ink-2">You're signed in. Go back to the page you came from and open the feedback form again.</p>}
      {state === "error" && <p className="text-sm text-danger">We couldn't sign you in to the feedback form. Close this tab and try again.</p>}
    </div>
  );
}

function EmbedForm({ boardSlug }: { boardSlug: string | null }) {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ["embed", "me"], queryFn: () => call<Me>("GET", "/auth/me") });
  const settings = useQuery({ queryKey: ["embed", "settings"], queryFn: () => call<PublicSettings>("GET", "/settings/public"), staleTime: 5 * 60_000 });
  const boards = useQuery({ queryKey: ["embed", "boards"], queryFn: () => call<Board[]>("GET", "/feedback/boards") });
  const [boardId, setBoardId] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [created, setCreated] = useState<(Post & { url: string }) | null>(null);

  // Accent and grey tint from the brand colour, as in the staff app.
  useBrandPalette();
  useEffect(() => {
    const color = settings.data?.workspace.brandColor;
    if (color) {
      document.documentElement.style.setProperty("--brand", color);
      document.documentElement.style.setProperty("--brand-fg", onBrandColor(color));
    }
  }, [settings.data]);

  useEffect(() => {
    if (boardId || !boards.data?.length) return;
    setBoardId((boards.data.find((b) => b.slug === boardSlug) ?? boards.data[0]).id);
  }, [boards.data, boardSlug, boardId]);

  // Token handoff from the sign-in popup (same origin as this frame).
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.data?.type !== MSG_TOKEN || typeof e.data.token !== "string") return;
      setToken(e.data.token);
      void qc.invalidateQueries({ queryKey: ["embed"] });
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [qc]);

  const contact = me.data?.contact;
  const signedIn = Boolean(contact && (contact.email || contact.kind === "user"));
  const board = boards.data?.find((b) => b.id === boardId);
  const canPost = Boolean(contact) || Boolean(board?.allowAnonymous);
  const canVote = Boolean(contact) || Boolean(settings.data?.feedback.allowAnonymousVoting);
  const signIn = () => window.open(`/login?next=${encodeURIComponent("/embed/feedback?connect=1")}`, "_blank", "popup,width=480,height=680");

  const term = useDebounced(title.trim(), 300);
  const similar = useQuery({
    queryKey: ["embed", "similar", term],
    queryFn: () => call<{ posts: Post[] }>("GET", `/feedback/posts/similar${qs({ q: term })}`),
    enabled: term.length >= 3,
  });
  const popular = useQuery({
    queryKey: ["embed", "popular", board?.slug],
    queryFn: () => call<{ posts: Post[] }>("GET", `/feedback/posts${qs({ board: board?.slug, sort: "top", limit: 5 })}`),
    enabled: Boolean(board),
  });
  const matches = useMemo(() => (term.length >= 3 ? (similar.data?.posts ?? []) : []), [similar.data, term]);

  const create = useMutation({
    mutationFn: () => call<Post & { url: string }>("POST", "/feedback/posts", { boardId, title: title.trim(), body }),
    onSuccess: (p) => {
      setCreated(p);
      setTitle("");
      setBody("");
      void qc.invalidateQueries({ queryKey: ["embed"] });
    },
  });

  const workspace = settings.data?.workspace.name ?? "";
  const loading = me.isLoading || boards.isLoading || settings.isLoading;

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center gap-3 border-b border-line px-5 py-3.5">
        <h1 className="flex-1 text-[15px] font-semibold tracking-[-0.01em]">Share feedback{workspace && <span className="font-normal text-muted"> with {workspace}</span>}</h1>
        {signedIn ? (
          <span className="max-w-40 truncate text-xs text-muted" title={contact?.email ?? undefined}>{contact?.name ?? contact?.email}</span>
        ) : (
          <button type="button" onClick={signIn} className="text-xs font-medium text-brand hover:underline">Sign in</button>
        )}
        <IconButton onClick={closeEmbed} label="Close">
          <X aria-hidden />
        </IconButton>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {loading ? (
          <div className="py-16 text-center"><Spinner /></div>
        ) : !boards.data?.length ? (
          <p className="py-10 text-center text-sm text-muted">Feedback isn't open right now.</p>
        ) : created ? (
          <div className="py-10 text-center">
            <CheckCircle2 className="mx-auto size-9 text-brand" aria-hidden />
            <h2 className="mt-3 text-lg font-semibold tracking-[-0.01em]">Thanks for the feedback</h2>
            <p className="mt-1 text-sm text-muted">
              {created.approved ? "Your post is live. Others can now vote on it." : "Your post will appear once the team approves it."}
            </p>
            <div className="mt-5 flex justify-center gap-2">
              <a href={`/p/${created.slug}`} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center rounded-full border border-line-2 bg-card px-4 text-sm font-medium text-ink hover:bg-paper">View your post</a>
              <Button variant="brand" onClick={() => setCreated(null)}>Share another idea</Button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!canPost) return signIn();
              if (title.trim().length >= 3) create.mutate();
            }}
            className="space-y-3"
          >
            {boards.data.length > 1 && (
              <label className="flex items-center gap-2 text-sm text-muted">
                Board
                <Select value={boardId} onChange={(e) => setBoardId(e.target.value)} className="h-8 w-auto! min-w-40">
                  {boards.data.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              </label>
            )}
            <div>
              <label htmlFor="embed-title" className="mb-1.5 block text-[13px] font-medium text-ink-2">Title</label>
              <Input id="embed-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Short, descriptive title" maxLength={200} autoFocus />
            </div>

            {matches.length > 0 && (
              <section className="rounded-lg bg-paper px-3 py-2.5" aria-label="Similar posts">
                <p className="text-[13px] font-medium text-ink-2">Similar posts — vote instead of posting a duplicate</p>
                <ul className="mt-1.5 space-y-1">
                  {matches.map((p) => <MiniPost key={p.id} post={p} canVote={canVote} onBlocked={signIn} />)}
                </ul>
              </section>
            )}

            <div>
              <label htmlFor="embed-body" className="mb-1.5 block text-[13px] font-medium text-ink-2">Description</label>
              <RichTextarea id="embed-body" ariaLabel="Description" value={body} onChange={setBody} minHeight={96} placeholder="What problem would this solve for you? Add any details that help." />
            </div>

            {create.error && <p className="text-sm text-danger">{(create.error as Error).message}</p>}
            <div className="flex items-center justify-end gap-3">
              {!canPost && <span className="mr-auto text-[13px] text-muted">Sign in to post. It opens in a new window.</span>}
              {canPost ? (
                <Button type="submit" variant="brand" loading={create.isPending} disabled={title.trim().length < 3}>Submit feedback</Button>
              ) : (
                <Button type="submit" variant="brand">Sign in to post</Button>
              )}
            </div>

            {!term && (popular.data?.posts.length ?? 0) > 0 && (
              <section className="border-t border-line pt-4" aria-label="Popular ideas">
                <h2 className="text-[13px] font-medium text-ink-2">Popular in {board?.name}</h2>
                <ul className="mt-2 space-y-1.5">
                  {popular.data!.posts.map((p) => <MiniPost key={p.id} post={p} canVote={canVote} onBlocked={signIn} />)}
                </ul>
              </section>
            )}
          </form>
        )}
      </div>
    </div>
  );
}

function MiniPost({ post, canVote, onBlocked }: { post: Post; canVote: boolean; onBlocked: () => void }) {
  const qc = useQueryClient();
  const [state, setState] = useState({ voted: post.voted, count: post.voteCount });
  useEffect(() => setState({ voted: post.voted, count: post.voteCount }), [post.voted, post.voteCount]);
  const vote = useMutation({
    mutationFn: () => call<{ voted: boolean; voteCount: number }>("POST", `/feedback/posts/${post.id}/vote`),
    onMutate: () => setState((s) => ({ voted: !s.voted, count: s.count + (s.voted ? -1 : 1) })),
    onSuccess: (r) => {
      setState({ voted: r.voted, count: r.voteCount });
      void qc.invalidateQueries({ queryKey: ["embed", "me"] });
    },
    onError: () => setState({ voted: post.voted, count: post.voteCount }),
  });
  return (
    <li className="flex items-center gap-2.5 text-sm">
      <button
        type="button"
        aria-pressed={state.voted}
        aria-label={state.voted ? `Remove your vote (${state.count} votes)` : `Upvote (${state.count} votes)`}
        onClick={() => (canVote ? vote.mutate() : onBlocked())}
        className={cx(
          "flex h-9 w-9 shrink-0 flex-col items-center justify-center rounded-lg border text-xs font-semibold tabular-nums transition-colors",
          state.voted ? "border-brand bg-brand text-on-brand" : "border-line-2 bg-card text-ink-2 hover:border-brand hover:text-brand",
        )}
      >
        <ChevronUp className="size-3.5" strokeWidth={2.4} aria-hidden />
        <span className="-mt-0.5 leading-none">{state.count}</span>
      </button>
      <a href={`/p/${post.slug}`} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-ink hover:text-brand hover:underline">{post.title}</a>
      <StatusBadge status={post.status} className="shrink-0" />
    </li>
  );
}
