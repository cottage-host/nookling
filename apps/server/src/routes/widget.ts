import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { fireTrigger, pageDelays } from "../services/workflows/engine.js";
import { EventError, allowMessengerEvent, cleanMetadata, cleanName, pageVisit, recordEvent } from "../services/events.js";
import { and, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, type Contact, contactIdFromPortalIdentity, contactIdFromToken, contactToken, meContact, publicUser, requireContact, requireUser } from "../lib/auth.js";
import { badRequest, forbidden, notFound, unauthorized } from "../lib/errors.js";
import { getSetting, publicSettings } from "../lib/settings.js";
import { publicUrl } from "../lib/domains.js";
import crypto from "node:crypto";
import { hmac, safeEqual, sha256 } from "../lib/crypto.js";
import { queueEmail } from "../services/email.js";
import { onlineAgentIds, publish } from "../lib/realtime.js";
import { config } from "../config.js";
import { mergeContacts } from "../services/contacts.js";
import { addMessage, createConversation, markReadByContact, messageDTOs, type Attachment, type Conversation } from "../services/conversations.js";
import { createTicket, getUsableType, listTicketTypes, publicTicketDTO, publicTicketTypeDTO, ticketTypesById } from "../services/tickets.js";
import { emitContactCreated } from "../services/webhooks/events.js";
import { syncIdentifiedCompanies } from "../services/companies.js";

/**
 * The customer-facing messenger API (mounted at /api/widget).
 * The iframe authenticates every call with `Authorization: Contact <token>`;
 * /boot hands out that token (anonymous lead or identified user).
 */
export const widget = new Hono<AppEnv>();

/* ───────────── helpers ───────────── */

const originOf = (u: string | null | undefined) => {
  if (!u) return null;
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
};

/** Enforce settings.widget.allowedOrigins against the host page (when configured). */
async function checkOrigin(hostUrl: string | undefined, hostOrigin: string | undefined, header: string | undefined) {
  const { allowedOrigins } = await getSetting("widget");
  const allowed = (allowedOrigins ?? []).map((o) => originOf(o) ?? o.replace(/\/$/, "")).filter(Boolean);
  if (!allowed.length) return;
  allowed.push(config.appUrl);
  const candidates = [originOf(hostUrl), hostOrigin, header].filter((o): o is string => Boolean(o) && o !== "null");
  // Calls from the iframe carry the app's own Origin; the host page is what matters.
  const host = candidates.find((o) => o !== config.appUrl) ?? candidates[0];
  if (!host || !allowed.includes(host)) throw forbidden("This website isn't allowed to use the messenger");
}

/** Token bucket per contact for message creation: burst of 12, refills one every 2s. */
const buckets = new Map<string, { tokens: number; at: number }>();
const BUCKET_SIZE = 12;
const REFILL_MS = 2000;
function rateLimit(contactId: string) {
  const now = Date.now();
  const b = buckets.get(contactId) ?? { tokens: BUCKET_SIZE, at: now };
  b.tokens = Math.min(BUCKET_SIZE, b.tokens + (now - b.at) / REFILL_MS);
  b.at = now;
  if (b.tokens < 1) {
    buckets.set(contactId, b);
    throw new HTTPException(429, { message: "You're sending messages too quickly. Wait a moment and try again." });
  }
  b.tokens -= 1;
  buckets.set(contactId, b);
  if (buckets.size > 10_000) for (const [k, v] of buckets) if (now - v.at > 10 * 60_000) buckets.delete(k);
}

async function resolveAttachments(input: { id: string }[] | undefined): Promise<Attachment[]> {
  if (!input?.length) return [];
  const ids = input.map((a) => a.id).slice(0, 10);
  const rows = await db.select().from(schema.uploads).where(inArray(schema.uploads.id, ids));
  return rows.map((r) => ({ id: r.id, filename: r.filename, contentType: r.contentType, size: r.size }));
}

