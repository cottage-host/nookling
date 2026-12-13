import { lazy, Suspense } from "react";
import { createBrowserRouter } from "react-router";
import { PortalLayout } from "./portal/PortalLayout";
import { PortalHome } from "./portal/PortalHome";
import { PortalLogin } from "./portal/PortalLogin";
import { helpPortalRoutes } from "./portal/help/routes";
import { feedbackPortalRoutes } from "./portal/feedback/routes";
import { changelogPortalRoutes } from "./portal/changelog/routes";
import { statusPortalRoutes } from "./portal/status/routes";
import { EmbedPage } from "./portal/feedback/EmbedPage";
import { NotFound } from "./components/NotFound";
import { PageLoader } from "./components/ui";
import { hostRouterOptions, withHostLinks } from "./lib/host";

const AdminApp = lazy(() => import("./admin/AdminApp"));

/** On a custom domain (help.acme.com, …) paths are remapped; see lib/host.ts. */
export const router = withHostLinks(createBrowserRouter([
  {
    path: "/admin/*",
    element: (
      <Suspense fallback={<PageLoader />}>
        <AdminApp />
      </Suspense>
    ),
  },
  { path: "/embed/feedback", element: <EmbedPage /> },
  {
    path: "/",
    element: <PortalLayout />,
    children: [
      { index: true, element: <PortalHome /> },
      { path: "login", element: <PortalLogin /> },
      ...helpPortalRoutes,
      ...feedbackPortalRoutes,
      ...changelogPortalRoutes,
      ...statusPortalRoutes,
      { path: "*", element: <NotFound /> },
    ],
  },
], hostRouterOptions()));
