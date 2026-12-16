import { config } from "../../config.js";
import { EVENT_TYPES } from "../../services/webhooks/events.js";

/**
 * Hand-written OpenAPI 3.1 description of /api/v1, generated from a compact
 * table so the spec stays close to the routes. The admin "API reference" page
 * renders this document.
 */

type Schema = Record<string, unknown>;
const str = (description?: string): Schema => ({ type: "string", ...(description ? { description } : {}) });
const nstr = (description?: string): Schema => ({ type: ["string", "null"], ...(description ? { description } : {}) });
const int = (description?: string): Schema => ({ type: "integer", ...(description ? { description } : {}) });
const bool = (description?: string): Schema => ({ type: "boolean", ...(description ? { description } : {}) });
const date = (description?: string): Schema => ({ type: "string", format: "date-time", ...(description ? { description } : {}) });
const ndate = (description?: string): Schema => ({ type: ["string", "null"], format: "date-time", ...(description ? { description } : {}) });
const en = (values: readonly string[], description?: string): Schema => ({ type: "string", enum: values, ...(description ? { description } : {}) });
const arr = (items: Schema, description?: string): Schema => ({ type: "array", items, ...(description ? { description } : {}) });
const obj = (description?: string): Schema => ({ type: "object", additionalProperties: true, ...(description ? { description } : {}) });
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const nref = (name: string): Schema => ({ oneOf: [ref(name), { type: "null" }] });
const model = (properties: Record<string, Schema>): Schema => ({ type: "object", properties });

const author = { author_id: str("Teammate to act as. Defaults to the teammate who created the API key."), author_email: str("Teammate to act as, by email.") };
const personRef = model({ type: en(["teammate", "contact"]), id: str(), name: nstr(), email: nstr() });

