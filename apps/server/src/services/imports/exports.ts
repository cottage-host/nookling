import { and, asc, eq, gte, inArray, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import { getTableName, is } from "drizzle-orm";
import { PgTable, type PgColumn } from "drizzle-orm/pg-core";
import { stringify } from "csv-stringify/sync";
import { db, schema } from "../../db/index.js";
import { publicUrl } from "../../lib/domains.js";

export const EXPORT_DATASETS = [
  "contacts",
  "companies",
  "conversations",
  "messages",
  "tickets",
  "posts",
  "comments",
  "articles",
  "changelog",
  "incidents",
] as const;
export type ExportDataset = (typeof EXPORT_DATASETS)[number];

export type ExportRange = { from?: Date | null; to?: Date | null; voters?: boolean };

const PAGE = 1000;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : "");

function range(col: PgColumn, r: ExportRange): SQL | undefined {
  const conds = [r.from ? gte(col, r.from) : undefined, r.to ? lt(col, r.to) : undefined].filter(Boolean) as SQL[];
  return conds.length ? and(...conds) : undefined;
}

/** Page through a query by offset (stable order by created_at, id). */
async function* pages<T>(load: (offset: number, limit: number) => Promise<T[]>) {
  for (let offset = 0; ; offset += PAGE) {
    const rows = await load(offset, PAGE);
    if (rows.length) yield rows;
    if (rows.length < PAGE) return;
  }
}

/** A streamed CSV: UTF-8 BOM (so Excel reads it as UTF-8), header row, then pages of rows. RFC 4180 quoting, CRLF. */
async function* csv(header: string[], body: AsyncIterable<unknown[][]>) {
  yield "﻿" + stringify([header], { record_delimiter: "windows" });
  for await (const rows of body) yield stringify(rows, { record_delimiter: "windows", cast: { boolean: (b) => (b ? "true" : "false"), date: (d) => d.toISOString() } });
}

const contactMap = async (ids: (string | null)[]) => {
  const uniq = [...new Set(ids.filter(Boolean) as string[])];
  if (!uniq.length) return new Map<string, typeof schema.contacts.$inferSelect>();
  const rows = await db.select().from(schema.contacts).where(inArray(schema.contacts.id, uniq));
  return new Map(rows.map((r) => [r.id, r]));
};
const userMap = async () => new Map((await db.select().from(schema.users)).map((u) => [u.id, u]));

function contactsCsv(r: ExportRange) {
  const C = schema.contacts;
  return (async function* () {
    const keys = (await db.execute<{ k: string }>(sql`select distinct jsonb_object_keys(attributes) as k from contacts order by 1`)).map((x) => x.k);
    yield* csv(
      ["ID", "Email", "Name", "External ID", "Avatar URL", "Kind", "Created at", "Last seen at", ...keys],
      (async function* () {
        for await (const rows of pages((o, l) => db.select().from(C).where(range(C.createdAt, r)).orderBy(asc(C.createdAt), asc(C.id)).limit(l).offset(o)))
          yield rows.map((c) => [
            c.id, c.email ?? "", c.name ?? "", c.externalId ?? "", c.avatarUrl ?? "", c.kind, iso(c.createdAt), iso(c.lastSeenAt),
            ...keys.map((k) => {
              const v = c.attributes?.[k];
              return v === undefined || v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
            }),
          ]);
      })(),
    );
  })();
}

/** The same columns the companies importer reads, plus people count; custom attributes as extra columns. */
function companiesCsv(r: ExportRange) {
  const CO = schema.companies;
  return (async function* () {
    const keys = (await db.execute<{ k: string }>(sql`select distinct jsonb_object_keys(custom_attributes) as k from companies order by 1`)).map((x) => x.k);
    yield* csv(
      ["ID", "Company ID", "Name", "Website", "Plan", "Monthly spend", "Employees", "People", "Signed up at", "Created at", "Last seen at", ...keys],
      (async function* () {
        for await (const rows of pages((o, l) =>
          db
            .select({ co: CO, people: sql<number>`(select count(*)::int from company_contacts cc where cc.company_id = "companies"."id")` })
            .from(CO)
            .where(range(CO.createdAt, r))
            .orderBy(asc(CO.createdAt), asc(CO.id))
            .limit(l)
            .offset(o),
        ))
          yield rows.map(({ co, people }) => [
            co.id, co.externalId ?? "", co.name, co.website ?? "", co.plan ?? "", co.monthlySpend === null ? "" : (co.monthlySpend / 100).toFixed(2), co.size ?? "", people,
            iso(co.remoteCreatedAt), iso(co.createdAt), iso(co.lastSeenAt),
            ...keys.map((k) => {
              const v = co.customAttributes?.[k];
              return v === undefined || v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
            }),
          ]);
      })(),
    );
  })();
}

