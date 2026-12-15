import { createContext } from "preact";
import { useContext } from "preact/hooks";
import type { SoundName } from "../shared/protocol";
import type { BootResponse, Contact, ConversationSummary, RealtimeEvent } from "./types";
import type { Realtime } from "./realtime";

export type Tab = "home" | "messages" | "tickets" | "help" | "news";

export type Route =
  | { name: "home" }
  | { name: "messages" }
  | { name: "tickets" }
  | { name: "ticket-new"; typeId: string }
  | { name: "ticket"; id: string }
  | { name: "help"; focusSearch?: boolean }
  | { name: "news" }
  | { name: "conversation"; id?: string; prefill?: string }
  | { name: "collection"; slug: string; title?: string }
  | { name: "article"; slug: string }
  | { name: "entry"; slug: string };

export type TypingInfo = { name: string; avatarUrl: string | null; /** The AI agent is writing. */ ai?: boolean };

export type Store = {
  boot: BootResponse;
  contact: Contact;
  setContact: (c: Contact, token?: string) => void;
  conversations: ConversationSummary[] | null;
  refreshConversations: () => Promise<void>;
  markRead: (id: string) => void;
  tab: Tab;
  route: Route;
  canGoBack: boolean;
  /** The route under the current one, if any (to step back instead of stacking the same view twice). */
  previous: Route | null;
  push: (r: Route) => void;
  replace: (r: Route) => void;
  back: () => void;
  setTab: (t: Tab) => void;
  /** The Tickets tab is showing: tickets are turned on and the contact has at least one. */
  ticketsTab: boolean;
  /** The contact just created a ticket: show the Tickets tab without waiting for a reload. */
  ticketCreated: () => void;
  open: boolean;
  mobile: boolean;
  /** The messenger is showing its dark theme. */
  dark: boolean;
  /** The current view (an article or news entry) can widen the messenger. */
  expandable: boolean;
  expanded: boolean;
  toggleExpanded: () => void;
  /** Close the messenger (only meaningful on mobile, where the launcher is hidden). */
  close: () => void;
  typing: Record<string, TypingInfo | undefined>;
  onEvent: (fn: (e: RealtimeEvent) => void) => () => void;
  realtime: () => Realtime | null;
  sound: (name: SoundName) => void;
};

export const StoreContext = createContext<Store | null>(null);
export const useStore = () => useContext(StoreContext)!;
