/**
 * What the workflow builder offers: triggers, the data conditions can test, and the steps.
 * This is metadata only (sent to the builder as-is); behaviour lives in context.ts
 * (reading fields), engine.ts (triggers) and actions.ts (steps).
 *
 * Intercom's Workflows only know conversations and tickets. Nookling's also start from
 * contacts, feedback posts, changelog entries and the status page, and steps can reach
 * across modules (e.g. a conversation becomes a feedback post; a changelog entry ships the
 * posts it's linked to).
 */

/** The objects a run can be about. A trigger provides some; steps and fields need some. */
export const OBJECTS = ["conversation", "contact", "message", "post", "comment", "entry", "incident", "component", "event", "page"] as const;
export type Obj = (typeof OBJECTS)[number];

/** Lists the builder fills option pickers from (sent with the catalog). */
export type Source = "users" | "teams" | "tags" | "ticketTypes" | "boards" | "postStatuses" | "components" | "workflows" | "slackChannels";

export type Option = { value: string; label: string };

export type ParamMeta = {
  key: string;
  label: string;
  kind: "text" | "markdown" | "number" | "minutes" | "select" | "multiselect" | "bool" | "url" | "email";
  options?: Option[];
  source?: Source;
  required?: boolean;
  placeholder?: string;
  help?: string;
  default?: unknown;
  /** Only shown (and only required) when another param has this value. */
  showIf?: { key: string; equals: unknown };
};

export type TriggerMeta = {
  type: string;
  group: TriggerGroup;
  label: string;
  description: string;
  provides: Obj[];
  config?: ParamMeta[];
};

export type FieldType = "text" | "number" | "enum" | "bool" | "set" | "attribute";
export type FieldMeta = {
  key: string;
  label: string;
  group: string;
  type: FieldType;
  /** Objects the run must have for this field to mean anything. */
  needs: Obj[];
  options?: Option[];
  source?: Source;
  /** Shown under the picker, e.g. what a time is measured in. */
  hint?: string;
  /** The rule names something first (an attribute, an event): the builder asks for it. */
  keyed?: { label: string; placeholder: string };
};

export type ActionMeta = {
  type: string;
  label: string;
  group: "Messages" | "Conversation" | "Tickets" | "People" | "Feedback" | "Changelog" | "Notify" | "Flow";
  description: string;
  needs: Obj[];
  params: ParamMeta[];
  /** Writes to the customer: only the first matching customer-facing workflow runs for an event. */
  customerFacing?: boolean;
  /** Ends a path: the workflow continues inside one of this step's own paths. */
  structure?: "branches" | "buttons";
  /** Objects the step creates, which the steps after it can use. */
  provides?: Obj[];
  /** Left out of the step menu (its feature is off); steps already placed still show. */
  hidden?: boolean;
};

export const TRIGGER_GROUPS = ["Conversations", "Tickets", "People", "Events and pages", "Feedback", "Changelog", "Status", "Reusable"] as const;
export type TriggerGroup = (typeof TRIGGER_GROUPS)[number];

const CONV: Obj[] = ["conversation", "contact"];
const CONV_MSG: Obj[] = ["conversation", "contact", "message"];

export const CONVERSATION_STATES: Option[] = [
  { value: "open", label: "Open" },
  { value: "snoozed", label: "Snoozed" },
  { value: "closed", label: "Closed" },
];
export const TICKET_STATE_OPTIONS: Option[] = [
  { value: "submitted", label: "Submitted" },
  { value: "in_progress", label: "In progress" },
  { value: "waiting_on_customer", label: "Waiting on customer" },
  { value: "resolved", label: "Resolved" },
];
const CHANNELS: Option[] = [
  { value: "chat", label: "Messenger" },
  { value: "email", label: "Email" },
  { value: "portal", label: "Portal" },
];
const COMPONENT_STATUSES: Option[] = [
  { value: "operational", label: "Operational" },
  { value: "degraded", label: "Degraded performance" },
  { value: "partial_outage", label: "Partial outage" },
  { value: "major_outage", label: "Major outage" },
  { value: "maintenance", label: "Under maintenance" },
];
const INCIDENT_IMPACTS: Option[] = [
  { value: "none", label: "None" },
  { value: "minor", label: "Minor" },
  { value: "major", label: "Major" },
  { value: "critical", label: "Critical" },
];
const INCIDENT_STATUSES: Option[] = [
  { value: "investigating", label: "Investigating" },
  { value: "identified", label: "Identified" },
  { value: "monitoring", label: "Monitoring" },
  { value: "resolved", label: "Resolved" },
  { value: "scheduled", label: "Scheduled" },
  { value: "in_progress", label: "In progress" },
  { value: "completed", label: "Completed" },
];
const WEEKDAYS: Option[] = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((d, i) => ({ value: String(i + 1), label: d }));

