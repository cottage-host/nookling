import clsx, { type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// tailwind-merge so a className passed by the caller replaces a conflicting base utility
// (e.g. `w-32` on a Select wins over the field's `w-full`) instead of depending on CSS order.
// Register the custom theme tokens from index.css so they're grouped correctly.
const twMerge = extendTailwindMerge({ extend: { theme: { radius: ["panel"], shadow: ["panel", "pop"] } } });
export const cx = (...inputs: ClassValue[]) => twMerge(clsx(inputs));

/**
 * The one focus treatment for text fields: brand border plus a soft brand ring on the visible box
 * (pine is the brand colour, adjusted to stay readable; see lib/accent.ts).
 * Use `focusRing` on a bordered field; when a borderless field sits inside a bordered container
 * (composers, editors), put `focusWithinRing` on the container and `bareField` on the field.
 */
export const focusRing = "focus:border-pine focus:outline-none focus:ring-2 focus:ring-pine/15";
export const focusWithinRing = "focus-within:border-pine focus-within:ring-2 focus-within:ring-pine/15";
export const bareField = "w-full border-0 bg-transparent text-ink placeholder:text-faint shadow-none outline-none ring-0 focus:outline-none focus-visible:outline-none";
export const field = `w-full rounded-lg border border-line-2 bg-card px-3 text-sm text-ink placeholder:text-faint ${focusRing}`;
/** Floating surface for dropdowns, menus and popovers. */
export const popSurface = "rounded-xl bg-card p-1 text-ink shadow-[var(--shadow-pop)]";
