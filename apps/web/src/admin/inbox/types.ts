/* Shapes returned by /api/inbox and /api/contacts (see apps/server/src/routes/inbox.ts). */

export type View = "mine" | "unassigned" | "all" | "mentions" | "tickets" | "my-tickets" | "trackers" | "created" | "spam" | "team";
export type Status = "open" | "snoozed" | "closed";
export type Sort = "newest" | "oldest" | "waiting" | "priority";
export type Channel = "chat" | "email" | "portal";

export type Tag = { id: string; name: string; color: string };
export type TagWithCount = Tag & { createdAt: string; count: number };
export type SavedReply = { id: string; title: string; body: string; createdAt: string };
export type Person = { id: string; name: string; avatarUrl: string | null };

export type ConversationItem = {
  id: string;
  number: number;
  subject: string | null;
  channel: Channel;
  status: Status;
  priority: boolean;
  assigneeId: string | null;
  snoozedUntil: string | null;
  preview: string | null;
  lastMessageAt: string;
  waitingSince: string | null;
  createdAt: string;
  closedAt: string | null;
  ticket: TicketInfo | null;
  teamAssigneeId: string | null;
  createdByUserId: string | null;
  spam: boolean;
  /** The AI agent's part: answering, handed to the team, or resolved. */
  aiState?: "active" | "handed_off" | "resolved" | null;
};

export type TicketState = "submitted" | "in_progress" | "waiting_on_customer" | "resolved";
export type TicketCategory = "customer" | "back_office" | "tracker";
/** A state's wording on a ticket type (Settings → Ticket types). */
export type TicketStateLabel = { label: string; customerLabel: string; notify: boolean };
export type TicketAttributeType = "text" | "long_text" | "number" | "list" | "boolean" | "date";
export type TicketAttributeDef = {
  id: string;
  name: string;
  type: TicketAttributeType;
  options?: string[];
  required: boolean;
  visibleToCustomer: boolean;
  customerCanEdit: boolean;
};
export type TicketType = {
  id: string;
  name: string;
  icon: string;
  description: string | null;
  category: TicketCategory;
  customerCanCreate: boolean;
  attributes: TicketAttributeDef[];
  /** Every state's wording, defaults filled in. */
  states: Record<TicketState, TicketStateLabel>;
  archived: boolean;
  position: number;
  ticketCount?: number;
};
export type TicketInfo = {
  typeId: string | null;
  type: { id: string; name: string; icon: string; category: TicketCategory } | null;
  category: TicketCategory;
  state: TicketState;
  /** The state's name for the team, as the ticket's type words it. */
  stateLabel: string;
  title: string;
  attributes: Record<string, unknown>;
  createdAt: string;
  linkedConversationId: string | null;
};

export type ListItem = ConversationItem & {
  unread: boolean;
  /** Null on tracker tickets, which aren't about one customer. */
  contact: { id: string; name: string | null; email: string | null; avatarUrl: string | null; kind: "lead" | "user"; displayName: string } | null;
  assignee: Person | null;
  tags: Tag[];
};

export type ListPage = { conversations: ListItem[]; nextCursor: string | null };

export type Counts = {
  mine: number;
  unassigned: number;
  all: number;
  mentions: number;
  created: number;
  spam: number;
  teams: Record<string, number>;
  waiting: number;
  unread: number;
  tags: Record<string, number>;
  tickets: { all: number; mine: number; trackers: number; states: Partial<Record<TicketState, number>> };
};

export type Attachment = { id: string; filename: string; contentType: string; size: number; url: string };

export type Message = {
  id: string;
  conversationId: string;
  body: string;
  isNote: boolean;
  attachments: Attachment[];
  event: (Record<string, unknown> & { kind?: string; until?: string | null; actorName?: string | null; assigneeName?: string | null }) | null;
  createdAt: string;
  author: { type: "contact" | "agent" | "system" | "bot"; id: string | null; name: string; avatarUrl: string | null; /** The AI agent. */ ai?: boolean };
  channel?: "email" | null;
  quickReplies?: string[] | null;
};

export type ContactFull = {
  id: string;
  externalId: string | null;
  email: string | null;
  name: string | null;
  displayName: string;
  avatarUrl: string | null;
  kind: "lead" | "user";
  emailVerified: boolean;
  attributes: Record<string, unknown>;
  lastSeenAt: string | null;
  lastSeenUrl: string | null;
  userAgent: string | null;
  blocked: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ConversationDetail = {
  conversation: ConversationItem & { contactLastReadAt: string | null; agentLastReadAt: string | null; firstResponseAt: string | null; rating: number | null; ratingRemark: string | null };
  /** Null on tracker tickets. */
  contact: ContactFull | null;
  assignee: Person | null;
  team: TeamRef | null;
  messages: Message[];
  tags: Tag[];
  otherConversations: ConversationItem[];
  contactLastReadAt: string | null;
  ticketType: TicketType | null;
  linkedConversation: ConversationItem | null;
  linkedTickets: ConversationItem[];
  /** Tracker tickets: the conversations and customer tickets linked to it. */
  trackerLinks: (ConversationItem & { contact: { id: string; displayName: string; avatarUrl: string | null; email: string | null } | null })[];
  /** Other conversations: the trackers they're linked to. */
  trackers: ConversationItem[];
};

export type TeamMember = { id: string; name: string; email: string; role: "owner" | "admin" | "agent"; avatarUrl: string | null; away: boolean };

export type TeamRef = { id: string; name: string; icon: string };
export type Team = TeamRef & {
  roundRobin: boolean;
  createdAt: string;
  openCount: number;
  members: (Person & { away: boolean })[];
  /** The team's own email address, if it has one; `problem` when receiving or sending is failing. */
  email: { address: string; problem: boolean } | null;
};
