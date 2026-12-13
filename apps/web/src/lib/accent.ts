import { useEffect } from "react";
import { usePublicSettings } from "./session";

/*
 * The staff app and the portal follow the workspace brand colour. index.css holds the default palette:
 * a pine accent and greys with a faint green cast. With another brand colour, this module
 * overrides both from a <style> element while the staff app is mounted:
 *
 * - The accent (the `pine` tokens). A brand colour can be anything, so it isn't used as is:
 *   for light mode it's darkened until it reads on white (as text, and under white text),
 *   for dark mode lightened until it reads on the dark panels.
 * - The neutrals (ink, paper, card, lines, frame...). Each keeps its lightness and its
 *   faint chroma but takes the brand's hue, so the greys lean toward the brand instead of
 *   green. A grey brand colour gives plain greys.
 */

const DEFAULT = "#1f5e4a";

type Rgb = [number, number, number];

function parse(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = (c: Rgb) => "#" + c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * t) as Rgb;

const toLinear = (v: number) => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (v: number) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055);

function luminance(c: Rgb) {
  const [r, g, b] = c.map(toLinear);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: Rgb, b: Rgb) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

/** sRGB → OKLCH (L, C, h in radians). */
function oklch(c: Rgb): [number, number, number] {
  const [r, g, b] = c.map(toLinear) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}

function fromOklch([L, C, h]: [number, number, number]): Rgb {
  const A = C * Math.cos(h);
  const B = C * Math.sin(h);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186168 * m + 1.707614701 * s),
  ];
}

/** Moves `c` toward `to` in small steps until it reaches `ratio` against `bg`. */
function until(c: Rgb, to: Rgb, bg: Rgb, ratio: number): Rgb {
  let out = c;
  for (let t = 0.05; contrast(out, bg) < ratio && t <= 1; t += 0.05) out = mix(c, to, t);
  return out;
}

// The default greys from index.css, which carry the green cast.
const NEUTRALS = {
  light: {
    ink: "#17201b", "ink-2": "#3d4842", muted: "#6b746f", faint: "#9aa29d", line: "#e3e6e2", "line-2": "#d3d8d3",
    paper: "#f7f8f6", frame: "#e9ece8", "frame-2": "#dfe3de", console: "#17201b",
  },
  dark: {
    ink: "#e6ebe7", "ink-2": "#c2cbc5", muted: "#98a29c", faint: "#717b75", line: "#29312c", "line-2": "#3a443e",
    paper: "#101512", card: "#171d19", frame: "#0b0f0d", "frame-2": "#151b17", console: "#0b0f0d",
    code: "#242c27",
  },
};

export function brandPalette(brand: string) {
  const base = parse(brand);
  if (!base) return null;
  const [, brandC, hue] = oklch(base);
  // A muted brand colour gets proportionally plainer greys; anything as colourful as the
  // default pine (C ≈ 0.07) or more keeps the greys' original cast.
  const strength = Math.min(1, brandC / 0.06);
  const rehue = (hex: string) => {
    const [L, C] = oklch(parse(hex)!);
    return toHex(fromOklch([L, C * strength, hue]));
  };
  const n = (theme: keyof typeof NEUTRALS) => Object.fromEntries(Object.entries(NEUTRALS[theme]).map(([k, v]) => [k, rehue(v)]));
  const light = n("light");
  const dark = n("dark");

  const white: Rgb = [255, 255, 255];
  const accent = until(base, [0, 0, 0], white, 4.5);
  const darkCard = parse(dark.card!)!;
  const darkPaper = parse(dark.paper!)!;
  const night = until(base, white, darkCard, 4.5);
  const inkRgb = parse(light.ink!)!.join(", ");

  return {
    light: {
      ...Object.fromEntries(Object.entries(light).map(([k, v]) => [`--color-${k}`, v])),
      "--color-pine": toHex(accent),
      "--color-pine-dark": toHex(mix(accent, [0, 0, 0], 0.28)),
      "--color-pine-wash": toHex(mix(accent, white, 0.9)),
      "--color-on-pine": "#ffffff",
      "--shadow-panel": `0 0 0 1px rgba(${inkRgb}, 0.05), 0 1px 2px rgba(${inkRgb}, 0.04)`,
      "--shadow-pop": `0 0 0 1px rgba(${inkRgb}, 0.06), 0 16px 40px -12px rgba(${inkRgb}, 0.28)`,
    },
    dark: {
      ...Object.fromEntries(Object.entries(dark).filter(([k]) => k !== "code").map(([k, v]) => [`--color-${k}`, v])),
      "--color-pine": toHex(night),
      "--color-pine-dark": toHex(mix(night, darkPaper, 0.18)),
      "--color-pine-wash": toHex(mix(night, darkPaper, 0.84)),
      // The lightened colour may be too pale for white text.
      "--color-on-pine": contrast(night, white) >= 4.5 ? "#ffffff" : dark.paper!,
    },
    darkCode: dark.code!,
    darkConsole: dark.console!,
  };
}

function css(brand: string) {
  const p = brandPalette(brand);
  if (!p) return null;
  const block = (vars: Record<string, string>) => Object.entries(vars).map(([k, v]) => `${k}: ${v};`).join(" ");
  // :root[data-theme] outranks index.css's html[data-theme] whichever sheet comes first (index.html
  // may insert this one before the app's stylesheet loads).
  return [
    `:root { ${block(p.light)} }`,
    `:root[data-theme="dark"] { ${block(p.dark)} }`,
    `:root[data-theme="dark"] .prose-ink code { background: ${p.darkCode}; }`,
    `:root[data-theme="dark"] .prose-ink pre { background: ${p.darkConsole}; }`,
  ].join("\n");
}

/** Where the last palette is kept, so index.html can apply it before first paint (no flash of pine). */
export const PALETTE_CACHE_KEY = "nookling-palette";

/** While mounted, gives the page (staff app, portal, feedback embed) the brand colour's accent and grey tint. */
export function useBrandPalette() {
  const brand = usePublicSettings().data?.workspace.brandColor;
  useEffect(() => {
    // index.html may already have put the cached palette in place; reuse that element.
    let el = document.head.querySelector<HTMLStyleElement>("style[data-brand-palette]");
    if (brand === undefined) {
      // Settings still loading: keep whatever index.html applied until we know.
      return () => el?.remove();
    }
    const text = brand.toLowerCase() !== DEFAULT ? css(brand) : null;
    try {
      if (text) localStorage.setItem(PALETTE_CACHE_KEY, text);
      else localStorage.removeItem(PALETTE_CACHE_KEY);
    } catch {}
    if (!text) {
      el?.remove();
      return;
    }
    if (!el) {
      el = document.createElement("style");
      el.dataset.brandPalette = "";
      document.head.appendChild(el);
    }
    el.textContent = text;
    return () => el?.remove();
  }, [brand]);
}
