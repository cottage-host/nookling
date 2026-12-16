import { and, eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import type { Contact } from "../lib/auth.js";
import { emitContactCreated } from "./webhooks/events.js";

/** Find a contact by email, or create a lead/user for it. */
export async function findOrCreateContactByEmail(email: string, name?: string | null): Promise<Contact> {
  const normalized = email.trim().toLowerCase();
  const existing = await db.query.contacts.findFirst({ where: eq(schema.contacts.email, normalized) });
  if (existing) {
    if (!existing.name && name) {
      const [u] = await db.update(schema.contacts).set({ name }).where(eq(schema.contacts.id, existing.id)).returning();
      return u;
    }
    return existing;
  }
  const [created] = await db.insert(schema.contacts).values({ email: normalized, name: name || null, kind: "user" }).returning();
  emitContactCreated(created.id);
  return created;
}

/**
 * Merge `from` into `into`: move conversations, votes, comments, posts.
 * Used when an anonymous widget lead identifies with an email that already exists.
 */
export async function mergeContacts(fromId: string, intoId: string) {
  if (fromId === intoId) return;
  await db.transaction(async (tx) => {
    await tx.update(schema.conversations).set({ contactId: intoId }).where(eq(schema.conversations.contactId, fromId));
    await tx.update(schema.messages).set({ authorContactId: intoId }).where(eq(schema.messages.authorContactId, fromId));
    await tx.update(schema.posts).set({ authorContactId: intoId }).where(eq(schema.posts.authorContactId, fromId));
    await tx.update(schema.contactEvents).set({ contactId: intoId }).where(eq(schema.contactEvents.contactId, fromId));
    await tx.update(schema.postComments).set({ authorContactId: intoId }).where(eq(schema.postComments.authorContactId, fromId));
    // Votes/subscriptions have composite PKs; copy then drop to avoid conflicts.
    const votes = await tx.select().from(schema.postVotes).where(eq(schema.postVotes.contactId, fromId));
    if (votes.length)
      await tx.insert(schema.postVotes).values(votes.map((v) => ({ ...v, contactId: intoId }))).onConflictDoNothing();
    const subs = await tx.select().from(schema.postSubscriptions).where(eq(schema.postSubscriptions.contactId, fromId));
    if (subs.length)
      await tx.insert(schema.postSubscriptions).values(subs.map((v) => ({ ...v, contactId: intoId }))).onConflictDoNothing();
    // Company memberships: keep the target's primary company if it has one.
    const links = await tx.select().from(schema.companyContacts).where(eq(schema.companyContacts.contactId, fromId));
    if (links.length) {
      const [hasPrimary] = await tx.select().from(schema.companyContacts).where(and(eq(schema.companyContacts.contactId, intoId), eq(schema.companyContacts.isPrimary, true))).limit(1);
      await tx.insert(schema.companyContacts).values(links.map((l) => ({ ...l, contactId: intoId, isPrimary: l.isPrimary && !hasPrimary }))).onConflictDoNothing();
    }
    await tx.delete(schema.contacts).where(eq(schema.contacts.id, fromId));
  });
}

export const contactDisplayName = (c: Pick<Contact, "name" | "email">) => c.name || c.email?.split("@")[0] || "Visitor";