/** How often one contact can set off an event or page workflow. */
export const FREQUENCIES: Option[] = [
  { value: "once", label: "Once per person" },
  { value: "weekly", label: "At most once a week" },
  { value: "daily", label: "At most once a day" },
  { value: "always", label: "Every time" },
];
const frequency = (def: string): ParamMeta => ({
  key: "frequency",
  label: "How often per person",
  kind: "select",
  options: FREQUENCIES,
  default: def,
  required: true,
  help: "Stops one person getting the same workflow over and over.",
});
export const PAGE_MATCHES: Option[] = [
  { value: "contains", label: "URL contains" },
  { value: "is", label: "URL is exactly" },
  { value: "pattern", label: "URL matches a pattern" },
];

const minutes = (label: string, def: number, help?: string): ParamMeta => ({
  key: "minutes",
  label,
  kind: "minutes",
  required: true,
  default: def,
  help,
});

export const TRIGGERS: TriggerMeta[] = [
  // Conversations
  {
    type: "conversation.first_message",
    group: "Conversations",
    label: "When a customer sends their first message",
    description: "A new conversation starts in the messenger, by email or on the portal.",
    provides: CONV_MSG,
  },
  {
    type: "conversation.customer_message",
    group: "Conversations",
    label: "When a customer sends any message",
    description: "Every message from the customer, including the first.",
    provides: CONV_MSG,
  },
  {
    type: "conversation.teammate_message",
    group: "Conversations",
    label: "When a teammate replies",
    description: "A teammate sends a reply to the customer (not a note).",
    provides: CONV_MSG,
  },
  {
    type: "conversation.note",
    group: "Conversations",
    label: "When a teammate adds a note",
    description: "An internal note is added to a conversation.",
    provides: CONV_MSG,
  },
  {
    type: "conversation.state_changed",
    group: "Conversations",
    label: "When the conversation state changes",
    description: "A conversation is opened, snoozed or closed, by a teammate or automatically.",
    provides: CONV,
    config: [
      {
        key: "states",
        label: "Changed to",
        kind: "multiselect",
        options: CONVERSATION_STATES,
        default: ["closed"],
        help: "Leave empty for any state.",
      },
    ],
  },
  {
    type: "conversation.assigned",
    group: "Conversations",
    label: "When the teammate assignment changes",
    description: "A conversation is assigned to a teammate, or unassigned.",
    provides: CONV,
  },
  {
    type: "conversation.team_assigned",
    group: "Conversations",
    label: "When the team assignment changes",
    description: "A conversation moves to another team inbox, or leaves one.",
    provides: CONV,
  },
  {
    type: "conversation.customer_unresponsive",
    group: "Conversations",
    label: "When the customer has been unresponsive",
    description: "A teammate replied and the customer hasn't answered for a while.",
    provides: CONV,
    config: [minutes("Unresponsive for", 1440)],
  },
  {
    type: "conversation.teammate_unresponsive",
    group: "Conversations",
    label: "When the team has been unresponsive",
    description: "The customer is waiting on a reply for a while.",
    provides: CONV,
    config: [minutes("Waiting for", 60)],
  },
  {
    type: "conversation.rated",
    group: "Conversations",
    label: "When a conversation is rated",
    description: "The customer rates the conversation in the messenger.",
    provides: CONV,
  },
  // Tickets
  {
    type: "ticket.created",
    group: "Tickets",
    label: "When a ticket is created",
    description: "A ticket is submitted, created by a teammate or converted from a conversation.",
    provides: CONV,
    config: [
      {
        key: "ticketTypeIds",
        label: "Ticket types",
        kind: "multiselect",
        source: "ticketTypes",
        help: "Leave empty for any type.",
      },
    ],
  },
  {
    type: "ticket.state_changed",
    group: "Tickets",
    label: "When a ticket's state changes",
    description: "A ticket moves to another state.",
    provides: CONV,
    config: [
      {
        key: "states",
        label: "Changed to",
        kind: "multiselect",
        options: TICKET_STATE_OPTIONS,
        help: "Leave empty for any state.",
      },
    ],
  },
  // People
  {
    type: "contact.created",
    group: "People",
    label: "When a contact is created",
    description: "Someone new arrives from the messenger, email, the portal, an import or the API.",
    provides: ["contact"],
  },
  // Events and pages
  {
    type: "contact.event",
    group: "Events and pages",
    label: "When a customer triggers an event",
    description: "Your website or app sends an event, from the messenger (Nookling(\"trackEvent\", …)) or the API. Test its data with conditions.",
    provides: ["contact", "event"],
    config: [
      {
        key: "event",
        label: "Event name",
        kind: "text",
        required: true,
        placeholder: "e.g. export_failed",
        help: "Matched without regard to case.",
      },
      frequency("daily"),
    ],
  },
  {
    type: "contact.page_visit",
    group: "Events and pages",
    label: "When a customer visits a page",
    description: "Someone with the messenger installed opens a page on your website or app.",
    provides: ["contact", "page"],
    config: [
      { key: "match", label: "Page", kind: "select", options: PAGE_MATCHES, default: "contains", required: true },
      {
        key: "url",
        label: "URL",
        kind: "text",
        required: true,
        placeholder: "/pricing",
        help: "With a pattern, * stands for any text: https://example.com/docs/*",
      },
      {
        key: "seconds",
        label: "After this many seconds on the page",
        kind: "number",
        default: 0,
        help: "0 starts it as soon as the page opens. Only time with the page in view counts.",
      },
      frequency("once"),
    ],
  },
  // Feedback
  {
    type: "feedback.post_created",
    group: "Feedback",
    label: "When a feedback post is submitted",
    description: "A customer or teammate submits a post on a board.",
    provides: ["post", "contact", "conversation"],
  },
  {
    type: "feedback.post_status_changed",
    group: "Feedback",
    label: "When a post's status changes",
    description: "A post moves to another status, from the post or the roadmap.",
    provides: ["post", "contact", "conversation"],
    config: [
      {
        key: "statusIds",
        label: "Changed to",
        kind: "multiselect",
        source: "postStatuses",
        help: "Leave empty for any status.",
      },
    ],
  },
  {
    type: "feedback.post_voted",
    group: "Feedback",
    label: "When a post gets a vote",
    description: "Someone votes on a post. Use a condition on the vote count to act at a threshold.",
    provides: ["post", "contact", "conversation"],
  },
  {
    type: "feedback.comment_created",
    group: "Feedback",
    label: "When a post gets a comment",
    description: "A customer or teammate comments on a post.",
    provides: ["post", "comment", "contact"],
  },
  // Changelog
  {
    type: "changelog.entry_published",
    group: "Changelog",
    label: "When a changelog entry is published",
    description: "An entry goes live, straight away or at its scheduled time.",
    provides: ["entry"],
  },
  // Status
  {
    type: "status.incident_created",
    group: "Status",
    label: "When an incident is reported",
    description: "An incident or maintenance is created, by a teammate or a monitor.",
    provides: ["incident"],
  },
  {
    type: "status.incident_updated",
    group: "Status",
    label: "When an incident is updated",
    description: "An update is posted to an open incident.",
    provides: ["incident"],
  },
  {
    type: "status.incident_resolved",
    group: "Status",
    label: "When an incident is resolved",
    description: "An incident is resolved or a maintenance completes.",
    provides: ["incident"],
  },
  {
    type: "status.component_status_changed",
    group: "Status",
    label: "When a component's status changes",
    description: "A component changes status, from an incident or its monitor.",
    provides: ["component"],
    config: [
      {
        key: "statuses",
        label: "Changed to",
        kind: "multiselect",
        options: COMPONENT_STATUSES,
        help: "Leave empty for any status.",
      },
    ],
  },
  // Reusable
  {
    type: "reusable",
    group: "Reusable",
    label: "Reusable workflow",
    description: "Doesn't start on its own: other workflows run it with “Run another workflow”.",
    provides: CONV,
  },
];