const schemas: Record<string, Schema> = {
  Error: model({ error: model({ code: str("Machine-readable code, e.g. not_found, invalid_request, insufficient_scope"), message: str("What went wrong and how to fix it") }) }),
  Teammate: model({ object: en(["teammate"]), id: str(), name: str(), email: str(), role: en(["owner", "admin", "agent"]), avatar_url: nstr(), away: bool(), created_at: date() }),
  Contact: model({
    object: en(["contact"]),
    id: str(),
    external_id: nstr("Your app's user id"),
    email: nstr(),
    name: nstr(),
    avatar_url: nstr(),
    role: en(["lead", "user"]),
    email_verified: bool(),
    attributes: obj("Custom attributes"),
    last_seen_at: ndate(),
    blocked: bool(),
    created_at: date(),
    updated_at: date(),
    company: { oneOf: [ref("CompanyRef"), { type: "null" }], description: "The contact's primary company" },
    companies: arr(ref("CompanyRef"), "Every company the contact belongs to, primary first"),
  }),
  Event: model({
    object: en(["event"]),
    id: str(),
    contact_id: str(),
    name: str("As sent, e.g. export_failed"),
    metadata: obj("Flat key/value data sent with the event"),
    url: nstr("The page it happened on (messenger events)"),
    source: en(["messenger", "api"]),
    created_at: date(),
  }),
  CompanyRef: model({ object: en(["company"]), id: str(), external_id: nstr(), name: str(), plan: nstr(), monthly_spend: { type: ["number", "null"] }, primary: bool() }),
  Company: model({
    object: en(["company"]),
    id: str(),
    external_id: nstr("Your app's company id (the messenger's company.id)"),
    name: str(),
    website: nstr(),
    plan: nstr(),
    monthly_spend: { type: ["number", "null"], description: "Monthly revenue in whole currency units, e.g. 49.99" },
    size: { type: ["integer", "null"], description: "Number of employees" },
    custom_attributes: obj(),
    user_count: int("Contacts in the company"),
    remote_created_at: ndate("When the company signed up in your app"),
    last_seen_at: ndate("Last time one of its people used the messenger"),
    created_at: date(),
    updated_at: date(),
  }),
  Tag: model({ object: en(["tag"]), id: str(), name: str(), color: str() }),
  Conversation: model({
    object: en(["conversation"]),
    id: str(),
    number: int("Shown as #123 in the inbox"),
    contact_id: str(),
    subject: nstr(),
    channel: en(["chat", "email", "portal"]),
    status: en(["open", "snoozed", "closed"]),
    priority: bool(),
    assignee_id: nstr(),
    team_id: nstr(),
    snoozed_until: ndate(),
    spam: bool(),
    last_message_at: date(),
    last_message_preview: nstr(),
    waiting_since: ndate("Waiting on the team since (null when the team replied last)"),
    first_response_at: ndate(),
    closed_at: ndate(),
    rating: { type: ["integer", "null"] },
    rating_remark: nstr(),
    created_by_id: nstr(),
    tags: arr(ref("Tag")),
    ticket: { oneOf: [obj("Ticket fields when the conversation is a ticket"), { type: "null" }] },
    created_at: date(),
    updated_at: date(),
    contact: { ...ref("Contact"), description: "Single conversation only" },
    messages: arr(ref("Message"), "Single conversation only"),
  }),
  Message: model({
    object: en(["message"]),
    id: str(),
    conversation_id: str(),
    part_type: en(["reply", "note", "event"]),
    author: model({ type: en(["teammate", "contact", "bot", "system"]), id: nstr(), name: nstr(), email: nstr() }),
    body: str("Markdown"),
    attachments: arr(model({ id: str(), filename: str(), content_type: str(), size: int(), url: str() })),
    quick_replies: { type: ["array", "null"], items: str() },
    event: { oneOf: [obj("System event, e.g. { kind: 'assigned' }"), { type: "null" }] },
    via_email: bool(),
    created_at: date(),
  }),
  TicketType: model({
    object: en(["ticket_type"]),
    id: str(),
    name: str(),
    icon: str(),
    description: nstr(),
    category: en(["customer", "back_office"]),
    customer_can_create: bool(),
    archived: bool(),
    attributes: arr(model({ id: str("Key to use in ticket attributes"), name: str(), type: en(["text", "long_text", "number", "list", "boolean", "date"]), options: { type: ["array", "null"], items: str() }, required: bool(), visible_to_customer: bool(), customer_can_edit: bool() })),
  }),
  Ticket: model({
    object: en(["ticket"]),
    id: str("Same id as the ticket's conversation"),
    number: int(),
    ticket_type_id: str(),
    ticket_type: obj(),
    category: en(["customer", "back_office"]),
    state: en(["submitted", "in_progress", "waiting_on_customer", "resolved"]),
    title: str(),
    attributes: obj("Values keyed by the ticket type's attribute ids"),
    contact_id: str(),
    assignee_id: nstr(),
    team_id: nstr(),
    status: en(["open", "snoozed", "closed"]),
    linked_conversation_id: nstr(),
    created_at: date(),
    updated_at: date(),
  }),
  Board: model({ object: en(["board"]), id: str(), slug: str(), name: str(), description: nstr(), is_private: bool(), allow_anonymous: bool(), position: int(), created_at: date() }),
  PostStatus: model({ object: en(["post_status"]), id: str(), name: str(), color: str(), category: en(["open", "active", "done", "closed"]), show_on_roadmap: bool(), is_default: bool(), position: int() }),
  Post: model({
    object: en(["post"]),
    id: str(),
    number: int(),
    slug: str(),
    url: str(),
    title: str(),
    body: str("Markdown"),
    board_id: str(),
    status: { oneOf: [model({ id: str(), name: str(), color: str(), category: str() }), { type: "null" }] },
    author: { oneOf: [personRef, { type: "null" }] },
    owner_id: nstr(),
    vote_count: int(),
    comment_count: int(),
    eta: ndate(),
    tags: arr(str()),
    pinned: bool(),
    approved: bool(),
    merged_into_id: nstr(),
    source_conversation_id: nstr(),
    linked_issues: arr(ref("LinkedIssue"), "GitHub and Linear issues linked to the post (API responses only, not webhook payloads)"),
    created_at: date(),
    updated_at: date(),
  }),
  LinkedIssue: model({
    provider: en(["github", "linear"]),
    key: str("owner/repo#45 or ENG-123"),
    title: str(),
    url: str(),
    state: en(["open", "in_progress", "completed", "canceled"], "Normalized state"),
    state_name: nstr("The tracker's own state name, e.g. In Review"),
    linked_at: date(),
  }),
  Voter: { allOf: [ref("Contact"), model({ voted_at: date() })] },
  Comment: model({
    object: en(["comment"]),
    id: str(),
    post_id: str(),
    parent_id: nstr(),
    body: str(),
    is_internal: bool(),
    status_change_id: nstr("Set on the comment that records a status change"),
    pinned: bool(),
    author: { oneOf: [personRef, { type: "null" }] },
    created_at: date(),
    updated_at: date(),
  }),
  ChangelogEntry: model({
    object: en(["changelog_entry"]),
    id: str(),
    slug: str(),
    url: str(),
    title: str(),
    body: str("Markdown"),
    categories: arr(str()),
    cover_image_url: nstr(),
    status: en(["draft", "published"]),
    state: en(["draft", "scheduled", "published"]),
    published_at: ndate(),
    notify: bool("Email subscribers and voters of linked posts when it goes live"),
    notified_at: ndate(),
    linked_post_ids: arr(str()),
    author_id: nstr(),
    created_at: date(),
    updated_at: date(),
  }),
  HelpCollection: model({ object: en(["help_collection"]), id: str(), slug: str(), name: str(), description: nstr(), icon: nstr(), parent_id: nstr(), position: int(), created_at: date(), updated_at: date() }),
  HelpArticle: model({
    object: en(["help_article"]),
    id: str(),
    slug: str(),
    url: str(),
    title: str(),
    description: nstr(),
    body: str("Markdown"),
    status: en(["draft", "published"]),
    collection_id: nstr(),
    author_id: nstr(),
    position: int(),
    views: int(),
    reactions: model({ sad: int(), neutral: int(), happy: int() }),
    published_at: ndate(),
    created_at: date(),
    updated_at: date(),
  }),
  StatusComponent: model({ object: en(["status_component"]), id: str(), name: str(), description: nstr(), group: nstr(), status: en(["operational", "degraded", "partial_outage", "major_outage", "maintenance"]), position: int(), created_at: date() }),
  StatusSubscriber: model({ object: en(["status_subscriber"]), id: str(), email: str(), confirmed: bool("False until someone who subscribed on the status page clicks the confirmation link. Addresses added through the API are always confirmed."), created_at: date() }),
  StatusUnsubscribe: model({ object: en(["status_unsubscribe"]), email: str(), unsubscribed_at: date() }),
  StatusSubscriberSync: model({
    subscribed: int("Addresses in subscribe, now subscribed"),
    added: int("Of those, how many weren't subscribed (or confirmed) before"),
    already_subscribed: int(),
    skipped_unsubscribed: arr(str(), "Addresses in subscribe that unsubscribed themselves, so weren't subscribed"),
    unsubscribed: int("Addresses in unsubscribe that were removed"),
    not_subscribed: int("Addresses in unsubscribe that weren't subscribed"),
  }),
  Incident: model({
    object: en(["incident"]),
    id: str(),
    title: str(),
    status: en(["investigating", "identified", "monitoring", "resolved", "scheduled", "in_progress", "completed"]),
    impact: en(["none", "minor", "major", "critical", "maintenance"]),
    is_maintenance: bool(),
    scheduled_for: ndate(),
    scheduled_until: ndate(),
    automated: bool(),
    resolved_at: ndate(),
    url: str(),
    components: arr(model({ id: str(), name: str(), status: str() })),
    updates: arr(model({ id: str(), status: str(), body: str(), author_id: nstr(), created_at: date() })),
    created_at: date(),
    updated_at: date(),
  }),
  WebhookEvent: model({
    id: str("Event id (evt_…), the same for every endpoint and on resends"),
    type: str("Event type, e.g. conversation.created"),
    created_at: date(),
    data: obj("Objects for the event, in the same shapes as the API (e.g. { conversation, message })"),
  }),
};

