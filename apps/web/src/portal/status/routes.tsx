import type { RouteObject } from "react-router";
import { StatusPage } from "./StatusPage";
import { HistoryPage, IncidentPage } from "./IncidentPage";

/** Paths are relative to the portal root. */
export const statusPortalRoutes: RouteObject[] = [
  { path: "status", element: <StatusPage /> },
  { path: "status/history", element: <HistoryPage /> },
  { path: "status/incidents/:id", element: <IncidentPage /> },
];
