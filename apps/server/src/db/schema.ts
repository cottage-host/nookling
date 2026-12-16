import {
  pgTable,
  text,
  timestamp,
  integer,
  boolean,
  jsonb,
  primaryKey,
  index,
  uniqueIndex,
  pgEnum,
  real,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => nanoid(16));
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/* ───────────────────────── Identity ───────────────────────── */

export const roleEnum = pgEnum("role", ["owner", "admin", "agent"]);

/** Team members: the people who answer conversations and run the workspace. */
export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash"),
  role: roleEnum("role").notNull().default("agent"),
  avatarUrl: text("avatar_url"),
  /** Away mode, as in Intercom: agent stops getting auto-assigned. */
  away: boolean("away").notNull().default(false),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/** Customers / visitors / end users. One row per person regardless of channel. */
export const contacts = pgTable(
  "contacts",
  {
    id: id(),
    /** Your app's user id, passed via the widget `user_id`. */
    externalId: text("external_id").unique(),
    email: text("email"),
    name: text("name"),
    avatarUrl: text("avatar_url"),
    /** lead = anonymous visitor, user = identified. */
    kind: text("kind", { enum: ["lead", "user"] }).notNull().default("lead"),
    /** Optional portal password (portal sign-up). Magic links work without one. */
    passwordHash: text("password_hash"),
    emailVerified: boolean("email_verified").notNull().default(false),
    attributes: jsonb("attributes").$type<Record<string, unknown>>().notNull().default({}),
    /** Browser/location info captured by the widget. */
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    lastSeenUrl: text("last_seen_url"),
    userAgent: text("user_agent"),
    blocked: boolean("blocked").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("contacts_email_idx").on(t.email)],
);

/**
 * Custom events a contact did, sent from the messenger (`Nookling("trackEvent", …)`) or the API,
 * like Intercom's events. They show on the contact and workflows can start from them.
 */
