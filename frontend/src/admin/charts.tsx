import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Small dependency-free SVG charts for the admin portal (dark surface only). Marks are thin, bars have a 4px
 * rounded data end anchored to the baseline and a 2px surface gap between stacked segments; the grid is recessive;
 * values and labels use text colours, never the series colour; every chart has a hover tooltip and a table view.
 */

export interface BarSeries<P> {
  key: string;
  label: string;
  color: string;
  value: (p: P) => number;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setWidth(el.clientWidth);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Axis maximum. Count axes use maxima whose half is also a whole number (2, 4, 6, 10, 20, 40…). */
function niceMax(v: number, integer: boolean): number {
  if (integer) {
    if (v <= 2) return 2;
    const exp = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 2, 4, 6, 10]) if (m * exp >= v && (m * exp) % 2 === 0) return m * exp;
    return 10 * exp;
  }
  if (v <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * exp >= v) return m * exp;
  return 10 * exp;
}

/** Path for a bar with a rounded top (data end) and a square base. */
function barPath(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-sm" style={{ background: i.color }} aria-hidden="true" />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

export function TimeBars<P extends { bucket: string }>({
  points,
  series,
  format,
  bucketLabel,
  height = 180,
  title,
  integer = false,
}: {
  points: P[];
  series: BarSeries<P>[];
  format: (v: number) => string;
  bucketLabel: (bucket: string) => string;
  height?: number;
  title: string;
  /** Whole-number values (counts): keeps axis labels distinct. */
  integer?: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const left = 52;
  const bottom = 22;
  const top = 8;
  const plotW = Math.max(0, width - left - 4);
  const plotH = height - top - bottom;
  const totals = points.map((p) => series.reduce((a, s) => a + Math.max(0, s.value(p)), 0));
  const max = niceMax(Math.max(0, ...totals), integer);
  const step = points.length > 0 ? plotW / points.length : 0;
  const barW = Math.max(1, Math.min(28, step - 2));
  const ticks = [0, 0.5, 1].map((f) => f * max);
  const labelEvery = Math.max(1, Math.ceil(points.length / Math.max(1, Math.floor(plotW / 70))));
  const empty = totals.every((t) => t === 0);

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        {series.length > 1 ? <Legend items={series.map((s) => ({ label: s.label, color: s.color }))} /> : <span />}
        <button type="button" className="text-[11px] text-dim underline-offset-2 hover:text-muted hover:underline" onClick={() => setTable((t) => !t)} aria-pressed={table}>
          {table ? 'Show chart' : 'Show table'}
        </button>
      </div>
      {table ? (
        <div className="max-h-64 overflow-auto">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">{title}</caption>
            <thead className="text-dim">
              <tr>
                <th className="py-1 pr-3 font-normal">Period</th>
                {series.map((s) => (
                  <th key={s.key} className="py-1 pr-3 text-right font-normal">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="readout text-muted">
              {points.map((p) => (
                <tr key={p.bucket} className="border-t border-line/60">
                  <td className="py-1 pr-3">{bucketLabel(p.bucket)}</td>
                  {series.map((s) => (
                    <td key={s.key} className="py-1 pr-3 text-right text-ink">
                      {format(s.value(p))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div ref={ref} className="relative w-full" style={{ height }} onMouseLeave={() => setHover(null)}>
          {width > 0 && (
            <svg width={width} height={height} role="img" aria-label={title} className="block">
              {ticks.map((t) => {
                const y = top + plotH - (t / max) * plotH;
                return (
                  <g key={t}>
                    <line x1={left} x2={width - 4} y1={y} y2={y} stroke="#2a1d47" strokeWidth={1} strokeDasharray={t === 0 ? undefined : '2 4'} />
                    {!empty && (
                      <text x={left - 8} y={y + 3} textAnchor="end" fontSize={10} fill="#6f6790" className="font-mono">
                        {format(t)}
                      </text>
                    )}
                  </g>
                );
              })}
              {points.map((p, i) => {
                const x = left + i * step + (step - barW) / 2;
                let y = top + plotH;
                const segs = series
                  .map((s) => ({ s, v: Math.max(0, s.value(p)) }))
                  .filter((d) => d.v > 0)
                  .map((d) => {
                    const h = (d.v / max) * plotH;
                    y -= h;
                    return { ...d, y, h };
                  });
                return (
                  <g key={p.bucket} opacity={hover === null || hover === i ? 1 : 0.45}>
                    {segs.map((d, j) => {
                      const isTop = j === segs.length - 1;
                      const gap = j > 0 ? 2 : 0; // surface gap between stacked segments
                      const h = Math.max(0, d.h - gap);
                      return isTop ? <path key={d.s.key} d={barPath(x, d.y, barW, h, 4)} fill={d.s.color} /> : <rect key={d.s.key} x={x} y={d.y} width={barW} height={h} fill={d.s.color} />;
                    })}
                    {/* Hit target: the full column, wider than the mark. */}
                    <rect x={left + i * step} y={top} width={step} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} onTouchStart={() => setHover(i)} />
                  </g>
                );
              })}
              {points.map((p, i) =>
                i % labelEvery === 0 ? (
                  <text key={p.bucket} x={left + i * step + step / 2} y={height - 6} textAnchor="middle" fontSize={10} fill="#6f6790">
                    {bucketLabel(p.bucket)}
                  </text>
                ) : null,
              )}
            </svg>
          )}
          {empty && width > 0 && <p className="pointer-events-none absolute inset-0 grid place-items-center text-xs text-dim">No activity in this period</p>}
          {hover !== null && points[hover] && (
            <Tooltip x={left + hover * step + step / 2} width={width}>
              <p className="mb-1 text-dim">{bucketLabel(points[hover]!.bucket)}</p>
              {series.map((s) => (
                <p key={s.key} className="flex items-center justify-between gap-4">
                  <span className="flex items-center gap-1.5">
                    <span className="inline-block size-2 rounded-sm" style={{ background: s.color }} aria-hidden="true" />
                    {s.label}
                  </span>
                  <span className="readout text-ink">{format(s.value(points[hover]!))}</span>
                </p>
              ))}
            </Tooltip>
          )}
        </div>
      )}
    </div>
  );
}

function Tooltip({ x, width, children }: { x: number; width: number; children: ReactNode }) {
  const w = 170;
  const leftPx = Math.min(Math.max(0, x - w / 2), Math.max(0, width - w));
  return (
    <div className="pointer-events-none absolute top-0 z-10 rounded-lg bg-deep/95 px-3 py-2 text-xs text-muted shadow-lg ring-1 ring-line" style={{ left: leftPx, width: w }}>
      {children}
    </div>
  );
}

/** Ranked horizontal bars with direct labels (names and values as text). */
export function HBarList({ rows, format, empty = 'No data in this period' }: { rows: { key: string; label: ReactNode; value: number; color: string; detail?: string }[]; format: (v: number) => string; empty?: string }) {
  const max = Math.max(0, ...rows.map((r) => r.value));
  if (rows.length === 0 || max === 0) return <p className="py-6 text-center text-xs text-dim">{empty}</p>;
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.key} className="group" title={r.detail}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-xs">
            <span className="truncate text-muted">{r.label}</span>
            <span className="readout shrink-0 text-ink">
              {format(r.value)}
              {r.detail && <span className="ml-2 text-dim">{r.detail}</span>}
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-void/80">
            <div className="h-2 rounded-full transition-[width]" style={{ width: r.value > 0 ? `${Math.max(1.5, (r.value / max) * 100)}%` : 0, background: r.color }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
