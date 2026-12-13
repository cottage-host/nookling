import { useLayoutEffect, useSyncExternalStore } from "react";

/**
 * Light/dark theme for the portal and the staff app. Each keeps its own preference
 * (system/light/dark) in localStorage, so a teammate's dark admin doesn't change how
 * they preview the public portal. The layout that owns a scope sets the resolved theme
 * as data-theme on <html> while it's mounted; dark tokens live in index.css.
 *
 * index.html applies the stored preference before first paint (same keys) to avoid a flash.
 */
export type ThemePref = "system" | "light" | "dark";
export type ThemeScope = "portal" | "admin";

const KEYS: Record<ThemeScope, string> = { portal: "nookling-theme", admin: "nookling-admin-theme" };
const listeners = new Set<() => void>();
const media = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
const overrides: Partial<Record<ThemeScope, ThemePref>> = {};

function readPref(scope: ThemeScope): ThemePref {
  try {
    const v = localStorage.getItem(KEYS[scope]);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

export function resolveTheme(pref: ThemePref): "light" | "dark" {
  if (pref === "system") return media?.matches ? "dark" : "light";
  return pref;
}

export function setThemePref(scope: ThemeScope, pref: ThemePref) {
  try {
    if (pref === "system") localStorage.removeItem(KEYS[scope]);
    else localStorage.setItem(KEYS[scope], pref);
  } catch {
    /* storage blocked: still apply for this page view */
  }
  overrides[scope] = pref;
  listeners.forEach((l) => l());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  media?.addEventListener("change", fn);
  const onStorage = (e: StorageEvent) => {
    for (const s of Object.keys(KEYS) as ThemeScope[]) if (e.key === KEYS[s]) delete overrides[s];
    fn();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    media?.removeEventListener("change", fn);
    window.removeEventListener("storage", onStorage);
  };
}

/** Read and change a scope's preference, without applying it (for theme menus). */
export function useThemePref(scope: ThemeScope, forced?: ThemePref | null) {
  const pref = useSyncExternalStore(subscribe, () => overrides[scope] ?? readPref(scope), () => "system" as ThemePref);
  const effective = forced ?? pref;
  const resolved = useSyncExternalStore(subscribe, () => resolveTheme(effective), () => "light" as const);
  return { pref, resolved, setPref: (p: ThemePref) => setThemePref(scope, p) };
}

/** Subscribe to a scope's preference and apply the resolved theme to <html> (removed on unmount). Use once, in the scope's root layout. */
export function useTheme(scope: ThemeScope, forced?: ThemePref | null) {
  const theme = useThemePref(scope, forced);
  const { resolved } = theme;
  // Layout effect, so the theme lands before paint when switching between scopes.
  useLayoutEffect(() => {
    const el = document.documentElement;
    el.dataset.theme = resolved;
    return () => {
      delete el.dataset.theme;
    };
  }, [resolved]);
  return theme;
}
