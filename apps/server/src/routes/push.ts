import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, requireUser } from "../lib/auth.js";
import { getVapid, removeSubscription, saveSubscription } from "../services/push.js";

/** Web push for team members' devices (the installed admin app). */
export const pushRoutes = new Hono<AppEnv>();
pushRoutes.use("*", requireUser);

pushRoutes.get("/key", async (c) => c.json({ publicKey: (await getVapid()).publicKey }));

const Sub = z.object({ endpoint: z.string().url().max(2000), keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }) });

pushRoutes.post("/subscribe", async (c) => {
  const sub = Sub.parse(await c.req.json());
  await saveSubscription(c.get("user")!.id, sub, c.req.header("user-agent")?.slice(0, 300) ?? null);
  return c.json({ ok: true });
});

pushRoutes.post("/unsubscribe", async (c) => {
  const { endpoint } = z.object({ endpoint: z.string().max(2000) }).parse(await c.req.json());
  await removeSubscription(c.get("user")!.id, endpoint);
  return c.json({ ok: true });
});