type Op = {
  method: "get" | "post" | "patch" | "put" | "delete";
  path: string;
  tag: string;
  summary: string;
  description?: string;
  query?: Record<string, Schema>;
  body?: Record<string, Schema>;
  required?: string[];
  /** Response schema name; `list` wraps it in { data: [], next_cursor }. */
  res?: string;
  list?: boolean;
  paginated?: boolean;
  created?: boolean;
  example?: Record<string, unknown>;
};

const companyBody: Record<string, Schema> = {
  name: str(),
  website: nstr(),
  plan: nstr(),
  monthly_spend: { type: ["number", "null"], description: "Whole currency units, e.g. 49.99" },
  size: { type: ["integer", "null"], description: "Employees" },
  custom_attributes: obj("Merged; null removes a key"),
  remote_created_at: { type: ["string", "integer", "null"], description: "ISO 8601 or unix seconds" },
};
const PAGE = { limit: int("1–100, default 25"), cursor: str("next_cursor from the previous page") };
const componentChanges = arr(model({ id: str(), status: en(["operational", "degraded", "partial_outage", "major_outage", "maintenance"]) }), "Affected components and their status");

const ops: Op[] = [
  { method: "get", path: "/teammates", tag: "Teammates", summary: "List teammates", res: "Teammate", list: true },

  { method: "get", path: "/contacts", tag: "Contacts", summary: "List contacts", query: { ...PAGE, email: str(), external_id: str(), updated_since: date() }, res: "Contact", list: true, paginated: true },
  {
    method: "post",
    path: "/contacts",
    tag: "Contacts",
    summary: "Create or update a contact",
    description: "Upserts by external_id first, then email. Returns 201 when created, 200 when an existing contact was updated. Attributes are merged; a null value removes a key.",
    body: { email: str(), external_id: str(), name: nstr(), avatar_url: nstr(), attributes: obj() },
    res: "Contact",
    created: true,
    example: { email: "ada@example.com", name: "Ada Lovelace", external_id: "user_42", attributes: { plan: "pro" } },
  },
  { method: "get", path: "/contacts/{id}", tag: "Contacts", summary: "Get a contact", res: "Contact" },
  { method: "patch", path: "/contacts/{id}", tag: "Contacts", summary: "Update a contact", body: { email: nstr(), external_id: nstr(), name: nstr(), avatar_url: nstr(), attributes: obj("Merged; null removes a key") }, res: "Contact", example: { name: "Ada King", attributes: { plan: "enterprise" } } },
  { method: "delete", path: "/contacts/{id}", tag: "Contacts", summary: "Delete a contact", description: "Also deletes the contact's conversations." },
  {
    method: "post",
    path: "/events",
    tag: "Events",
    summary: "Track an event",
    description:
      "Something a contact did in your app. Name the contact with contact_id, external_id or email. Names are 1–100 letters, digits, spaces or _ . : -; metadata is up to 20 keys of text, numbers, booleans or null. Events show on the contact and start \"When a customer triggers an event\" workflows, unless created_at is more than 10 minutes ago.",
    body: { name: str(), contact_id: str(), external_id: str(), email: str(), metadata: obj(), created_at: date("When it happened. Defaults to now.") },
    res: "Event",
    created: true,
    example: { external_id: "user_42", name: "export_failed", metadata: { format: "csv", error_code: "E42" } },
  },
  { method: "get", path: "/contacts/{id}/events", tag: "Events", summary: "List a contact's events", description: "Newest first.", query: { limit: int("1–200, default 50"), before: date("Only events before this time") }, res: "Event", list: true },

  { method: "get", path: "/companies", tag: "Companies", summary: "List companies", query: { ...PAGE, external_id: str(), name: str("Exact name, case-insensitive"), updated_since: date() }, res: "Company", list: true, paginated: true },
  {
    method: "post",
    path: "/companies",
    tag: "Companies",
    summary: "Create or update a company",
    description: "Upserts by external_id. Returns 201 when created, 200 when an existing company was updated. Custom attributes are merged; a null value removes a key.",
    body: companyBody,
    required: ["name"],
    res: "Company",
    created: true,
    example: { external_id: "acme-1", name: "Acme Inc.", plan: "Business", monthly_spend: 499, size: 120, website: "acme.com", custom_attributes: { region: "EU" } },
  },
  { method: "get", path: "/companies/{id}", tag: "Companies", summary: "Get a company", res: "Company" },
  { method: "patch", path: "/companies/{id}", tag: "Companies", summary: "Update a company", body: { external_id: nstr(), ...companyBody }, res: "Company", example: { plan: "Enterprise", monthly_spend: 1999 } },
  { method: "delete", path: "/companies/{id}", tag: "Companies", summary: "Delete a company", description: "Its contacts are kept and just lose the link." },
  { method: "get", path: "/companies/{id}/contacts", tag: "Companies", summary: "List a company's contacts", query: PAGE, res: "Contact", list: true, paginated: true },
  { method: "post", path: "/companies/{id}/contacts", tag: "Companies", summary: "Attach a contact", description: "Idempotent. A contact's first company becomes its primary company; pass primary to choose.", body: { contact_id: str(), primary: bool() }, required: ["contact_id"], res: "Contact", example: { contact_id: "CONTACT_ID", primary: true } },
  { method: "delete", path: "/companies/{id}/contacts/{contact_id}", tag: "Companies", summary: "Detach a contact", res: "Contact" },

  {
    method: "get",
    path: "/conversations",
    tag: "Conversations",
    summary: "List conversations",
    query: { ...PAGE, status: en(["open", "snoozed", "closed"]), assignee_id: str("Teammate id, or none"), team_id: str("Team id, or none"), contact_id: str(), channel: en(["chat", "email", "portal"]), ticket: en(["true", "false"]), spam: en(["true", "false"]), updated_since: date() },
    res: "Conversation",
    list: true,
    paginated: true,
  },
  {
    method: "post",
    path: "/conversations",
    tag: "Conversations",
    summary: "Start a conversation",
    description: "A teammate writing to a contact (email conversations are sent as email), or with from=contact a message from the contact.",
    body: { contact_id: str(), email: str("Find or create the contact by email"), name: str(), channel: en(["email", "chat"]), subject: str(), body: str("Markdown"), from: en(["teammate", "contact"]), ...author },
    required: ["body"],
    res: "Conversation",
    created: true,
    example: { email: "ada@example.com", subject: "Your invoice", body: "Hi Ada, your invoice is attached." },
  },
  { method: "get", path: "/conversations/{id}", tag: "Conversations", summary: "Get a conversation with its contact and messages", res: "Conversation" },
  {
    method: "patch",
    path: "/conversations/{id}",
    tag: "Conversations",
    summary: "Update status, assignee, team, priority or snooze",
    body: { status: en(["open", "snoozed", "closed"]), assignee_id: nstr(), team_id: nstr(), priority: bool(), snoozed_until: ndate(), subject: nstr(), ...author },
    res: "Conversation",
    example: { status: "closed" },
  },
  {
    method: "post",
    path: "/conversations/{id}/reply",
    tag: "Conversations",
    summary: "Reply or add a note",
    body: { body: str("Markdown"), message_type: en(["reply", "note"]), from: en(["teammate", "contact"]), quick_replies: arr(str(), "Up to 4 reply buttons"), ...author },
    required: ["body"],
    res: "Message",
    created: true,
    example: { body: "Thanks, that's fixed now.", author_email: "you@example.com" },
  },
  { method: "get", path: "/tags", tag: "Conversations", summary: "List tags", res: "Tag", list: true },
  { method: "put", path: "/conversations/{id}/tags", tag: "Conversations", summary: "Replace a conversation's tags", description: "Tags by name or id; unknown names are created.", body: { tags: arr(str()) }, required: ["tags"], res: "Tag", list: true, example: { tags: ["billing", "vip"] } },
  { method: "post", path: "/conversations/{id}/tags", tag: "Conversations", summary: "Add a tag", body: { tag: str("Name or id") }, required: ["tag"], res: "Tag", list: true, created: true, example: { tag: "billing" } },
  { method: "delete", path: "/conversations/{id}/tags/{tag}", tag: "Conversations", summary: "Remove a tag (name or id)", res: "Tag", list: true },

  { method: "get", path: "/ticket_types", tag: "Tickets", summary: "List ticket types", query: { include_archived: en(["true", "false"]) }, res: "TicketType", list: true },
  { method: "get", path: "/tickets", tag: "Tickets", summary: "List tickets", query: { ...PAGE, state: en(["submitted", "in_progress", "waiting_on_customer", "resolved"]), ticket_type_id: str(), contact_id: str(), assignee_id: str(), category: en(["customer", "back_office"]) }, res: "Ticket", list: true, paginated: true },
  {
    method: "post",
    path: "/tickets",
    tag: "Tickets",
    summary: "Create a ticket",
    body: { ticket_type_id: str(), contact_id: str(), email: str(), name: str(), linked_conversation_id: str("Back-office tickets only"), title: str(), attributes: obj("Keyed by attribute id"), body: str("Opening message"), ...author },
    required: ["ticket_type_id"],
    res: "Ticket",
    created: true,
    example: { ticket_type_id: "TYPE_ID", email: "ada@example.com", attributes: { summary: "Export fails" } },
  },
  { method: "get", path: "/tickets/{id}", tag: "Tickets", summary: "Get a ticket", description: "Messages are on GET /conversations/{id}.", res: "Ticket" },
  { method: "patch", path: "/tickets/{id}", tag: "Tickets", summary: "Update state, title or attributes", body: { state: en(["submitted", "in_progress", "waiting_on_customer", "resolved"]), title: str(), attributes: obj(), ...author }, res: "Ticket", example: { state: "resolved" } },

  { method: "get", path: "/boards", tag: "Feedback", summary: "List boards", res: "Board", list: true },
  { method: "get", path: "/post_statuses", tag: "Feedback", summary: "List post statuses", res: "PostStatus", list: true },
  { method: "get", path: "/posts", tag: "Feedback", summary: "List posts", query: { ...PAGE, board_id: str(), status_id: str(), q: str("Search titles"), include_merged: en(["true", "false"]) }, res: "Post", list: true, paginated: true },
  {
    method: "post",
    path: "/posts",
    tag: "Feedback",
    summary: "Create a post",
    description: "On behalf of a contact (contact_email; they vote for and follow it) or a teammate.",
    body: { board_id: str(), title: str(), body: str("Markdown"), contact_email: str(), contact_name: str(), status_id: str(), ...author },
    required: ["board_id", "title"],
    res: "Post",
    created: true,
    example: { board_id: "BOARD_ID", title: "Dark mode", body: "Please add a dark theme.", contact_email: "ada@example.com" },
  },
  { method: "get", path: "/posts/{id}", tag: "Feedback", summary: "Get a post", res: "Post" },
  {
    method: "patch",
    path: "/posts/{id}",
    tag: "Feedback",
    summary: "Update a post",
    description: "Changing status_id adds a status-change comment and emails + notifies followers (unless notify is false).",
    body: { title: str(), body: str(), board_id: str(), owner_id: nstr(), eta: ndate(), tags: arr(str()), pinned: bool(), approved: bool(), status_id: str(), status_message: str(), notify: bool(), ...author },
    res: "Post",
    example: { status_id: "STATUS_ID", status_message: "This is now in progress." },
  },
  { method: "get", path: "/posts/{id}/voters", tag: "Feedback", summary: "List voters", res: "Voter", list: true },
  { method: "post", path: "/posts/{id}/voters", tag: "Feedback", summary: "Add a vote on behalf of a contact", body: { email: str(), name: str() }, required: ["email"], res: "Post", created: true, example: { email: "ada@example.com" } },
  { method: "delete", path: "/posts/{id}/voters", tag: "Feedback", summary: "Remove a vote by email", query: { email: str() } },
  { method: "delete", path: "/posts/{id}/voters/{contact_id}", tag: "Feedback", summary: "Remove a vote by contact id" },
  { method: "get", path: "/posts/{id}/comments", tag: "Feedback", summary: "List comments (including internal)", res: "Comment", list: true },
  {
    method: "post",
    path: "/posts/{id}/comments",
    tag: "Feedback",
    summary: "Add a comment",
    description: "As a contact (contact_email) or a teammate. Public teammate comments email and notify followers.",
    body: { body: str("Markdown"), parent_id: nstr(), is_internal: bool(), contact_email: str(), contact_name: str(), ...author },
    required: ["body"],
    res: "Comment",
    created: true,
    example: { body: "Thanks for the suggestion!" },
  },

  { method: "get", path: "/changelog/entries", tag: "Changelog", summary: "List entries", query: { ...PAGE, state: en(["draft", "scheduled", "published"]) }, res: "ChangelogEntry", list: true, paginated: true },
  {
    method: "post",
    path: "/changelog/entries",
    tag: "Changelog",
    summary: "Create an entry",
    body: { title: str(), body: str("Markdown"), categories: arr(str(), "new, improved, fixed or your own"), cover_image_url: nstr(), linked_post_ids: arr(str()), notify: bool(), slug: str(), status: en(["draft", "published"]), published_at: ndate("Future = scheduled"), ...author },
    required: ["title"],
    res: "ChangelogEntry",
    created: true,
    example: { title: "Dark mode is here", body: "Switch themes from your profile.", categories: ["new"] },
  },
  { method: "get", path: "/changelog/entries/{id}", tag: "Changelog", summary: "Get an entry", res: "ChangelogEntry" },
  { method: "patch", path: "/changelog/entries/{id}", tag: "Changelog", summary: "Update an entry", body: { title: str(), body: str(), categories: arr(str()), cover_image_url: nstr(), linked_post_ids: arr(str()), notify: bool(), slug: str(), status: en(["draft", "published"]), published_at: ndate() }, res: "ChangelogEntry", example: { title: "Dark mode, finally" } },
  { method: "post", path: "/changelog/entries/{id}/publish", tag: "Changelog", summary: "Publish or schedule an entry", body: { published_at: ndate("Omit to publish now"), notify: bool() }, res: "ChangelogEntry", example: { notify: true } },

  { method: "get", path: "/help/collections", tag: "Help center", summary: "List collections", res: "HelpCollection", list: true },
  { method: "post", path: "/help/collections", tag: "Help center", summary: "Create a collection", body: { name: str(), description: nstr(), icon: nstr(), parent_id: nstr(), slug: str() }, required: ["name"], res: "HelpCollection", created: true, example: { name: "Billing" } },
  { method: "get", path: "/help/collections/{id}", tag: "Help center", summary: "Get a collection", res: "HelpCollection" },
  { method: "patch", path: "/help/collections/{id}", tag: "Help center", summary: "Update a collection", body: { name: str(), description: nstr(), icon: nstr(), parent_id: nstr(), slug: str() }, res: "HelpCollection", example: { description: "Invoices, plans and payments" } },
  { method: "get", path: "/help/articles", tag: "Help center", summary: "List articles", query: { ...PAGE, collection_id: str("Collection id, or none"), status: en(["draft", "published"]) }, res: "HelpArticle", list: true, paginated: true },
  { method: "post", path: "/help/articles", tag: "Help center", summary: "Create an article", body: { title: str(), description: nstr(), body: str("Markdown"), collection_id: nstr(), status: en(["draft", "published"]), slug: str(), ...author }, required: ["title"], res: "HelpArticle", created: true, example: { title: "Change your plan", body: "Open **Billing** …", collection_id: "COLLECTION_ID" } },
  { method: "get", path: "/help/articles/{id}", tag: "Help center", summary: "Get an article", res: "HelpArticle" },
  { method: "patch", path: "/help/articles/{id}", tag: "Help center", summary: "Update an article", body: { title: str(), description: nstr(), body: str(), collection_id: nstr(), status: en(["draft", "published"]), slug: str() }, res: "HelpArticle", example: { status: "draft" } },
  { method: "post", path: "/help/articles/{id}/publish", tag: "Help center", summary: "Publish an article", res: "HelpArticle" },

  { method: "get", path: "/status/components", tag: "Status page", summary: "List components", res: "StatusComponent", list: true },
  { method: "patch", path: "/status/components/{id}", tag: "Status page", summary: "Set a component's status", body: { status: en(["operational", "degraded", "partial_outage", "major_outage", "maintenance"]) }, required: ["status"], res: "StatusComponent", example: { status: "degraded" } },
  { method: "get", path: "/status/incidents", tag: "Status page", summary: "List incidents", query: { ...PAGE, state: en(["active", "resolved", "scheduled"]) }, res: "Incident", list: true, paginated: true },
  {
    method: "post",
    path: "/status/incidents",
    tag: "Status page",
    summary: "Create an incident or scheduled maintenance",
    body: { title: str(), impact: en(["none", "minor", "major", "critical"]), status: en(["investigating", "identified", "monitoring", "resolved"]), message: str("First update"), components: componentChanges, notify: bool("Email status subscribers (default true)"), is_maintenance: bool(), scheduled_for: date(), scheduled_until: date(), ...author },
    required: ["title", "message"],
    res: "Incident",
    created: true,
    example: { title: "Slow dashboard", impact: "minor", message: "We're looking into slow page loads.", components: [{ id: "COMPONENT_ID", status: "degraded" }] },
  },
  { method: "get", path: "/status/incidents/{id}", tag: "Status page", summary: "Get an incident with its updates", res: "Incident" },
  {
    method: "patch",
    path: "/status/incidents/{id}",
    tag: "Status page",
    summary: "Update an incident",
    description: "Edit title/impact/window. Pass status + message to post an update at the same time.",
    body: { title: str(), impact: str(), scheduled_for: date(), scheduled_until: date(), status: str(), message: str(), components: componentChanges, notify: bool(), ...author },
    res: "Incident",
    example: { status: "resolved", message: "All systems are back to normal." },
  },
  {
    method: "post",
    path: "/status/incidents/{id}/updates",
    tag: "Status page",
    summary: "Post an incident update",
    body: { status: en(["investigating", "identified", "monitoring", "resolved", "scheduled", "in_progress", "completed"]), message: str(), components: componentChanges, notify: bool(), ...author },
    required: ["status", "message"],
    res: "Incident",
    created: true,
    example: { status: "monitoring", message: "A fix is rolling out." },
  },
  {
    method: "get",
    path: "/status/subscribers",
    tag: "Status page",
    summary: "List status subscribers",
    description: "People who get emails about incidents and maintenance.",
    query: { ...PAGE, email: str("Only this address"), confirmed: en(["true", "false"]) },
    res: "StatusSubscriber",
    list: true,
    paginated: true,
  },
  {
    method: "post",
    path: "/status/subscribers",
    tag: "Status page",
    summary: "Subscribe an address",
    description: "Subscribed and confirmed straight away, with no confirmation email: you're vouching for the address. Returns 201 for a new subscriber and 200 if it was already subscribed. Unconfirmed sign-ups from the status page are confirmed. Someone who unsubscribed themselves (the link in an email) can't be subscribed again this way: that's a 409 with code `unsubscribed`, and they can sign up again on your status page.",
    body: { email: str() },
    required: ["email"],
    res: "StatusSubscriber",
    created: true,
    example: { email: "jane@example.com" },
  },
  {
    method: "get",
    path: "/status/subscribers/unsubscribed",
    tag: "Status page",
    summary: "List people who unsubscribed",
    description: "Addresses that unsubscribed with the link in an email. Subscribe and sync skip them until they sign up again on the status page. Removing someone through the API doesn't add them here.",
    query: { ...PAGE, email: str("Only this address") },
    res: "StatusUnsubscribe",
    list: true,
    paginated: true,
  },
  { method: "delete", path: "/status/subscribers", tag: "Status page", summary: "Unsubscribe an address", description: "Pass the address as ?email=. No email is sent.", query: { email: str("The address to unsubscribe") } },
  { method: "delete", path: "/status/subscribers/{id}", tag: "Status page", summary: "Unsubscribe by id", description: "No email is sent." },
  {
    method: "post",
    path: "/status/subscribers/sync",
    tag: "Status page",
    summary: "Subscribe and unsubscribe in bulk",
    description: "Keeps the list in step with your own users: up to 1,000 addresses in each list per call. Addresses you don't list are left alone, so people who subscribed on the status page themselves stay subscribed. People who unsubscribed themselves are skipped and listed in skipped_unsubscribed. Nobody is emailed.",
    body: { subscribe: arr(str()), unsubscribe: arr(str()) },
    res: "StatusSubscriberSync",
    example: { subscribe: ["jane@example.com", "sam@example.com"], unsubscribe: ["former@example.com"] },
  },
];

