import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { randomToken } from "./crypto.js";

/** Defaults for every settings key. Stored values are shallow-merged over these. */
export const defaults = {
  workspace: {
    name: "Nookling",
    logoUrl: null as string | null,
    /** Accent used across portal + widget. */
    brandColor: "#2563eb",
    /**
     * Modules in use. One that's off is gone everywhere: the admin's navigation, the portal, the
     * messenger and the public API. The inbox is always on.
     */
    features: { help: true, feedback: true, changelog: true, status: true },
    /** Which modules the public portal shows (each also needs its feature on; see effectiveModules). */
    modules: { help: true, feedback: true, roadmap: true, changelog: true, status: true },
    timezone: "UTC",
    setupComplete: false,
  },
  widget: {
    color: null as string | null, // falls back to brandColor
    /** {first_name|there} becomes the visitor's first name, or "there" when it isn't known. */
    greetingTitle: "Hi {first_name|there} 👋",
    greetingSubtitle: "How can we help?",
    /** Expected reply time shown to visitors. */
    replyTime: "minutes" as "minutes" | "hour" | "day" | "custom",
    replyTimeCustom: "",
    position: "right" as "left" | "right",
    /** Messenger colors: light, dark, or follow the visitor's system setting. */
    theme: "light" as "light" | "dark" | "system",
    /** GIF picker in the messenger composer, powered by KLIPY (needs an app key from partner.klipy.com). */
    gifs: false,
    /** KLIPY app key. Public by design: KLIPY requires searches to come from the visitor's browser. */
    klipyAppKey: "",
    showHelp: true,
    showNews: true,
    /** Tickets tab and the "Create a ticket" home card (still needs a customer ticket type). */
    showTickets: true,
    /** Home card with the status page summary, plus a heads-up before starting a conversation during an incident. */
    showStatus: true,
    /** Home card with trending feature requests from the feedback boards. */
    showFeedback: true,
    /** Ask anonymous visitors for their email to get notified of replies. */
    askEmail: true,
    sounds: true,
    /** Who sees the messenger on your own portal: everyone, only signed-in customers, or nobody. */
    portal: "everyone" as "everyone" | "signed-in" | "off",
    /** Hide the launcher entirely (open via API only). */
    hideLauncher: false,
    /** Launcher icon: the Nookling owl, or a plainer chat icon (see widget/src/shared/launcher-icons.ts). */
    launcherIcon: "owl" as "owl" | "bubble" | "bubbles" | "smile" | "question",
    /** Allowed origins for the widget (empty = any). */
    allowedOrigins: [] as string[],
    /** Show agent avatars + names in the header. */
    showTeam: true,
    /** Home screen background (the messenger's backdrop/ module draws it). */
    background: {
      style: "gradient" as "solid" | "gradient" | "pattern" | "image" | "animated",
      /** Second gradient colour; null = a lighter shade of the messenger colour. */
      color2: null as string | null,
      pattern: "dots" as "dots" | "grid" | "stripes" | "waves" | "rings" | "confetti",
      imageUrl: null as string | null,
      /** Halftone dots on the animated background. */
      dots: true,
      /** Fade into the page below the header. */
      fade: true,
      text: "auto" as "auto" | "light" | "dark",
    },
    /** Offline follow-up: email unread agent replies after N minutes. 0 disables. */
    emailUnreadAfterMinutes: 5,
  },
  identity: {
    /** Require user_hash for identified users (Intercom-style identity verification). */
    enforce: false,
    secret: "" as string,
  },
  email: {
    /** Name shown in From (address comes from SMTP_FROM). */
    fromName: null as string | null,
    /** Append footer to outgoing replies. */
    signature: "",
    /** Auto-reply to new inbound emails. */
    autoReply: false,
    autoReplyBody: "Thanks for reaching out! We've received your message and will get back to you soon.",
  },
  feedback: {
    /** Require team approval of new posts before they're public. */
    requireApproval: false,
    allowAnonymousVoting: false,
    defaultSort: "trending" as "trending" | "top" | "new",
  },
  status: {
    title: "System status",
    /** Auto-create incidents when a monitor fails. */
    autoIncidents: true,
    /** Start component groups collapsed on the public page (groups with a problem still open). */
    collapseGroups: false,
    /** Show the 90-day uptime bars and percentages (for components that have uptime turned on). */
    showUptime: true,
  },
  /**
   * AI (see services/ai). Off until an admin connects a provider. Served only through
   * /api/ai/settings, where the API key is write-only.
   */
  ai: {
    enabled: false,
    /** Anthropic's Claude, or any OpenAI-compatible endpoint (OpenAI, OpenRouter, Ollama, LM Studio …). */
    provider: "anthropic" as "anthropic" | "openai",
    /** API key, encrypted with encryptSecret. Optional for local OpenAI-compatible servers. */
    apiKey: null as string | null,
    /** OpenAI-compatible base URL, e.g. https://api.openai.com/v1 or http://localhost:11434/v1. */
    baseUrl: "",
    model: "claude-opus-5-5",
    /** Added to every AI request, e.g. "We're Acme; write in British English". */
    instructions: "",
    /** Each part can be switched off on its own. */
    features: { agent: true, compose: true, summarize: true, copilot: true },
    /** Writing actions in the reply box, editable by admins. */
    prompts: [
      { id: "friendly", title: "Make it friendlier", prompt: "Make the text more friendly and approachable." },
      { id: "concise", title: "Make it concise", prompt: "Make the text more concise and to the point." },
      { id: "professional", title: "Make it professional", prompt: "Make the text sound more formal and professional." },
      { id: "empathy", title: "Add empathy", prompt: "Add empathy to the text while keeping its meaning." },
      { id: "grammar", title: "Fix grammar and spelling", prompt: "Fix spelling and grammar mistakes while keeping the meaning and tone." },
      { id: "translate", title: "Translate to the customer's language", prompt: "Translate the text into the language the customer writes in. If they write in the same language as the text, return it unchanged." },
    ] as { id: string; title: string; prompt: string }[],
    /** The AI agent that answers customers. */
    agent: {
      enabled: false,
      name: "Ollie",
      avatarUrl: null as string | null,
      /** Where it answers. */
      channels: { chat: true, email: false },
      /** Answer new conversations by itself. Off: only where a workflow's "Let Ollie answer" step hands it over. */
      autoAnswer: true,
      /** How it should answer, in the admin's words. */
      instructions: "",
      /** Rules it must never break. */
      guardrails: "",
      /** Shown to the customer while the agent is answering. */
      notice: "You're chatting with our AI agent. Ask for a person any time.",
      tone: "friendly" as "friendly" | "professional" | "neutral" | "casual",
      length: "balanced" as "concise" | "balanced" | "detailed",
      /** Allowed reply languages; empty = the customer's language. */
      languages: [] as string[],
      /** Offer to hand over to a person when it can't help (off: it only says it can't help). */
      handoff: true,
      /** Team the conversation goes to on handoff (null = stays unassigned). */
      handoffTeamId: null as string | null,
      /** Link the help articles an answer used. */
      citations: true,
      /** Answers in one conversation before it hands off. */
      maxReplies: 6,
      /** Close the conversation when the customer says the answer helped. */
      closeWhenResolved: true,
    },
  },
  /** OIDC single sign-on (see services/oidc.ts). Client secrets never leave the server. */
  sso: {
    team: {
      enabled: false,
      issuer: "",
      clientId: "",
      clientSecret: "",
      scopes: "openid email profile",
      buttonLabel: "Sign in with SSO",
      /** Lowercase email domains allowed to sign in; empty = any. */
      allowedDomains: [] as string[],
      trustUnverifiedEmail: false,
      /** Just-in-time provisioning of unknown teammates. */
      jitProvisioning: false,
      defaultRole: "agent" as "admin" | "agent",
      /** Optional: members of this group (in this claim) get the admin role. */
      adminGroupClaim: "",
      adminGroupValue: "",
      /** Disable password login for everyone but the owner. */
      requireSso: false,
    },
    portal: {
      enabled: false,
      issuer: "",
      clientId: "",
      clientSecret: "",
      scopes: "openid email profile",
      buttonLabel: "Sign in with SSO",
      allowedDomains: [] as string[],
      trustUnverifiedEmail: false,
      /** Hide magic-link/password sign-in on the portal. */
      ssoOnly: false,
    },
  },
};