export const FIELDS: FieldMeta[] = [
  // Conversation
  {
    key: "conversation.channel",
    label: "Channel",
    group: "Conversation",
    type: "enum",
    needs: ["conversation"],
    options: CHANNELS,
  },
  {
    key: "conversation.status",
    label: "State",
    group: "Conversation",
    type: "enum",
    needs: ["conversation"],
    options: CONVERSATION_STATES,
  },
  {
    key: "conversation.priority",
    label: "Priority",
    group: "Conversation",
    type: "bool",
    needs: ["conversation"],
  },
  {
    key: "conversation.assignee",
    label: "Teammate assigned",
    group: "Conversation",
    type: "enum",
    needs: ["conversation"],
    source: "users",
  },
  {
    key: "conversation.team",
    label: "Team assigned",
    group: "Conversation",
    type: "enum",
    needs: ["conversation"],
    source: "teams",
  },
  {
    key: "conversation.tags",
    label: "Conversation tag",
    group: "Conversation",
    type: "set",
    needs: ["conversation"],
    source: "tags",
  },
  {
    key: "conversation.subject",
    label: "Subject",
    group: "Conversation",
    type: "text",
    needs: ["conversation"],
  },
  {
    key: "conversation.rating",
    label: "Rating",
    group: "Conversation",
    type: "number",
    needs: ["conversation"],
    hint: "1 to 5",
  },
  {
    key: "conversation.is_ticket",
    label: "Is a ticket",
    group: "Ticket",
    type: "bool",
    needs: ["conversation"],
  },
  {
    key: "conversation.ticket_type",
    label: "Ticket type",
    group: "Ticket",
    type: "enum",
    needs: ["conversation"],
    source: "ticketTypes",
  },
  {
    key: "conversation.ticket_state",
    label: "Ticket state",
    group: "Ticket",
    type: "enum",
    needs: ["conversation"],
    options: TICKET_STATE_OPTIONS,
  },
  {
    key: "message.body",
    label: "Message content",
    group: "Message",
    type: "text",
    needs: ["message"],
  },
  {
    key: "message.has_attachments",
    label: "Message has attachments",
    group: "Message",
    type: "bool",
    needs: ["message"],
  },
  // Person
  {
    key: "contact.name",
    label: "Name",
    group: "Person",
    type: "text",
    needs: ["contact"],
  },
  {
    key: "contact.email",
    label: "Email",
    group: "Person",
    type: "text",
    needs: ["contact"],
  },
  {
    key: "contact.email_domain",
    label: "Email domain",
    group: "Person",
    type: "text",
    needs: ["contact"],
  },
  {
    key: "contact.type",
    label: "Type",
    group: "Person",
    type: "enum",
    needs: ["contact"],
    options: [
      { value: "user", label: "User (signed in)" },
      { value: "lead", label: "Lead (visitor)" },
    ],
  },
  {
    key: "contact.email_verified",
    label: "Email verified",
    group: "Person",
    type: "bool",
    needs: ["contact"],
  },
  {
    key: "contact.attribute",
    label: "Custom attribute",
    group: "Person",
    type: "attribute",
    needs: ["contact"],
    keyed: { label: "Attribute name", placeholder: "Attribute name, e.g. plan" },
  },
  {
    key: "contact.event_count",
    label: "Times they did an event",
    group: "Person",
    type: "number",
    needs: ["contact"],
    keyed: { label: "Event name", placeholder: "Event name, e.g. export_failed" },
  },
  {
    key: "contact.days_since_event",
    label: "Days since they last did an event",
    group: "Person",
    type: "number",
    needs: ["contact"],
    keyed: { label: "Event name", placeholder: "Event name, e.g. export_failed" },
    hint: "“is not set” means they never did it",
  },
  {
    key: "contact.open_conversations",
    label: "Open conversations",
    group: "Person",
    type: "number",
    needs: ["contact"],
  },
  // Event and page
  {
    key: "event.name",
    label: "Event name",
    group: "Event",
    type: "text",
    needs: ["event"],
  },
  {
    key: "event.metadata",
    label: "Event data",
    group: "Event",
    type: "attribute",
    needs: ["event"],
    keyed: { label: "Data key", placeholder: "Data key, e.g. error_code" },
  },
  {
    key: "page.url",
    label: "Page URL",
    group: "Page",
    type: "text",
    needs: ["page"],
  },
  {
    key: "company.name",
    label: "Company name",
    group: "Company",
    type: "text",
    needs: ["contact"],
  },
  {
    key: "company.plan",
    label: "Plan",
    group: "Company",
    type: "text",
    needs: ["contact"],
  },
  {
    key: "company.monthly_spend",
    label: "Monthly spend",
    group: "Company",
    type: "number",
    needs: ["contact"],
    hint: "In whole currency units",
  },
  {
    key: "company.size",
    label: "Company size",
    group: "Company",
    type: "number",
    needs: ["contact"],
  },
  // Feedback
  {
    key: "post.board",
    label: "Board",
    group: "Feedback post",
    type: "enum",
    needs: ["post"],
    source: "boards",
  },
  {
    key: "post.status",
    label: "Status",
    group: "Feedback post",
    type: "enum",
    needs: ["post"],
    source: "postStatuses",
  },
  {
    key: "post.votes",
    label: "Votes",
    group: "Feedback post",
    type: "number",
    needs: ["post"],
  },
  {
    key: "post.comments",
    label: "Comments",
    group: "Feedback post",
    type: "number",
    needs: ["post"],
  },
  {
    key: "post.title",
    label: "Title",
    group: "Feedback post",
    type: "text",
    needs: ["post"],
  },
  {
    key: "post.body",
    label: "Description",
    group: "Feedback post",
    type: "text",
    needs: ["post"],
  },
  {
    key: "post.tags",
    label: "Post tag",
    group: "Feedback post",
    type: "set",
    needs: ["post"],
  },
  {
    key: "post.owner",
    label: "Owner",
    group: "Feedback post",
    type: "enum",
    needs: ["post"],
    source: "users",
  },
  {
    key: "post.from_conversation",
    label: "Created from a conversation",
    group: "Feedback post",
    type: "bool",
    needs: ["post"],
  },
  {
    key: "comment.body",
    label: "Comment",
    group: "Comment",
    type: "text",
    needs: ["comment"],
  },
  {
    key: "comment.by_team",
    label: "Comment is from the team",
    group: "Comment",
    type: "bool",
    needs: ["comment"],
  },
  // Changelog
  {
    key: "entry.title",
    label: "Title",
    group: "Changelog entry",
    type: "text",
    needs: ["entry"],
  },
  {
    key: "entry.categories",
    label: "Category",
    group: "Changelog entry",
    type: "set",
    needs: ["entry"],
  },
  {
    key: "entry.linked_posts",
    label: "Linked feedback posts",
    group: "Changelog entry",
    type: "number",
    needs: ["entry"],
  },
  // Status
  {
    key: "incident.impact",
    label: "Impact",
    group: "Incident",
    type: "enum",
    needs: ["incident"],
    options: INCIDENT_IMPACTS,
  },
  {
    key: "incident.status",
    label: "Status",
    group: "Incident",
    type: "enum",
    needs: ["incident"],
    options: INCIDENT_STATUSES,
  },
  {
    key: "incident.maintenance",
    label: "Is maintenance",
    group: "Incident",
    type: "bool",
    needs: ["incident"],
  },
  {
    key: "incident.automated",
    label: "Reported by a monitor",
    group: "Incident",
    type: "bool",
    needs: ["incident"],
  },
  {
    key: "incident.components",
    label: "Affected component",
    group: "Incident",
    type: "set",
    needs: ["incident"],
    source: "components",
  },
  {
    key: "component.id",
    label: "Component",
    group: "Component",
    type: "enum",
    needs: ["component"],
    source: "components",
  },
  {
    key: "component.status",
    label: "Status",
    group: "Component",
    type: "enum",
    needs: ["component"],
    options: COMPONENT_STATUSES,
  },
  {
    key: "component.previous_status",
    label: "Previous status",
    group: "Component",
    type: "enum",
    needs: ["component"],
    options: COMPONENT_STATUSES,
  },
  // Anywhere
  {
    key: "status.active_incident",
    label: "An incident is open",
    group: "Status page",
    type: "bool",
    needs: [],
    hint: "Any unresolved incident (not scheduled maintenance)",
  },
  {
    key: "status.overall",
    label: "Overall status",
    group: "Status page",
    type: "enum",
    needs: [],
    options: COMPONENT_STATUSES,
  },
  {
    key: "time.weekday",
    label: "Day of the week",
    group: "Time",
    type: "enum",
    needs: [],
    options: WEEKDAYS,
    hint: "In the workspace's time zone",
  },
  {
    key: "time.hour",
    label: "Hour of the day",
    group: "Time",
    type: "number",
    needs: [],
    hint: "0 to 23, in the workspace's time zone",
  },
  {
    key: "team.online",
    label: "A teammate is online",
    group: "Time",
    type: "bool",
    needs: [],
    hint: "Someone has Nookling open and isn't set to away",
  },
  {
    key: "workflow.reply",
    label: "Customer's reply",
    group: "This workflow",
    type: "text",
    needs: ["conversation"],
    hint: "The last answer to “Collect reply” or “Reply buttons”",
  },
];

