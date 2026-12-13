/** Runtime configuration, all from environment variables. */
const env = process.env;

export const config = {
  port: Number(env.PORT ?? 3000),
  /** Public URL of this install, e.g. https://support.example.com */
  appUrl: (env.APP_URL ?? "http://localhost:3000").replace(/\/$/, ""),
  databaseUrl: env.DATABASE_URL ?? "postgres://inglenook:inglenook@localhost:5434/inglenook",
  /** Used to sign widget identity hashes and cookies. Must be set in production. */
  secret: env.SECRET_KEY ?? "dev-insecure-secret-change-me",
  dataDir: env.DATA_DIR ?? "./data",
  isProd: env.NODE_ENV === "production",
  /** Directory with the built web app (admin + portal) and widget. */
  webDist: env.WEB_DIST ?? "../web/dist",
  widgetDist: env.WIDGET_DIST ?? "../widget/dist",
  smtp: {
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT ?? 587),
    secure: env.SMTP_SECURE === "true",
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
    /** e.g. "Acme Support <support@acme.com>" */
    from: env.SMTP_FROM ?? "Nookling <support@localhost>",
  },
  /** Shared secret for the inbound-email webhook (Postmark/Mailgun/etc. style). */
  inboundWebhookSecret: env.INBOUND_EMAIL_SECRET,
  /** Disable background workers (monitors, IMAP, outbox) e.g. in tests. */
  disableWorkers: env.DISABLE_WORKERS === "true",
};

if (config.isProd && config.secret === "dev-insecure-secret-change-me") {
  console.error("SECRET_KEY must be set in production.");
  process.exit(1);
}
