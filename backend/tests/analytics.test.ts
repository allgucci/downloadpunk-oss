import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { estimateEgressCostUsd } from '../src/usage/analytics.js';
import { addDays, localDate, resolveRange } from '../src/usage/time.js';
import { adminLogin, buildTestApp, login, type TestApp } from './helpers.js';

describe('date ranges', () => {
  const now = new Date('2026-03-15T02:30:00Z'); // 22:30 on 14 March in New York

  it('resolves presets in the reporting time zone (local calendar days, end exclusive)', () => {
    expect(resolveRange({ range: 'today' }, 'UTC', now)).toMatchObject({ from: '2026-03-15', to: '2026-03-16' });
    expect(resolveRange({ range: 'today' }, 'America/New_York', now)).toMatchObject({ from: '2026-03-14', to: '2026-03-15' });
    expect(resolveRange({ range: '7d' }, 'UTC', now)).toMatchObject({ from: '2026-03-09', to: '2026-03-16' });
    expect(resolveRange({ range: '30d' }, 'UTC', now)).toMatchObject({ from: '2026-02-14', to: '2026-03-16' });
    expect(resolveRange({ range: 'month' }, 'UTC', now)).toMatchObject({ from: '2026-03-01', to: '2026-03-16' });
    expect(resolveRange({ range: 'all' }, 'UTC', now)).toMatchObject({ from: null, to: null });
    expect(resolveRange({ range: 'custom', from: '2026-01-01', to: '2026-01-31' }, 'UTC', now)).toMatchObject({ from: '2026-01-01', to: '2026-02-01' });
    expect(resolveRange({ range: 'nonsense' }, 'UTC', now).preset).toBe('30d');
  });

  it('treats non-string range values (repeated query parameters) as the default, never as a preset', () => {
    for (const range of [['month'], ['today', 'all'], { toString: () => 'all' }, 7]) {
      const r = resolveRange({ range }, 'UTC', now);
      expect(r).toMatchObject({ preset: '30d', from: '2026-02-14', to: '2026-03-16' });
    }
    expect(() => resolveRange({ range: 'custom', from: ['2026-01-01'], to: '2026-01-31' }, 'UTC', now)).toThrow(/YYYY-MM-DD/);
  });

  it('validates custom ranges', () => {
    expect(() => resolveRange({ range: 'custom', from: '2026-02-30', to: '2026-03-01' }, 'UTC', now)).toThrow(/YYYY-MM-DD/);
    expect(() => resolveRange({ range: 'custom', from: '2026-03-02', to: '2026-03-01' }, 'UTC', now)).toThrow(/on or before/);
    expect(() => resolveRange({ range: 'custom', from: "2026-01-01'; DROP TABLE users;--", to: '2026-03-01' }, 'UTC', now)).toThrow();
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(localDate('Asia/Tokyo', now)).toBe('2026-03-15');
  });

  it('estimates egress cost from decimal gigabytes', () => {
    expect(estimateEgressCostUsd(2_000_000_000, 0.05)).toBeCloseTo(0.1, 10);
    expect(estimateEgressCostUsd(0, 0.05)).toBe(0);
  });
});

/** Inserts a job (and optional transfers) at an exact time. */
async function seedJob(
  ctx: TestApp,
  o: { userId: string; platform: string; status: 'succeeded' | 'failed' | 'interrupted' | 'cancelled'; at: string; bytes?: number; ms?: number; transfers?: { bytes: number; full?: boolean; complete?: boolean; repeat?: boolean; purpose?: 'download' | 'share-preload' | 'preview' }[] },
) {
  const id = randomUUID();
  const at = new Date(o.at);
  await ctx.db
    .insertInto('download_jobs')
    .values({
      id,
      user_id: o.userId,
      platform: o.platform,
      status: o.status,
      failure_code: o.status === 'failed' ? 'UNAVAILABLE' : null,
      requested_at: at,
      started_at: at,
      completed_at: new Date(at.getTime() + (o.ms ?? 1000)),
      processing_ms: o.ms ?? 1000,
      output_bytes: o.status === 'succeeded' ? (o.bytes ?? 1_000_000) : null,
      width: o.status === 'succeeded' ? 1080 : null,
      height: o.status === 'succeeded' ? 1920 : null,
    })
    .execute();
  for (const t of o.transfers ?? []) {
    await ctx.db
      .insertInto('file_transfers')
      .values({
        id: randomUUID(),
        job_id: id,
        user_id: o.userId,
        started_at: at,
        ended_at: at,
        http_status: t.full === false ? 206 : 200,
        file_bytes: o.bytes ?? 1_000_000,
        bytes_sent: t.bytes,
        outcome: t.complete === false ? 'interrupted' : 'complete',
        full_file: t.full !== false,
        is_repeat: t.repeat ?? false,
        purpose: t.purpose ?? 'download',
      })
      .execute();
  }
  return id;
}