const body = (label = "Message", placeholder?: string): ParamMeta => ({
  key: "body",
  label,
  kind: "markdown",
  required: true,
  placeholder,
});

export const ACTIONS: ActionMeta[] = [
  // Messages to the customer
  {
    type: "send_message",
    label: "Send a message",
    group: "Messages",
    description: "Reply to the customer as your workspace.",
    needs: ["conversation"],
    params: [body()],
    customerFacing: true,
  },
  {
    type: "start_conversation",
    label: "Start a conversation",
    group: "Messages",
    description: "Message the person in the messenger first, as Ollie, a teammate or your workspace. Later steps (buttons, Let Ollie answer, assign) carry on in the new conversation.",
    needs: ["contact"],
    params: [
      {
        key: "from",
        label: "From",
        kind: "select",
        required: true,
        default: "workspace",
        options: [
          { value: "workspace", label: "Your workspace" },
          { value: "ai", label: "Ollie, the AI agent" },
          { value: "teammate", label: "A teammate" },
        ],
      },
      { key: "userId", label: "Teammate", kind: "select", source: "users", required: true, showIf: { key: "from", equals: "teammate" } },
      body("Message", "Hi {first_name|there}, looks like the export didn't work. Want a hand?"),
      {
        key: "display",
        label: "Show it",
        kind: "select",
        default: "open",
        required: true,
        options: [
          { value: "open", label: "Open the messenger" },
          { value: "notify", label: "As a notification" },
        ],
      },
      {
        key: "skipIfOpen",
        label: "Skip people who already have an open conversation",
        kind: "bool",
        default: true,
      },
    ],
    customerFacing: true,
    provides: ["conversation"],
  },
  {
    type: "reply_buttons",
    label: "Reply buttons",
    group: "Messages",
    description: "Ask a question with buttons; each button continues on its own path.",
    needs: ["conversation"],
    params: [body("Question")],
    customerFacing: true,
    structure: "buttons",
  },
  {
    type: "collect_reply",
    label: "Collect a reply",
    group: "Messages",
    description: "Ask a question and wait for the answer, optionally saving it to the person.",
    needs: ["conversation"],
    params: [
      body("Question"),
      {
        key: "saveTo",
        label: "Save the answer as a custom attribute",
        kind: "text",
        placeholder: "e.g. order_number",
        help: "Optional. Leave empty to only use it in this workflow.",
      },
    ],
    customerFacing: true,
  },
  {
    type: "ai_agent",
    label: "Let Ollie answer",
    group: "Messages",
    description: "Hand the conversation to Ollie, the AI agent (Settings → Ollie AI agent). It answers from your help center and snippets, and passes it to the team when it can't help.",
    needs: ["conversation"],
    params: [],
    customerFacing: true,
  },
  // Conversation
  {
    type: "add_note",
    label: "Add a note",
    group: "Conversation",
    description: "An internal note only the team sees.",
    needs: ["conversation"],
    params: [body("Note")],
  },
  {
    type: "assign_teammate",
    label: "Assign to a teammate",
    group: "Conversation",
    description: "Leave empty to unassign.",
    needs: ["conversation"],
    params: [
      {
        key: "userId",
        label: "Teammate",
        kind: "select",
        source: "users",
        placeholder: "Unassigned",
      },
    ],
  },
  {
    type: "assign_team",
    label: "Assign to a team",
    group: "Conversation",
    description: "Round-robin teams pick a teammate too. Leave empty to remove the team.",
    needs: ["conversation"],
    params: [
      {
        key: "teamId",
        label: "Team",
        kind: "select",
        source: "teams",
        placeholder: "No team",
      },
    ],
  },
  {
    type: "tag_conversation",
    label: "Tag conversation",
    group: "Conversation",
    description: "",
    needs: ["conversation"],
    params: [
      {
        key: "tagId",
        label: "Tag",
        kind: "select",
        source: "tags",
        required: true,
      },
    ],
  },
  {
    type: "untag_conversation",
    label: "Remove conversation tag",
    group: "Conversation",
    description: "",
    needs: ["conversation"],
    params: [
      {
        key: "tagId",
        label: "Tag",
        kind: "select",
        source: "tags",
        required: true,
      },
    ],
  },
  {
    type: "set_priority",
    label: "Mark as priority",
    group: "Conversation",
    description: "",
    needs: ["conversation"],
    params: [{ key: "priority", label: "Priority", kind: "bool", default: true }],
  },
  {
    type: "snooze",
    label: "Snooze",
    group: "Conversation",
    description: "",
    needs: ["conversation"],
    params: [minutes("Snooze for", 1440)],
  },
  {
    type: "close",
    label: "Close conversation",
    group: "Conversation",
    description: "",
    needs: ["conversation"],
    params: [],
  },
  {
    type: "reopen",
    label: "Reopen conversation",
    group: "Conversation",
    description: "",
    needs: ["conversation"],
    params: [],
  },
  // Tickets
  {
    type: "convert_to_ticket",
    label: "Convert to ticket",
    group: "Tickets",
    description: "Turn the conversation into a customer ticket. Does nothing if it's a ticket already.",
    needs: ["conversation"],
    params: [
      {
        key: "ticketTypeId",
        label: "Ticket type",
        kind: "select",
        source: "ticketTypes",
        required: true,
      },
    ],
  },
  {
    type: "set_ticket_state",
    label: "Change ticket state",
    group: "Tickets",
    description: "Does nothing on a conversation that isn't a ticket.",
    needs: ["conversation"],
    params: [
      {
        key: "state",
        label: "State",
        kind: "select",
        options: TICKET_STATE_OPTIONS,
        required: true,
      },
    ],
  },
  // People
  {
    type: "set_contact_attribute",
    label: "Set a custom attribute",
    group: "People",
    description: "Save a value on the person, e.g. their plan or a segment.",
    needs: ["contact"],
    params: [
      {
        key: "key",
        label: "Attribute",
        kind: "text",
        required: true,
        placeholder: "e.g. segment",
      },
      {
        key: "value",
        label: "Value",
        kind: "text",
        placeholder: "Leave empty to clear it",
      },
    ],
  },
  // Feedback
  {
    type: "create_post",
    label: "Create a feedback post",
    group: "Feedback",
    description: "Log the conversation as a feedback post from the customer, linked back to it.",
    needs: ["conversation"],
    params: [
      {
        key: "boardId",
        label: "Board",
        kind: "select",
        source: "boards",
        required: true,
      },
      {
        key: "title",
        label: "Title",
        kind: "text",
        required: true,
        default: "{conversation.subject|message.body}",
        help: "Placeholders work here, e.g. {message.body}.",
      },
    ],
  },
  {
    type: "set_post_status",
    label: "Change post status",
    group: "Feedback",
    description: "Followers are notified, as when a teammate changes it.",
    needs: ["post"],
    params: [
      {
        key: "statusId",
        label: "Status",
        kind: "select",
        source: "postStatuses",
        required: true,
      },
      {
        key: "message",
        label: "Comment with the change",
        kind: "markdown",
        placeholder: "Optional",
      },
      { key: "notify", label: "Notify followers", kind: "bool", default: true },
    ],
  },
  {
    type: "comment_on_post",
    label: "Comment on the post",
    group: "Feedback",
    description: "As your workspace. Public comments notify followers.",
    needs: ["post"],
    params: [
      body("Comment"),
      {
        key: "internal",
        label: "Internal (team only)",
        kind: "bool",
        default: false,
      },
    ],
  },
  {
    type: "set_post_owner",
    label: "Set post owner",
    group: "Feedback",
    description: "Leave empty to clear it.",
    needs: ["post"],
    params: [
      {
        key: "userId",
        label: "Owner",
        kind: "select",
        source: "users",
        placeholder: "No owner",
      },
    ],
  },
  {
    type: "tag_post",
    label: "Tag post",
    group: "Feedback",
    description: "",
    needs: ["post"],
    params: [{ key: "tag", label: "Tag", kind: "text", required: true }],
  },
  {
    type: "reply_to_source_conversation",
    label: "Reply in the original conversation",
    group: "Feedback",
    description: "If the post was created from a conversation, write to that customer there.",
    needs: ["post"],
    params: [body("Message", "Good news: {post.title} is now {post.status}!")],
  },
  // Changelog
  {
    type: "set_linked_posts_status",
    label: "Change linked posts' status",
    group: "Changelog",
    description: "Move every feedback post linked to the entry, e.g. to Complete.",
    needs: ["entry"],
    params: [
      {
        key: "statusId",
        label: "Status",
        kind: "select",
        source: "postStatuses",
        required: true,
      },
      {
        key: "message",
        label: "Comment with the change",
        kind: "markdown",
        placeholder: "Optional, e.g. Shipped in {entry.title}: {entry.url}",
      },
      { key: "notify", label: "Notify followers", kind: "bool", default: true },
    ],
  },
  {
    type: "comment_on_linked_posts",
    label: "Comment on linked posts",
    group: "Changelog",
    description: "Post the same comment on every linked feedback post.",
    needs: ["entry"],
    params: [body("Comment")],
  },
  // Notify the team
  {
    type: "notify_teammate",
    label: "Notify a teammate",
    group: "Notify",
    description: "By email and push notification.",
    needs: [],
    params: [
      {
        key: "userId",
        label: "Teammate",
        kind: "select",
        source: "users",
        placeholder: "The assignee or post owner",
      },
      { key: "subject", label: "Subject", kind: "text", required: true },
      body("Message"),
    ],
  },
  {
    type: "send_email",
    label: "Send an email",
    group: "Notify",
    description: "To any address, e.g. a team's shared inbox.",
    needs: [],
    params: [{ key: "to", label: "To", kind: "email", required: true }, { key: "subject", label: "Subject", kind: "text", required: true }, body("Message")],
  },
  {
    type: "slack_message",
    label: "Post to Slack",
    group: "Notify",
    description: "Needs the Slack integration.",
    needs: [],
    params: [
      {
        key: "channelId",
        label: "Channel",
        kind: "select",
        source: "slackChannels",
        required: true,
      },
      body("Message"),
    ],
  },
  {
    type: "webhook",
    label: "Send a webhook",
    group: "Notify",
    description: "POST the run's data as JSON to a URL.",
    needs: [],
    params: [
      {
        key: "url",
        label: "URL",
        kind: "url",
        required: true,
        placeholder: "https://example.com/hooks/nookling",
      },
    ],
  },
  // Flow
  {
    type: "wait",
    label: "Wait",
    group: "Flow",
    description: "Pause before the next step.",
    needs: [],
    params: [minutes("Wait for", 60)],
  },
  {
    type: "branches",
    label: "Branches",
    group: "Flow",
    description: "Take a different path depending on conditions.",
    needs: [],
    params: [],
    structure: "branches",
  },
  {
    type: "run_workflow",
    label: "Run another workflow",
    group: "Flow",
    description: "Start a reusable workflow for the same conversation.",
    needs: ["conversation"],
    params: [
      {
        key: "workflowId",
        label: "Workflow",
        kind: "select",
        source: "workflows",
        required: true,
      },
    ],
  },
];

