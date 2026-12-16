import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, requireAdmin, requireUser } from "../lib/auth.js";
import { defaults, getAllSettings, publicSettings, setSetting, type SettingsKey } from "../lib/settings.js";
import { badRequest } from "../lib/errors.js";
import { randomToken } from "../lib/crypto.js";
import { emailConfigured } from "../services/email.js";
import { config } from "../config.js";
import { listMailboxes } from "../services/email/mailboxes.js";

export const settingsRoutes = new Hono<AppEnv>();

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a #rrggbb colour");
/** The messenger background. The image URL ends up in CSS, so only http(s) and our own uploads. */
const backgroundSchema = z.object({
  style: z.enum(["solid", "gradient", "pattern", "image", "animated"]),
  color2: hexColor.nullable(),
  pattern: z.enum(["dots", "grid", "stripes", "waves", "rings", "confetti"]),
  imageUrl: z
    .string()
    .max(2000)
    .regex(/^(https?:\/\/|\/)[^\s"'()\\]+$/, "Use an http(s) image URL or upload one")
    .nullable(),
  dots: z.boolean(),
  fade: z.boolean(),
  text: z.enum(["auto", "light", "dark"]),
});

settingsRoutes.get("/public", async (c) => c.json(await publicSettings()));

settingsRoutes.get("/", requireUser, async (c) => {
  const mailboxes = await listMailboxes();
  return c.json({
    settings: await getAllSettings(),
    env: {
      appUrl: config.appUrl,
      smtpConfigured: emailConfigured(),
      /** Team mailboxes, and how many are receiving over IMAP without errors. */
      mailboxes: { total: mailboxes.length, receiving: mailboxes.filter((m) => m.imapEnabled && !m.imapError).length },
      inboundWebhook: Boolean(config.inboundWebhookSecret),
    },
  });
});

settingsRoutes.patch("/:key", requireAdmin, async (c) => {
  const key = c.req.param("key") as SettingsKey;
  if (!(key in defaults)) throw badRequest("Unknown settings key");
  // SSO has its own endpoints (secrets are write-only there).
  if ((key as string) === "sso") throw badRequest("Use Settings → Security to change single sign-on");
  if ((key as string) === "ai") throw badRequest("Use Settings → AI to change AI settings");
  const patch = z.record(z.string(), z.unknown()).parse(await c.req.json());
  // Only allow keys that exist in the defaults.
  for (const k of Object.keys(patch)) if (!(k in defaults[key])) throw badRequest(`Unknown setting ${key}.${k}`);
  if (key === "identity") delete patch.secret;
  if (key === "widget" && "background" in patch) patch.background = backgroundSchema.parse(patch.background);
  return c.json({ value: await setSetting(key, patch as never) });
});

settingsRoutes.post("/identity/rotate", requireAdmin, async (c) =>
  c.json({ value: await setSetting("identity", { secret: randomToken(24) }) }),
);
