import { Outlet, type RouteObject } from "react-router";
import { ModuleLayout } from "@/components/kit";
import { WorkflowEditor } from "./WorkflowEditor";
import { WorkflowsList } from "./WorkflowsList";

function WorkflowsLayout() {
  return (
    <ModuleLayout id="workflows">
      <Outlet />
    </ModuleLayout>
  );
}

export const workflowsAdminRoutes: RouteObject[] = [
  {
    path: "workflows",
    element: <WorkflowsLayout />,
    children: [
      { index: true, element: <WorkflowsList /> },
      { path: ":id", element: <WorkflowEditor /> },
    ],
  },
];