function conversationsCsv(r: ExportRange, tickets: boolean) {
  const C = schema.conversations;
  return (async function* () {
    const users = await userMap();
    const types = new Map((await db.select().from(schema.ticketTypes)).map((t) => [t.id, t]));
    const tagRows = await db
      .select({ conversationId: schema.conversationTags.conversationId, name: schema.tags.name })
      .from(schema.conversationTags)
      .innerJoin(schema.tags, eq(schema.tags.id, schema.conversationTags.tagId));
    const tags = new Map<string, string[]>();
    for (const t of tagRows) tags.set(t.conversationId, [...(tags.get(t.conversationId) ?? []), t.name]);
    const where = and(range(C.createdAt, r), tickets ? isNotNull(C.ticketTypeId) : undefined);
    const header = tickets
      ? ["ID", "Ticket number", "Title", "Type", "Category", "State", "Contact email", "Contact name", "Assignee", "Created at", "Updated at", "Attributes", "Messages"]
      : ["ID", "Number", "Subject", "Contact email", "Contact name", "Channel", "Status", "Assignee", "Tags", "Priority", "Rating", "Rating remark", "Messages", "Created at", "Last message at", "First response at", "Closed at", "Ticket number"];
    yield* csv(
      header,
      (async function* () {
        for await (const rows of pages((o, l) =>
          db
            .select({ c: C, messages: sql<number>`(select count(*)::int from messages m where m.conversation_id = "conversations"."id" and m.author_type <> 'system')` })
            .from(C)
            .where(where)
            .orderBy(asc(C.createdAt), asc(C.id))
            .limit(l)
            .offset(o),
        )) {
          const contacts = await contactMap(rows.flatMap((x) => (x.c.contactId ? [x.c.contactId] : [])));
          yield rows.map(({ c, messages }) => {
            const ct = c.contactId ? contacts.get(c.contactId) : undefined;
            const assignee = c.assigneeId ? (users.get(c.assigneeId)?.email ?? "") : "";
            if (tickets) {
              const type = c.ticketTypeId ? types.get(c.ticketTypeId) : undefined;
              const attrs = Object.fromEntries(Object.entries(c.ticketAttributes ?? {}).map(([k, v]) => [type?.attributes.find((a) => a.id === k)?.name ?? k, v]));
              return [c.id, c.number, c.ticketTitle ?? "", type?.name ?? "", c.ticketCategory ?? "", c.ticketState ?? "", ct?.email ?? "", ct?.name ?? "", assignee, iso(c.ticketCreatedAt ?? c.createdAt), iso(c.updatedAt), JSON.stringify(attrs), messages];
            }
            return [c.id, c.number, c.subject ?? "", ct?.email ?? "", ct?.name ?? "", c.channel, c.status, assignee, (tags.get(c.id) ?? []).join(", "), c.priority, c.rating ?? "", c.ratingRemark ?? "", messages, iso(c.createdAt), iso(c.lastMessageAt), iso(c.firstResponseAt), iso(c.closedAt), c.ticketTypeId ? c.number : ""];
          });
        }
      })(),
    );
  })();
}

/** One row per message — the same columns the conversations importer reads. */
function messagesCsv(r: ExportRange) {
  const C = schema.conversations;
  const M = schema.messages;
  return (async function* () {
    const users = await userMap();
    yield* csv(
      ["Conversation ID", "Conversation number", "Subject", "Contact email", "Contact name", "Channel", "Status", "Created at", "Message ID", "Author type", "Author name", "Author email", "Message", "Sent at"],
      (async function* () {
        for await (const rows of pages((o, l) =>
          db
            .select({ c: C, m: M })
            .from(M)
            .innerJoin(C, eq(C.id, M.conversationId))
            .where(and(range(C.createdAt, r), sql`${M.authorType} <> 'system'`))
            .orderBy(asc(C.createdAt), asc(C.id), asc(M.createdAt), asc(M.id))
            .limit(l)
            .offset(o),
        )) {
          const contacts = await contactMap(rows.flatMap((x) => (x.c.contactId ? [x.c.contactId] : [])));
          yield rows.map(({ c, m }) => {
            const ct = c.contactId ? contacts.get(c.contactId) : undefined;
            const u = m.authorUserId ? users.get(m.authorUserId) : undefined;
            const authorType = m.isNote ? "note" : m.authorType === "agent" ? "admin" : m.authorType === "contact" ? "user" : m.authorType;
            const authorName = m.authorType === "contact" ? (ct?.name ?? "") : (u?.name ?? "");
            const authorEmail = m.authorType === "contact" ? (ct?.email ?? "") : (u?.email ?? "");
            return [c.id, c.number, c.subject ?? "", ct?.email ?? "", ct?.name ?? "", c.channel, c.status, iso(c.createdAt), m.id, authorType, authorName, authorEmail, m.body, iso(m.createdAt)];
          });
        }
      })(),
    );
  })();
}

