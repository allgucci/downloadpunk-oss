import { sql, type RawBuilder } from 'kysely';
import { AppError } from '../errors.js';

/**
 * Calendar handling for statistics and limits. Ranges are expressed as LOCAL calendar dates in the reporting
 * time zone ([from, to) with `to` exclusive) and converted to instants by PostgreSQL (`AT TIME ZONE`), which
 * handles daylight-saving transitions correctly.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function localDate(tz: string, at: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

export function nextMonthStart(date: string): string {
  const d = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

export function isValidDate(s: unknown): s is string {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function daysBetween(from: string, to: string): number {
  return Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000);
}

/** Start of a local calendar date, as a timestamptz expression. */
export function startOfLocalDate(date: string, tz: string): RawBuilder<Date> {
  return sql<Date>`((${date}::date)::timestamp AT TIME ZONE ${tz})`;
}

export const RANGE_PRESETS = ['today', '7d', '30d', 'month', 'all', 'custom'] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];

export interface DateRange {
  preset: RangePreset;
  /** Inclusive local start date, or null for "all time". */
  from: string | null;
  /** Exclusive local end date, or null for "all time". */
  to: string | null;
  tz: string;
}

export function resolveRange(input: { range?: unknown; from?: unknown; to?: unknown }, tz: string, now: Date = new Date()): DateRange {
  // Only a plain string is accepted: repeated query parameters (?range=a&range=b) arrive as arrays.
  const raw = typeof input.range === 'string' ? input.range : undefined;
  const preset: RangePreset = raw !== undefined && (RANGE_PRESETS as readonly string[]).includes(raw) ? (raw as RangePreset) : '30d';
  const today = localDate(tz, now);
  switch (preset) {
    case 'today':
      return { preset, from: today, to: addDays(today, 1), tz };
    case '7d':
      return { preset, from: addDays(today, -6), to: addDays(today, 1), tz };
    case '30d':
      return { preset, from: addDays(today, -29), to: addDays(today, 1), tz };
    case 'month':
      return { preset, from: monthStart(today), to: addDays(today, 1), tz };
    case 'all':
      return { preset, from: null, to: null, tz };
    case 'custom': {
      const from = typeof input.from === 'string' ? input.from : '';
      const to = typeof input.to === 'string' ? input.to : '';
      if (!isValidDate(from) || !isValidDate(to)) throw new AppError('INVALID_INPUT', 'Choose a start and end date (YYYY-MM-DD).');
      if (from > to) throw new AppError('INVALID_INPUT', 'The start date must be on or before the end date.');
      if (daysBetween(from, to) > 3660) throw new AppError('INVALID_INPUT', 'Custom ranges can cover at most 10 years.');
      return { preset, from, to: addDays(to, 1), tz };
    }
  }
}
