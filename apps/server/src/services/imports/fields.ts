/**
 * Import targets and the fields each one accepts, with the header names other tools use for them
 * (Featurebase, Canny, Quackback, Intercom, UserVoice, Help Scout, Zendesk, Productboard …).
 */

export const IMPORT_TYPES = ["contacts", "companies", "posts", "articles", "changelog", "conversations"] as const;
export type ImportType = (typeof IMPORT_TYPES)[number];

export type FieldDef = {
  key: string;
  label: string;
  required?: boolean;
  hint?: string;
  /** Normalized header names that map to this field (lowercase, spaces/underscores/dashes collapsed). */
  aliases: string[];
  /** Values get mapped one-by-one to Nookling records in the wizard (statuses, boards). */
  valueMap?: "status" | "board";
};

export const IMPORT_FIELDS: Record<ImportType, FieldDef[]> = {
  contacts: [
    { key: "email", label: "Email", hint: "Email or external ID is required on every row.", aliases: ["email", "email address", "e-mail", "user email", "contact email", "customer email", "mail"] },
    { key: "name", label: "Name", aliases: ["name", "full name", "user name", "username", "display name", "contact name", "customer name"] },
    { key: "firstName", label: "First name", hint: "Joined with last name when there is no name column.", aliases: ["first name", "firstname", "given name"] },
    { key: "lastName", label: "Last name", aliases: ["last name", "lastname", "surname", "family name"] },
    { key: "externalId", label: "External ID", hint: "Your app's user ID (the messenger's user_id).", aliases: ["external id", "user id", "userid", "external user id", "customer id", "external_id", "uid", "unique id"] },
    { key: "avatarUrl", label: "Avatar URL", aliases: ["avatar", "avatar url", "avatar image url", "profile picture", "picture", "image url", "photo"] },
    { key: "createdAt", label: "Created at", aliases: ["created at", "created", "signed up", "signed up at", "signup date", "first seen", "first seen at", "date created", "created date", "registered at"] },
    { key: "company", label: "Company", hint: "Company name. Adds the contact to it, creating the company if needed.", aliases: ["company", "company name", "organization", "organisation", "account", "account name", "org"] },
    { key: "companyId", label: "Company ID", hint: "Your app's company ID; matched before the name.", aliases: ["company id", "company external id", "account id", "organization id", "org id"] },
  ],
  companies: [
    { key: "externalId", label: "Company ID", hint: "Your app's company ID (the messenger's company.id); re-imports match on it, then on name.", aliases: ["company id", "external id", "id", "account id", "organization id", "external_id", "remote id"] },
    { key: "name", label: "Name", required: true, aliases: ["name", "company name", "company", "account name", "organization", "organisation", "organization name"] },
    { key: "website", label: "Website", aliases: ["website", "domain", "url", "web", "homepage", "company website", "company domain"] },
    { key: "plan", label: "Plan", aliases: ["plan", "plan name", "subscription", "tier", "pricing plan"] },
    { key: "monthlySpend", label: "Monthly spend", hint: "In currency units, e.g. 49.99. Currency symbols and thousands separators are ignored.", aliases: ["monthly spend", "mrr", "monthly revenue", "spend", "revenue", "monthly recurring revenue"] },
    { key: "size", label: "Employees", aliases: ["size", "employees", "company size", "employee count", "number of employees", "headcount", "seats"] },
    { key: "createdAt", label: "Signed up at", hint: "When the company signed up in your app.", aliases: ["remote created at", "signed up at", "signed up", "created at", "created", "signup date", "company created at"] },
  ],
  posts: [
    { key: "sourceId", label: "Source ID", hint: "The post's ID in the old tool; re-imports match on it.", aliases: ["id", "post id", "idea id", "submission id", "feature id"] },
    { key: "title", label: "Title", required: true, aliases: ["title", "post title", "idea title", "name", "subject", "feature", "idea", "suggestion"] },
    { key: "body", label: "Details", aliases: ["details", "description", "body", "content", "post details", "post content", "text", "idea description", "post body"] },
    { key: "board", label: "Board", valueMap: "board", aliases: ["board", "board name", "category", "forum", "forum name", "post category", "type", "project"] },
    { key: "status", label: "Status", valueMap: "status", aliases: ["status", "post status", "state", "stage", "idea status"] },
    { key: "authorEmail", label: "Author email", aliases: ["author email", "email", "created by email", "user email", "creator email", "submitter email", "author e-mail", "posted by email"] },
    { key: "authorName", label: "Author name", aliases: ["author", "author name", "created by", "user name", "creator", "creator name", "submitter", "submitter name", "posted by"] },
    { key: "createdAt", label: "Created at", aliases: ["created at", "created", "date", "created date", "date created", "submitted at", "post date", "creation date", "timestamp"] },
    { key: "tags", label: "Tags", hint: "Comma or semicolon separated.", aliases: ["tags", "tag", "labels", "label", "post tags"] },
    { key: "voteCount", label: "Vote count", hint: "Used when voter emails are missing or fewer.", aliases: ["upvotes", "votes", "vote count", "score", "upvote count", "total votes", "num votes", "likes", "supporters"] },
    { key: "voters", label: "Voter emails", hint: "Comma, semicolon or newline separated; creates real votes.", aliases: ["voters", "voter emails", "voter email", "upvoters", "upvoter emails", "voters emails", "supporter emails"] },
    { key: "eta", label: "ETA", aliases: ["eta", "estimated", "estimated date", "release date", "due date", "target date"] },
    { key: "comments", label: "Comments", hint: "One comment per line. \"email: text\" lines are attributed to that person.", aliases: ["comments", "comment", "replies", "comment text"] },
  ],
  articles: [
    { key: "sourceId", label: "Source ID", aliases: ["id", "article id"] },
    { key: "title", label: "Title", required: true, aliases: ["title", "article title", "name", "subject", "question"] },
    { key: "body", label: "Body", hint: "Markdown or HTML (converted to Markdown).", aliases: ["body", "content", "text", "article body", "html", "body html", "answer", "article content", "markdown"] },
    { key: "description", label: "Description", aliases: ["description", "summary", "excerpt", "subtitle"] },
    { key: "collection", label: "Collection", aliases: ["collection", "category", "section", "folder", "collection name", "category name", "parent"] },
    { key: "status", label: "Status", hint: "\"published\", \"live\" or \"public\" publish the article; anything else is a draft.", aliases: ["status", "state", "published", "visibility"] },
    { key: "slug", label: "Slug", aliases: ["slug", "url slug", "permalink", "handle"] },
    { key: "createdAt", label: "Created at", aliases: ["created at", "created", "date", "created date", "published at", "updated at"] },
  ],
  changelog: [
    { key: "sourceId", label: "Source ID", aliases: ["id", "entry id", "changelog id"] },
    { key: "title", label: "Title", required: true, aliases: ["title", "name", "subject", "headline", "release"] },
    { key: "body", label: "Body", hint: "Markdown or HTML (converted to Markdown).", aliases: ["body", "content", "details", "description", "text", "html", "markdown"] },
    { key: "publishedAt", label: "Date", aliases: ["date", "published at", "published", "publish date", "release date", "created at", "created"] },
    { key: "categories", label: "Categories", hint: "Comma or semicolon separated, e.g. New, Improved, Fixed.", aliases: ["categories", "category", "tags", "labels", "types", "type"] },
    { key: "status", label: "Status", hint: "\"draft\" keeps it unpublished; anything else publishes it.", aliases: ["status", "state", "visibility"] },
    { key: "slug", label: "Slug", aliases: ["slug", "url slug", "permalink"] },
    { key: "coverImageUrl", label: "Cover image URL", aliases: ["cover image", "cover image url", "image", "featured image", "banner"] },
  ],
  conversations: [
    { key: "conversationId", label: "Conversation ID", required: true, hint: "Rows with the same ID become one conversation.", aliases: ["conversation id", "conversation", "thread id", "ticket id", "conversation_id", "id"] },
    { key: "contactEmail", label: "Contact email", aliases: ["contact email", "customer email", "user email", "email", "requester email", "from email", "lead email"] },
    { key: "contactName", label: "Contact name", aliases: ["contact name", "customer name", "user name", "requester", "requester name", "name"] },
    { key: "subject", label: "Subject", aliases: ["subject", "title", "conversation subject", "conversation title"] },
    { key: "createdAt", label: "Conversation created at", aliases: ["created at", "conversation created at", "conversation started", "started at", "opened at"] },
    { key: "authorType", label: "Author type", hint: "user/contact/customer, admin/agent/teammate, bot, note.", aliases: ["author type", "part type", "sender type", "from type", "message author type", "author role", "type"] },
    { key: "authorEmail", label: "Author email", hint: "Matched to teammates for agent messages.", aliases: ["author email", "sender email", "from", "admin email", "teammate email", "agent email"] },
    { key: "body", label: "Message", required: true, aliases: ["message", "body", "message body", "text", "content", "part body", "message text"] },
    { key: "sentAt", label: "Sent at", aliases: ["sent at", "message created at", "message date", "timestamp", "date", "part created at", "time"] },
    { key: "status", label: "Status", hint: "open, snoozed or closed. Imported conversations are closed by default.", aliases: ["status", "state", "conversation status"] },
  ],
};