/** Up to three team members to show in the messenger, online and available first. */
async function teamPreview() {
  const users = await db.select().from(schema.users);
  const online = new Set(onlineAgentIds());
  const score = (u: (typeof users)[number]) => (online.has(u.id) ? 0 : 2) + (u.away ? 1 : 0) + (u.avatarUrl ? 0 : 0.5);
  const sorted = [...users].sort((a, b) => score(a) - score(b));
  return {
    team: sorted.slice(0, 3).map((u) => ({ name: u.name.split(" ")[0], avatarUrl: u.avatarUrl })),
    online: users.some((u) => online.has(u.id) && !u.away),
  };
}

/** Agent/bot messages the contact hasn't read yet, per conversation. */
async function unreadByConversation(contactId: string) {
  const rows = await db
    .select({ conversationId: schema.messages.conversationId, n: sql<number>`count(*)::int` })
    .from(schema.messages)
    .innerJoin(schema.conversations, eq(schema.conversations.id, schema.messages.conversationId))
    .where(
      and(
        eq(schema.conversations.contactId, contactId),
        eq(schema.messages.isNote, false),
        inArray(schema.messages.authorType, ["agent", "bot"]),
        sql`${schema.messages.createdAt} > coalesce(${schema.conversations.contactLastReadAt}, 'epoch'::timestamptz)`,
      ),
    )
    .groupBy(schema.messages.conversationId);
  return new Map(rows.map((r) => [r.conversationId, Number(r.n)]));
}

async function ownConversation(c: { get: (k: "contact") => Contact | null }, id: string) {
  const contact = c.get("contact")!;
  const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, id) });
  // Back-office tickets are internal: to the contact they don't exist.
  if (!conv || conv.contactId !== contact.id || conv.ticketCategory === "back_office") throw notFound("Conversation not found");
  return conv;
}

/** Conversations the contact may see (everything but back-office tickets). */
const contactCanSee = sql`${schema.conversations.ticketCategory} is distinct from 'back_office'`;

/** Messages the contact may see: no notes, no system events except "closed". */
const visibleToContact = or(
  and(eq(schema.messages.isNote, false), ne(schema.messages.authorType, "system")),
  and(eq(schema.messages.authorType, "system"), sql`${schema.messages.event}->>'kind' = 'closed'`),
  and(
    eq(schema.messages.authorType, "system"),
    eq(schema.messages.isNote, false),
    sql`${schema.messages.event}->>'kind' in ('ticket_created', 'ticket_state')`,
  ),
);

const attachmentsSchema = z.array(z.object({ id: z.string().min(1) })).max(10).optional();
const bodySchema = z.object({ body: z.string().max(10_000).default(""), attachments: attachmentsSchema });

/* ───────────── boot ───────────── */

const bootSchema = z.object({
  token: z.string().nullish(),
  /** From the portal page for its signed-in customer (GET /api/portal/auth/messenger-identity). */
  portal_identity: z.string().max(300).nullish(),
  user_id: z.union([z.string(), z.number()]).nullish().transform((v) => (v == null || v === "" ? null : String(v))),
  email: z.string().trim().toLowerCase().email().nullish().or(z.literal("").transform(() => null)),
  name: z.string().trim().max(200).nullish(),
  user_hash: z.string().nullish(),
  created_at: z.union([z.number(), z.string()]).nullish(),
  attributes: z.record(z.string(), z.unknown()).nullish(),
  /** Identified users only: `{ id, name, plan, monthly_spend, … }`; validated leniently in services/companies. */
  company: z.unknown().optional(),
  companies: z.unknown().optional(),
  url: z.string().max(2000).nullish(),
  origin: z.string().max(300).nullish(),
  referrer: z.string().max(2000).nullish(),
});