async function seeded() {
  const ctx = await buildTestApp();
  const { alice, bob } = ctx.users;
  const today = localDate('UTC');
  const old = `${addDays(today, -40)}T12:00:00Z`;
  const recent = `${addDays(today, -3)}T12:00:00Z`;
  const now = `${today}T00:00:01Z`;
  await seedJob(ctx, { userId: alice.id, platform: 'tiktok', status: 'succeeded', at: now, bytes: 2_000_000, ms: 4000, transfers: [{ bytes: 2_000_000, purpose: 'share-preload' }, { bytes: 2_000_000, repeat: true }] });
  await seedJob(ctx, { userId: alice.id, platform: 'instagram', status: 'succeeded', at: recent, bytes: 3_000_000, ms: 6000, transfers: [{ bytes: 500_000, full: false, purpose: 'preview' }] });
  await seedJob(ctx, { userId: alice.id, platform: 'x', status: 'failed', at: recent, ms: 500 });
  await seedJob(ctx, { userId: bob.id, platform: 'facebook', status: 'succeeded', at: recent, bytes: 10_000_000, ms: 9000, transfers: [{ bytes: 4_000_000, complete: false }, { bytes: 10_000_000 }] });
  await seedJob(ctx, { userId: bob.id, platform: 'tiktok', status: 'interrupted', at: recent, ms: 100 });
  await seedJob(ctx, { userId: bob.id, platform: 'tiktok', status: 'cancelled', at: recent, ms: 100 });
  await seedJob(ctx, { userId: bob.id, platform: 'x', status: 'succeeded', at: old, bytes: 7_000_000, transfers: [{ bytes: 7_000_000 }] });
  const { auth } = await adminLogin(ctx.app);
  return { ...ctx, auth, today };
}

