import { Hono } from "hono";
import { z } from "zod";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { type AppEnv, publicUser, requireAdmin, requireUser } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { syncImapWorkers } from "../services/email/imap.js";
import { decryptSecret } from "../lib/crypto.js";
import { flushOutbox } from "../services/email.js";
import { listMailboxes, mailboxColumns, mailboxDTO, testImap, testSmtp, type MailboxInput } from "../services/email/mailboxes.js";

/**
 * Teams (Intercom-style). Each team has its own inbox: conversations get an
 * optional team assignee that is independent of the teammate assignee.
 */
export const teamsRoutes = new Hono<AppEnv>();
teamsRoutes.use("*", requireUser);

const T = schema.teams;
const TM = schema.teamMembers;

async function listTeams() {
  const teams = await db.select().from(T).orderBy(asc(T.name));
  if (!teams.length) return [];
  const ids = teams.map((t) => t.id);
  const [members, counts] = await Promise.all([
    db
      .select({ teamId: TM.teamId, id: schema.users.id, name: schema.users.name, avatarUrl: schema.users.avatarUrl, away: schema.users.away })
      .from(TM)
      .innerJoin(schema.users, eq(schema.users.id, TM.userId))
      .where(inArray(TM.teamId, ids))
      .orderBy(asc(schema.users.name)),
    db
      .select({ teamId: schema.conversations.teamAssigneeId, n: sql<number>`count(*)::int` })
      .from(schema.conversations)
      .where(and(inArray(schema.conversations.teamAssigneeId, ids), eq(schema.conversations.status, "open"), eq(schema.conversations.spam, false)))
      .groupBy(schema.conversations.teamAssigneeId),
  ]);
  const open = new Map(counts.map((c) => [c.teamId, c.n]));
  const mailboxes = new Map((await listMailboxes()).map((m) => [m.teamId, m]));
  return teams.map((t) => ({
    id: t.id,
    name: t.name,
    icon: t.icon,
    roundRobin: t.roundRobin,
    createdAt: t.createdAt,
    openCount: open.get(t.id) ?? 0,
    members: members.filter((m) => m.teamId === t.id).map((m) => ({ ...publicUser(m), away: m.away })),
    email: mailboxes.has(t.id) ? { address: mailboxes.get(t.id)!.address, problem: Boolean(mailboxes.get(t.id)!.imapError || mailboxes.get(t.id)!.smtpError) } : null,
  }));
}

teamsRoutes.get("/", async (c) => c.json({ teams: await listTeams() }));

const teamSchema = z.object({
  name: z.string().trim().min(1, "Give the team a name").max(60),
  icon: z.string().trim().min(1).max(16).default("👥"),
  memberIds: z.array(z.string()).max(500).default([]),
  roundRobin: z.boolean().default(false),
});

async function assertNameFree(name: string, exceptId?: string) {
  const existing = await db.query.teams.findFirst({ where: sql`lower(${T.name}) = ${name.toLowerCase()}` });
  if (existing && existing.id !== exceptId) throw badRequest(`A team called "${existing.name}" already exists`);
}

async function setMembers(teamId: string, memberIds: string[]) {
  const unique = [...new Set(memberIds)];
  const valid = unique.length ? await db.select({ id: schema.users.id }).from(schema.users).where(inArray(schema.users.id, unique)) : [];
  if (valid.length !== unique.length) throw badRequest("Some of those teammates don't exist");
  await db.transaction(async (tx) => {
    await tx.delete(TM).where(eq(TM.teamId, teamId));
    if (valid.length) await tx.insert(TM).values(valid.map((u) => ({ teamId, userId: u.id })));
  });
}

teamsRoutes.post("/", requireAdmin, async (c) => {
  const body = teamSchema.parse(await c.req.json());
  await assertNameFree(body.name);
  const [team] = await db.insert(T).values({ name: body.name, icon: body.icon, roundRobin: body.roundRobin }).returning();
  await setMembers(team.id, body.memberIds);
  return c.json({ team: (await listTeams()).find((t) => t.id === team.id) }, 201);
});

teamsRoutes.patch("/:id", requireAdmin, async (c) => {
  const current = await db.query.teams.findFirst({ where: eq(T.id, c.req.param("id")) });
  if (!current) throw notFound("Team not found");
  const body = z
    .object({
      name: z.string().trim().min(1, "Give the team a name").max(60),
      icon: z.string().trim().min(1).max(16),
      memberIds: z.array(z.string()).max(500),
      roundRobin: z.boolean(),
    })
    .partial()
    .parse(await c.req.json());
  if (body.name) await assertNameFree(body.name, current.id);
  const { memberIds, ...rest } = body;
  if (Object.keys(rest).length) await db.update(T).set(rest).where(eq(T.id, current.id));
  if (memberIds) await setMembers(current.id, memberIds);
  return c.json({ team: (await listTeams()).find((t) => t.id === current.id) });
});