widget.post("/boot", async (c) => {
  const input = bootSchema.parse(await c.req.json());
  await checkOrigin(input.url ?? undefined, input.origin ?? undefined, c.req.header("origin"));

  const identity = await getSetting("identity");
  const identifier = input.user_id ?? input.email ?? null;
  if (identifier && identity.enforce) {
    const expected = hmac(identity.secret, identifier);
    if (!input.user_hash || !safeEqual(expected, input.user_hash.toLowerCase()))
      throw unauthorized("Identity verification failed: user_hash doesn't match");
  }

  const tokenId = contactIdFromToken(input.token);
  let current = tokenId ? ((await db.query.contacts.findFirst({ where: eq(schema.contacts.id, tokenId) })) ?? null) : null;
  if (current?.blocked) throw forbidden("This messenger session has been blocked");

  const attrs: Record<string, unknown> = { ...(input.attributes ?? {}) };
  if (input.created_at != null) attrs.signedUpAt = input.created_at;
  const now = new Date();
  const seen = {
    lastSeenAt: now,
    lastSeenUrl: input.url?.slice(0, 2000) ?? null,
    userAgent: c.req.header("user-agent")?.slice(0, 500) ?? null,
  };

  // On your own portal, the page vouches for the customer signed in there: chat as their account.
  const portalContactId = contactIdFromPortalIdentity(input.portal_identity, tokenId);
  const portalContact = portalContactId ? ((await db.query.contacts.findFirst({ where: eq(schema.contacts.id, portalContactId) })) ?? null) : null;
  if (portalContact?.blocked) throw forbidden("This messenger session has been blocked");

  let contact: Contact;
  if (portalContact) {
    [contact] = await db
      .update(schema.contacts)
      .set({ ...seen, ...(Object.keys(attrs).length ? { attributes: { ...portalContact.attributes, ...attrs } } : {}) })
      .where(eq(schema.contacts.id, portalContact.id))
      .returning();
    // Chats started anonymously on this device before signing in move to the account.
    if (current && current.kind === "lead" && current.id !== contact.id) await mergeContacts(current.id, contact.id);
  } else if (identifier) {
    let found =
      (input.user_id && (await db.query.contacts.findFirst({ where: eq(schema.contacts.externalId, input.user_id) }))) ||
      (input.email &&
        (await db.query.contacts.findFirst({
          where: and(eq(schema.contacts.email, input.email), ...(input.user_id ? [sql`${schema.contacts.externalId} is null`] : [])),
          orderBy: [desc(schema.contacts.kind)], // prefer "user" over "lead"
        }))) ||
      null;
    if (found?.blocked) throw forbidden("This messenger session has been blocked");

    // An anonymous lead identifying for the first time becomes the user in place.
    if (!found && current?.kind === "lead") found = current;

    const patch = {
      ...seen,
      kind: "user" as const,
      ...(input.user_id ? { externalId: input.user_id } : {}),
      ...(input.email ? { email: input.email } : {}),
      ...(input.name ? { name: input.name } : {}),
    };
    if (found) {
      [contact] = await db
        .update(schema.contacts)
        .set({ ...patch, attributes: { ...found.attributes, ...attrs } })
        .where(eq(schema.contacts.id, found.id))
        .returning();
    } else {
      [contact] = await db.insert(schema.contacts).values({ ...patch, attributes: attrs }).returning();
      emitContactCreated(contact.id);
    }
    if (current && current.kind === "lead" && current.id !== contact.id) await mergeContacts(current.id, contact.id);
    // Verified above when identity verification is enforced, like the user's own attributes.
    if (input.company || input.companies) await syncIdentifiedCompanies(contact.id, input.company, input.companies);
  } else {
    // Anonymous visit. Keep the existing session unless it's an identified user we can no longer verify.
    if (current && current.kind === "user" && identity.enforce) current = null;
    if (current) {
      [contact] = await db
        .update(schema.contacts)
        .set({ ...seen, ...(Object.keys(attrs).length ? { attributes: { ...current.attributes, ...attrs } } : {}) })
        .where(eq(schema.contacts.id, current.id))
        .returning();
    } else {
      [contact] = await db.insert(schema.contacts).values({ ...seen, kind: "lead", attributes: attrs }).returning();
      emitContactCreated(contact.id);
    }
  }

  const [pub, team, unread, types, ticketCount, delays] = await Promise.all([
    publicSettings(),
    teamPreview(),
    unreadByConversation(contact.id),
    listTicketTypes(false),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.conversations)
      .where(and(eq(schema.conversations.contactId, contact.id), eq(schema.conversations.ticketCategory, "customer"))),
    pageDelays(),
  ]);
  return c.json({
    token: contactToken(contact.id),
    contact: meContact(contact),
    settings: messengerSettings(pub),
    team: team.team,
    online: team.online,
    unreadCount: [...unread.values()].reduce((a, b) => a + b, 0),
    tickets: messengerTickets(pub, types, ticketCount[0].n),
    /** Seconds on a page that "visits a page" workflows wait for; the messenger reports each. */
    pageDelays: delays,
  });
});