const errorResponse = (description: string) => ({ description, content: { "application/json": { schema: ref("Error") } } });

function operation(op: Op) {
  const pathParams = [...op.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: str() }));
  const queryParams = Object.entries(op.query ?? {}).map(([name, schema]) => ({ name, in: "query", required: false, schema }));
  const dataSchema = op.res ? (op.list ? model({ data: arr(ref(op.res)), next_cursor: { type: ["string", "null"], description: op.paginated ? "Pass as cursor for the next page" : "Always null" } }) : model({ data: ref(op.res) })) : model({ data: obj() });
  const write = op.method !== "get";
  return {
    operationId: `${op.method}${op.path.replace(/\{(\w+)\}/g, "By_$1").replace(/[^a-zA-Z0-9]+(.)?/g, (_m, ch: string | undefined) => (ch ? ch.toUpperCase() : ""))}`,
    tags: [op.tag],
    summary: op.summary,
    ...(op.description ? { description: op.description } : {}),
    "x-scope": write ? "read_write" : "read",
    parameters: [...pathParams, ...queryParams],
    ...(op.body
      ? {
          requestBody: {
            required: Boolean(op.required?.length),
            content: { "application/json": { schema: { type: "object", properties: op.body, ...(op.required ? { required: op.required } : {}) }, ...(op.example ? { example: op.example } : {}) } },
          },
        }
      : {}),
    responses: {
      [op.created ? "201" : "200"]: { description: "OK", content: { "application/json": { schema: dataSchema } } },
      "401": errorResponse("Missing, invalid or revoked API key"),
      ...(write ? { "403": errorResponse("The key is read-only (insufficient_scope)") } : {}),
      ...(op.path.includes("{") ? { "404": errorResponse("Not found") } : {}),
      ...(write ? { "400": errorResponse("Invalid request body"), "422": errorResponse("The request was understood but can't be applied") } : {}),
      "429": errorResponse("Rate limit exceeded (600 requests per minute per key)"),
    },
  };
}

