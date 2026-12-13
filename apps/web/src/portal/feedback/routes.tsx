import type { RouteObject } from "react-router";
import { FeedbackPage } from "./FeedbackPage";
import { PostPage } from "./PostPage";
import { RoadmapPage } from "./RoadmapPage";

/** Paths are relative to the portal root. */
export const feedbackPortalRoutes: RouteObject[] = [
  { path: "feedback", element: <FeedbackPage /> },
  { path: "feedback/:boardSlug", element: <FeedbackPage /> },
  { path: "p/:slug", element: <PostPage /> },
  { path: "roadmap", element: <RoadmapPage /> },
];
