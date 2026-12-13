import { count } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { seedDefaultTicketTypes } from "./tickets.js";

/** Default data created at first-run setup. Idempotent. */
export async function seedDefaults() {
  const [{ n: statusCount }] = await db.select({ n: count() }).from(schema.postStatuses);
  if (statusCount === 0) {
    await db.insert(schema.postStatuses).values([
      { name: "Open", color: "#78716c", category: "open", showOnRoadmap: false, isDefault: true, position: 0 },
      { name: "Under review", color: "#a855f7", category: "open", showOnRoadmap: true, position: 1 },
      { name: "Planned", color: "#3b82f6", category: "active", showOnRoadmap: true, position: 2 },
      { name: "In progress", color: "#f59e0b", category: "active", showOnRoadmap: true, position: 3 },
      { name: "Complete", color: "#22c55e", category: "done", showOnRoadmap: true, position: 4 },
      { name: "Closed", color: "#ef4444", category: "closed", showOnRoadmap: false, position: 5 },
    ]);
  }
  const [{ n: boardCount }] = await db.select({ n: count() }).from(schema.boards);
  if (boardCount === 0) {
    await db.insert(schema.boards).values([
      { slug: "feature-requests", name: "Feature requests", description: "Share ideas for what we should build next.", position: 0 },
      { slug: "bugs", name: "Bug reports", description: "Something not working? Let us know.", position: 1 },
    ]);
  }
  const [{ n: colCount }] = await db.select({ n: count() }).from(schema.helpCollections);
  if (colCount === 0) {
    const [col] = await db
      .insert(schema.helpCollections)
      .values({ slug: "getting-started", name: "Getting started", description: "Everything you need to know to get going.", icon: "rocket" })
      .returning();
    await db.insert(schema.helpArticles).values({
      slug: "welcome",
      collectionId: col.id,
      title: "Welcome",
      description: "Start here.",
      body: "This is your help center. Edit or delete this article from **Help center** in the admin.",
      status: "published",
      publishedAt: new Date(),
    });
  }
  await seedDefaultTicketTypes();
}