type PublicSettings = Awaited<ReturnType<typeof publicSettings>>;

/** The settings a booted messenger gets: the widget settings, narrowed by what the workspace has turned on. */
function messengerSettings(pub: PublicSettings) {
  return {
    ...pub.widget,
    // Help and News live in the messenger itself, so they only need their module in use.
    showHelp: pub.widget.showHelp && pub.workspace.features.help,
    showNews: pub.widget.showNews && pub.workspace.features.changelog,
    // Status and feedback cards link to the portal, so the portal page has to be on too.
    showStatus: pub.widget.showStatus && pub.workspace.modules.status,
    showFeedback: pub.widget.showFeedback && pub.workspace.modules.feedback,
    // The GIF button only shows once there's a key to search with.
    gifs: pub.widget.gifs && Boolean(pub.widget.klipyAppKey.trim()),
    klipyAppKey: pub.widget.gifs ? pub.widget.klipyAppKey.trim() : "",
    links: { status: publicUrl("status", "/status"), feedback: publicUrl("portal", "/feedback"), portal: publicUrl("portal", "/"), help: publicUrl("help", "/help") },
    workspace: { name: pub.workspace.name, logoUrl: pub.workspace.logoUrl },
    aiAgent: pub.aiAgent,
  };
}

function messengerTickets(pub: PublicSettings, types: Awaited<ReturnType<typeof listTicketTypes>>, count: number) {
  const customerTypes = types.filter((t) => t.category === "customer");
  return {
    /** Show the Tickets tab: turned on, and a customer ticket type exists or the contact already has tickets. */
    enabled: pub.widget.showTickets && (customerTypes.length > 0 || count > 0),
    count,
    types: pub.widget.showTickets ? customerTypes.filter((t) => t.customerCanCreate).map(publicTicketTypeDTO) : [],
  };
}

/**
 * POST /api/widget/preview (staff): what a new visitor's messenger would boot with, using the unsaved
 * widget settings in the body. Creates no contact and returns no token; the settings page shows the
 * real messenger with it.
 */
widget.post("/preview", requireUser, async (c) => {
  const draft = z.record(z.string(), z.unknown()).parse(await c.req.json().catch(() => ({})));
  const [pub, team, types] = await Promise.all([publicSettings(), teamPreview(), listTicketTypes(false)]);
  const known = Object.fromEntries(Object.entries(draft).filter(([k]) => k in pub.widget && k !== "allowedOrigins"));
  const merged: PublicSettings = { ...pub, widget: { ...pub.widget, ...known, color: "color" in draft ? (typeof draft.color === "string" && draft.color) || pub.workspace.brandColor : pub.widget.color } as PublicSettings["widget"] };
  return c.json({
    token: "",
    // The settings page can preview a visitor whose name is known, to show the greeting with it.
    contact: { id: "preview", name: typeof draft.previewName === "string" ? draft.previewName.slice(0, 100) : null, email: null, avatarUrl: null, kind: "lead" },
    settings: messengerSettings(merged),
    team: team.team,
    online: team.online,
    unreadCount: 0,
    tickets: messengerTickets(merged, types, 0),
    preview: true,
  });
});

