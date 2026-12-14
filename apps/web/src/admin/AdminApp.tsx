import { Navigate, useRoutes } from "react-router";
import { AdminLayout } from "./AdminLayout";
import { SetupPage, LoginPage, AcceptInvitePage, ForgotPasswordPage, ResetPasswordPage } from "./AuthPages";
import { settingsRoutes } from "./settings/routes";
import { inboxAdminRoutes } from "./inbox/routes";
import { contactsAdminRoutes } from "./contacts/routes";
import { helpAdminRoutes } from "./help/routes";
import { feedbackAdminRoutes } from "./feedback/routes";
import { changelogAdminRoutes } from "./changelog/routes";
import { statusAdminRoutes } from "./status/routes";
import { workflowsAdminRoutes } from "./workflows/routes";
import { reportsAdminRoutes } from "./reports/ReportsPage";
import { KitPage } from "./kit/KitPage";
import { AccountPage } from "./account/AccountPage";
import { NotFound } from "@/components/NotFound";
import { useTheme } from "@/lib/theme";
import { useBrandPalette } from "@/lib/accent";
import { preloadRichEditor } from "@/components/editor/RichEditor";

// Most admin screens write something; fetch the editor while the first one renders.
preloadRichEditor();

/** Everything under /admin. Loaded lazily so portal visitors never download it. */
export default function AdminApp() {
  useTheme("admin");
  useBrandPalette();
  return useRoutes([
    { path: "setup", element: <SetupPage /> },
    { path: "login", element: <LoginPage /> },
    { path: "accept-invite", element: <AcceptInvitePage /> },
    { path: "forgot-password", element: <ForgotPasswordPage /> },
    { path: "reset-password", element: <ResetPasswordPage /> },
    {
      element: <AdminLayout />,
      children: [
        { index: true, element: <Navigate to="/admin/inbox" replace /> },
        ...inboxAdminRoutes,
        ...contactsAdminRoutes,
        ...helpAdminRoutes,
        ...feedbackAdminRoutes,
        ...changelogAdminRoutes,
        ...statusAdminRoutes,
        ...workflowsAdminRoutes,
        ...reportsAdminRoutes,
        ...settingsRoutes,
        { path: "account", element: <AccountPage /> },
        { path: "kit", element: <KitPage /> },
        { path: "*", element: <NotFound /> },
      ],
    },
  ]);
}
