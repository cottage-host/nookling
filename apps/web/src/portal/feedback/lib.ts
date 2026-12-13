import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

/* Types mirror apps/server/src/routes/feedback.ts */

export type StatusRef = { id: string; name: string; color: string; category: "open" | "active" | "done" | "closed" };
export type PostStatus = StatusRef & { showOnRoadmap: boolean; isDefault: boolean; position: number };
export type Board = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  isPrivate: boolean;
  allowAnonymous: boolean;
  position: number;
  postCount: number;
};
export type Author = { name: string; avatarUrl: string | null; isTeam: boolean };
export type Post = {
  id: string;
  number: number;
  slug: string;
  title: string;
  excerpt: string;
  board: { id: string; slug: string; name: string; isPrivate: boolean };
  status: StatusRef | null;
  author: Author;
  voteCount: number;
  commentCount: number;
  voted: boolean;
  pinned: boolean;
  approved: boolean;
  eta: string | null;
  tags: string[];
  mergedIntoId: string | null;
  createdAt: string;
};
export type PostDetail = Post & {
  body: string;
  updatedAt: string;
  owner: { id: string; name: string; avatarUrl: string | null } | null;
  mergedInto: { id: string; slug: string; title: string } | null;
  mergedPosts: { id: string; slug: string; title: string; createdAt: string }[];
  subscribed: boolean;
  canEdit: boolean;
  canDelete: boolean;
  isAuthor: boolean;
  sourceConversationId?: string | null;
};
export type Comment = {
  id: string;
  parentId: string | null;
  body: string;
  isInternal: boolean;
  pinned: boolean;
  isTeam: boolean;
  author: Author;
  status: StatusRef | null;
  createdAt: string;
  updatedAt: string;
  canEdit: boolean;
  canDelete: boolean;
  replies: Comment[];
};
export type PostPage = { posts: Post[]; nextCursor: number | null };
export type Sort = "trending" | "top" | "new";

export const sortLabels: Record<Sort, string> = { trending: "Trending", top: "Top", new: "New" };

/** All feedback queries live under this key so one invalidation refreshes everything. */
export const fbKey = ["feedback"] as const;

export function useBoards() {
  return useQuery({ queryKey: [...fbKey, "boards"], queryFn: () => api.get<Board[]>("/feedback/boards") });
}

export function useStatuses() {
  return useQuery({ queryKey: [...fbKey, "statuses"], queryFn: () => api.get<PostStatus[]>("/feedback/statuses"), staleTime: 60_000 });
}

export function usePost(slug: string | undefined) {
  return useQuery({
    queryKey: [...fbKey, "post", slug],
    queryFn: () => api.get<PostDetail>(`/feedback/posts/${encodeURIComponent(slug!)}`),
    enabled: Boolean(slug),
  });
}

export function useComments(postId: string | undefined) {
  return useQuery({
    queryKey: [...fbKey, "comments", postId],
    queryFn: () => api.get<Comment[]>(`/feedback/posts/${postId}/comments`),
    enabled: Boolean(postId),
  });
}

/** Debounced value, for search-as-you-type. */
export function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