/* ───────────── contact ───────────── */

widget.use("/me", requireContact);
widget.use("/me/*", requireContact);
widget.use("/conversations", requireContact);
widget.use("/conversations/*", requireContact);
widget.use("/tickets", requireContact);
widget.use("/tickets/*", requireContact);

widget.get("/me", (c) => c.json({ contact: meContact(c.get("contact")!) }));

/* ───────────── events and pages ───────────── */

widget.use("/events", requireContact);
widget.use("/page", requireContact);

/** POST /api/widget/events: `Nookling("trackEvent", name, metadata)` on the host page. */
widget.post("/events", async (c) => {
  const contact = c.get("contact")!;
  const input = z.object({ name: z.unknown(), metadata: z.unknown().optional(), url: z.string().max(2000).nullish() }).parse(await c.req.json());
  if (!allowMessengerEvent(contact.id)) throw new HTTPException(429, { message: "Too many events. Slow down and try again." });
  try {
    const event = await recordEvent({ contactId: contact.id, name: cleanName(input.name), metadata: cleanMetadata(input.metadata), url: input.url ?? null, source: "messenger" });
    return c.json({ ok: true, id: event.id });
  } catch (err) {
    if (err instanceof EventError) throw badRequest(err.message);
    throw err;
  }
});

/** POST /api/widget/page: the visitor opened a page (seconds 0) or kept it in view that long. */
widget.post("/page", async (c) => {
  const contact = c.get("contact")!;
  const input = z.object({ url: z.string().min(1).max(2000), seconds: z.number().int().min(0).max(3600).default(0) }).parse(await c.req.json());
  if (!allowMessengerEvent(contact.id)) return c.json({ ok: false });
  void pageVisit(contact.id, input.url, input.seconds);
  return c.json({ ok: true });
});

/**
 * Email capture ("Get notified by email") and name updates.
 *
 * If the email already belongs to another contact, the visitor must prove they
 * own it before we merge: we email a 6-digit code and return
 * `{ verificationRequired: true }`. POST /me/verify-email with the code then
 * merges this lead into the existing contact and returns that contact's token,
 * so the visitor sees their earlier conversations. Until then the lead keeps
 * no email, so nobody can read another person's history by typing their address.
 */
widget.patch("/me", async (c) => {
  const input = z
    .object({ email: z.string().trim().toLowerCase().email().optional(), name: z.string().trim().min(1).max(200).optional() })
    .parse(await c.req.json());
  const contact = c.get("contact")!;
  if (input.email && input.email !== contact.email && contact.kind === "user" && contact.email)
    throw badRequest("Your email is managed by the website you're signed in to");

  if (input.email && input.email !== contact.email) {
    const owner = await db.query.contacts.findFirst({
      where: and(eq(schema.contacts.email, input.email), ne(schema.contacts.id, contact.id)),
    });
    if (owner && !owner.blocked) {
      if (input.name && !contact.name) await db.update(schema.contacts).set({ name: input.name }).where(eq(schema.contacts.id, contact.id));
      await sendEmailCode(contact.id, input.email);
      return c.json({ verificationRequired: true, email: input.email, contact: meContact(contact), token: contactToken(contact.id) });
    }
  }

  const [updated] = await db
    .update(schema.contacts)
    .set({ ...(input.email ? { email: input.email } : {}), ...(input.name ? { name: input.name } : {}) })
    .where(eq(schema.contacts.id, contact.id))
    .returning();
  return c.json({ contact: meContact(updated), token: contactToken(updated.id) });
});

