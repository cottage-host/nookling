/**
 * postMessage protocol between the host-page loader and the messenger iframe.
 * Every message carries `ing: 1` plus a direction tag so unrelated messages on
 * the page are ignored. Both sides also validate `event.origin`/`event.source`.
 */

export type SoundName = "incoming" | "sent" | "notification";

/** Settings passed by the host page (window.nooklingSettings / boot()). */
export type HostSettings = {
  user_id?: string | number | null;
  email?: string | null;
  name?: string | null;
  user_hash?: string | null;
  created_at?: number | string | null;
  /** The user's company: `{ id, name, plan, monthly_spend, size, website, created_at, …custom }`. */
  company?: Record<string, unknown> | null;
  /** Extra companies the user belongs to (same shape). */
  companies?: Record<string, unknown>[] | null;
  hide_default_launcher?: boolean;
  alignment?: "left" | "right";
  [attr: string]: unknown;
};

export type FrameView =
  | { view: "home" }
  | { view: "messages" }
  | { view: "tickets" }
  | { view: "conversation"; id?: string; prefill?: string }
  | { view: "help" }
  | { view: "article"; slug: string }
  | { view: "news" };

export type NotifyPayload = {
  conversationId: string;
  messageId: string;
  authorName: string;
  authorAvatarUrl: string | null;
  workspaceName: string;
  preview: string;
};

export type ToFrame =
  | { ing: 1; to: "frame"; type: "boot"; token: string | null; settings: HostSettings; url: string; referrer: string }
  | { ing: 1; to: "frame"; type: "update"; settings: HostSettings; url: string }
  | { ing: 1; to: "frame"; type: "visibility"; open: boolean; mobile: boolean }
  | { ing: 1; to: "frame"; type: "navigate"; target: FrameView }
  /** Inline reply typed into a notification card while the messenger is closed. */
  | { ing: 1; to: "frame"; type: "reply"; conversationId: string; body: string }
  /** `Nookling("trackEvent", name, metadata)` on the host page. */
  | { ing: 1; to: "frame"; type: "track"; name: string; metadata: Record<string, unknown> | null; url: string }
  /** Preview mode: unsaved messenger settings from the staff app. */
  | { ing: 1; to: "frame"; type: "preview"; settings: Record<string, unknown> };

export type BootInfo = {
  token: string;
  contactId: string;
  color: string;
  position: "left" | "right";
  theme: "light" | "dark" | "system";
  hideLauncher: boolean;
  /** Missing from frames older than the loader; the owl then. */
  launcherIcon?: string;
  sounds: boolean;
  unreadCount: number;
  workspaceName: string;
};

export type ToLoader =
  | { ing: 1; to: "loader"; type: "ready" }
  | { ing: 1; to: "loader"; type: "booted"; info: BootInfo }
  | { ing: 1; to: "loader"; type: "boot-failed"; error: string }
  | { ing: 1; to: "loader"; type: "token"; token: string; contactId?: string }
  | { ing: 1; to: "loader"; type: "close" }
  /** A workflow started a conversation and wants the messenger open on it. */
  | { ing: 1; to: "loader"; type: "open" }
  /** Articles and news entries open wider, as in Intercom; the reader can collapse them back. */
  | { ing: 1; to: "loader"; type: "expand"; expanded: boolean }
  | { ing: 1; to: "loader"; type: "unread"; count: number }
  | { ing: 1; to: "loader"; type: "notify"; notification: NotifyPayload }
  | { ing: 1; to: "loader"; type: "sound"; name: SoundName };

export type Dist<T> = T extends unknown ? Omit<T, "ing" | "to"> : never;