function postsCsv(r: ExportRange) {
  const P = schema.posts;
  return (async function* () {
    const boards = new Map((await db.select().from(schema.boards)).map((b) => [b.id, b]));
    const statuses = new Map((await db.select().from(schema.postStatuses)).map((s) => [s.id, s]));
    const users = await userMap();
    const header = ["ID", "Number", "Title", "Details", "Board", "Status", "Author name", "Author email", "Votes", "Comments count", "Tags", "ETA", "Created at", "URL"];
    if (r.voters) header.push("Voters");
    yield* csv(
      header,
      (async function* () {
        for await (const rows of pages((o, l) => db.select().from(P).where(and(range(P.createdAt, r), sql`${P.mergedIntoId} is null`)).orderBy(asc(P.createdAt), asc(P.id)).limit(l).offset(o))) {
          const contacts = await contactMap(rows.map((p) => p.authorContactId));
          const voters = new Map<string, string[]>();
          if (r.voters) {
            const v = await db
              .select({ postId: schema.postVotes.postId, email: schema.contacts.email })
              .from(schema.postVotes)
              .innerJoin(schema.contacts, eq(schema.contacts.id, schema.postVotes.contactId))
              .where(and(inArray(schema.postVotes.postId, rows.map((p) => p.id)), isNotNull(schema.contacts.email)));
            for (const x of v) voters.set(x.postId, [...(voters.get(x.postId) ?? []), x.email!]);
          }
          yield rows.map((p) => {
            const author = p.authorContactId ? contacts.get(p.authorContactId) : undefined;
            const team = p.authorUserId ? users.get(p.authorUserId) : undefined;
            const row: unknown[] = [
              p.id, p.number, p.title, p.body, boards.get(p.boardId)?.name ?? "", p.statusId ? (statuses.get(p.statusId)?.name ?? "") : "",
              author?.name ?? team?.name ?? "", author?.email ?? team?.email ?? "", p.voteCount, p.commentCount, p.tags.join(", "), iso(p.eta), iso(p.createdAt),
              publicUrl("portal", `/p/${p.slug}`),
            ];
            if (r.voters) row.push((voters.get(p.id) ?? []).join(", "));
            return row;
          });
        }
      })(),
    );
  })();
}

function commentsCsv(r: ExportRange) {
  const PC = schema.postComments;
  return (async function* () {
    const users = await userMap();
    yield* csv(
      ["Comment ID", "Post ID", "Post title", "Parent comment ID", "Author name", "Author email", "Author type", "Body", "Internal", "Created at"],
      (async function* () {
        for await (const rows of pages((o, l) =>
          db
            .select({ c: PC, postTitle: schema.posts.title })
            .from(PC)
            .innerJoin(schema.posts, eq(schema.posts.id, PC.postId))
            .where(and(range(PC.createdAt, r), sql`${PC.statusChangeId} is null`))
            .orderBy(asc(PC.createdAt), asc(PC.id))
            .limit(l)
            .offset(o),
        )) {
          const contacts = await contactMap(rows.map((x) => x.c.authorContactId));
          yield rows.map(({ c, postTitle }) => {
            const ct = c.authorContactId ? contacts.get(c.authorContactId) : undefined;
            const u = c.authorUserId ? users.get(c.authorUserId) : undefined;
            return [c.id, c.postId, postTitle, c.parentId ?? "", ct?.name ?? u?.name ?? "", ct?.email ?? u?.email ?? "", u ? "team" : ct ? "contact" : "", c.body, c.isInternal, iso(c.createdAt)];
          });
        }
      })(),
    );
  })();
}

function articlesCsv(r: ExportRange) {
  const A = schema.helpArticles;
  return (async function* () {
    const cols = new Map((await db.select().from(schema.helpCollections)).map((c) => [c.id, c]));
    yield* csv(
      ["ID", "Title", "Slug", "Collection", "Status", "Description", "Body", "Views", "Created at", "Updated at", "Published at", "URL"],
      (async function* () {
        for await (const rows of pages((o, l) => db.select().from(A).where(range(A.createdAt, r)).orderBy(asc(A.createdAt), asc(A.id)).limit(l).offset(o)))
          yield rows.map((a) => [
            a.id, a.title, a.slug, a.collectionId ? (cols.get(a.collectionId)?.name ?? "") : "", a.status, a.description ?? "", a.body, a.views,
            iso(a.createdAt), iso(a.updatedAt), iso(a.publishedAt), publicUrl("help", `/help/a/${a.slug}`),
          ]);
      })(),
    );
  })();
}