/** Deleting a team leaves its conversations in place, just without a team. */
teamsRoutes.delete("/:id", requireAdmin, async (c) => {
  const deleted = await db.delete(T).where(eq(T.id, c.req.param("id"))).returning({ id: T.id });
  if (!deleted.length) throw notFound("Team not found");
  void syncImapWorkers(); // its mailbox went with it
  return c.json({ ok: true });
});

/* ───────────── Team mailbox: the team's own email address ───────────── */

const MB = schema.teamMailboxes;
const port = z.coerce.number().int().min(1).max(65535);
const mailboxInput = z.object({
  address: z.string().trim().toLowerCase().email("Enter the team's email address"),
  fromName: z.string().trim().max(100).nullable().default(null),
  imap: z.object({
    enabled: z.boolean(),
    host: z.string().trim().max(255).nullable(),
    port,
    secure: z.boolean(),
    user: z.string().trim().max(255).nullable(),
    /** Omit to keep the saved password. */
    password: z.string().max(1000).nullable().optional(),
    folder: z.string().trim().max(255).default("INBOX"),
  }),
  smtp: z.object({
    own: z.boolean(),
    host: z.string().trim().max(255).nullable(),
    port,
    secure: z.boolean(),
    user: z.string().trim().max(255).nullable(),
    password: z.string().max(1000).nullable().optional(),
  }),
});

async function teamOr404(id: string) {
  const team = await db.query.teams.findFirst({ where: eq(T.id, id) });
  if (!team) throw notFound("Team not found");
  return team;
}
const mailboxOf = (teamId: string) => db.query.teamMailboxes.findFirst({ where: eq(MB.teamId, teamId) });

teamsRoutes.get("/:id/mailbox", requireAdmin, async (c) => {
  await teamOr404(c.req.param("id"));
  const m = await mailboxOf(c.req.param("id"));
  return c.json({ mailbox: m ? mailboxDTO(m) : null });
});

teamsRoutes.put("/:id/mailbox", requireAdmin, async (c) => {
  const team = await teamOr404(c.req.param("id"));
  const input = mailboxInput.parse(await c.req.json()) as MailboxInput;
  if (input.imap.enabled && !(input.imap.host && input.imap.user)) throw badRequest("Enter the IMAP server and username, or turn off checking this mailbox");
  if (input.smtp.own && !input.smtp.host) throw badRequest("Enter the SMTP server, or send through the system server");
  const taken = await db.query.teamMailboxes.findFirst({ where: eq(MB.address, input.address) });
  if (taken && taken.teamId !== team.id) throw badRequest("Another team already uses that address");
  const existing = await mailboxOf(team.id);
  const imapPassword = input.imap.password === undefined ? Boolean(existing?.imapPass) : Boolean(input.imap.password);
  if (input.imap.enabled && !imapPassword) throw badRequest("Enter the IMAP password");
  const cols = mailboxColumns(input);
  const [saved] = existing
    ? await db.update(MB).set(cols).where(eq(MB.id, existing.id)).returning()
    : await db.insert(MB).values({ ...cols, teamId: team.id, address: input.address }).returning();
  void syncImapWorkers();
  void flushOutbox().catch(() => {}); // mail queued while it wasn't set up
  return c.json({ mailbox: mailboxDTO(saved) });
});

teamsRoutes.delete("/:id/mailbox", requireAdmin, async (c) => {
  await db.delete(MB).where(eq(MB.teamId, c.req.param("id")));
  void syncImapWorkers();
  return c.json({ ok: true });
});

/** Try the settings in the form before saving them; a blank password means the saved one. */
teamsRoutes.post("/:id/mailbox/test", requireAdmin, async (c) => {
  const teamId = c.req.param("id");
  await teamOr404(teamId);
  const body = z.object({ kind: z.enum(["imap", "smtp"]), settings: mailboxInput }).parse(await c.req.json());
  const saved = await mailboxOf(teamId);
  if (body.kind === "imap") {
    const i = body.settings.imap;
    if (!i.host || !i.user) throw badRequest("Enter the IMAP server and username");
    const pass = i.password ?? decryptSecret(saved?.imapPass);
    if (!pass) throw badRequest("Enter the IMAP password");
    const error = await testImap({ host: i.host, port: i.port, secure: i.secure, user: i.user, pass, folder: i.folder || "INBOX" });
    return c.json({ ok: !error, error });
  }
  const sm = body.settings.smtp;
  if (!sm.host) throw badRequest("Enter the SMTP server");
  const pass = sm.password ?? decryptSecret(saved?.smtpPass);
  const error = await testSmtp({ host: sm.host, port: sm.port, secure: sm.secure, user: sm.user, pass });
  return c.json({ ok: !error, error });
});