export type Settings = typeof defaults;
export type SettingsKey = keyof Settings;

const cache = new Map<string, unknown>();

export async function getSetting<K extends SettingsKey>(key: K): Promise<Settings[K]> {
  if (cache.has(key)) return cache.get(key) as Settings[K];
  const row = await db.query.settings.findFirst({ where: eq(schema.settings.key, key) });
  let value = { ...defaults[key], ...((row?.value as object) ?? {}) } as Settings[K];
  if (key === "identity" && !(value as Settings["identity"]).secret) {
    value = { ...(value as Settings["identity"]), secret: randomToken(24) } as Settings[K];
    await setSetting(key, value);
  }
  cache.set(key, value);
  return value;
}

export async function setSetting<K extends SettingsKey>(key: K, patch: Partial<Settings[K]>): Promise<Settings[K]> {
  const current = cache.get(key) ?? (await db.query.settings.findFirst({ where: eq(schema.settings.key, key) }))?.value ?? {};
  const value = { ...defaults[key], ...(current as object), ...patch } as Settings[K];
  await db
    .insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
  cache.set(key, value);
  return value;
}

export async function getAllSettings() {
  const keys = Object.keys(defaults) as SettingsKey[];
  const out = {} as Settings;
  for (const k of keys) (out as Record<string, unknown>)[k] = await getSetting(k);
  // SSO config (incl. client secrets) is served only through the admin-only /api/auth/sso endpoints.
  delete (out as Partial<Settings>).sso;
  // AI settings (incl. the encrypted API key) are served by /api/ai/settings.
  delete (out as Partial<Settings>).ai;
  return out;
}

