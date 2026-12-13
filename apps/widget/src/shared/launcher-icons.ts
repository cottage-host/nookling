/*
 * Icons for the messenger launcher. The owl is the default; the others are plainer chat icons for
 * sites that would rather not show it. Used by the loader and by the staff app's settings preview.
 *
 * `fg` fills the icon and `bg` draws the details cut into it (the launcher colour, so they read as
 * holes), as with the owl's eyes.
 */
import { owlSvg } from "./owl";

export type LauncherIcon = "owl" | "bubble" | "bubbles" | "smile" | "question";
export const LAUNCHER_ICONS: LauncherIcon[] = ["owl", "bubble", "bubbles", "smile", "question"];
export const LAUNCHER_ICON_LABELS: Record<LauncherIcon, string> = {
  owl: "Nookling owl",
  bubble: "Chat bubble",
  bubbles: "Conversation",
  smile: "Smiling bubble",
  question: "Question",
};

export const isLauncherIcon = (v: unknown): v is LauncherIcon => typeof v === "string" && (LAUNCHER_ICONS as string[]).includes(v);

/** A round speech bubble with its tail at the bottom left. */
const BUBBLE = "M14 3.5C7.65 3.5 2.5 7.98 2.5 13.5c0 2.86 1.38 5.44 3.6 7.26L5 25.5l5.3-2.62c1.17.32 2.4.5 3.7.5 6.35 0 11.5-4.48 11.5-10S20.35 3.5 14 3.5Z";

export function launcherIconSvg(icon: LauncherIcon, { fg = "currentColor", bg = "var(--ing-color)", size = 30 }: { fg?: string; bg?: string; size?: number } = {}) {
  if (icon === "owl") return owlSvg({ body: fg, eyes: bg, pupils: fg }, { size: Math.round(size * 1.2) });
  const svg = (inner: string) => `<svg class="launcher-glyph" width="${size}" height="${size}" viewBox="0 0 28 28" aria-hidden="true">${inner}</svg>`;
  const fill = `style="fill:${fg}"`;
  const cut = `style="fill:none;stroke:${bg};stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round"`;
  switch (icon) {
    case "bubble":
      return svg(`<path d="${BUBBLE}" ${fill}/>`);
    case "bubbles":
      // The front bubble is outlined in the launcher colour, which cuts an even gap where it overlaps the back one.
      return svg(
        `<path d="M12 3h10.5a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H22v3.2L18.4 15H12a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z" style="fill:${fg};opacity:.6"/>` +
          `<path d="M5.5 10h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H10.2L6 25.4V22h-.5a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3Z" style="fill:${fg};stroke:${bg};stroke-width:2.6;stroke-linejoin:round;paint-order:stroke"/>`,
      );
    case "smile":
      return svg(
        `<path d="${BUBBLE}" ${fill}/>` +
          `<circle cx="10.2" cy="11.6" r="1.5" style="fill:${bg}"/><circle cx="17.8" cy="11.6" r="1.5" style="fill:${bg}"/>` +
          `<path d="M9.6 15.6q4.4 4 8.8 0" ${cut}/>`,
      );
    case "question":
      return svg(
        `<path d="${BUBBLE}" ${fill}/>` +
          `<path d="M11.2 10.9a2.9 2.9 0 1 1 4.1 2.6c-.8.4-1.3 1-1.3 1.8v.5" ${cut}/>` +
          `<circle cx="14" cy="18.6" r="1.35" style="fill:${bg}"/>`,
      );
  }
}
