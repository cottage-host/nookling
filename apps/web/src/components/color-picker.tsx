import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Plus } from "lucide-react";
import { cx, field, popSurface } from "./styles";
import { useAnchoredPanel } from "./popover";

/* ── Color math ── */

type Hsv = { h: number; s: number; v: number };
const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function normalizeHex(input: string): string | null {
  const m = HEX.exec(input.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]!;
  return `#${h.toLowerCase()}`;
}

function hexToHsv(hex: string): Hsv {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => x / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return `#${[f(5), f(3), f(1)].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

const clamp = (x: number) => Math.min(1, Math.max(0, x));

export const COLOR_PRESETS = ["#2563eb", "#1f5e4a", "#7c4dd8", "#d6457a", "#e0533d", "#e8913a", "#c9a227", "#3c9a5f", "#1a9aa0", "#5b6470"];

/* ── Picker panel ── */

function useDrag(onMove: (x: number, y: number) => void) {
  return (e: ReactPointerEvent<HTMLElement>) => {
    const el = e.currentTarget;
    const update = (cx: number, cy: number) => {
      const r = el.getBoundingClientRect();
      onMove(clamp((cx - r.left) / r.width), clamp((cy - r.top) / r.height));
    };
    el.setPointerCapture(e.pointerId);
    update(e.clientX, e.clientY);
    const move = (ev: PointerEvent) => update(ev.clientX, ev.clientY);
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
}

function PickerPanel({ value, onChange, presets }: { value: string; onChange: (hex: string) => void; presets: string[] }) {
  const valid = normalizeHex(value);
  // Keep HSV locally so hue survives dragging to black/white, where hex loses it.
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(valid ?? "#2563eb"));
  const [text, setText] = useState(valid ?? value);
  useEffect(() => {
    if (valid && valid !== hsvToHex(hsv)) setHsv(hexToHsv(valid));
    if (valid && normalizeHex(text) !== valid) setText(valid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valid]);

  const set = (next: Hsv) => {
    setHsv(next);
    const hex = hsvToHex(next);
    setText(hex);
    onChange(hex);
  };
  const dragSV = useDrag((x, y) => set({ ...hsv, s: x, v: 1 - y }));
  const dragHue = useDrag((x) => set({ ...hsv, h: x * 360 }));
  const nudge = (e: KeyboardEvent, axis: "sv" | "h") => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
    if (!d) return;
    e.preventDefault();
    if (axis === "h") set({ ...hsv, h: (hsv.h + d[0]! * 360 + 360) % 360 });
    else set({ ...hsv, s: clamp(hsv.s + d[0]!), v: clamp(hsv.v + d[1]!) });
  };
  const pure = hsvToHex({ h: hsv.h, s: 1, v: 1 });

  return (
    <div className="w-60 space-y-3 p-2">
      <div
        role="slider"
        tabIndex={0}
        aria-label="Saturation and brightness"
        aria-valuetext={`Saturation ${Math.round(hsv.s * 100)}%, brightness ${Math.round(hsv.v * 100)}%`}
        onPointerDown={dragSV}
        onKeyDown={(e) => nudge(e, "sv")}
        className="relative h-36 cursor-crosshair touch-none rounded-lg"
        style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${pure})` }}
      >
        <span
          className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,.3)]"
          style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: hsvToHex(hsv) }}
        />
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label="Hue"
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hsv.h)}
        onPointerDown={dragHue}
        onKeyDown={(e) => nudge(e, "h")}
        className="relative h-3 cursor-pointer touch-none rounded-full"
        style={{ background: "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)" }}
      >
        <span
          className="pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,.3)]"
          style={{ left: `${(hsv.h / 360) * 100}%`, background: pure }}
        />
      </div>
      <div className="flex items-center gap-2">
        <span className="size-8 shrink-0 rounded-lg border border-line-2" style={{ background: valid ?? "transparent" }} />
        <input
          aria-label="Hex color"
          value={text}
          spellCheck={false}
          onChange={(e) => {
            setText(e.target.value);
            const hex = normalizeHex(e.target.value);
            if (hex) {
              setHsv(hexToHsv(hex));
              onChange(hex);
            }
          }}
          className={cx(field, "h-8 font-mono text-[13px]")}
        />
      </div>
      {presets.length > 0 && (
        <div className="grid grid-cols-10 gap-1.5 border-t border-line pt-3">
          {presets.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Use ${c}`}
              aria-pressed={valid === c}
              onClick={() => {
                setHsv(hexToHsv(c));
                setText(c);
                onChange(c);
              }}
              className={cx("aspect-square rounded-full ring-offset-1 ring-offset-card", valid === c ? "ring-2 ring-ink/50" : "hover:ring-2 hover:ring-ink/15")}
              style={{ background: c }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/* ── Public component ── */

/**
 * Custom color picker. `variant="field"` (default) is a swatch button plus an editable hex box;
 * `variant="swatch"` is a single round button, for rows of preset swatches. `onChange` gets the
 * raw hex text while typing in the field and a normalized `#rrggbb` from the panel.
 */
export function ColorPicker({
  value,
  onChange,
  variant = "field",
  label = "Color",
  presets = COLOR_PRESETS,
  className,
  invalid,
}: {
  value: string;
  onChange: (hex: string) => void;
  variant?: "field" | "swatch";
  label?: string;
  presets?: string[];
  className?: string;
  invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const style = useAnchoredPanel({ open, onClose: close, anchor, panel, preferredHeight: 330 });
  const valid = normalizeHex(value);
  const swatchButton = useRef<HTMLButtonElement>(null);

  const onPanelKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      swatchButton.current?.focus();
    }
  };

  return (
    <>
      {variant === "swatch" ? (
        <div ref={anchor} className={cx("inline-flex", className)}>
          <button
            ref={swatchButton}
            type="button"
            aria-label={`${label}: custom`}
            aria-expanded={open}
            aria-haspopup="dialog"
            onClick={() => setOpen((o) => !o)}
            className={cx("grid size-7 place-items-center rounded-full text-white ring-offset-2", open && "ring-2 ring-ink/40")}
            style={{ background: "conic-gradient(#e0533d, #e8913a, #c9a227, #3c9a5f, #1a9aa0, #2f6fdb, #7c4dd8, #d6457a, #e0533d)" }}
          >
            <Plus className="size-3.5 drop-shadow" strokeWidth={3} />
          </button>
        </div>
      ) : (
        <div
          ref={anchor}
          className={cx(
            "inline-flex h-9 w-40 items-center gap-2 rounded-lg border bg-card pr-1 pl-1 focus-within:ring-2",
            invalid ? "border-danger focus-within:ring-danger/15" : "border-line-2 focus-within:border-brand focus-within:ring-brand/15",
            open && !invalid && "border-brand ring-2 ring-brand/15",
            className,
          )}
        >
          <button
            ref={swatchButton}
            type="button"
            aria-label={`${label}: open picker`}
            aria-expanded={open}
            aria-haspopup="dialog"
            onClick={() => setOpen((o) => !o)}
            className="size-7 shrink-0 cursor-pointer rounded-md shadow-[inset_0_0_0_1px_rgba(0,0,0,.12)] focus-visible:outline-offset-1"
            style={{ background: valid ?? "repeating-conic-gradient(#e5e5e5 0 25%, #fff 0 50%) 0 0 / 8px 8px" }}
          />
          <input
            aria-label={`${label} hex`}
            value={value}
            spellCheck={false}
            onChange={(e) => onChange(e.target.value)}
            onBlur={() => valid && valid !== value && onChange(valid)}
            className="h-full min-w-0 flex-1 bg-transparent font-mono text-[13px] text-ink outline-none focus-visible:outline-none"
          />
        </div>
      )}
      {open &&
        style &&
        createPortal(
          <div ref={panel} role="dialog" aria-label={`${label} picker`} onKeyDown={onPanelKey} className={cx("z-[70] overflow-y-auto", popSurface)} style={{ ...style, minWidth: undefined }}>
            <PickerPanel value={value} onChange={onChange} presets={presets} />
          </div>,
          document.body,
        )}
    </>
  );
}