/** Subset safe to expose publicly (portal + widget). */
export type Feature = keyof (typeof defaults)["workspace"]["features"];

/** Whether a module is in use (see workspace.features). */
export async function featureOn(f: Feature) {
  return (await getSetting("workspace")).features[f] !== false;
}

/** Portal pages to show: picked for the portal, and their module in use. */
export function effectiveModules(w: Settings["workspace"]) {
  const f = w.features;
  const m = w.modules;
  return {
    help: f.help && m.help,
    feedback: f.feedback && m.feedback,
    roadmap: f.feedback && m.roadmap,
    changelog: f.changelog && m.changelog,
    status: f.status && m.status,
  };
}

export async function publicSettings() {
  const [workspace, widget, feedback, status, ai] = await Promise.all([
    getSetting("workspace"),
    getSetting("widget"),
    getSetting("feedback"),
    getSetting("status"),
    getSetting("ai"),
  ]);
  const agent = { ...defaults.ai.agent, ...ai.agent };
  const connected = ai.enabled && Boolean(ai.model) && (ai.provider === "openai" ? Boolean(ai.baseUrl) : Boolean(ai.apiKey || process.env.ANTHROPIC_API_KEY));
  return {
    workspace: { name: workspace.name, logoUrl: workspace.logoUrl, brandColor: workspace.brandColor, modules: effectiveModules(workspace), features: workspace.features },
    widget: { ...widget, allowedOrigins: undefined, color: widget.color ?? workspace.brandColor },
    feedback: { allowAnonymousVoting: feedback.allowAnonymousVoting, defaultSort: feedback.defaultSort },
    status: { title: status.title },
    /** The AI agent, when it's answering (the messenger labels its messages and shows the notice). */
    aiAgent: connected && ai.features?.agent !== false && agent.enabled ? { name: agent.name, avatarUrl: agent.avatarUrl, notice: agent.notice } : null,
  };
}