export const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[_\-.]+/g, " ")
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Headers that look like bookkeeping from an export, not worth keeping as contact attributes. */
const SKIP_AS_ATTRIBUTE = new Set(["id", "kind", "last seen at", "updated at", "type", "role", "contact id", "nookling id", "people", "created at"]);

/**
 * Match CSV headers to target fields: exact alias first, then "header contains alias" for longer aliases.
 * Each header is used once; fields are matched in priority order (earlier aliases win).
 */
export function suggestMapping(type: ImportType, headers: string[]) {
  const fields = IMPORT_FIELDS[type];
  const normalized = headers.map(norm);
  const used = new Set<number>();
  const mapping: Record<string, string> = {};
  // Pass 1: exact alias matches (alias order = priority).
  for (const f of fields) {
    for (const alias of f.aliases) {
      const i = normalized.findIndex((h, idx) => !used.has(idx) && h === norm(alias));
      if (i >= 0) {
        mapping[f.key] = headers[i];
        used.add(i);
        break;
      }
    }
  }
  // Pass 2: fuzzy "contains" for fields still unmapped (only multi-word aliases, to avoid "id" matching everything).
  for (const f of fields) {
    if (mapping[f.key]) continue;
    for (const alias of f.aliases) {
      const a = norm(alias);
      if (!a.includes(" ")) continue;
      const i = normalized.findIndex((h, idx) => !used.has(idx) && h.includes(a));
      if (i >= 0) {
        mapping[f.key] = headers[i];
        used.add(i);
        break;
      }
    }
  }
  const attributeColumns =
    type === "contacts" || type === "companies" ? headers.filter((h, i) => !used.has(i) && !SKIP_AS_ATTRIBUTE.has(normalized[i])) : [];
  return { mapping, attributeColumns };
}

/** Contact attribute key from a CSV header: "Company size" → company_size. */
export const attributeKey = (header: string) => norm(header).replace(/ /g, "_") || "column";
