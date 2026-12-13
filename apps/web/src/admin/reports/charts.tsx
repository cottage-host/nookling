import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { format, parseISO } from "date-fns";
import { cx } from "@/components/ui";

/*
 * Small inline-SVG chart kit for Reports. No chart library.
 * Colors: pine green, brass and a muted blue, tuned to the Nookling palette and validated
 * all-pairs (CVD separation, lightness band, >= 3:1 on white). One-hue pine ramp for
 * magnitude. Values and labels always use text inks.
 */
export const SERIES = ["#16916b", "#c28a12", "#5578d6"] as const;
export const SEQ = ["#eef5f1", "#cfe5da", "#9dcab5", "#57a585", "#1f7a5a", "#0f4a36"] as const;

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** 0, nice step… up to a "nice" max. */
function niceTicks(max: number, count = 4) {
  if (max <= 0) return { max: 4, ticks: [0, 1, 2, 3, 4] };
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(Math.round(v * 100) / 100);
  return { max: top, ticks };
}

/** Bar path with 4px rounded top (data end) and square baseline. */
function barPath(x: number, y: number, w: number, h: number, r = 4) {
  if (h <= 0) return "";
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-2" aria-label="Legend">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-[3px]" style={{ background: i.color }} aria-hidden />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

function Tooltip({ x, y, width, children }: { x: number; y: number; width: number; children: ReactNode }) {
  const left = Math.min(Math.max(x, 8), Math.max(8, width - 188));
  return (
    <div role="status" className="pointer-events-none absolute z-10 w-[180px] rounded-lg border border-line bg-card px-3 py-2 text-xs shadow-[0_8px_24px_-8px_rgba(23,32,27,0.3)]" style={{ left, top: y }}>
      {children}
    </div>
  );
}

export type DaySeries = { key: string; label: string; color: string };

/**
 * Stacked (or single) daily bars. Hover/focus a day for every series' value;
 * ←/→ move between days when the chart has keyboard focus.
 */
export function DailyBars({
  title,
  data,
  series,
  yLabel,
  height = 220,
}: {
  title: string;
  data: ({ day: string } & Record<string, number | string>)[];
  series: DaySeries[];
  yLabel: string;
  height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const titleId = useId();
  const m = { top: 10, right: 8, bottom: 28, left: 40 };
  const iw = Math.max(0, width - m.left - m.right);
  const ih = height - m.top - m.bottom;
  const totals = data.map((d) => series.reduce((a, s) => a + Number(d[s.key] ?? 0), 0));
  const { max, ticks } = niceTicks(Math.max(0, ...totals));
  const n = data.length || 1;
  const band = iw / n;
  const gap = band > 8 ? 2 : band > 4 ? 1 : 0;
  const bw = Math.max(1, band - gap);
  const y = (v: number) => ih - (v / max) * ih;
  const labelEvery = Math.ceil(n / Math.max(1, Math.floor(iw / 64)));
  const total = totals.reduce((a, b) => a + b, 0);

  return (
    <div ref={ref} className="relative">
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-labelledby={titleId}
          tabIndex={0}
          className="block rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pine"
          onFocus={() => active === null && setActive(n - 1)}
          onBlur={() => setActive(null)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              setActive((a) => Math.min(n - 1, Math.max(0, (a ?? n - 1) + (e.key === "ArrowRight" ? 1 : -1))));
            }
          }}
          onPointerLeave={() => setActive(null)}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const i = Math.floor((e.clientX - rect.left - m.left) / band);
            setActive(i >= 0 && i < n ? i : null);
          }}
        >
          <title id={titleId}>{`${title}: ${total} in total over ${n} days`}</title>
          <g transform={`translate(${m.left},${m.top})`}>
            {ticks.map((t) => (
              <g key={t} transform={`translate(0,${y(t)})`}>
                <line x1={0} x2={iw} stroke="var(--color-line)" strokeDasharray={t === 0 ? undefined : "2 3"} />
                <text x={-8} dy="0.32em" textAnchor="end" className="fill-muted text-[11px] tabular-nums">
                  {t}
                </text>
              </g>
            ))}
            <text transform={`translate(${-32},${ih / 2}) rotate(-90)`} textAnchor="middle" className="fill-muted text-[11px]">
              {yLabel}
            </text>
            {active !== null && <rect x={active * band} y={0} width={band} height={ih} fill="var(--color-ink)" opacity={0.05} />}
            {data.map((d, i) => {
              let acc = 0;
              const present = series.filter((s) => Number(d[s.key] ?? 0) > 0);
              return (
                <g key={d.day}>
                  {present.map((s, si) => {
                    const v = Number(d[s.key]);
                    const y0 = y(acc);
                    acc += v;
                    const y1 = y(acc);
                    const top = si === present.length - 1;
                    // 2px surface gap between stacked segments.
                    const h = Math.max(0, y0 - y1 - (si > 0 ? 2 : 0));
                    return top ? (
                      <path key={s.key} d={barPath(i * band + gap / 2, y1, bw, h)} fill={s.color} />
                    ) : (
                      <rect key={s.key} x={i * band + gap / 2} y={y1} width={bw} height={h} fill={s.color} />
                    );
                  })}
                  {i % labelEvery === 0 && (
                    <text x={i * band + band / 2} y={ih + 18} textAnchor="middle" className="fill-muted text-[11px]">
                      {format(parseISO(d.day), "MMM d")}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        </svg>
      )}
      {active !== null && data[active] && (
        <Tooltip x={m.left + active * band + band / 2 + 12} y={m.top} width={width}>
          <p className="mb-1 font-medium text-ink">{format(parseISO(data[active].day), "EEE d MMM yyyy")}</p>
          {series.length > 1 && (
            <p className="flex items-center justify-between text-ink-2">
              <span>Total</span>
              <strong className="text-ink tabular-nums">{totals[active]}</strong>
            </p>
          )}
          {series.map((s) => (
            <p key={s.key} className="flex items-center gap-1.5 text-muted">
              <span className="h-0.5 w-3 rounded" style={{ background: s.color }} aria-hidden />
              <span className="flex-1">{s.label}</span>
              <strong className="text-ink tabular-nums">{Number(data[active][s.key] ?? 0)}</strong>
            </p>
          ))}
        </Tooltip>
      )}
    </div>
  );
}

/** Horizontal bars as an HTML list (values in text, bars as a quiet magnitude cue). */
export function BarList({
  items,
  color = SERIES[0],
  empty,
  format: fmt = (v: number) => String(v),
}: {
  items: { key: string; label: ReactNode; value: number; detail?: string; marker?: string }[];
  color?: string;
  empty?: string;
  format?: (v: number) => string;
}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  if (!items.length || items.every((i) => i.value === 0)) return <p className="py-6 text-center text-[13px] text-muted">{empty ?? "No data for this period"}</p>;
  return (
    <ul className="space-y-2.5">
      {items.map((i) => (
        <li key={i.key} title={i.detail} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-[13px]">
          <span className="flex min-w-0 items-center gap-1.5 truncate text-ink-2">
            {i.marker && <span className="size-2 shrink-0 rounded-full" style={{ background: i.marker }} aria-hidden />}
            <span className="truncate">{i.label}</span>
          </span>
          <span className="h-2.5 rounded-r-[4px] bg-line/60" aria-hidden>
            <span className="block h-full rounded-r-[4px]" style={{ width: `${(i.value / max) * 100}%`, background: color, minWidth: i.value > 0 ? 3 : 0 }} />
          </span>
          <span className="w-12 text-right font-medium text-ink tabular-nums">{fmt(i.value)}</span>
        </li>
      ))}
    </ul>
  );
}

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Day-of-week × hour heatmap (one-hue sequential ramp). */
export function Heatmap({ cells, timezone }: { cells: { dow: number; hour: number; count: number }[]; timezone: string }) {
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const c of cells) if (c.dow >= 0 && c.dow < 7 && c.hour >= 0 && c.hour < 24) grid[c.dow][c.hour] = c.count;
  const max = Math.max(0, ...grid.flat());
  const step = (v: number) => (v === 0 || max === 0 ? 0 : Math.min(SEQ.length - 1, 1 + Math.floor((v / max) * (SEQ.length - 1 - 1e-9))));
  const [active, setActive] = useState<{ d: number; h: number } | null>(null);
  const busiest = (() => {
    let best = { d: 0, h: 0, v: -1 };
    grid.forEach((row, d) => row.forEach((v, h) => v > best.v && (best = { d, h, v })));
    return best;
  })();
  const label = (d: number, h: number) => `${DOW[d]} ${String(h).padStart(2, "0")}:00–${String((h + 1) % 24).padStart(2, "0")}:00`;

  return (
    <div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] table-fixed border-separate border-spacing-[2px] text-[11px]" aria-label={`New conversations by weekday and hour (${timezone}). Busiest: ${label(busiest.d, busiest.h)} with ${Math.max(0, busiest.v)}.`}>
          <thead>
            <tr>
              <th scope="col" className="w-10" />
              {Array.from({ length: 24 }, (_, h) => (
                <th key={h} scope="col" className="text-left font-normal text-muted">
                  {h % 3 === 0 ? String(h).padStart(2, "0") : <span className="sr-only">{h}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, d) => (
              <tr key={d}>
                <th scope="row" className="pr-1 text-left font-normal text-muted">
                  {DOW[d]}
                </th>
                {row.map((v, h) => {
                  const on = active?.d === d && active.h === h;
                  return (
                    <td
                      key={h}
                      tabIndex={0}
                      aria-label={`${label(d, h)}: ${v} conversation${v === 1 ? "" : "s"}`}
                      onPointerEnter={() => setActive({ d, h })}
                      onPointerLeave={() => setActive(null)}
                      onFocus={() => setActive({ d, h })}
                      onBlur={() => setActive(null)}
                      className={cx("h-5 rounded-[3px] outline-none", on && "ring-2 ring-ink/70")}
                      style={{ background: SEQ[step(v)] }}
                    />
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-xs text-muted">
        <p aria-live="polite" className="min-h-4 text-ink-2">
          {active ? (
            <>
              <strong className="text-ink tabular-nums">{grid[active.d][active.h]}</strong> new conversations · {label(active.d, active.h)}
            </>
          ) : max > 0 ? (
            <>Busiest: {label(busiest.d, busiest.h)}</>
          ) : (
            "No conversations in this period"
          )}
        </p>
        <div className="flex items-center gap-1.5" aria-hidden>
          <span>Fewer</span>
          {SEQ.map((c) => (
            <span key={c} className="size-3 rounded-[3px]" style={{ background: c }} />
          ))}
          <span>More</span>
          <span className="ml-2">Hours in {timezone}</span>
        </div>
      </div>
    </div>
  );
}

/** "View as table" disclosure for a chart, so every value is reachable without hovering. */
export function TableView({ columns, rows }: { columns: string[]; rows: (string | number)[][] }) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [rows.length]);
  return (
    <div className="mt-2">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="text-xs text-muted underline-offset-2 hover:text-ink hover:underline">
        {open ? "Hide table" : "View as table"}
      </button>
      {open && (
        <div className="mt-2 max-h-64 overflow-auto rounded-md border border-line">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-paper">
              <tr>
                {columns.map((c, i) => (
                  <th key={c} scope="col" className={cx("px-2.5 py-1.5 font-medium text-ink-2", i > 0 && "text-right")}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((v, i) => (
                    <td key={i} className={cx("px-2.5 py-1 text-ink-2", i > 0 && "text-right tabular-nums")}>
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