let cached: Record<string, unknown> | null = null;

export function openApiDocument() {
  if (cached) return cached;
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of ops) (paths[op.path] ??= {})[op.method] = operation(op);
  const webhooks: Record<string, unknown> = {};
  for (const [type, description] of Object.entries(EVENT_TYPES)) {
    webhooks[type] = {
      post: {
        summary: type,
        description,
        parameters: [
          { name: "Nookling-Event", in: "header", schema: str() },
          { name: "Nookling-Delivery", in: "header", schema: str() },
          { name: "Nookling-Signature", in: "header", schema: str("t=<unix seconds>,v1=<hex HMAC-SHA256 of `<t>.<raw body>` with the endpoint's signing secret>") },
        ],
        requestBody: { content: { "application/json": { schema: ref("WebhookEvent") } } },
        responses: { "200": { description: "Any 2xx acknowledges the delivery; anything else is retried with backoff (8 attempts over about 24 hours)." } },
      },
    };
  }
  cached = {
    openapi: "3.1.0",
    info: {
      title: "Nookling API",
      version: "1.0.0",
      description:
        "REST API for your Nookling workspace. Authenticate with `Authorization: Bearer nk_live_…` (create keys in Settings → API & webhooks). " +
        "Lists return `{ data, next_cursor }` (newest first; pass `limit` and `cursor`), single objects `{ data }`, errors `{ error: { code, message } }`. " +
        "Fields are snake_case and timestamps ISO 8601. Each key may make 600 requests per minute; see the X-RateLimit-* headers.",
    },
    servers: [{ url: `${config.appUrl}/api/v1` }],
    security: [{ bearerAuth: [] }],
    tags: ["Contacts", "Events", "Companies", "Conversations", "Tickets", "Feedback", "Changelog", "Help center", "Status page", "Teammates"].map((name) => ({ name })),
    paths,
    webhooks,
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", description: "API key, e.g. nk_live_…" } },
      schemas,
    },
  };
  return cached;
}