export const triggerMeta = (type: string) => TRIGGERS.find((t) => t.type === type);
export const actionMeta = (type: string) => ACTIONS.find((a) => a.type === type);
export const fieldMeta = (key: string) => FIELDS.find((f) => f.key === key);

export const OPS: Record<FieldType, { value: string; label: string; noValue?: boolean }[]> = {
  text: [
    { value: "is", label: "is" },
    { value: "is_not", label: "is not" },
    { value: "contains", label: "contains" },
    { value: "not_contains", label: "doesn't contain" },
    { value: "starts_with", label: "starts with" },
    { value: "ends_with", label: "ends with" },
    { value: "is_set", label: "is set", noValue: true },
    { value: "is_unset", label: "is not set", noValue: true },
  ],
  number: [
    { value: "eq", label: "=" },
    { value: "ne", label: "≠" },
    { value: "gt", label: ">" },
    { value: "gte", label: "≥" },
    { value: "lt", label: "<" },
    { value: "lte", label: "≤" },
    { value: "is_set", label: "is set", noValue: true },
    { value: "is_unset", label: "is not set", noValue: true },
  ],
  enum: [
    { value: "is", label: "is any of" },
    { value: "is_not", label: "is none of" },
    { value: "is_set", label: "is set", noValue: true },
    { value: "is_unset", label: "is not set", noValue: true },
  ],
  bool: [
    { value: "is_true", label: "is true", noValue: true },
    { value: "is_false", label: "is false", noValue: true },
  ],
  set: [
    { value: "includes", label: "includes" },
    { value: "excludes", label: "doesn't include" },
    { value: "is_empty", label: "is empty", noValue: true },
    { value: "is_not_empty", label: "is not empty", noValue: true },
  ],
  attribute: [],
};
OPS.attribute = OPS.text;

