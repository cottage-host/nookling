import { useEffect, useRef } from "react";
import { useBlocker } from "react-router";
import {
  BarChart3, BookOpen, Code2, CreditCard, FileText, Globe, Lightbulb, LifeBuoy, Lock, Mail, MessageCircle, Plug, Rocket,
  Settings, Shield, Sparkles, User, Users, Wrench, Zap, type LucideIcon,
} from "lucide-react";
import { usePublicSettings } from "@/lib/session";
import { cx } from "@/components/ui";

/* Shared by the help center + changelog modules (portal and admin). */

export const COLLECTION_ICONS: Record<string, { icon: LucideIcon; label: string }> = {
  "book-open": { icon: BookOpen, label: "Book" },
  rocket: { icon: Rocket, label: "Rocket" },
  "credit-card": { icon: CreditCard, label: "Billing" },
  settings: { icon: Settings, label: "Settings" },
  user: { icon: User, label: "Account" },
  users: { icon: Users, label: "Team" },
  shield: { icon: Shield, label: "Security" },
  lock: { icon: Lock, label: "Privacy" },
  plug: { icon: Plug, label: "Integrations" },
  zap: { icon: Zap, label: "Automation" },
  "message-circle": { icon: MessageCircle, label: "Messaging" },
  mail: { icon: Mail, label: "Email" },
  "life-buoy": { icon: LifeBuoy, label: "Support" },
  wrench: { icon: Wrench, label: "Troubleshooting" },
  sparkles: { icon: Sparkles, label: "Features" },
  "bar-chart": { icon: BarChart3, label: "Reports" },
  globe: { icon: Globe, label: "Globe" },
  code: { icon: Code2, label: "Developers" },
  "file-text": { icon: FileText, label: "Docs" },
  lightbulb: { icon: Lightbulb, label: "Ideas" },
};

/** Collection icon: a known lucide name, an emoji, or the book fallback. */
export function CollectionIcon({ icon, className }: { icon: string | null | undefined; className?: string }) {
  const known = icon ? COLLECTION_ICONS[icon] : undefined;
  if (known) {
    const Icon = known.icon;
    return <Icon className={cx("size-5", className)} strokeWidth={1.8} aria-hidden />;
  }
  if (icon && !/^[a-z0-9-]+$/i.test(icon)) return <span aria-hidden className={cx("text-lg leading-none", className)}>{icon}</span>;
  return <BookOpen className={cx("size-5", className)} strokeWidth={1.8} aria-hidden />;
}

/** Sets document.title as "<page> · <workspace>". */
export function useDocumentTitle(title: string | null | undefined) {
  const settings = usePublicSettings();
  const name = settings.data?.workspace.name;
  useEffect(() => {
    if (!title) return;
    const full = name ? `${title} · ${name}` : title;
    document.title = full;
    // The portal layout sets the workspace name on first load; make sure the page title wins.
    const t = setTimeout(() => (document.title = full), 0);
    return () => clearTimeout(t);
  }, [title, name]);
}

/** Cmd/Ctrl+S handler. */
export function useSaveShortcut(onSave: () => void) {
  const ref = useRef(onSave);
  ref.current = onSave;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        ref.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** Warns before leaving with unsaved changes (in-app navigation + tab close). Returns `bypass` for intentional navigations. */
export function useUnsavedGuard(dirty: boolean) {
  const skip = useRef(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !skip.current && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (window.confirm("You have unsaved changes. Leave without saving?")) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty]);
  return () => {
    skip.current = true;
    setTimeout(() => (skip.current = false), 0);
  };
}