const CODE_TTL_MS = 15 * 60_000;
const MAX_CODE_ATTEMPTS = 5;
const codeTokenId = (leadId: string, email: string) => sha256(`email_code:${leadId}:${email}`);

/** Email a 6-digit code. One live code per lead+email; resending replaces it (at most once a minute). */
async function sendEmailCode(leadId: string, email: string) {
  const id = codeTokenId(leadId, email);
  const existing = await db.query.tokens.findFirst({ where: eq(schema.tokens.id, id) });
  if (existing && !existing.usedAt && existing.createdAt.getTime() > Date.now() - 60_000) return;
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  await db.delete(schema.tokens).where(eq(schema.tokens.id, id));
  await db.insert(schema.tokens).values({
    id,
    kind: "email_code",
    email,
    payload: { leadId, codeHash: sha256(`${id}:${code}`), attempts: 0 },
    expiresAt: new Date(Date.now() + CODE_TTL_MS),
  });
  const ws = await getSetting("workspace");
  await queueEmail({
    to: email,
    subject: `${code} is your ${ws.name} verification code`,
    markdown: `Enter this code in the ${ws.name} messenger to confirm it's you:\n\n## ${code}\n\nIt expires in 15 minutes. If you didn't ask for it, you can ignore this email.`,
  });
}