/** Placeholders steps can use in text, by object. Shown as a menu in the builder. */
export const PLACEHOLDERS: { key: string; label: string; needs: Obj[] }[] = [
  { key: "first_name", label: "First name", needs: ["contact"] },
  { key: "contact.name", label: "Full name", needs: ["contact"] },
  { key: "contact.email", label: "Email", needs: ["contact"] },
  { key: "company.name", label: "Company", needs: ["contact"] },
  {
    key: "conversation.number",
    label: "Conversation number",
    needs: ["conversation"],
  },
  {
    key: "conversation.subject",
    label: "Conversation subject",
    needs: ["conversation"],
  },
  {
    key: "conversation.url",
    label: "Conversation link (team)",
    needs: ["conversation"],
  },
  { key: "conversation.rating", label: "Rating", needs: ["conversation"] },
  { key: "message.body", label: "Message text", needs: ["message"] },
  { key: "workflow.reply", label: "Customer's reply", needs: ["conversation"] },
  { key: "post.title", label: "Post title", needs: ["post"] },
  { key: "post.status", label: "Post status", needs: ["post"] },
  { key: "post.votes", label: "Post votes", needs: ["post"] },
  { key: "post.url", label: "Post link", needs: ["post"] },
  { key: "comment.body", label: "Comment text", needs: ["comment"] },
  { key: "entry.title", label: "Entry title", needs: ["entry"] },
  { key: "entry.url", label: "Entry link", needs: ["entry"] },
  { key: "incident.title", label: "Incident title", needs: ["incident"] },
  { key: "incident.status", label: "Incident status", needs: ["incident"] },
  { key: "incident.url", label: "Incident link", needs: ["incident"] },
  { key: "component.name", label: "Component", needs: ["component"] },
  { key: "component.status", label: "Component status", needs: ["component"] },
  { key: "event.name", label: "Event name", needs: ["event"] },
  { key: "page.url", label: "Page URL", needs: ["page"] },
  { key: "status.url", label: "Status page link", needs: [] },
  { key: "workspace.name", label: "Workspace name", needs: [] },
];
