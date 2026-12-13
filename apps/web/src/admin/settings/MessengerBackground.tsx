import { useEffect, useRef, type CSSProperties } from "react";
import { api } from "@/lib/api";
import { Button, ColorPicker, cx, Field, Input, Select, Toggle, toast } from "@/components/ui";
// The messenger's own painter, so the settings preview is exactly what visitors see.
import {
  backdropPatterns,
  backdropText,
  paintBackdrop,
  readBackdrop,
  type Backdrop,
  type BackdropSettings,
  type BackdropStyle,
} from "../../../../widget/src/backdrop";

export { backdropText, readBackdrop, type BackdropSettings };

/** A div painted with a messenger background. */
export function BackdropCanvas({ settings, color, dark, className, style }: { settings: BackdropSettings; color: string; dark: boolean; className?: string; style?: CSSProperties }) {
  const el = useRef<HTMLDivElement>(null);
  const painter = useRef<Backdrop | null>(null);
  useEffect(() => {
    if (!el.current) return;
    if (painter.current) painter.current.update(settings, color, dark);
    else painter.current = paintBackdrop(el.current, settings, color, dark);
  }, [settings, color, dark]);
  useEffect(() => () => { painter.current?.destroy(); painter.current = null; }, []);
  // The painter owns the inline style; put layout styles on a wrapper.
  return (
    <div className={className} style={style} aria-hidden="true">
      <div ref={el} className="absolute inset-0" />
    </div>
  );
}

const STYLES: { id: BackdropStyle; label: string }[] = [
  { id: "gradient", label: "Gradient" },
  { id: "solid", label: "Solid" },
  { id: "pattern", label: "Pattern" },
  { id: "image", label: "Image" },
  { id: "animated", label: "Animated" },
];

function Tile({ selected, onClick, label, children }: { selected: boolean; onClick: () => void; label: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={cx(
        "group flex flex-col gap-1.5 rounded-xl p-1 text-left text-[12.5px] font-medium outline-offset-2",
        selected ? "text-ink" : "text-muted hover:text-ink",
      )}
    >
      <span className={cx("relative block h-14 overflow-hidden rounded-lg ring-1 transition-shadow", selected ? "ring-2 ring-pine" : "ring-line-2 group-hover:ring-faint")}>{children}</span>
      <span className="px-0.5">{label}</span>
    </button>
  );
}

/** The Background controls in Settings → Messenger → Appearance. */
export function BackgroundFields({ value, color, dark, onChange }: { value: BackdropSettings; color: string; dark: boolean; onChange: (v: BackdropSettings) => void }) {
  const set = (p: Partial<BackdropSettings>) => onChange({ ...value, ...p });
  const swatch = (p: Partial<BackdropSettings>) => ({ ...value, fade: false, ...p });

  return (
    <div className="space-y-4">
      <div>
        <span className="mb-1.5 block text-[13px] font-medium text-ink-2">Background</span>
        <div className="grid grid-cols-3 gap-1 sm:grid-cols-5">
          {STYLES.map((s) => (
            <Tile key={s.id} label={s.label} selected={value.style === s.id} onClick={() => set({ style: s.id })}>
              <BackdropCanvas className="absolute inset-0" settings={swatch({ style: s.id })} color={color} dark={dark} />
            </Tile>
          ))}
        </div>
        <span className="mt-1 block text-xs text-muted">Behind the greeting on the messenger's home screen.</span>
      </div>

      {value.style === "gradient" && (
        <Field label="Second color" hint="The glow in the top corner. Defaults to a lighter shade of the messenger color.">
          <div className="flex items-center gap-2">
            <ColorPicker label="Second color" value={value.color2 ?? lighter(color)} onChange={(v) => set({ color2: v })} />
            {value.color2 && <Button size="sm" variant="ghost" onClick={() => set({ color2: null })}>Use a lighter shade</Button>}
          </div>
        </Field>
      )}

      {value.style === "pattern" && (
        <div>
          <span className="mb-1.5 block text-[13px] font-medium text-ink-2">Pattern</span>
          <div className="grid grid-cols-3 gap-1 sm:grid-cols-6">
            {backdropPatterns.map((p) => (
              <Tile key={p.id} label={p.label} selected={value.pattern === p.id} onClick={() => set({ pattern: p.id })}>
                <BackdropCanvas className="absolute inset-0" settings={swatch({ style: "pattern", pattern: p.id })} color={color} dark={dark} />
              </Tile>
            ))}
          </div>
        </div>
      )}

      {value.style === "image" && (
        <Field label="Image" hint="A wide photo or illustration, at least 800 × 600. It's cropped to fill the header.">
          <div className="flex gap-2">
            <Input value={value.imageUrl ?? ""} onChange={(e) => set({ imageUrl: e.target.value.trim() || null })} placeholder="https://…" />
            <label className="inline-flex h-9 shrink-0 cursor-pointer items-center rounded-full border border-line-2 bg-card px-4 text-sm font-medium whitespace-nowrap text-ink hover:bg-paper focus-within:ring-2 focus-within:ring-brand/15">
              Upload
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  try {
                    set({ imageUrl: (await api.upload(f)).url });
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : "Upload failed");
                  }
                }}
              />
            </label>
          </div>
        </Field>
      )}

      {value.style === "animated" && (
        <Toggle
          checked={value.dots}
          onChange={(dots) => set({ dots })}
          label="Halftone dots"
          description="Draw the moving light as a fine dot screen. Off, it's a smooth glow. Visitors who prefer reduced motion see a still frame."
        />
      )}

      <Toggle checked={value.fade} onChange={(fade) => set({ fade })} label="Fade into the page" description="Blend the background into the cards below. Off, it ends in a clean edge under the header." />

      <Field label="Header text" hint="Auto picks white or black to read best on the background.">
        <Select value={value.text} onChange={(e) => set({ text: e.target.value as BackdropSettings["text"] })}>
          <option value="auto">Auto</option>
          <option value="light">White</option>
          <option value="dark">Black</option>
        </Select>
      </Field>
    </div>
  );
}

/** Same default as the painter: the messenger colour mixed 45% toward white. */
function lighter(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#ffffff";
  const n = parseInt(m[1]!, 16);
  return "#" + [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (255 - v) * 0.45).toString(16).padStart(2, "0")).join("");
}