widget.post("/me/verify-email", async (c) => {
  const input = z
    .object({ email: z.string().trim().toLowerCase().email(), code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code") })
    .parse(await c.req.json());
  const lead = c.get("contact")!;
  const id = codeTokenId(lead.id, input.email);
  const t = await db.query.tokens.findFirst({ where: eq(schema.tokens.id, id) });
  const payload = (t?.payload ?? {}) as { leadId?: string; codeHash?: string; attempts?: number };
  if (!t || t.kind !== "email_code" || t.usedAt || t.expiresAt < new Date() || payload.leadId !== lead.id)
    throw badRequest("That code has expired. Send a new one.");
  if ((payload.attempts ?? 0) >= MAX_CODE_ATTEMPTS) throw badRequest("Too many attempts. Send a new code.");
  if (!safeEqual(sha256(`${id}:${input.code}`), payload.codeHash ?? "")) {
    await db.update(schema.tokens).set({ payload: { ...payload, attempts: (payload.attempts ?? 0) + 1 } }).where(eq(schema.tokens.id, id));
    throw badRequest("That code isn't right. Check the email and try again.");
  }
  await db.update(schema.tokens).set({ usedAt: new Date() }).where(eq(schema.tokens.id, id));

  const owner = await db.query.contacts.findFirst({
    where: and(eq(schema.contacts.email, input.email), ne(schema.contacts.id, lead.id)),
  });
  if (!owner || owner.blocked) {
    // The other contact is gone: just keep the (now verified) email on this visitor.
    const [u] = await db.update(schema.contacts).set({ email: input.email, emailVerified: true }).where(eq(schema.contacts.id, lead.id)).returning();
    return c.json({ contact: meContact(u), token: contactToken(u.id) });
  }
  if (lead.kind === "lead") {
    await mergeContacts(lead.id, owner.id);
    const [u] = await db
      .update(schema.contacts)
      .set({ emailVerified: true, name: owner.name ?? lead.name, lastSeenAt: new Date() })
      .where(eq(schema.contacts.id, owner.id))
      .returning();
    publish("team", { type: "contact.merged", fromId: lead.id, intoId: owner.id });
    return c.json({ contact: meContact(u), token: contactToken(u.id), merged: true });
  }
  throw badRequest("You're signed in through the website, so your email can't be changed here");
});

/* ───────────── conversations ───────────── */

widget.get("/conversations", async (c) => {
  const contact = c.get("contact")!;
  const convs = await db
    .select()
    .from(schema.conversations)
    .where(and(eq(schema.conversations.contactId, contact.id), contactCanSee))
    .orderBy(desc(schema.conversations.lastMessageAt))
    .limit(50);
  if (!convs.length) return c.json({ conversations: [], unreadCount: 0 });
  return c.json(await conversationSummaries(contact.id, convs));
});

/** Summaries for the Messages and Tickets lists. */
async function conversationSummaries(contactId: string, convs: Conversation[]) {
  const unreadAll = await unreadByConversation(contactId);
  const ids = convs.map((x) => x.id);

  const lastMessages = await db
    .selectDistinctOn([schema.messages.conversationId])
    .from(schema.messages)
    .where(and(inArray(schema.messages.conversationId, ids), visibleToContact, sql`coalesce(${schema.messages.event}->>'kind', '') <> 'closed'`))
    .orderBy(schema.messages.conversationId, desc(schema.messages.createdAt));
  const lastAgent = await db
    .selectDistinctOn([schema.messages.conversationId], {
      conversationId: schema.messages.conversationId,
      userId: schema.messages.authorUserId,
    })
    .from(schema.messages)
    .where(and(inArray(schema.messages.conversationId, ids), eq(schema.messages.isNote, false), eq(schema.messages.authorType, "agent")))
    .orderBy(schema.messages.conversationId, desc(schema.messages.createdAt));

  const userIds = [...new Set([...convs.map((x) => x.assigneeId), ...lastAgent.map((x) => x.userId)].filter(Boolean))] as string[];
  const users = userIds.length ? await db.select().from(schema.users).where(inArray(schema.users.id, userIds)) : [];
  const userMap = new Map(users.map((u) => [u.id, u]));
  const dtos = new Map((await messageDTOs(lastMessages)).map((m) => [m.conversationId, m]));
  const agentFor = new Map(lastAgent.map((x) => [x.conversationId, x.userId]));
  const unread = unreadAll;
  const types = await ticketTypesById(convs.map((x) => x.ticketTypeId));

  const out = convs
    .filter((x) => dtos.has(x.id))
    .map((x) => {
      const agentId = x.assigneeId ?? agentFor.get(x.id) ?? null;
      const agent = agentId ? userMap.get(agentId) : undefined;
      return {
        id: x.id,
        status: x.status,
        channel: x.channel,
        subject: x.subject,
        lastMessageAt: x.lastMessageAt,
        lastMessage: dtos.get(x.id)!,
        unreadCount: unread.get(x.id) ?? 0,
        agent: agent ? publicUser(agent) : null,
        aiState: x.aiState,
        rating: x.rating,
        createdAt: x.createdAt,
        ticket: publicTicketDTO(x, x.ticketTypeId ? types.get(x.ticketTypeId) : undefined),
      };
    });
  return { conversations: out, unreadCount: out.reduce((a, b) => a + b.unreadCount, 0) };
}

widget.post("/conversations", async (c) => {
  const contact = c.get("contact")!;
  const input = bodySchema.parse(await c.req.json());
  const attachments = await resolveAttachments(input.attachments);
  if (!input.body.trim() && !attachments.length) throw badRequest("Write a message first");
  rateLimit(contact.id);
  const conv = await createConversation({ contactId: contact.id, channel: "chat" });
  const { dto, conversation } = await addMessage({
    conversationId: conv.id,
    authorType: "contact",
    authorContactId: contact.id,
    body: input.body.trim(),
    attachments,
  });
  return c.json({ conversation: { id: conversation.id, status: conversation.status }, message: dto }, 201);
});

widget.get("/conversations/:id", async (c) => {
  const conv = await ownConversation(c, c.req.param("id"));
  const msgs = await db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conv.id), visibleToContact))
    .orderBy(schema.messages.createdAt)
    .limit(500);
  const assignee = conv.assigneeId ? await db.query.users.findFirst({ where: eq(schema.users.id, conv.assigneeId) }) : null;
  const type = conv.ticketTypeId ? await db.query.ticketTypes.findFirst({ where: eq(schema.ticketTypes.id, conv.ticketTypeId) }) : undefined;
  return c.json({
    ticket: publicTicketDTO(conv, type),
    conversation: {
      id: conv.id,
      status: conv.status,
      channel: conv.channel,
      agentLastReadAt: conv.agentLastReadAt,
      contactLastReadAt: conv.contactLastReadAt,
      rating: conv.rating,
      ratingRemark: conv.ratingRemark,
      closedAt: conv.closedAt,
      createdAt: conv.createdAt,
      assignee: assignee ? publicUser(assignee) : null,
      aiState: conv.aiState,
    },
    messages: await messageDTOs(msgs),
  });
});

