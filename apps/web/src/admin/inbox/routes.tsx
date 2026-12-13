import { Navigate, type RouteObject } from "react-router";
import { InboxComposePage, InboxPage, NoConversationSelected } from "./InboxPage";
import { ConversationView } from "./ConversationView";

// Paths are relative to /admin. /admin/inbox/:view/:conversationId?status=&sort=&q=&tag=
export const inboxAdminRoutes: RouteObject[] = [
  { path: "inbox", element: <Navigate to="mine" replace /> },
  // Start a conversation: /admin/inbox/new?contact=<id>
  { path: "inbox/new", element: <InboxComposePage /> },
  // Create a ticket: /admin/inbox/new-ticket?type=<id>[&contact=<id>][&linked=<conversation id>]
  { path: "inbox/new-ticket", element: <InboxComposePage ticket /> },
  {
    path: "inbox/:view",
    element: <InboxPage />,
    children: [
      { index: true, element: <NoConversationSelected /> },
      { path: ":conversationId", element: <ConversationView /> },
    ],
  },
];
