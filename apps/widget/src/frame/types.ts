export type Contact = { id: string; name: string | null; email: string | null; avatarUrl: string | null; kind: "lead" | "user" };
import type { BackdropSettings } from "../backdrop";

export type ReplyTime = "minutes" | "hour" | "day" | "custom";
export type WidgetSettings = {
  color: string;
  greetingTitle: string;
  greetingSubtitle: string;
  replyTime: ReplyTime;
  replyTimeCustom: string;
  position: "left" | "right";
  theme: "light" | "dark" | "system";
  /** GIF picker on (and a KLIPY app key to search with). */
  gifs: boolean;
  klipyAppKey: string;
  showHelp: boolean;
  showNews: boolean;
  showStatus: boolean;
  showFeedback: boolean;
  /** Public pages on the workspace's portal and status domains. */
  links: { status: string; feedback: string; portal: string; help?: string };
  askEmail: boolean;
  sounds: boolean;
  hideLauncher: boolean;
  launcherIcon?: string;
  showTeam: boolean;
  /** Home screen background. Missing on servers older than the setting. */
  background?: Partial<BackdropSettings>;
  workspace: { name: string; logoUrl: string | null };
  /** The AI agent, when it's answering customers (older servers leave this out). */
  aiAgent?: { name: string; avatarUrl: string | null; notice: string } | null;
};
export type TeamMember = { name: string; avatarUrl: string | null };
export type BootResponse = {
  token: string;
  contact: Contact;
  settings: WidgetSettings;
  team: TeamMember[];
  online: boolean;
  unreadCount: number;
  tickets?: { enabled: boolean; count: number; types: TicketTypePublic[] };
  /** Seconds on a page that workflows wait for (0: on opening it). Empty: report no pages. */
  pageDelays?: number[];
};

export type TicketState = "submitted" | "in_progress" | "waiting_on_customer" | "resolved";
export type TicketField = {
  id: string;
  name: string;
  type: "text" | "long_text" | "number" | "list" | "boolean" | "date";
  options?: string[];
  required: boolean;
  customerCanEdit: boolean;
};
export type TicketTypePublic = { id: string; name: string; icon: string; description: string | null; customerCanCreate: boolean; attributes: TicketField[] };
export type TicketInfo = {
  number: number;
  title: string;
  state: TicketState;
  stateLabel: string;
  /** Older servers leave this out. */
  stateLabels?: Partial<Record<TicketState, string>>;
  type: { id: string; name: string; icon: string } | null;
  attributes: { id: string; name: string; type: TicketField["type"]; value: unknown }[];
  createdAt: string;
};
export type Author = { type: "contact" | "agent" | "system" | "bot"; id: string | null; name: string; avatarUrl: string | null; /** The AI agent. */ ai?: boolean };
export type Attachment = { id: string; filename: string; contentType: string; size: number; url: string };
export type Message = {
  id: string;
  conversationId: string;
  body: string;
  isNote: boolean;
  attachments: Attachment[];
  event: Record<string, unknown> | null;
  createdAt: string;
  author: Author;
  channel?: "email" | null;
  quickReplies?: string[] | null;
  /** Client-only: optimistic send state. */
  pending?: "sending" | "failed";
};
export type Agent = { id: string; name: string; avatarUrl: string | null };
export type ConversationSummary = {
  id: string;
  status: "open" | "snoozed" | "closed";
  channel: string;
  subject: string | null;
  lastMessageAt: string;
  lastMessage: Message;
  unreadCount: number;
  agent: Agent | null;
  /** The AI agent is answering ("active"), handed over, or resolved it. */
  aiState?: "active" | "handed_off" | "resolved" | null;
  rating: number | null;
  createdAt: string;
  ticket?: TicketInfo | null;
};
export type ConversationDetail = {
  id: string;
  status: "open" | "snoozed" | "closed";
  channel: string;
  agentLastReadAt: string | null;
  contactLastReadAt: string | null;
  rating: number | null;
  ratingRemark: string | null;
  closedAt: string | null;
  createdAt: string;
  assignee: Agent | null;
  /** The AI agent is answering ("active"), handed over, or resolved it. */
  aiState?: "active" | "handed_off" | "resolved" | null;
};

/* Help center (public API owned by the help module). */
export type HelpCollection = { id: string; slug: string; name: string; description: string | null; icon: string | null; articleCount: number };
export type HelpArticleRef = { slug: string; title: string; description: string | null };
export type HelpArticle = HelpArticleRef & { html: string; updatedAt: string; collection?: { slug: string; name: string } | null };

/* Changelog (public API owned by the changelog module). */
export type NewsEntry = {
  slug: string;
  title: string;
  html: string;
  excerpt: string;
  categories: string[];
  coverImageUrl: string | null;
  publishedAt: string;
};

export type RealtimeEvent = { type: string; [k: string]: unknown };

/* Status page (public API owned by the status module). */
export type ComponentStatus = "operational" | "degraded" | "partial_outage" | "major_outage" | "maintenance";
export type StatusIncident = {
  id: string;
  title: string;
  status: string;
  impact: "none" | "minor" | "major" | "critical" | "maintenance";
  isMaintenance: boolean;
  scheduledFor: string | null;
  scheduledUntil: string | null;
  createdAt: string;
  components: { id: string; name: string }[];
  updates: { id: string; status: string; body: string; createdAt: string }[];
};
export type StatusSummary = {
  status: ComponentStatus;
  activeIncidents: StatusIncident[];
  upcomingMaintenance: StatusIncident[];
};

/* Feedback boards (public API owned by the feedback module). */
export type FeedbackPost = {
  id: string;
  slug: string;
  title: string;
  voteCount: number;
  voted: boolean;
  status: { name: string; color: string } | null;
};