function changelogCsv(r: ExportRange) {
  const E = schema.changelogEntries;
  return (async function* () {
    yield* csv(
      ["ID", "Title", "Slug", "Status", "Categories", "Date", "Body", "Cover image URL", "Created at"],
      (async function* () {
        for await (const rows of pages((o, l) => db.select().from(E).where(range(E.createdAt, r)).orderBy(asc(E.createdAt), asc(E.id)).limit(l).offset(o)))
          yield rows.map((e) => [e.id, e.title, e.slug, e.status, e.categories.join(", "), iso(e.publishedAt), e.body, e.coverImageUrl ?? "", iso(e.createdAt)]);
      })(),
    );
  })();
}

function incidentsCsv(r: ExportRange) {
  const I = schema.incidents;
  return (async function* () {
    const comps = new Map((await db.select().from(schema.statusComponents)).map((c) => [c.id, c.name]));
    yield* csv(
      ["ID", "Title", "Status", "Impact", "Maintenance", "Automated", "Components", "Scheduled for", "Scheduled until", "Created at", "Resolved at", "Updates"],
      (async function* () {
        for await (const rows of pages((o, l) => db.select().from(I).where(range(I.createdAt, r)).orderBy(asc(I.createdAt), asc(I.id)).limit(l).offset(o))) {
          const ids = rows.map((i) => i.id);
          const updates = await db.select().from(schema.incidentUpdates).where(inArray(schema.incidentUpdates.incidentId, ids)).orderBy(asc(schema.incidentUpdates.createdAt));
          const links = await db.select().from(schema.incidentComponents).where(inArray(schema.incidentComponents.incidentId, ids));
          yield rows.map((i) => [
            i.id, i.title, i.status, i.impact, i.isMaintenance, i.automated,
            links.filter((l) => l.incidentId === i.id).map((l) => `${comps.get(l.componentId) ?? l.componentId} (${l.status})`).join(", "),
            iso(i.scheduledFor), iso(i.scheduledUntil), iso(i.createdAt), iso(i.resolvedAt),
            updates.filter((u) => u.incidentId === i.id).map((u) => `${iso(u.createdAt)} [${u.status}] ${u.body}`).join("\n"),
          ]);
        }
      })(),
    );
  })();
}

export function exportCsv(dataset: ExportDataset, r: ExportRange): AsyncIterable<string> {
  switch (dataset) {
    case "contacts": return contactsCsv(r);
    case "companies": return companiesCsv(r);
    case "conversations": return conversationsCsv(r, false);
    case "tickets": return conversationsCsv(r, true);
    case "messages": return messagesCsv(r);
    case "posts": return postsCsv(r);
    case "comments": return commentsCsv(r);
    case "articles": return articlesCsv(r);
    case "changelog": return changelogCsv(r);
    case "incidents": return incidentsCsv(r);
  }
}

/* ───────────── Full JSON backup ───────────── */

/** Tables that hold credentials or transient state; never part of a backup. */
const EXCLUDED_TABLE = /session|token|api_?key|secret|oauth|oidc|outbox|import_|webhook_deliver/i;
/** Columns that hold credentials, wherever they appear. */
const EXCLUDED_COLUMN = /password|secret|token|hash|api_?key|private_?key/i;
/** Settings values may contain secrets (identity verification secret, SSO client secrets …). */
const redact = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => !EXCLUDED_COLUMN.test(k)).map(([k, x]) => [k, redact(x)]));
  return v;
};

export async function* jsonBackup(): AsyncIterable<string> {
  const tables = (Object.values(schema) as unknown[]).filter((t): t is PgTable => is(t, PgTable));
  yield `{"format":"nookling-backup","version":1,"exportedAt":${JSON.stringify(new Date().toISOString())},"tables":{`;
  let firstTable = true;
  for (const table of tables) {
    const name = getTableName(table);
    if (EXCLUDED_TABLE.test(name)) continue;
    yield `${firstTable ? "" : ","}${JSON.stringify(name)}:[`;
    firstTable = false;
    let first = true;
    for (let offset = 0; ; offset += PAGE) {
      const rows = (await db.execute(sql`select * from ${table} order by 1 limit ${PAGE} offset ${offset}`)) as unknown as Record<string, unknown>[];
      for (const row of rows) {
        const clean = Object.fromEntries(Object.entries(row).filter(([k]) => !EXCLUDED_COLUMN.test(k)));
        yield (first ? "" : ",") + JSON.stringify(name === "settings" ? redact(clean) : clean);
        first = false;
      }
      if (rows.length < PAGE) break;
    }
    yield "]";
  }
  yield "}}";
}
