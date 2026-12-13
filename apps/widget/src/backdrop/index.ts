/*
 * The messenger's home background, as plain DOM so the messenger (Preact) and the admin's
 * live preview (React) draw exactly the same thing. paintBackdrop() styles an element and,
 * for the animated style, keeps a <canvas> in it.
 */
import { startAurora, type Aurora, type AuroraColors, type Rgb } from "./aurora";

export type BackdropStyle = "solid" | "gradient" | "pattern" | "image" | "animated";
export type BackdropPattern = "dots" | "grid" | "stripes" | "waves" | "rings" | "confetti";

export interface BackdropSettings {
  style: BackdropStyle;
  /** Second gradient colour; null uses a lighter shade of the messenger colour. */
  color2: string | null;
  pattern: BackdropPattern;
  imageUrl: string | null;
  /** Halftone dots on the animated background. */
  dots: boolean;
  /** Fade the background into the page below the header. */
  fade: boolean;
  /** Header text colour; auto picks from the background. */
  text: "auto" | "light" | "dark";
}

export const defaultBackdrop: BackdropSettings = {
  style: "gradient",
  color2: null,
  pattern: "dots",
  imageUrl: null,
  dots: true,
  fade: true,
  text: "auto",
};

export const backdropPatterns: { id: BackdropPattern; label: string }[] = [
  { id: "dots", label: "Dots" },
  { id: "grid", label: "Grid" },
  { id: "stripes", label: "Stripes" },
  { id: "waves", label: "Waves" },
  { id: "rings", label: "Rings" },
  { id: "confetti", label: "Confetti" },
];

/* ───── colour helpers ───── */

export function parseHex(hex: string | null | undefined): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex ?? "").trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const hex = (c: Rgb) => "#" + c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * t) as Rgb;
function luminance(c: Rgb) {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

/** Colours for the animated style: a deep ground, the brand as light, and a pale highlight. */
function auroraColors(color: Rgb, dark: boolean): AuroraColors {
  const base = mix(color, dark ? [10, 11, 13] : [8, 9, 12], luminance(color) > 0.4 ? 0.82 : 0.7);
  return { base, glow: mix(color, WHITE, 0.3), hi: mix(color, WHITE, 0.7) };
}

/** Header text colour for a style: "light" (white text) or "dark". */
export function backdropText(s: BackdropSettings, color: string, dark = false): "light" | "dark" {
  if (s.text !== "auto") return s.text;
  const c = parseHex(color) ?? [31, 94, 74];
  if (s.style === "image") return "light";
  if (s.style === "animated") return luminance(auroraColors(c, dark).base) > 0.4 ? "dark" : "light";
  return luminance(c) > 0.45 ? "dark" : "light";
}

/* ───── patterns ───── */

const svg = (body: string, w: number, h: number) =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}' viewBox='0 0 ${w} ${h}'>${body}</svg>`)}")`;

/** Pattern layer (background-image + size) in `ink`, drawn over the base. */
function patternLayer(p: BackdropPattern, ink: string): [string, string] {
  switch (p) {
    case "dots":
      return [`radial-gradient(${ink} 1.2px, transparent 1.6px)`, "14px 14px"];
    case "grid":
      return [`linear-gradient(${ink} 1px, transparent 1px), linear-gradient(90deg, ${ink} 1px, transparent 1px)`, "22px 22px, 22px 22px"];
    case "stripes":
      return [`repeating-linear-gradient(135deg, ${ink} 0 1.5px, transparent 1.5px 12px)`, "auto"];
    case "waves":
      return [svg(`<path d='M0 12 Q 10 2 20 12 T 40 12' fill='none' stroke='${ink}' stroke-width='1.4'/>`, 40, 16), "40px 16px"];
    case "rings":
      return [`repeating-radial-gradient(circle at 100% 0%, transparent 0 18px, ${ink} 18px 19.5px)`, "auto"];
    case "confetti":
      return [
        svg(
          [
            `<rect x='8' y='10' width='7' height='2.4' rx='1.2' transform='rotate(35 11 11)' fill='${ink}'/>`,
            `<circle cx='42' cy='16' r='2' fill='${ink}'/>`,
            `<path d='M26 40 l4 -6 l4 6 z' fill='none' stroke='${ink}' stroke-width='1.3'/>`,
            `<rect x='50' y='44' width='8' height='2.4' rx='1.2' transform='rotate(-25 54 45)' fill='${ink}'/>`,
            `<circle cx='12' cy='52' r='3' fill='none' stroke='${ink}' stroke-width='1.3'/>`,
          ].join(""),
          64,
          64,
        ),
        "64px 64px",
      ];
  }
}