export const contactEvents = pgTable(
  "contact_events",
  {
    id: id(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    /** As sent, e.g. "export_failed". Matched without regard to case. */
    name: text("name").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    /** The page it happened on (messenger events). */
    url: text("url"),
    source: text("source", { enum: ["messenger", "api"] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("contact_events_contact_idx").on(t.contactId, t.createdAt), index("contact_events_name_idx").on(t.contactId, t.name, t.createdAt)],
);

/** Companies (accounts) that contacts belong to, as in Intercom. Set by the messenger, the API, CSV or the team. */
export const companies = pgTable(
  "companies",
  {
    id: id(),
    /** Your app's company id (the messenger's `company.id`). */
    externalId: text("external_id").unique(),
    name: text("name").notNull(),
    /** Website URL or bare domain, as given. */
    website: text("website"),
    plan: text("plan"),
    /** Monthly revenue from this company, in cents. */
    monthlySpend: integer("monthly_spend"),
    /** Number of employees. */
    size: integer("size"),
    customAttributes: jsonb("custom_attributes").$type<Record<string, unknown>>().notNull().default({}),
    /** When the company signed up in your app (messenger `company.created_at`). */
    remoteCreatedAt: timestamp("remote_created_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("companies_name_idx").on(t.name)],
);

/** Contact ↔ company. A contact can be in several companies; at most one link per contact is primary. */
export const companyContacts = pgTable(
  "company_contacts",
  {
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    isPrimary: boolean("is_primary").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.contactId] }), index("company_contacts_contact_idx").on(t.contactId)],
);

/** Login sessions for both team members (userId) and portal contacts (contactId). */
export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), // sha256 of the token
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

/**
 * Web push subscriptions for team members' devices (the installed admin app on a phone,
 * or a desktop browser). One row per browser endpoint.
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [index("push_subscriptions_user_idx").on(t.userId)],
);

/** OIDC single sign-on links: an IdP subject mapped to a team member (`team`) or a portal contact (`portal`). */
export const identities = pgTable(
  "identities",
  {
    id: id(),
    provider: text("provider", { enum: ["team", "portal"] }).notNull(),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    email: text("email"),
    createdAt: createdAt(),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("identities_provider_issuer_subject_idx").on(t.provider, t.issuer, t.subject),
    index("identities_user_idx").on(t.userId),
    index("identities_contact_idx").on(t.contactId),
  ],
);

/** One-time tokens: magic links, invites, password resets, email verification. */
export const tokens = pgTable("tokens", {
  id: text("id").primaryKey(), // sha256 of the token
  kind: text("kind", { enum: ["magic_link", "invite", "password_reset", "unsubscribe", "email_code", "portal_handoff"] }).notNull(),
  email: text("email").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/** Workspace-wide settings as a key/value store (branding, widget, email, portal …). */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updatedAt(),
});

/** Uploaded files (stored on the data volume). */
export const uploads = pgTable("uploads", {
  id: id(),
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull(),
  size: integer("size").notNull(),
  path: text("path").notNull(),
  createdAt: createdAt(),
});

/* ───────────────────────── Inbox ───────────────────────── */

export const conversationStatusEnum = pgEnum("conversation_status", ["open", "snoozed", "closed"]);
export const channelEnum = pgEnum("channel", ["chat", "email", "portal"]);

export const conversations = pgTable(
  "conversations",
  {
    id: id(),
    /** Human-friendly incrementing number, shown as #123. */
    number: integer("number").generatedAlwaysAsIdentity(),
    /** Null only on tracker tickets, which aren't about one customer. */
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    subject: text("subject"),
    channel: channelEnum("channel").notNull().default("chat"),
    status: conversationStatusEnum("status").notNull().default("open"),
    priority: boolean("priority").notNull().default(false),
    assigneeId: text("assignee_id").references(() => users.id, { onDelete: "set null" }),
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    /** For email threading: Message-ID of the first message. */
    emailThreadId: text("email_thread_id"),
    /** Team mailbox the contact wrote to, so email replies go out from (and come back to) that address. */
    mailboxId: text("mailbox_id").references(() => teamMailboxes.id, { onDelete: "set null" }),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
    lastMessagePreview: text("last_message_preview"),
    /** When the contact last read agent messages (read receipts). */
    contactLastReadAt: timestamp("contact_last_read_at", { withTimezone: true }),
    /** When any agent last read the conversation. */
    agentLastReadAt: timestamp("agent_last_read_at", { withTimezone: true }),
    /** Waiting on the team since … (null when last message is from the team). */
    waitingSince: timestamp("waiting_since", { withTimezone: true }),
    firstResponseAt: timestamp("first_response_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /** Conversation rating, as in Intercom (1–5). */
    rating: integer("rating"),
    ratingRemark: text("rating_remark"),
    /*
     * Tickets (Intercom-style): a ticket is a conversation with these fields set.
     * ticketTypeId is null for plain conversations. The ticket number is `number`.
     */
    ticketTypeId: text("ticket_type_id").references(() => ticketTypes.id, { onDelete: "set null" }),
    /**
     * Copied from the type when the ticket is created. Back-office tickets are never shown to the
     * contact; tracker tickets have no contact and link to many conversations (trackerLinks).
     */
    ticketCategory: text("ticket_category", { enum: ["customer", "back_office", "tracker"] }),
    ticketState: text("ticket_state", { enum: ["submitted", "in_progress", "waiting_on_customer", "resolved"] }),
    ticketTitle: text("ticket_title"),
    /** Values keyed by the ticket type's attribute ids. */
    ticketAttributes: jsonb("ticket_attributes").$type<Record<string, unknown>>(),
    ticketCreatedAt: timestamp("ticket_created_at", { withTimezone: true }),
    /** Back-office ticket → the customer conversation it was created from. */
    linkedConversationId: text("linked_conversation_id"),
    /** Teammate who started this conversation/ticket from the inbox ("Created by you"). */
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /** Team inbox this conversation is assigned to (independent of the teammate assignee, as in Intercom). */
    teamAssigneeId: text("team_assignee_id").references(() => teams.id, { onDelete: "set null" }),
    /** Marked as spam: hidden from every inbox view except Spam, no notifications. */
    spam: boolean("spam").notNull().default(false),
    /**
     * The AI agent's part in this conversation: answering, handed to the team, or resolved by
     * the customer's say-so. Null when it never took part.
     */
    aiState: text("ai_state", { enum: ["active", "handed_off", "resolved"] }),
    /** Answers the AI agent has sent here (it hands off after settings.ai.agent.maxReplies). */
    aiReplies: integer("ai_replies").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("conversations_status_idx").on(t.status, t.lastMessageAt),
    index("conversations_contact_idx").on(t.contactId),
    index("conversations_assignee_idx").on(t.assigneeId),
    index("conversations_ticket_idx").on(t.ticketState, t.lastMessageAt),
    index("conversations_linked_idx").on(t.linkedConversationId),
    index("conversations_team_idx").on(t.teamAssigneeId),
    index("conversations_created_by_idx").on(t.createdByUserId),
  ],
);

/** Teams (Intercom-style): each team gets its own inbox. */
export const teams = pgTable("teams", {
  id: id(),
  name: text("name").notNull(),
  /** An emoji. */
  icon: text("icon").notNull().default("👥"),
  /** Round-robin new conversations in this team inbox to available (not away) members. */
  roundRobin: boolean("round_robin").notNull().default(false),
  /** Last member picked by round-robin (the next pick starts after them). */
  lastAssignedUserId: text("last_assigned_user_id"),
  createdAt: createdAt(),
});

/**
 * A team's own email address: IMAP to receive, and optionally its own SMTP server to send
 * (otherwise the system SMTP server sends, with Reply-To set to this address). Passwords are
 * encrypted with SECRET_KEY (lib/crypto encryptSecret).
 */
export const teamMailboxes = pgTable("team_mailboxes", {
  id: id(),
  teamId: text("team_id")
    .notNull()
    .unique()
    .references(() => teams.id, { onDelete: "cascade" }),
  /** Lowercase, e.g. billing@acme.com. */
  address: text("address").notNull().unique(),
  /** Sender name; falls back to the workspace's email sender name. */
  fromName: text("from_name"),
  imapEnabled: boolean("imap_enabled").notNull().default(true),
  imapHost: text("imap_host"),
  imapPort: integer("imap_port").notNull().default(993),
  imapSecure: boolean("imap_secure").notNull().default(true),
  imapUser: text("imap_user"),
  imapPass: text("imap_pass"),
  imapFolder: text("imap_folder").notNull().default("INBOX"),
  imapCheckedAt: timestamp("imap_checked_at", { withTimezone: true }),
  imapError: text("imap_error"),
  /** Null host: send through the system SMTP server. */
  smtpHost: text("smtp_host"),
  smtpPort: integer("smtp_port").notNull().default(587),
  smtpSecure: boolean("smtp_secure").notNull().default(false),
  smtpUser: text("smtp_user"),
  smtpPass: text("smtp_pass"),
  smtpError: text("smtp_error"),
  /** When an admin last saved the settings (status writes leave it alone): connections restart when it changes. */
  configuredAt: timestamp("configured_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
});

export const teamMembers = pgTable(
  "team_members",
  {
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.userId] }), index("team_members_user_idx").on(t.userId)],
);

