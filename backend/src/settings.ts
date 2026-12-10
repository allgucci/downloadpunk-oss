import { z } from 'zod';
import { recordAudit } from './audit.js';
import type { Db } from './db/database.js';
import { AppError } from './errors.js';

/**
 * Railway's published network egress price, verified against https://docs.railway.com/reference/pricing/plans
 * on 2026-11-28: "$0.05 / GB". Administrators can change it in Settings if Railway changes its pricing.
 */
export const DEFAULT_EGRESS_PRICE_USD_PER_GB = 0.05;

export interface AppSettings {
  /** USD per GB (1 GB = 1,000,000,000 bytes) of network egress, used for the estimated cost figures. */
  egressPriceUsdPerGb: number;
  /** IANA time zone that defines "today", "this month" and the daily/monthly user limits. */
  reportingTimezone: string;
}

export const DEFAULT_SETTINGS: AppSettings = { egressPriceUsdPerGb: DEFAULT_EGRESS_PRICE_USD_PER_GB, reportingTimezone: 'UTC' };

const KEYS: Record<keyof AppSettings, string> = { egressPriceUsdPerGb: 'egress_price_usd_per_gb', reportingTimezone: 'reporting_timezone' };

export function isValidTimezone(tz: string): boolean {
  if (tz === 'UTC') return true;
  try {
    return Intl.supportedValuesOf('timeZone').includes(tz) && new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

export const settingsPatch = z
  .object({
    egressPriceUsdPerGb: z.number().finite().min(0).max(10).optional(),
    reportingTimezone: z.string().min(1).max(64).refine(isValidTimezone, 'Unknown time zone').optional(),
  })
  .strict();

export class SettingsService {
  private cache?: { value: AppSettings; at: number };
  constructor(private readonly db: Db) {}

  async get(): Promise<AppSettings> {
    if (this.cache && Date.now() - this.cache.at < 5_000) return this.cache.value;
    const rows = await this.db.selectFrom('app_settings').select(['key', 'value']).execute();
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const price = map.get(KEYS.egressPriceUsdPerGb);
    const tz = map.get(KEYS.reportingTimezone);
    const value: AppSettings = {
      egressPriceUsdPerGb: typeof price === 'number' && price >= 0 ? price : DEFAULT_SETTINGS.egressPriceUsdPerGb,
      reportingTimezone: typeof tz === 'string' && isValidTimezone(tz) ? tz : DEFAULT_SETTINGS.reportingTimezone,
    };
    this.cache = { value, at: Date.now() };
    return value;
  }

  async update(actorUserId: string, input: unknown): Promise<AppSettings> {
    const parsed = settingsPatch.safeParse(input);
    if (!parsed.success) throw new AppError('INVALID_INPUT', parsed.error.issues[0]?.message ?? 'Invalid settings.');
    const patch = parsed.data;
    await this.db.transaction().execute(async (trx) => {
      for (const [field, value] of Object.entries(patch) as [keyof AppSettings, unknown][]) {
        if (value === undefined) continue;
        await trx
          .insertInto('app_settings')
          .values({ key: KEYS[field], value: JSON.stringify(value), updated_by: actorUserId })
          .onConflict((oc) => oc.column('key').doUpdateSet({ value: JSON.stringify(value), updated_by: actorUserId, updated_at: new Date() }))
          .execute();
      }
      await recordAudit(trx, { actorUserId, action: 'settings.changed', details: patch });
    });
    this.cache = undefined;
    return this.get();
  }
}
