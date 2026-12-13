/* Mirrors apps/server/src/routes/imports.ts and services/imports/**. */

export type ImportType = "contacts" | "companies" | "posts" | "articles" | "changelog" | "conversations";
export type ExportDataset = "contacts" | "companies" | "conversations" | "messages" | "tickets" | "posts" | "comments" | "articles" | "changelog" | "incidents";

export type FieldDef = { key: string; label: string; required?: boolean; hint?: string; aliases: string[]; valueMap?: "status" | "board" };
export type FieldsResponse = { types: ImportType[]; fields: Record<ImportType, FieldDef[]>; exports: ExportDataset[] };

export type ImportOptions = {
  dryRun: boolean;
  dedupe: "skip" | "update";
  createMissing: boolean;
  defaultBoardId?: string | null;
  defaultStatusId?: string | null;
  defaultCollectionId?: string | null;
  defaultPublishStatus: "published" | "draft";
  valueMaps: { status: Record<string, string>; board: Record<string, string> };
  attributeColumns: string[];
  conversationStatus: "closed" | "open";
  channel: "chat" | "email";
};

export type ImportJob = {
  id: string;
  type: ImportType;
  filename: string;
  status: "pending" | "queued" | "running" | "done" | "failed" | "cancelled";
  dryRun: boolean;
  headers: string[];
  mapping: Record<string, string>;
  options: Partial<ImportOptions>;
  totalRows: number;
  processedRows: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: { row: number; message: string }[];
  errorCount: number;
  error: string | null;
  createdBy: { id: string; name: string } | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
};

export type Preview = { headers: string[]; preview: string[][]; rowCount: number; delimiter: string };
export type UploadResponse = Preview & { job: ImportJob; suggestedMapping: Record<string, string>; attributeColumns: string[] };
export type ColumnValue = { value: string; count: number; suggestion: string | null };

export const TYPE_LABELS: Record<ImportType, { label: string; noun: string; one: string; description: string }> = {
  contacts: { label: "Contacts", noun: "contacts", one: "contact", description: "People with email, name, external ID and custom attributes. From Intercom, Featurebase or any user list." },
  companies: { label: "Companies", noun: "companies", one: "company", description: "Accounts with plan, monthly spend, employees and custom attributes. Matched on company ID, then name." },
  posts: { label: "Feedback posts", noun: "posts", one: "post", description: "Ideas with boards, statuses, votes, voters and comments. From Featurebase, Canny, Quackback or UserVoice." },
  articles: { label: "Help articles", noun: "articles", one: "article", description: "Articles in Markdown or HTML, grouped into collections. From Intercom, Featurebase or Help Scout." },
  changelog: { label: "Changelog entries", noun: "entries", one: "entry", description: "Release notes with dates and categories. Subscribers aren't emailed." },
  conversations: { label: "Conversations", noun: "conversations", one: "conversation", description: "One row per message, grouped by conversation ID. Imported as closed history, with no emails sent." },
};

export const isFinished = (s: ImportJob["status"]) => s === "done" || s === "failed" || s === "cancelled";
