import { Outlet, useLocation, useNavigate, useSearchParams, type RouteObject } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Clock, ExternalLink, Layers, Lightbulb, ListChecks, Map as MapIcon, Settings } from "lucide-react";
import { ModuleLayout, SubNav, SubNavAction, SubNavGroup, SubNavItem } from "@/components/kit";
import { fbKey, useBoards, useStatuses } from "@/portal/feedback/lib";
import { PostsAdmin } from "./PostsAdmin";
import { RoadmapBoard } from "./RoadmapBoard";
import { BoardsSettings, FeedbackSettings, StatusesSettings } from "./Settings";

export type Counts = { total: number; pending: number; byStatus: Record<string, number>; byBoard: Record<string, number> };

export function useCounts() {
  return useQuery({ queryKey: [...fbKey, "counts"], queryFn: () => api.get<Counts>("/feedback/posts/counts") });
}

/** Coloured dot sized like a SubNav icon. */
function Dot({ color }: { color: string }) {
  return (
    <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
      <span className="size-2 rounded-full" style={{ background: color }} />
    </span>
  );
}

function FeedbackLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const boards = useBoards();
  const statuses = useStatuses();
  const counts = useCounts();
  const onPosts = /\/admin\/feedback\/?$/.test(location.pathname);
  const board = params.get("board");
  const status = params.get("status");
  const pending = params.get("pending") === "1";
  const none = onPosts && !board && !status && !pending;
  const c = counts.data;

  const nav = (
    <SubNav
      title="Feedback"
      footer={<SubNavItem icon={<ExternalLink />} label="View feedback portal" onClick={() => window.open("/feedback", "_blank")} />}
    >
      <SubNavItem to="/admin/feedback" icon={<Lightbulb />} label="All posts" count={c?.total} active={none} />
      <SubNavItem to="/admin/feedback?pending=1" icon={<Clock />} label="Pending approval" count={c?.pending} active={onPosts && pending} />
      <SubNavItem to="/admin/feedback/roadmap" icon={<MapIcon />} label="Roadmap" />
      <SubNavGroup label="Boards" action={<SubNavAction label="New board" onClick={() => navigate("/admin/feedback/boards?new=1")} />}>
        {boards.data?.map((b) => (
          <SubNavItem key={b.id} to={`/admin/feedback?board=${b.slug}`} icon={<Layers />} label={b.name} count={c?.byBoard[b.id] ?? 0} active={onPosts && board === b.slug} />
        ))}
      </SubNavGroup>
      <SubNavGroup label="Statuses">
        {statuses.data?.map((s) => (
          <SubNavItem key={s.id} to={`/admin/feedback?status=${s.id}`} icon={<Dot color={s.color} />} label={s.name} count={c?.byStatus[s.id] ?? 0} active={onPosts && status === s.id} />
        ))}
      </SubNavGroup>
      <SubNavGroup label="Settings">
        <SubNavItem to="/admin/feedback/boards" icon={<Layers />} label="Boards" />
        <SubNavItem to="/admin/feedback/statuses" icon={<ListChecks />} label="Statuses" />
        <SubNavItem to="/admin/feedback/settings" icon={<Settings />} label="Feedback settings" />
      </SubNavGroup>
    </SubNav>
  );

  return (
    <ModuleLayout id="feedback" nav={nav}>
      <Outlet />
    </ModuleLayout>
  );
}

/** Paths are relative to /admin. */
export const feedbackAdminRoutes: RouteObject[] = [
  {
    path: "feedback",
    element: <FeedbackLayout />,
    children: [
      { index: true, element: <PostsAdmin /> },
      { path: "roadmap", element: <RoadmapBoard /> },
      { path: "boards", element: <BoardsSettings /> },
      { path: "statuses", element: <StatusesSettings /> },
      { path: "settings", element: <FeedbackSettings /> },
    ],
  },
];