/* ───── painter ───── */

export interface Backdrop {
  update(s: BackdropSettings, color: string, dark: boolean): void;
  destroy(): void;
}

/** CSS url() for a user-supplied image, quoted and escaped. */
const cssUrl = (u: string) => `url("${u.replace(/["\\\n\r]/g, (ch) => encodeURIComponent(ch))}")`;

export function paintBackdrop(el: HTMLElement, s: BackdropSettings, color: string, dark: boolean): Backdrop {
  let canvas: HTMLCanvasElement | null = null;
  let aurora: Aurora | null = null;

  const stopAnimation = () => {
    aurora?.destroy();
    aurora = null;
    canvas?.remove();
    canvas = null;
  };

  const apply = (s: BackdropSettings, colorHex: string, dark: boolean) => {
    const c = parseHex(colorHex) ?? [31, 94, 74];
    const st = el.style;
    const deep = hex(mix(c, BLACK, 0.35));
    const second = parseHex(s.color2) ?? mix(c, WHITE, 0.45);
    // Reset everything a previous style may have set.
    st.background = "";
    st.backgroundImage = "";
    st.backgroundSize = "";
    st.backgroundPosition = "";
    st.backgroundRepeat = "";
    st.backgroundColor = hex(c);
    // Fade: blend into the page; otherwise a clean edge under the header.
    const mask = s.fade ? "linear-gradient(#000 45%, transparent 92%)" : "none";
    st.setProperty("mask-image", mask);
    st.setProperty("-webkit-mask-image", mask);
    el.dataset.fade = s.fade ? "1" : "0";

    if (s.style !== "animated") stopAnimation();
    const gradient = `radial-gradient(90% 70% at 90% 0%, ${hex(second)} 0%, transparent 70%), linear-gradient(180deg, ${deep} 0%, ${hex(c)} 60%)`;

    switch (s.style) {
      case "solid":
        break;
      case "gradient":
        st.backgroundImage = gradient;
        break;
      case "pattern": {
        const ink = backdropText(s, colorHex, dark) === "light" ? "rgba(255,255,255,0.16)" : "rgba(0,0,0,0.12)";
        const [img, size] = patternLayer(s.pattern, ink);
        st.backgroundImage = `${img}, ${gradient}`;
        st.backgroundSize = `${size}, auto, auto`;
        break;
      }
      case "image":
        if (s.imageUrl) {
          // A soft scrim keeps white header text readable on busy photos.
          st.backgroundImage = `linear-gradient(180deg, rgba(0,0,0,0.28), rgba(0,0,0,0.08) 60%), ${cssUrl(s.imageUrl)}`;
          st.backgroundSize = "auto, cover";
          st.backgroundPosition = "center, center";
          st.backgroundRepeat = "no-repeat";
        } else {
          st.backgroundImage = gradient;
        }
        break;
      case "animated": {
        const colors = auroraColors(c, dark);
        st.backgroundColor = hex(colors.base);
        // Shown until (or instead of, without WebGL) the canvas.
        st.backgroundImage = `radial-gradient(70% 80% at 85% 0%, ${hex(colors.glow)} 0%, transparent 70%)`;
        const mirror = getComputedStyle(el).direction === "rtl";
        if (aurora) {
          aurora.setColors(colors);
          aurora.setOptions({ dots: s.dots, mirror });
        } else {
          canvas = document.createElement("canvas");
          canvas.setAttribute("aria-hidden", "true");
          Object.assign(canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", display: "block" });
          el.appendChild(canvas);
          aurora = startAurora(canvas, colors, { dots: s.dots, mirror });
          if (!aurora) stopAnimation();
        }
        break;
      }
    }
  };

  apply(s, color, dark);
  return {
    update: apply,
    destroy() {
      stopAnimation();
      el.removeAttribute("style");
    },
  };
}

/** Normalizes stored settings (older workspaces have none). */
export function readBackdrop(v: Partial<BackdropSettings> | null | undefined): BackdropSettings {
  return { ...defaultBackdrop, ...(v ?? {}) };
}
