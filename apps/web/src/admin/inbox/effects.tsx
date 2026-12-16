import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { BellRing } from "lucide-react";
import { useRealtime } from "@/lib/realtime";
import { useMe } from "@/lib/session";
import { Button } from "@/components/ui";
import { Callout } from "@/components/kit";
import { getOpenConversation, inboxKeys, useCounts, useThrottled } from "./hooks";
import { playChime } from "./sound";
import { devicePushOn } from "@/lib/pwa";
import type { Message } from "./types";

type ConvLite = { id: string; assigneeId: string | null; subject?: string | null; spam?: boolean };

function isViewing(conversationId: string) {
  return getOpenConversation() === conversationId && document.visibilityState === "visible" && document.hasFocus();
}

function desktopNotify(title: string, body: string, onClick: () => void) {
  // With push on, the service worker shows it (the server skips devices that are on screen).
  if (devicePushOn() && document.visibilityState !== "visible") return;
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const n = new Notification(title, { body, icon: "/favicon.svg", tag: title + body.slice(0, 20) });
    n.onclick = () => {
      window.focus();
      onClick();
      n.close();
    };
  } catch {
    /* some browsers only allow notifications from a service worker */
  }
}

const plain = (md: string) => md.replace(/[*_`>#[\]]|\(http[^)]*\)/g, "").replace(/\s+/g, " ").trim().slice(0, 140);

/** Mounted once in the admin layout: global inbox listeners (sounds, desktop notifications, title badge). */
export function InboxEffects() {
  const me = useMe();
  const userId = me.data?.user?.id;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const counts = useCounts();
  const refreshCounts = useThrottled(() => void qc.invalidateQueries({ queryKey: inboxKeys.counts }), 500);

  useRealtime((e) => {
    if (!userId) return;
    if (e.type === "message.created" || e.type === "conversation.updated" || e.type === "conversation.read") refreshCounts();
    if (e.type === "contact.event" && typeof e.contactId === "string") void qc.invalidateQueries({ queryKey: ["contacts", "events", e.contactId] });

    if (e.type === "message.created") {
      const msg = e.message as Message;
      const conv = e.conversation as ConvLite | undefined;
      if (!conv || msg.author.type !== "contact" || msg.isNote) return;
      if (conv.spam) return; // spam never pings anyone
      if (conv.assigneeId && conv.assigneeId !== userId) return; // someone else's conversation
      if (isViewing(conv.id)) return;
      playChime();
      desktopNotify(msg.author.name, plain(msg.body) || "Sent an attachment", () => navigate(`/admin/inbox/all/${conv.id}`));
    }

    if (e.type === "mention") {
      const ids = (e.userIds as string[]) ?? [];
      const convId = e.conversationId as string;
      if (!ids.includes(userId) || isViewing(convId)) return;
      const by = (e.by as { name: string }).name;
      playChime();
      desktopNotify(`${by} mentioned you`, String(e.excerpt ?? ""), () => navigate(`/admin/inbox/mentions/${convId}`));
    }
  });

  // "(3) Nookling" — unread conversations waiting on you or unassigned.
  const unread = counts.data?.unread ?? 0;
  useEffect(() => {
    const strip = (t: string) => t.replace(/^\(\d+\+?\) /, "");
    const apply = () => {
      const base = strip(document.title);
      const next = unread > 0 ? `(${unread > 99 ? "99+" : unread}) ${base}` : base;
      if (document.title !== next) document.title = next;
    };
    apply();
    const el = document.querySelector("title");
    if (!el) return;
    const mo = new MutationObserver(apply);
    mo.observe(el, { childList: true, characterData: true, subtree: true });
    return () => {
      mo.disconnect();
      document.title = strip(document.title);
    };
  }, [unread]);

  return null;
}

/** Count shown on the Inbox nav item (open conversations waiting on the team). */
export function useInboxBadge(): number {
  // Kept fresh by InboxEffects, which invalidates the counts query on realtime events.
  return useCounts().data?.waiting ?? 0;
}

const PROMPT_KEY = "nookling.inbox.notifyPrompt";

/** Dismissible banner asking once for desktop notification permission. */
export function NotificationPrompt() {
  const [show, setShow] = useState(
    () => typeof Notification !== "undefined" && Notification.permission === "default" && localStorage.getItem(PROMPT_KEY) !== "dismissed",
  );
  if (!show) return null;
  const dismiss = () => {
    localStorage.setItem(PROMPT_KEY, "dismissed");
    setShow(false);
  };
  return (
    <Callout tone="success" icon={<BellRing />} onDismiss={dismiss}>
      <p>Get a desktop notification when a customer writes in.</p>
      <Button
        size="sm"
        variant="primary"
        className="mt-2"
        onClick={async () => {
          await Notification.requestPermission().catch(() => "denied");
          playChime(true);
          dismiss();
        }}
      >
        Turn on notifications
      </Button>
    </Callout>
  );
}
