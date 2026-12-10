import { ApiError } from '../lib/api';
import { formatDataSize } from '../lib/format';
import type { Platform } from './adminApi';

// ---- Formatting ------------------------------------------------------------------------------------------------
export const PLATFORM_LABEL: Record<Platform, string> = { tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook', x: 'X' };
export const PLATFORM_ORDER: Platform[] = ['tiktok', 'instagram', 'facebook', 'x'];
/**
 * Fixed categorical order, validated for the dark chart surface (#120b22) with the dataviz palette validator:
 * lightness band, chroma floor, colour-vision-deficiency separation, normal-vision floor and contrast all pass.
 * Colour always follows the platform, never its rank.
 */
export const PLATFORM_COLOR: Record<Platform, string> = { tiktok: '#12a8bd', instagram: '#8b78ff', facebook: '#e83ccf', x: '#c99327' };
/** Reserved status colours (always shown with a text label). */
export const STATUS_COLOR = { succeeded: '#3dffa8', failed: '#ff4d6d' } as const;
export const SERIES_COLOR = '#12a8bd';

export const fmtData = formatDataSize;
export const fmtInt = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString('en-GB'));
export const fmtUsd = (n: number) => (n > 0 && n < 0.01 ? '< $0.01' : `$${n.toFixed(2)}`);
export const fmtPct = (n: number | null) => (n === null ? '—' : `${(n * 100).toFixed(1)}%`);
export function fmtDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = s / 60;
  if (m < 60) return `${m.toFixed(1)} min`;
  return `${(m / 60).toFixed(1)} h`;
}
export function fmtDate(iso: string | null | undefined, withTime = true): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return withTime
    ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}
export const userLabel = (username: string | null) => username ?? 'Deleted user';
export const errorMessage = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');

export const inputClass = 'readout w-full rounded-lg bg-void px-3 py-2 text-sm text-ink outline-none ring-1 ring-line focus:ring-2 focus:ring-magenta';

/** Axis/table label for a time bucket ("2026-03-05" -> "5 Mar"; monthly buckets -> "Mar 26"). */
export function bucketLabeler(unit: 'day' | 'month') {
  return (bucket: string) => {
    const d = new Date(`${bucket}T00:00:00Z`);
    return unit === 'month'
      ? d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' })
      : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  };
}

export function rangeText(r: { preset: string; from: string | null; to: string | null; tz: string }): string {
  if (!r.from || !r.to) return `All time · ${r.tz}`;
  const last = new Date(`${r.to}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() - 1);
  const f = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const end = last.toISOString().slice(0, 10);
  return `${r.from === end ? f(r.from) : `${f(r.from)} – ${f(end)}`} · ${r.tz}`;
}