export type TicketAttributeDef = {
  id: string;
  name: string;
  type: "text" | "long_text" | "number" | "list" | "boolean" | "date";
  /** Choices for type "list". */
  options?: string[];
  required: boolean;
  /** Shown to the customer in the messenger. */
  visibleToCustomer: boolean;
  /** Customer fills it in when creating the ticket (implies visible). */
  customerCanEdit: boolean;
};

/** One ticket state's wording on a ticket type (defaults in services/conversations.ts). */
export type TicketStateLabel = {
  /** What the team sees. */
  label: string;
  /** What the customer sees in the messenger and in emails (customer tickets). */
  customerLabel: string;
  /** Email the customer when their ticket moves to this state (customer tickets). */
  notify: boolean;
};

/** Ticket types configured in Settings → Ticket types. */
export const ticketTypes = pgTable("ticket_types", {
  id: id(),
  name: text("name").notNull(),
  /** An emoji. */
  icon: text("icon").notNull().default("🎫"),
  description: text("description"),
  category: text("category", { enum: ["customer", "back_office", "tracker"] }).notNull().default("customer"),
  /** Customers can open this ticket type themselves from the messenger. */
  customerCanCreate: boolean("customer_can_create").notNull().default(false),
  attributes: jsonb("attributes").$type<TicketAttributeDef[]>().notNull().default([]),
  /** Custom wording per state; missing states use the defaults. */
  states: jsonb("states").$type<Partial<Record<"submitted" | "in_progress" | "waiting_on_customer" | "resolved", TicketStateLabel>>>(),
  /** Archived types can't be used for new tickets; existing tickets keep them. */
  archived: boolean("archived").notNull().default(false),
  position: integer("position").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Tracker tickets ↔ the conversations and customer tickets they cover (one issue, many customers).
 * A conversation can be linked to several trackers.
 */
export const trackerLinks = pgTable(
  "tracker_links",
  {
    trackerId: text("tracker_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.trackerId, t.conversationId] }), index("tracker_links_conversation_idx").on(t.conversationId)],
);

export const messageAuthorEnum = pgEnum("message_author", ["contact", "agent", "system", "bot"]);

export const messages = pgTable(
  "messages",
  {
    id: id(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    authorType: messageAuthorEnum("author_type").notNull(),
    authorUserId: text("author_user_id").references(() => users.id, { onDelete: "set null" }),
    authorContactId: text("author_contact_id").references(() => contacts.id, { onDelete: "set null" }),
    /** Markdown body. For email, the plain-text-ish body with quotes stripped. */
    body: text("body").notNull(),
    /** Internal note visible only to the team. */
    isNote: boolean("is_note").notNull().default(false),
    attachments: jsonb("attachments")
      .$type<{ id: string; filename: string; contentType: string; size: number }[]>()
      .notNull()
      .default([]),
    /** Email Message-ID for threading, if this message came from or went to email. */
    emailMessageId: text("email_message_id"),
    /** For system messages: structured event (assigned, closed …). */
    event: jsonb("event").$type<Record<string, unknown>>(),
    /** Set when the message was emailed to the contact (offline follow-up). */
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    /** Up to 4 reply buttons the contact can tap (agent messages). */
    quickReplies: jsonb("quick_replies").$type<string[]>(),
    /** Written by the AI agent (a "bot" message shown with the agent's name and avatar). */
    ai: boolean("ai").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index("messages_conversation_idx").on(t.conversationId, t.createdAt),
    index("messages_email_id_idx").on(t.emailMessageId),
  ],
);

export const tags = pgTable("tags", {
  id: id(),
  name: text("name").notNull().unique(),
  color: text("color").notNull().default("#64748b"),
  createdAt: createdAt(),
});

export const conversationTags = pgTable(
  "conversation_tags",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.conversationId, t.tagId] })],
);

/** Saved replies / macros. */
export const savedReplies = pgTable("saved_replies", {
  id: id(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  createdAt: createdAt(),
});

/* ───────────────────────── Help center ───────────────────────── */

export const helpCollections = pgTable("help_collections", {
  id: id(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  icon: text("icon"),
  parentId: text("parent_id"),
  position: integer("position").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const articleStatusEnum = pgEnum("article_status", ["draft", "published"]);

export const helpArticles = pgTable(
  "help_articles",
  {
    id: id(),
    slug: text("slug").notNull().unique(),
    collectionId: text("collection_id").references(() => helpCollections.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    description: text("description"),
    body: text("body").notNull().default(""),
    status: articleStatusEnum("status").notNull().default("draft"),
    authorId: text("author_id").references(() => users.id, { onDelete: "set null" }),
    position: integer("position").notNull().default(0),
    views: integer("views").notNull().default(0),
    /** The AI agent and Copilot may use this article (when published). */
    aiEnabled: boolean("ai_enabled").notNull().default(true),
    /** Intercom-style reactions: 😞 😐 😃 */
    reactionsSad: integer("reactions_sad").notNull().default(0),
    reactionsNeutral: integer("reactions_neutral").notNull().default(0),
    reactionsHappy: integer("reactions_happy").notNull().default(0),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("help_articles_collection_idx").on(t.collectionId, t.position)],
);

/* ───────────────────────── Feedback boards ───────────────────────── */

export const boards = pgTable("boards", {
  id: id(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  /** Hidden boards are only visible to the team. */
  isPrivate: boolean("is_private").notNull().default(false),
  /** Allow anonymous submissions without sign in. */
  allowAnonymous: boolean("allow_anonymous").notNull().default(false),
  position: integer("position").notNull().default(0),
  createdAt: createdAt(),
});

/** Post statuses are configurable, like Featurebase. */
export const postStatuses = pgTable("post_statuses", {
  id: id(),
  name: text("name").notNull(),
  color: text("color").notNull(),
  /** Which roadmap column (if any) this status shows in. */
  category: text("category", { enum: ["open", "active", "done", "closed"] }).notNull(),
  showOnRoadmap: boolean("show_on_roadmap").notNull().default(true),
  isDefault: boolean("is_default").notNull().default(false),
  position: integer("position").notNull().default(0),
});

export const posts = pgTable(
  "posts",
  {
    id: id(),
    number: integer("number").generatedAlwaysAsIdentity(),
    slug: text("slug").notNull(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    statusId: text("status_id").references(() => postStatuses.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    authorContactId: text("author_contact_id").references(() => contacts.id, { onDelete: "set null" }),
    authorUserId: text("author_user_id").references(() => users.id, { onDelete: "set null" }),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
    voteCount: integer("vote_count").notNull().default(0),
    commentCount: integer("comment_count").notNull().default(0),
    eta: timestamp("eta", { withTimezone: true }),
    pinned: boolean("pinned").notNull().default(false),
    /** Awaiting moderation (when the board requires approval). */
    approved: boolean("approved").notNull().default(true),
    mergedIntoId: text("merged_into_id"),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    /** Linked conversation that spawned this post (from inbox). */
    sourceConversationId: text("source_conversation_id"),
    /** Manual order within a roadmap column (admin roadmap board); ascending. */
    roadmapPosition: integer("roadmap_position").notNull().default(0),
    /** Votes carried over from another tool by a CSV import without voter identities; included in voteCount. */
    importedVoteCount: integer("imported_vote_count").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("posts_board_idx").on(t.boardId), uniqueIndex("posts_slug_idx").on(t.slug)],
);

export const postVotes = pgTable(
  "post_votes",
  {
    postId: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.postId, t.contactId] })],
);

/** Contacts get notified about status changes/comments on posts they follow. */
export const postSubscriptions = pgTable(
  "post_subscriptions",
  {
    postId: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.postId, t.contactId] })],
);

export const postComments = pgTable(
  "post_comments",
  {
    id: id(),
    postId: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    parentId: text("parent_id"),
    authorContactId: text("author_contact_id").references(() => contacts.id, { onDelete: "set null" }),
    authorUserId: text("author_user_id").references(() => users.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    /** Internal comments are visible to the team only. */
    isInternal: boolean("is_internal").notNull().default(false),
    /** Status-change marker comment ("Marked as Planned"). */
    statusChangeId: text("status_change_id"),
    pinned: boolean("pinned").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("post_comments_post_idx").on(t.postId, t.createdAt)],
);

/** In-portal notifications for contacts (the bell in the portal header). */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    /** e.g. post_status, post_comment, post_merged, changelog */
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    /** Path (e.g. /p/dark-mode) or absolute URL. */
    url: text("url"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("notifications_contact_idx").on(t.contactId, t.createdAt)],
);

/* ───────────────────────── Changelog ───────────────────────── */

export const changelogEntries = pgTable("changelog_entries", {
  id: id(),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  coverImageUrl: text("cover_image_url"),
  /** e.g. ["new", "improved", "fixed"] */
  categories: jsonb("categories").$type<string[]>().notNull().default([]),
  status: articleStatusEnum("status").notNull().default("draft"),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  authorId: text("author_id").references(() => users.id, { onDelete: "set null" }),
  /** Feedback posts shipped in this release. */
  linkedPostIds: jsonb("linked_post_ids").$type<string[]>().notNull().default([]),
  /** Was the release emailed to subscribers? */
  notifiedAt: timestamp("notified_at", { withTimezone: true }),
  /** Email subscribers + linked-post voters when this entry goes live (now or at its scheduled time). */
  notify: boolean("notify").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const changelogReactions = pgTable(
  "changelog_reactions",
  {
    entryId: text("entry_id")
      .notNull()
      .references(() => changelogEntries.id, { onDelete: "cascade" }),
    /** Contact id, or an anonymous browser key. */
    reactorKey: text("reactor_key").notNull(),
    emoji: text("emoji").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.entryId, t.reactorKey, t.emoji] })],
);

/** Email subscribers for changelog + status updates. */
export const subscribers = pgTable(
  "subscribers",
  {
    id: id(),
    email: text("email").notNull(),
    topic: text("topic", { enum: ["changelog", "status"] }).notNull(),
    confirmed: boolean("confirmed").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("subscribers_email_topic_idx").on(t.email, t.topic)],
);

/**
 * Addresses that unsubscribed themselves (the link in an email). The API's subscribe and sync skip
 * them, so syncing a user list can't override someone opting out; signing up again on the page and
 * confirming lifts it.
 */
export const subscriberSuppressions = pgTable(
  "subscriber_suppressions",
  {
    id: id(),
    email: text("email").notNull(),
    topic: text("topic", { enum: ["changelog", "status"] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("subscriber_suppressions_email_topic_idx").on(t.email, t.topic)],
);

/* ───────────────────────── Status page ───────────────────────── */

export const componentStatusEnum = pgEnum("component_status", [
  "operational",
  "degraded",
  "partial_outage",
  "major_outage",
  "maintenance",
]);

export const statusComponents = pgTable("status_components", {
  id: id(),
  name: text("name").notNull(),
  description: text("description"),
  groupName: text("group_name"),
  position: integer("position").notNull().default(0),
  status: componentStatusEnum("status").notNull().default("operational"),
  /** Automated HTTP monitor. */
  monitorUrl: text("monitor_url"),
  monitorMethod: text("monitor_method").notNull().default("GET"),
  monitorExpectedStatus: integer("monitor_expected_status").notNull().default(200),
  monitorIntervalSeconds: integer("monitor_interval_seconds").notNull().default(60),
  monitorTimeoutMs: integer("monitor_timeout_ms").notNull().default(10000),
  /** Keyword that must be present in the response body. */
  monitorKeyword: text("monitor_keyword"),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  /** Consecutive failures — status flips after 2 to avoid flapping. */
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  showUptime: boolean("show_uptime").notNull().default(true),
  createdAt: createdAt(),
});

/** Individual monitor checks (raw, pruned after 90 days). */
export const statusChecks = pgTable(
  "status_checks",
  {
    id: id(),
    componentId: text("component_id")
      .notNull()
      .references(() => statusComponents.id, { onDelete: "cascade" }),
    ok: boolean("ok").notNull(),
    latencyMs: integer("latency_ms"),
    statusCode: integer("status_code"),
    error: text("error"),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("status_checks_component_idx").on(t.componentId, t.checkedAt)],
);

/** Daily rollup used for the 90-day uptime bars. */
export const statusDaily = pgTable(
  "status_daily",
  {
    componentId: text("component_id")
      .notNull()
      .references(() => statusComponents.id, { onDelete: "cascade" }),
    day: text("day").notNull(), // YYYY-MM-DD (UTC)
    totalChecks: integer("total_checks").notNull().default(0),
    failedChecks: integer("failed_checks").notNull().default(0),
    /** Minutes of downtime from incidents (worst impact). */
    worstStatus: componentStatusEnum("worst_status").notNull().default("operational"),
    avgLatencyMs: real("avg_latency_ms"),
  },
  (t) => [primaryKey({ columns: [t.componentId, t.day] })],
);

export const incidentStatusEnum = pgEnum("incident_status", [
  "investigating",
  "identified",
  "monitoring",
  "resolved",
  "scheduled",
  "in_progress",
  "completed",
]);
export const incidentImpactEnum = pgEnum("incident_impact", ["none", "minor", "major", "critical", "maintenance"]);

export const incidents = pgTable("incidents", {
  id: id(),
  title: text("title").notNull(),
  status: incidentStatusEnum("status").notNull().default("investigating"),
  impact: incidentImpactEnum("impact").notNull().default("minor"),
  /** Scheduled maintenance window. */
  isMaintenance: boolean("is_maintenance").notNull().default(false),
  scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
  scheduledUntil: timestamp("scheduled_until", { withTimezone: true }),
  /** Created automatically by a monitor. */
  automated: boolean("automated").notNull().default(false),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const incidentUpdates = pgTable("incident_updates", {
  id: id(),
  incidentId: text("incident_id")
    .notNull()
    .references(() => incidents.id, { onDelete: "cascade" }),
  status: incidentStatusEnum("status").notNull(),
  body: text("body").notNull(),
  authorId: text("author_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

export const incidentComponents = pgTable(
  "incident_components",
  {
    incidentId: text("incident_id")
      .notNull()
      .references(() => incidents.id, { onDelete: "cascade" }),
    componentId: text("component_id")
      .notNull()
      .references(() => statusComponents.id, { onDelete: "cascade" }),
    status: componentStatusEnum("status").notNull(),
  },
  (t) => [primaryKey({ columns: [t.incidentId, t.componentId] })],
);

/* ───────────────────────── Outbound email queue ───────────────────────── */

export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: id(),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    html: text("html").notNull(),
    text: text("text").notNull(),
    headers: jsonb("headers").$type<Record<string, string>>().notNull().default({}),
    /** Message-ID we set so replies thread back. */
    messageId: text("message_id"),
    /** Team mailbox to send from; null for system email (notifications, sign-in links). */
    mailboxId: text("mailbox_id").references(() => teamMailboxes.id, { onDelete: "set null" }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    sendAfter: timestamp("send_after", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("email_outbox_pending_idx").on(t.sentAt, t.sendAfter)],
);

/* ───────────────────────── Imports ───────────────────────── */

export type ImportRowError = { row: number; message: string };

/** CSV imports (Settings → Import & export). The uploaded file lives in DATA_DIR/imports/<id>.csv. */
export const importJobs = pgTable(
  "import_jobs",
  {
    id: id(),
    /** contacts | posts | articles | changelog | conversations */
    type: text("type").notNull(),
    filename: text("filename").notNull(),
    /** pending = uploaded, waiting for a confirmed mapping. */
    status: text("status", { enum: ["pending", "queued", "running", "done", "failed", "cancelled"] }).notNull().default("pending"),
    /** Was the last run a dry run (nothing saved)? */
    dryRun: boolean("dry_run").notNull().default(false),
    headers: jsonb("headers").$type<string[]>().notNull().default([]),
    /** Target field → CSV header. */
    mapping: jsonb("mapping").$type<Record<string, string>>().notNull().default({}),
    options: jsonb("options").$type<Record<string, unknown>>().notNull().default({}),
    totalRows: integer("total_rows").notNull().default(0),
    processedRows: integer("processed_rows").notNull().default(0),
    created: integer("created").notNull().default(0),
    updated: integer("updated").notNull().default(0),
    skipped: integer("skipped").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    /** Per-row errors (capped). */
    errors: jsonb("errors").$type<ImportRowError[]>().notNull().default([]),
    /** Fatal error that stopped the job. */
    error: text("error"),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("import_jobs_created_idx").on(t.createdAt)],
);

/** Source id (from the other tool) → Nookling record, so re-importing the same file updates or skips instead of duplicating. */
export const importRecords = pgTable(
  "import_records",
  {
    /** contacts | posts | articles | changelog | conversations */
    type: text("type").notNull(),
    sourceId: text("source_id").notNull(),
    targetId: text("target_id").notNull(),
    jobId: text("job_id"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.type, t.sourceId] })],
);

/* ───────────────────────── Developers: API keys + webhooks ───────────────────────── */

/** REST API keys (`Authorization: Bearer nk_live_…`). Only the sha256 of the key is stored. */
export const apiKeys = pgTable("api_keys", {
  id: id(),
  name: text("name").notNull(),
  /** Visible start of the key (e.g. "nk_live_AbC1"), so admins can tell keys apart. */
  prefix: text("prefix").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  scope: text("scope", { enum: ["read", "read_write"] }).notNull().default("read"),
  createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/** Outgoing webhook endpoints. `events` holds event types, or ["*"] for all. */
export const webhookEndpoints = pgTable("webhook_endpoints", {
  id: id(),
  url: text("url").notNull(),
  description: text("description"),
  events: jsonb("events").$type<string[]>().notNull().default(["*"]),
  active: boolean("active").notNull().default(true),
  /** HMAC-SHA256 signing secret (whsec_…). Kept in plain text: it's needed to sign. */
  secret: text("secret").notNull(),
  /** Failed attempts in a row; reset on success. The endpoint is disabled at 50. */
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  /** Set when the endpoint was switched off automatically. */
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  disabledReason: text("disabled_reason"),
  createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** One event sent (or to be sent) to one endpoint, with its latest attempt. */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: id(),
    endpointId: text("endpoint_id")
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: "cascade" }),
    /** Event id (evt_…), the same across endpoints and resends. */
    eventId: text("event_id").notNull(),
    event: text("event").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status", { enum: ["pending", "succeeded", "failed"] }).notNull().default("pending"),
    statusCode: integer("status_code"),
    /** First 2 KB of the response body. */
    responseBody: text("response_body"),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    /** Next try; null once the delivery succeeded or gave up. */
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    createdAt: createdAt(),
  },
  (t) => [
    index("webhook_deliveries_endpoint_idx").on(t.endpointId, t.createdAt),
    index("webhook_deliveries_due_idx").on(t.status, t.nextAttemptAt),
  ],
);

/* ───────────────────────── Integrations: Slack ───────────────────────── */

/**
 * The install's own Slack app (one row, id "default"). Admins create the app from
 * a generated manifest, paste its credentials, then install it with OAuth v2.
 * Secrets and the bot token never leave the server.
 */
export const slackInstallation = pgTable("slack_installation", {
  id: text("id").primaryKey().default("default"),
  clientId: text("client_id").notNull().default(""),
  clientSecret: text("client_secret").notNull().default(""),
  signingSecret: text("signing_secret").notNull().default(""),
  /** xoxb-… bot token from oauth.v2.access; null until installed. */
  botToken: text("bot_token"),
  botUserId: text("bot_user_id"),
  appId: text("app_id"),
  teamId: text("team_id"),
  teamName: text("team_name"),
  scopes: text("scopes"),
  installedById: text("installed_by_id").references(() => users.id, { onDelete: "set null" }),
  installedAt: timestamp("installed_at", { withTimezone: true }),
  /** Event kind (conversation, ticket, post, comment, incident, changelog) → channel. */
  channels: jsonb("channels").$type<Record<string, { id: string; name: string }>>().notNull().default({}),
  lastError: text("last_error"),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  updatedAt: updatedAt(),
});

/**
 * Slack messages Nookling posted that later activity threads under:
 * conversation → its "New conversation" message (replies sync both ways),
 * incident → its "Incident" message (updates are posted in the thread).
 */
export const slackMessages = pgTable(
  "slack_messages",
  {
    id: id(),
    kind: text("kind", { enum: ["conversation", "incident"] }).notNull(),
    objectId: text("object_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text("ts").notNull(),
    /** For conversations: the message shown in the root post (not repeated in the thread). */
    firstMessageId: text("first_message_id"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("slack_messages_object_idx").on(t.kind, t.objectId), uniqueIndex("slack_messages_ts_idx").on(t.channelId, t.ts)],
);

/* ───────────────────────── Issue tracker links (GitHub, Linear) ───────────────────────── */

/** A feedback post or a conversation/ticket linked to an engineering issue. One row per (issue, target). */
export const issueLinks = pgTable(
  "issue_links",
  {
    id: id(),
    provider: text("provider", { enum: ["github", "linear"] }).notNull(),
    /** Provider's stable id (GitHub issue id, Linear issue UUID). */
    externalId: text("external_id").notNull(),
    /** Human key: `owner/repo#45` or `ENG-123`. */
    key: text("key").notNull(),
    title: text("title").notNull(),
    url: text("url").notNull(),
    /** Normalized state; the provider's own label is in stateName. */
    state: text("state", { enum: ["open", "in_progress", "completed", "canceled"] }).notNull().default("open"),
    stateName: text("state_name"),
    postId: text("post_id").references(() => posts.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id").references(() => conversations.id, { onDelete: "cascade" }),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("issue_links_external_idx").on(t.provider, t.externalId),
    uniqueIndex("issue_links_post_uq").on(t.provider, t.externalId, t.postId),
    uniqueIndex("issue_links_conversation_uq").on(t.provider, t.externalId, t.conversationId),
    index("issue_links_post_idx").on(t.postId),
    index("issue_links_conversation_idx").on(t.conversationId),
  ],
);

/* ───────────────────────── Custom domains ───────────────────────── */

/** Customer-facing hostnames (help.acme.com → help center, …). See lib/domains.ts. */
export const customDomains = pgTable("custom_domains", {
  id: id(),
  /** Lowercase hostname without port, e.g. `help.acme.com`. */
  hostname: text("hostname").notNull().unique(),
  area: text("area", { enum: ["help", "portal", "status", "changelog", "roadmap"] }).notNull(),
  status: text("status", { enum: ["pending", "verified", "misconfigured"] }).notNull().default("pending"),
  /** Result of the last "Check DNS": what the resolver and the HTTP probe found. */
  lastCheck: jsonb("last_check").$type<Record<string, unknown>>(),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/* ───────────────────────── Workflows ───────────────────────── */

/**
 * Automations, as in Intercom's Workflows: a trigger, conditions and a tree of steps.
 * `definition` is what the builder edits; `liveDefinition` is what runs, copied over when the
 * workflow is set live or its changes are published, so editing never disturbs live runs.
 * Workflow definitions are validated by services/workflows/definition.ts.
 */
export const workflows = pgTable(
  "workflows",
  {
    id: id(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /** Trigger type, copied from the definition for listing and lookups. */
    trigger: text("trigger").notNull(),
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    liveDefinition: jsonb("live_definition").$type<Record<string, unknown>>(),
    status: text("status", { enum: ["draft", "live", "paused"] }).notNull().default("draft"),
    /** Order among workflows with the same trigger: lower runs first (decides which customer-facing one wins). */
    position: integer("position").notNull().default(0),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    updatedById: text("updated_by_id").references(() => users.id, { onDelete: "set null" }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("workflows_trigger_idx").on(t.trigger, t.status, t.position)],
);

/** One run of a workflow for one subject (a conversation, post, incident, …). */
export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: id(),
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    trigger: text("trigger").notNull(),
    /** The live definition the run started with: later edits don't change a run under way. */
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    /** Ids of the objects the run is about: conversationId, contactId, postId, entryId, incidentId, … */
    subject: jsonb("subject").$type<Record<string, string | null>>().notNull().default({}),
    conversationId: text("conversation_id"),
    /** Values collected along the way (a customer's reply, the button they picked). */
    vars: jsonb("vars").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status", { enum: ["running", "waiting", "completed", "stopped", "failed"] }).notNull().default("running"),
    /** Path of the step to resume at (indexes into steps, branches and buttons). */
    cursor: jsonb("cursor").$type<number[]>(),
    waitingFor: text("waiting_for", { enum: ["time", "reply"] }),
    resumeAt: timestamp("resume_at", { withTimezone: true }),
    /** What each step did, for the run log. */
    log: jsonb("log").$type<{ at: string; stepId: string | null; type: string; ok: boolean; note: string }[]>().notNull().default([]),
    error: text("error"),
    /** Stops a time-based trigger firing twice for the same moment (e.g. the same unanswered reply). */
    dedupeKey: text("dedupe_key"),
    /** Run that started this one with "Run another workflow". */
    parentRunId: text("parent_run_id"),
    startedAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("workflow_runs_workflow_idx").on(t.workflowId, t.startedAt),
    index("workflow_runs_waiting_idx").on(t.status, t.resumeAt),
    index("workflow_runs_conversation_idx").on(t.conversationId, t.status),
    uniqueIndex("workflow_runs_dedupe_idx").on(t.workflowId, t.dedupeKey),
  ],
);

/* ───────────────────────── AI ───────────────────────── */

/** Knowledge for the AI agent and Copilot that isn't a public help article (Libredesk-style snippets). */
export const aiSnippets = pgTable("ai_snippets", {
  id: id(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
