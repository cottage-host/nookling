import { useSyncExternalStore } from "react";

/** Live result of a CSS media query. */
export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    (on) => {
      const mq = window.matchMedia(query);
      mq.addEventListener("change", on);
      return () => mq.removeEventListener("change", on);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Tailwind's breakpoints, for layout decisions CSS alone can't make (drawers, sheets). */
export const BREAKPOINT = { md: "(min-width: 768px)", lg: "(min-width: 1024px)", xl: "(min-width: 1280px)" } as const;

/** True at or above the breakpoint. */
export const useBreakpoint = (bp: keyof typeof BREAKPOINT) => useMediaQuery(BREAKPOINT[bp]);