describe('administrator dashboard analytics (real database statistics)', () => {
  it('computes the overview totals for a date range', async () => {
    const ctx = await seeded();
    const res = await request(ctx.app).get('/api/admin/overview?range=30d').set(ctx.auth);
    expect(res.status).toBe(200);
    const b = res.body;
    expect(b.users).toEqual({ total: 3, active: 3, disabled: 0, activeToday: 1 }); // the owner signed in today
    expect(b.jobs).toMatchObject({ succeeded: 3, failed: 2, cancelled: 1, outputBytes: 15_000_000, processingMs: 4000 + 6000 + 500 + 9000 + 100 + 100 });
    expect(b.jobs.successRate).toBeCloseTo(3 / 5, 10);
    expect(b.transfers).toMatchObject({
      bytesSent: 2_000_000 * 2 + 500_000 + 4_000_000 + 10_000_000,
      deliveries: 2,
      repeatDeliveries: 1,
      partialTransfers: 1,
      interruptedTransfers: 1,
      repeatBytes: 2_000_000,
      interruptedBytes: 4_000_000,
      sharePreloadBytes: 2_000_000,
      previewBytes: 500_000,
    });
    expect(b.estimatedEgressCostUsd).toBeCloseTo((18_500_000 / 1e9) * 0.05, 12);
    expect(b.downloadsToday).toBe(1);
    expect(b.byPlatform).toEqual([
      { platform: 'tiktok', succeeded: 1, failed: 1, outputBytes: 2_000_000 },
      { platform: 'instagram', succeeded: 1, failed: 0, outputBytes: 3_000_000 },
      { platform: 'facebook', succeeded: 1, failed: 0, outputBytes: 10_000_000 },
      { platform: 'x', succeeded: 0, failed: 1, outputBytes: 0 },
    ]);
    expect(b.topUsersByDownloads.map((u: { username: string; succeeded: number }) => [u.username, u.succeeded])).toEqual([
      ['alice', 2],
      ['bob', 1],
    ]);
    expect(b.topUsersByBandwidth.map((u: { username: string; bytesSent: number }) => [u.username, u.bytesSent])).toEqual([
      ['bob', 14_000_000],
      ['alice', 4_500_000],
    ]);
    expect(b.series.unit).toBe('day');
    expect(b.series.points).toHaveLength(30);
    expect(b.series.points.at(-1)).toMatchObject({ bucket: ctx.today, succeeded: 1, bytesSent: 4_000_000 });
    expect(b.series.points.reduce((a: number, p: { succeeded: number }) => a + p.succeeded, 0)).toBe(3);
    expect(b.links.railwayUsage).toBeTruthy();
  });

  it('filters by date range: today, all time and custom ranges', async () => {
    const ctx = await seeded();
    const today = (await request(ctx.app).get('/api/admin/overview?range=today').set(ctx.auth)).body;
    expect(today.jobs.succeeded).toBe(1);
    expect(today.series.points).toHaveLength(1);
    const all = (await request(ctx.app).get('/api/admin/overview?range=all').set(ctx.auth)).body;
    expect(all.jobs.succeeded).toBe(4);
    // Repeated parameters arrive as arrays; they fall back to the default range instead of failing.
    const repeated = await request(ctx.app).get('/api/admin/overview?range=all&range=all').set(ctx.auth);
    expect(repeated.status).toBe(200);
    expect(repeated.body.range.preset).toBe('30d');
    expect(all.jobs.outputBytes).toBe(22_000_000);
    const oldDay = addDays(ctx.today, -40);
    const custom = (await request(ctx.app).get(`/api/admin/overview?range=custom&from=${oldDay}&to=${oldDay}`).set(ctx.auth)).body;
    expect(custom.jobs).toMatchObject({ succeeded: 1, failed: 0, outputBytes: 7_000_000 });
    expect(custom.transfers.bytesSent).toBe(7_000_000);
    expect((await request(ctx.app).get('/api/admin/overview?range=custom&from=2026-13-01&to=2026-01-01').set(ctx.auth)).status).toBe(400);
  });

  it('uses the configured reporting time zone for day boundaries', async () => {
    const ctx = await buildTestApp();
    await seedJob(ctx, { userId: ctx.users.alice.id, platform: 'x', status: 'succeeded', at: '2026-01-10T02:00:00Z' }); // 9 January in New York
    const { auth } = await adminLogin(ctx.app);
    const utc = (await request(ctx.app).get('/api/admin/overview?range=custom&from=2026-01-10&to=2026-01-10').set(auth)).body;
    expect(utc.jobs.succeeded).toBe(1);
    await request(ctx.app).put('/api/admin/settings').set(auth).send({ reportingTimezone: 'America/New_York' }).expect(200);
    const ny10 = (await request(ctx.app).get('/api/admin/overview?range=custom&from=2026-01-10&to=2026-01-10').set(auth)).body;
    expect(ny10.jobs.succeeded).toBe(0);
    const ny9 = (await request(ctx.app).get('/api/admin/overview?range=custom&from=2026-01-09&to=2026-01-09').set(auth)).body;
    expect(ny9.jobs.succeeded).toBe(1);
  });

  it('switches to monthly buckets for long ranges', async () => {
    const ctx = await seeded();
    const res = (await request(ctx.app).get('/api/admin/overview?range=custom&from=2025-01-01&to=2025-12-31').set(ctx.auth)).body;
    expect(res.series.unit).toBe('month');
    expect(res.series.points.map((p: { bucket: string }) => p.bucket)).toEqual(Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, '0')}-01`));
  });

  it('per-user analytics: platform breakdown, averages, platform filter, daily and monthly series', async () => {
    const ctx = await seeded();
    const res = (await request(ctx.app).get(`/api/admin/users/${ctx.users.alice.id}/analytics?range=30d`).set(ctx.auth)).body;
    expect(res.jobs).toMatchObject({ succeeded: 2, failed: 1, outputBytes: 5_000_000, averageOutputBytes: 2_500_000, processingMs: 10_500 });
    expect(res.transfers.bytesSent).toBe(4_500_000);
    expect(res.byPlatform.map((p: { platform: string; succeeded: number }) => [p.platform, p.succeeded])).toEqual([
      ['tiktok', 1],
      ['instagram', 1],
      ['facebook', 0],
      ['x', 0],
    ]);
    expect(res.daily.unit).toBe('day');
    expect(res.monthly.unit).toBe('month');
    expect(res.monthly.points).toHaveLength(12);
    const ig = (await request(ctx.app).get(`/api/admin/users/${ctx.users.alice.id}/analytics?range=30d&platform=instagram`).set(ctx.auth)).body;
    expect(ig.jobs).toMatchObject({ succeeded: 1, failed: 0, outputBytes: 3_000_000 });
    expect(ig.transfers.bytesSent).toBe(500_000);
    expect(ig.platform).toBe('instagram');
    // Unknown users are 404, never someone else's data.
    expect((await request(ctx.app).get(`/api/admin/users/${randomUUID()}/analytics`).set(ctx.auth)).status).toBe(404);
  });

  it('activity: paginated, filterable, and distinguishes prepared from delivered', async () => {
    const ctx = await seeded();
    const page1 = (await request(ctx.app).get('/api/admin/activity?range=all&pageSize=3').set(ctx.auth)).body;
    expect(page1.total).toBe(7);
    expect(page1.items).toHaveLength(3);
    const page3 = (await request(ctx.app).get('/api/admin/activity?range=all&pageSize=3&page=3').set(ctx.auth)).body;
    expect(page3.items).toHaveLength(1);
    const latest = page1.items[0];
    expect(latest).toMatchObject({ username: 'alice', platform: 'tiktok', status: 'succeeded', deliveries: 2, repeatDeliveries: 1, delivery: 'delivered', bytesSent: 4_000_000 });
    const bobs = (await request(ctx.app).get(`/api/admin/activity?range=all&userId=${ctx.users.bob.id}&status=succeeded`).set(ctx.auth)).body;
    expect(bobs.total).toBe(2);
    expect(bobs.items.map((i: { delivery: string }) => i.delivery).sort()).toEqual(['delivered', 'delivered']);
    const ig = (await request(ctx.app).get('/api/admin/activity?range=all&platform=instagram').set(ctx.auth)).body;
    expect(ig.items).toHaveLength(1);
    expect(ig.items[0].delivery).toBe('partial');
    const failed = (await request(ctx.app).get('/api/admin/activity?range=all&status=failed').set(ctx.auth)).body;
    expect(failed.items[0]).toMatchObject({ failureCode: 'UNAVAILABLE', delivery: 'not-transferred' });
    // Injection attempts in filters are ignored or refused, never executed.
    const evil = await request(ctx.app).get(`/api/admin/activity?range=all&platform=${encodeURIComponent("x' OR 1=1--")}&status=${encodeURIComponent("'; DROP TABLE users;--")}`).set(ctx.auth);
    expect(evil.status).toBe(200);
    expect(evil.body.total).toBe(7);
    expect((await request(ctx.app).get(`/api/admin/activity?userId=${encodeURIComponent("1' OR '1'='1")}`).set(ctx.auth)).status).toBe(400);
    expect(await ctx.db.selectFrom('users').select('id').execute()).toHaveLength(3);
  });

  it('user list shows lifetime and monthly downloads and data per user', async () => {
    const ctx = await seeded();
    const list = (await request(ctx.app).get('/api/admin/users').set(ctx.auth)).body;
    const bob = list.users.find((u: { username: string }) => u.username === 'bob');
    expect(bob.stats.lifetimeDownloads).toBe(2);
    expect(bob.stats.lifetimeBytesSent).toBe(21_000_000);
    expect(bob.stats.monthlyDownloads).toBeLessThanOrEqual(2);
    expect(bob.lastDownloadActivityAt).not.toBeNull();
    const detail = (await request(ctx.app).get(`/api/admin/users/${ctx.users.alice.id}`).set(ctx.auth)).body.user;
    expect(detail.stats.lifetimeDownloads).toBe(2);
    expect(detail.activeSessions).toBe(0);
  });

  it('a standard user can never read analytics, even their own, through the admin API', async () => {
    const ctx = await seeded();
    const alice = await login(ctx.app, 'alice');
    expect((await request(ctx.app).get(`/api/admin/users/${ctx.users.alice.id}/analytics`).set(alice.auth)).status).toBe(401);
    expect((await request(ctx.app).get('/api/admin/overview').set(alice.auth)).status).toBe(401);
  });
});
