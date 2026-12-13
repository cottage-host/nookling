import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { useStore } from "../store";
import { useFetch } from "../hooks";
import type { FeedbackPost } from "../types";
import { Icon } from "../ui";

/** Home card: trending feature requests the visitor can upvote in place, plus a way to suggest one. */
export function FeedbackCard() {
  const s = useStore();
  const { feedback, portal } = s.boot.settings.links;
  const { data, error } = useFetch<{ posts: FeedbackPost[] }>("/api/feedback/posts?limit=3");
  const [posts, setPosts] = useState<FeedbackPost[]>([]);
  const [voteError, setVoteError] = useState<string | null>(null);
  useEffect(() => setPosts(data?.posts ?? []), [data]);
  if (error) return null;

  const vote = async (p: FeedbackPost) => {
    setVoteError(null);
    const flip = (x: FeedbackPost, voted: boolean, voteCount: number) => (x.id === p.id ? { ...x, voted, voteCount } : x);
    setPosts((ps) => ps.map((x) => flip(x, !p.voted, p.voteCount + (p.voted ? -1 : 1))));
    try {
      const r = await api.post<{ voted: boolean; voteCount: number }>(`/api/feedback/posts/${encodeURIComponent(p.id)}/vote`);
      setPosts((ps) => ps.map((x) => flip(x, r.voted, r.voteCount)));
    } catch (e) {
      setPosts((ps) => ps.map((x) => flip(x, p.voted, p.voteCount)));
      setVoteError((e as Error).message);
    }
  };

  const postUrl = (slug: string) => `${portal.replace(/\/$/, "")}/p/${encodeURIComponent(slug)}`;

  return (
    <div class="card feedback-card">
      <span class="card-label">Feature requests</span>
      {posts.length > 0 ? (
        <ul class="feedback-list">
          {posts.map((p) => (
            <li key={p.id} class="feedback-row">
              <button
                type="button"
                class={`vote-btn${p.voted ? " voted" : ""}`}
                onClick={() => vote(p)}
                aria-pressed={p.voted}
                aria-label={`${p.voted ? "Remove your vote for" : "Upvote"} ${p.title}, ${p.voteCount} ${p.voteCount === 1 ? "vote" : "votes"}`}
              >
                <Icon.chevronUp />
                <span>{p.voteCount}</span>
              </button>
              <a class="feedback-post" href={postUrl(p.slug)} target="_blank" rel="noopener noreferrer">
                <span class="feedback-title">{p.title}</span>
                {p.status && (
                  <span class="feedback-status" style={{ "--s": p.status.color }}>
                    {p.status.name}
                  </span>
                )}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p class="card-sub feedback-empty">Tell us what would make the product better for you.</p>
      )}
      {voteError && (
        <p class="feedback-error" role="alert">
          {voteError}
        </p>
      )}
      <a class="feedback-suggest" href={feedback} target="_blank" rel="noopener noreferrer">
        <span>{posts.length ? "Suggest a feature or vote on more" : "Suggest a feature"}</span>
        <Icon.external size={14} />
      </a>
    </div>
  );
}
