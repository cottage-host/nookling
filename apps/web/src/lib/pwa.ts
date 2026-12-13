import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { api } from "./api";

/**
 * The admin as an installable app (PWA): service worker registration, web push on this
 * device, and the install prompt. The service worker lives at /admin-sw.js with scope /admin/.
 */

const SW_URL = "/admin-sw.js";
const SCOPE = "/admin/";

export const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
export const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

let registration: Promise<ServiceWorkerRegistration | null> | null = null;

/** Register the admin service worker once. Resolves null where unsupported. */
export function registerAdminSW() {
  if (!registration) {
    registration =
      "serviceWorker" in navigator
        ? navigator.serviceWorker.register(SW_URL, { scope: SCOPE }).catch((err) => {
            console.warn("service worker registration failed", err);
            return null;
          })
        : Promise.resolve(null);
    if (registration) void registration.then(() => refreshPushState());
  }
  return registration;
}

// ---- Push on this device ----

export type PushState = "unsupported" | "needs-install" | "denied" | "off" | "on" | "busy";

let pushState: PushState = "off";
const listeners = new Set<() => void>();
const setPushState = (s: PushState) => {
  pushState = s;
  listeners.forEach((l) => l());
};

/** True when this device gets server push, so the open tab needn't raise its own notifications. */
export const devicePushOn = () => pushState === "on";

const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function refreshPushState() {
  if (!pushSupported()) return setPushState(isIOS() && !isStandalone() ? "needs-install" : "unsupported");
  if (Notification.permission === "denied") return setPushState("denied");
  const reg = await registration;
  const sub = await reg?.pushManager.getSubscription();
  setPushState(sub ? "on" : "off");
}

function urlBase64ToUint8Array(base64: string) {
  const pad = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export async function enablePush() {
  setPushState("busy");
  try {
    const reg = await registerAdminSW();
    if (!reg) return setPushState("unsupported");
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return setPushState(permission === "denied" ? "denied" : "off");
    const { publicKey } = await api.get<{ publicKey: string }>("/push/key");
    let sub = await reg.pushManager.getSubscription();
    // A subscription made with another key (e.g. after a database reset) won't receive anything.
    const current = sub?.options.applicationServerKey;
    if (sub && current && btoa(String.fromCharCode(...new Uint8Array(current))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") !== publicKey) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
    await api.post("/push/subscribe", sub.toJSON());
    setPushState("on");
  } catch (err) {
    console.warn("couldn't turn on push", err);
    await refreshPushState();
    throw err;
  }
}

export async function disablePush() {
  setPushState("busy");
  try {
    const sub = await (await registration)?.pushManager.getSubscription();
    if (sub) {
      await api.post("/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
      await sub.unsubscribe();
    }
  } finally {
    await refreshPushState();
  }
}

/** Live push state for this device, with on/off actions. */
export function usePush() {
  const state = useSyncExternalStore(
    (on) => {
      listeners.add(on);
      return () => void listeners.delete(on);
    },
    () => pushState,
  );
  useEffect(() => {
    void registerAdminSW();
  }, []);
  return { state, enable: enablePush, disable: disablePush };
}

// ---- Install ----

type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
let deferredPrompt: InstallPromptEvent | null = null;
const installListeners = new Set<() => void>();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e as InstallPromptEvent;
    installListeners.forEach((l) => l());
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    installListeners.forEach((l) => l());
  });
}

/**
 * How this device can install the app: "prompt" (Chrome/Android: one tap), "ios" (Share →
 * Add to Home Screen, which we can only explain), or null when installed or not possible.
 */
export function useInstall() {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    installListeners.add(l);
    return () => void installListeners.delete(l);
  }, []);
  const install = useCallback(async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    force((n) => n + 1);
  }, []);
  const mode: "prompt" | "ios" | null = isStandalone() ? null : deferredPrompt ? "prompt" : isIOS() ? "ios" : null;
  return { mode, install };
}

// ---- Head tags ----

function headTag(tag: "link" | "meta", attrs: Record<string, string>) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.dataset.adminApp = "";
  document.head.appendChild(el);
  return el;
}

/**
 * Make the admin installable while it's mounted: the manifest, home-screen icon, and a
 * status bar that matches the panels. Added at runtime so the public portal stays a plain site.
 */
export function useAdminAppShell() {
  useEffect(() => {
    const els = [
      headTag("link", { rel: "manifest", href: "/admin.webmanifest" }),
      headTag("link", { rel: "apple-touch-icon", href: "/icons/apple-touch-icon.png" }),
      headTag("meta", { name: "apple-mobile-web-app-capable", content: "yes" }),
      headTag("meta", { name: "mobile-web-app-capable", content: "yes" }),
      headTag("meta", { name: "apple-mobile-web-app-title", content: "Nookling" }),
      headTag("meta", { name: "apple-mobile-web-app-status-bar-style", content: "default" }),
    ];
    const theme = headTag("meta", { name: "theme-color", content: "#ffffff" });
    els.push(theme);
    // The status bar takes the colour of the panel under it (light or dark theme).
    const sync = () => theme.setAttribute("content", getComputedStyle(document.documentElement).getPropertyValue("--color-card").trim() || "#ffffff");
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    // Phones: reach under the home indicator; the tab bar pads itself with safe-area insets.
    // Not on desktops, where an installed app's title bar would report an inset of its own.
    const viewport = window.matchMedia("(pointer: coarse)").matches ? document.querySelector<HTMLMetaElement>('meta[name="viewport"]') : null;
    const before = viewport?.content;
    if (viewport) viewport.content = "width=device-width, initial-scale=1.0, viewport-fit=cover";
    void registerAdminSW();
    return () => {
      mo.disconnect();
      els.forEach((el) => el.remove());
      if (viewport && before) viewport.content = before;
    };
  }, []);
}