widget.post("/conversations/:id/messages", async (c) => {
  const contact = c.get("contact")!;
  const conv = await ownConversation(c, c.req.param("id"));
  const input = bodySchema.parse(await c.req.json());
  const attachments = await resolveAttachments(input.attachments);
  if (!input.body.trim() && !attachments.length) throw badRequest("Write a message first");
  rateLimit(contact.id);
  const { dto, conversation } = await addMessage({
    conversationId: conv.id,
    authorType: "contact",
    authorContactId: contact.id,
    body: input.body.trim(),
    attachments,
  });
  return c.json({ message: dto, conversation: { id: conversation.id, status: conversation.status } }, 201);
});

widget.post("/conversations/:id/read", async (c) => {
  const conv = await ownConversation(c, c.req.param("id"));
  await markReadByContact(conv.id);
  return c.json({ ok: true });
});

widget.post("/conversations/:id/rating", async (c) => {
  const conv = await ownConversation(c, c.req.param("id"));
  const input = z
    .object({ rating: z.number().int().min(1).max(5), remark: z.string().trim().max(2000).nullish() })
    .parse(await c.req.json());
  const [updated] = await db
    .update(schema.conversations)
    .set({ rating: input.rating, ratingRemark: input.remark || null })
    .where(eq(schema.conversations.id, conv.id))
    .returning();
  publish("team", { type: "conversation.updated", conversation: updated });
  // The remark arrives in a second call with the same rating: only a new rating is an event.
  if (updated.rating !== conv.rating) void fireTrigger("conversation.rated", { conversationId: conv.id, contactId: conv.contactId });
  return c.json({ rating: updated.rating, ratingRemark: updated.ratingRemark });
});

/* ───────────── tickets ───────────── */

/** The contact's customer tickets, newest activity first. */
widget.get("/tickets", async (c) => {
  const contact = c.get("contact")!;
  const convs = await db
    .select()
    .from(schema.conversations)
    .where(and(eq(schema.conversations.contactId, contact.id), eq(schema.conversations.ticketCategory, "customer")))
    .orderBy(desc(schema.conversations.lastMessageAt))
    .limit(50);
  if (!convs.length) return c.json({ conversations: [], unreadCount: 0 });
  return c.json(await conversationSummaries(contact.id, convs));
});

/** Ticket types the contact can open themselves. */
widget.get("/ticket-types", async (c) => {
  const types = await listTicketTypes(false);
  return c.json({ ticketTypes: types.filter((t) => t.category === "customer" && t.customerCanCreate).map(publicTicketTypeDTO) });
});

widget.post("/tickets", async (c) => {
  const contact = c.get("contact")!;
  const input = z.object({ typeId: z.string(), attributes: z.record(z.string(), z.unknown()).default({}) }).parse(await c.req.json());
  rateLimit(contact.id);
  const type = await getUsableType(input.typeId);
  if (type.category !== "customer" || !type.customerCanCreate) throw notFound("Ticket type not found");
  const conv = await createTicket({ type, contactId: contact.id, attributes: input.attributes, mode: "customer" });
  publish("team", { type: "conversation.updated", conversation: conv });
  return c.json({ conversation: { id: conv.id, status: conv.status }, ticket: publicTicketDTO(conv, type) }, 201);
});
