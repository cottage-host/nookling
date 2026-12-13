/**
 * In-process pub/sub for WebSocket clients. Single-node by design (one app
 * container in the compose stack). Topics:
 *   team                 every signed-in team member (inbox updates, presence)
 *   contact:<id>         a contact's widget/portal sessions
 *   conversation:<id>    anyone viewing one conversation (typing indicators)
 */
export type RealtimeEvent = { type: string; [k: string]: unknown };
type Listener = (e: RealtimeEvent) => void;

const topics = new Map<string, Set<Listener>>();

export function subscribe(topic: string, fn: Listener) {
  let set = topics.get(topic);
  if (!set) topics.set(topic, (set = new Set()));
  set.add(fn);
  return () => {
    set!.delete(fn);
    if (set!.size === 0) topics.delete(topic);
  };
}

export function publish(topic: string, event: RealtimeEvent) {
  const set = topics.get(topic);
  if (!set) return;
  for (const fn of set) {
    try {
      fn(event);
    } catch (err) {
      console.error("realtime listener failed", err);
    }
  }
}

export const subscriberCount = (topic: string) => topics.get(topic)?.size ?? 0;

/** Team members currently connected (for "online" presence in the widget). */
const onlineAgents = new Map<string, number>();
export function agentConnected(userId: string) {
  onlineAgents.set(userId, (onlineAgents.get(userId) ?? 0) + 1);
}
export function agentDisconnected(userId: string) {
  const n = (onlineAgents.get(userId) ?? 1) - 1;
  if (n <= 0) onlineAgents.delete(userId);
  else onlineAgents.set(userId, n);
}
export const onlineAgentIds = () => [...onlineAgents.keys()];

/**
 * Which team members have the admin on screen right now (a visible tab or the app in the
 * foreground). Each socket reports its page visibility; push notifications skip people
 * who are looking, since the open app already chimes.
 */
const onScreen = new Map<string, Set<object>>();
export function setOnScreen(userId: string, conn: object, visible: boolean) {
  let set = onScreen.get(userId);
  if (visible) {
    if (!set) onScreen.set(userId, (set = new Set()));
    set.add(conn);
  } else if (set) {
    set.delete(conn);
    if (set.size === 0) onScreen.delete(userId);
  }
}
export const isOnScreen = (userId: string) => (onScreen.get(userId)?.size ?? 0) > 0;
