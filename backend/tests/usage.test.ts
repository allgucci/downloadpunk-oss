import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { adminLogin, buildTestApp, fakePipeline, login, waitFor, type TestApp } from './helpers.js';

const TT = (n: number) => `https://www.tiktok.com/@nasa/video/76794839525072${String(n).padStart(5, '0')}`;

async function prepare(ctx: TestApp, username = 'alice', n = 1) {
  const s = await login(ctx.app, username);
  const created = await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(n) });
  expect(created.status).toBe(201);
  const id: string = created.body.job.id;
  await waitFor(() => ctx.jobs.get(id)?.status === 'ready');
  const job = (await request(ctx.app).get(`/api/jobs/${id}`).set(s.auth)).body.job;
  return { ...s, id, job };
}

const transfers = (ctx: TestApp) => ctx.db.selectFrom('file_transfers').selectAll().orderBy('started_at').execute();

describe('download job accounting', () => {
  it('records successful jobs against the immutable user id with technical metadata only', async () => {
    const ctx = await buildTestApp();
    const { id } = await prepare(ctx);
    await ctx.services.usage.flush();
    const row = await ctx.db.selectFrom('download_jobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      user_id: ctx.users.alice.id,
      platform: 'tiktok',
      status: 'succeeded',
      failure_code: null,
      width: 1080,
      height: 1920,
      duration_sec: 10,
      output_bytes: 4096,
      source_bytes: 5096,
      video_codec: 'h264',
      audio_codec: 'aac',
      audio_present: true,
      reencoded: false,
    });
    expect(row.started_at).toBeInstanceOf(Date);
    expect(row.completed_at!.getTime()).toBeGreaterThanOrEqual(row.requested_at.getTime());
    expect(row.processing_ms).toBeGreaterThanOrEqual(0);
    // Privacy: no URL, title or anything from the link is stored anywhere in the job record.
    expect(JSON.stringify(row)).not.toMatch(/tiktok\.com|nasa|7679483952507276/);
  });

  it('records failed attempts separately with the failure code, and cancellations', async () => {
    const { AppError } = await import('../src/errors.js');
    const ctx = await buildTestApp({ pipeline: fakePipeline({ fail: new AppError('PRIVATE_OR_LOGIN_REQUIRED', 'private') }) });
    const s = await login(ctx.app, 'alice');
    const created = await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(2) });
    await waitFor(() => ctx.jobs.get(created.body.job.id)?.status === 'failed');
    await ctx.services.usage.flush();
    const failed = await ctx.db.selectFrom('download_jobs').selectAll().where('id', '=', created.body.job.id).executeTakeFirstOrThrow();
    expect(failed).toMatchObject({ status: 'failed', failure_code: 'PRIVATE_OR_LOGIN_REQUIRED', output_bytes: null });

    const slow = await buildTestApp({ pipeline: fakePipeline({ delayMs: 2000 }) });
    const s2 = await login(slow.app, 'alice');
    const c2 = await request(slow.app).post('/api/jobs').set(s2.auth).send({ url: TT(3) });
    await request(slow.app).delete(`/api/jobs/${c2.body.job.id}`).set(s2.auth).expect(204);
    await slow.services.usage.flush();
    const cancelled = await slow.db.selectFrom('download_jobs').select(['status']).where('id', '=', c2.body.job.id).executeTakeFirstOrThrow();
    expect(cancelled.status).toBe('cancelled');
  });

  it('records a terminal state only once (idempotent settle)', async () => {
    const ctx = await buildTestApp();
    const { id } = await prepare(ctx);
    await ctx.services.usage.flush();
    await ctx.services.usage.settle(id, { status: 'failed', code: 'INTERNAL' });
    await ctx.services.usage.settle(id, { status: 'cancelled' });
    const row = await ctx.db.selectFrom('download_jobs').select(['status', 'failure_code']).where('id', '=', id).executeTakeFirstOrThrow();
    expect(row).toEqual({ status: 'succeeded', failure_code: null });
  });

  it('marks jobs left unfinished by a restart as interrupted', async () => {
    const ctx = await buildTestApp();
    await ctx.db.insertInto('download_jobs').values({ id: randomUUID(), user_id: ctx.users.alice.id, platform: 'x', status: 'running' }).execute();
    expect(await ctx.services.usage.reconcileInterrupted()).toBe(1);
    const row = await ctx.db.selectFrom('download_jobs').selectAll().executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'interrupted', failure_code: 'SERVER_RESTART' });
    expect(await ctx.services.usage.reconcileInterrupted()).toBe(0);
  });
});

describe('transfer accounting (server-side, per HTTP response)', () => {
  it('distinguishes a delivered file, repeated transfers and partial Range requests', async () => {
    const ctx = await buildTestApp();
    const { job } = await prepare(ctx);
    await request(ctx.app).get(`${job.downloadUrl}&purpose=share-preload`).expect(200); // instant share-sheet preload
    await request(ctx.app).get(`${job.downloadUrl}&purpose=download`).expect(200); // repeated transfer
    await request(ctx.app).get(job.previewUrl).set('Range', 'bytes=0-99').expect(206); // video preview chunk
    await request(ctx.app).get(job.previewUrl).set('Range', 'bytes=100-4095').expect(206);
    await request(ctx.app).get(job.previewUrl).set('Range', 'bytes=0-4095').expect(206); // a "range" that is the whole file
    await ctx.services.usage.flush();
    const rows = await transfers(ctx);
    expect(rows.map((r) => [r.purpose, r.http_status, r.bytes_sent, r.full_file, r.outcome, r.is_repeat, r.range_start, r.range_end])).toEqual([
      ['share-preload', 200, 4096, true, 'complete', false, null, null],
      ['download', 200, 4096, true, 'complete', true, null, null],
      ['preview', 206, 100, false, 'complete', false, 0, 99],
      ['preview', 206, 3996, false, 'complete', false, 100, 4095],
      ['preview', 206, 4096, true, 'complete', true, 0, 4095],
    ]);
    // Range requests count the bytes actually sent, not the whole file each time.
    expect(rows.reduce((a, r) => a + r.bytes_sent, 0)).toBe(4096 * 3 + 100 + 3996);
    const dj = await ctx.db.selectFrom('download_jobs').select('first_delivered_at').executeTakeFirstOrThrow();
    expect(dj.first_delivered_at).toBeInstanceOf(Date);
  });

  it('HEAD requests and refused requests are not counted as transfers', async () => {
    const ctx = await buildTestApp();
    const { job } = await prepare(ctx);
    await request(ctx.app).head(job.downloadUrl).expect(200);
    await request(ctx.app).get(job.downloadUrl.replace(/dt=[^&]+/, 'dt=1.2.3')).expect(401);
    await ctx.services.usage.flush();
    expect(await transfers(ctx)).toEqual([]);
  });

  it('records interrupted transfers with only the bytes actually sent', async () => {
    const size = 48 * 1024 * 1024;
    const ctx = await buildTestApp({ pipeline: fakePipeline({ sizeBytes: size }) });
    const { job } = await prepare(ctx);
    const server = ctx.app.listen(0);
    try {
      const port = (server.address() as AddressInfo).port;
      const abort = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}${job.downloadUrl}&purpose=download`, { signal: abort.signal });
      const reader = res.body!.getReader();
      let got = 0;
      while (got < 256 * 1024) got += (await reader.read()).value?.byteLength ?? 0;
      abort.abort();
      await waitFor(async () => (await transfers(ctx)).length === 1, 5000);
    } finally {
      server.close();
    }
    const [row] = await transfers(ctx);
    expect(row).toMatchObject({ outcome: 'interrupted', full_file: true, is_repeat: false, http_status: 200 });
    expect(row!.bytes_sent).toBeGreaterThan(0);
    expect(row!.bytes_sent).toBeLessThan(size);
    const dj = await ctx.db.selectFrom('download_jobs').select('first_delivered_at').executeTakeFirstOrThrow();
    expect(dj.first_delivered_at).toBeNull();
  }, 30_000);

  it('a transfer event is counted once even if it is recorded twice (stable event id)', async () => {
    const ctx = await buildTestApp();
    const { id } = await prepare(ctx);
    const event = {
      id: randomUUID(),
      jobId: id,
      userId: ctx.users.alice.id,
      sessionId: null,
      startedAt: new Date(),
      endedAt: new Date(),
      httpStatus: 200,
      rangeStart: null,
      rangeEnd: null,
      fileBytes: 4096,
      bytesSent: 4096,
      complete: true,
      fullFile: true,
      purpose: 'download' as const,
    };
    await Promise.all([ctx.services.usage.recordTransfer(event), ctx.services.usage.recordTransfer(event), ctx.services.usage.recordTransfer(event)]);
    const rows = await transfers(ctx);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.is_repeat).toBe(false);
  });
});

describe('user limits', () => {
  async function withLimits(ctx: TestApp, limits: Partial<Record<'dailyDownloads' | 'monthlyDownloads' | 'monthlyTransferBytes' | 'maxConcurrentJobs', number>>) {
    const { auth } = await adminLogin(ctx.app);
    await request(ctx.app)
      .put(`/api/admin/users/${ctx.users.alice.id}/limits`)
      .set(auth)
      .send({ dailyDownloads: null, monthlyDownloads: null, monthlyTransferBytes: null, maxConcurrentJobs: null, ...limits })
      .expect(200);
  }

  it('by default accounts have no per-user quota (only the global protections apply)', async () => {
    const ctx = await buildTestApp({ maxConcurrent: 4, maxQueued: 10 });
    const s = await login(ctx.app, 'alice');
    for (let i = 0; i < 6; i++) expect((await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(i) })).status).toBe(201);
  });

  it('enforces the daily download limit with a clear message, without affecting other users', async () => {
    const ctx = await buildTestApp({ maxConcurrent: 4, maxQueued: 10 });
    await withLimits(ctx, { dailyDownloads: 2 });
    const s = await login(ctx.app, 'alice');
    expect((await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(1) })).status).toBe(201);
    expect((await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(2) })).status).toBe(201);
    const third = await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(3) });
    expect(third.status).toBe(429);
    expect(third.body.error).toEqual({ code: 'LIMIT_REACHED', message: 'You have reached your daily limit of 2 videos. It resets at midnight (UTC).' });
    // Re-pasting a video that is already prepared is not a new download.
    expect((await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(1) })).status).toBe(200);
    const bob = await login(ctx.app, 'bob');
    expect((await request(ctx.app).post('/api/jobs').set(bob.auth).send({ url: TT(3) })).status).toBe(201);
  });

  it('failed jobs do not use up the quota', async () => {
    const { AppError } = await import('../src/errors.js');
    const ctx = await buildTestApp({ pipeline: fakePipeline({ fail: new AppError('UNAVAILABLE', 'gone') }) });
    await withLimits(ctx, { dailyDownloads: 1 });
    const s = await login(ctx.app, 'alice');
    const a = await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(1) });
    await waitFor(() => ctx.jobs.get(a.body.job.id)?.status === 'failed');
    await ctx.services.usage.flush();
    expect((await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(2) })).status).toBe(201);
  });

  it('enforces the monthly download limit', async () => {
    const ctx = await buildTestApp({ maxConcurrent: 4, maxQueued: 10 });
    await withLimits(ctx, { monthlyDownloads: 1 });
    const s = await login(ctx.app, 'alice');
    expect((await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(1) })).status).toBe(201);
    const second = await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(2) });
    expect(second.status).toBe(429);
    expect(second.body.error.message).toMatch(/^You have reached your monthly limit of 1 video\. It resets on \d{4}-\d{2}-01 \(UTC\)\.$/);
  });

  it('enforces the per-user concurrent job limit while the global queue still has room', async () => {
    const ctx = await buildTestApp({ pipeline: fakePipeline({ delayMs: 400 }), maxConcurrent: 4, maxQueued: 10 });
    await withLimits(ctx, { maxConcurrentJobs: 1 });
    const s = await login(ctx.app, 'alice');
    const first = await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(1) });
    const second = await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(2) });
    expect(second.status).toBe(429);
    expect(second.body.error.message).toBe('Your account can prepare one video at a time. Wait for the current video to finish.');
    await waitFor(() => ctx.jobs.get(first.body.job.id)?.status === 'ready');
    await ctx.services.usage.flush();
    expect((await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(2) })).status).toBe(201);
  });

  it('enforces the monthly data transfer limit for new jobs and new file transfers', async () => {
    const ctx = await buildTestApp();
    const { job } = await prepare(ctx);
    await withLimits(ctx, { monthlyTransferBytes: 5000 });
    await request(ctx.app).get(job.downloadUrl).expect(200); // 4096 bytes: still under the allowance when it starts
    await request(ctx.app).get(job.downloadUrl).expect(200); // starts at 4096 < 5000, so it is allowed
    await ctx.services.usage.flush();
    const blocked = await request(ctx.app).get(job.downloadUrl);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.message).toMatch(/monthly data allowance of 5 kB/);
    const s = await login(ctx.app, 'alice');
    expect((await request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(9) })).status).toBe(429);
  });

  it('parallel requests cannot bypass a limit (HTTP)', async () => {
    const ctx = await buildTestApp({ pipeline: fakePipeline({ delayMs: 300 }), maxConcurrent: 10, maxQueued: 20 });
    await withLimits(ctx, { dailyDownloads: 3 });
    const s = await login(ctx.app, 'alice');
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => request(ctx.app).post('/api/jobs').set(s.auth).send({ url: TT(100 + i) })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(results.filter((r) => r.status === 429)).toHaveLength(7);
    await ctx.services.usage.flush();
    const rows = await ctx.db.selectFrom('download_jobs').select('id').where('user_id', '=', ctx.users.alice.id).execute();
    expect(rows).toHaveLength(3);
  });

  it('parallel reservations on separate database connections cannot bypass a limit (row lock)', async () => {
    const ctx = await buildTestApp();
    await withLimits(ctx, { maxConcurrentJobs: 2, dailyDownloads: 4 });
    const attempts = await Promise.allSettled(
      Array.from({ length: 12 }, () => ctx.services.usage.reserveJob({ id: randomUUID(), userId: ctx.users.alice.id, platform: 'instagram' })),
    );
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(2);
    expect(attempts.filter((a) => a.status === 'rejected').every((a) => (a as PromiseRejectedResult).reason.code === 'LIMIT_REACHED')).toBe(true);
  });

  it('shows the user their own usage and limits', async () => {
    const ctx = await buildTestApp();
    const { job, auth } = await prepare(ctx);
    await request(ctx.app).get(job.downloadUrl).expect(200);
    await withLimits(ctx, { dailyDownloads: 10 });
    await ctx.services.usage.flush();
    const me = await request(ctx.app).get('/api/me').set(auth);
    expect(me.body.usage).toEqual({ downloadsToday: 1, downloadsThisMonth: 1, bytesThisMonth: 4096 });
    expect(me.body.limits.dailyDownloads).toBe(10);
  });
});

describe('optional privacy retention', () => {
  it('deletes finished job and transfer records older than the retention period, never active jobs or recent records', async () => {
    const ctx = await buildTestApp();
    const { id: recentId, job } = await prepare(ctx);
    await request(ctx.app).get(job.downloadUrl);
    await ctx.services.usage.flush();
    const day = 86_400_000;
    const old = new Date(Date.now() - 40 * day);
    const oldDone = randomUUID();
    const oldRunning = randomUUID();
    const alice = ctx.users.alice.id;
    await ctx.db
      .insertInto('download_jobs')
      .values([
        { id: oldDone, user_id: alice, platform: 'tiktok', status: 'succeeded', requested_at: old, completed_at: old },
        { id: oldRunning, user_id: alice, platform: 'x', status: 'running', requested_at: old },
      ])
      .execute();
    await ctx.db
      .insertInto('file_transfers')
      .values({ id: randomUUID(), job_id: oldDone, user_id: alice, session_id: null, started_at: old, ended_at: old, http_status: 200, range_start: null, range_end: null, file_bytes: 10, bytes_sent: 10, outcome: 'complete', full_file: true, purpose: 'download' })
      .execute();
    await ctx.db.insertInto('audit_events').values({ action: 'user.created', occurred_at: old, actor_user_id: null, target_user_id: alice, details: '{}' }).execute();

    // Not configured: nothing is deleted.
    expect(await ctx.services.usage.purgeOlderThan({})).toEqual({ jobs: 0, transfers: 0, audit: 0 });

    const r = await ctx.services.usage.purgeOlderThan({ usageDays: 31, auditDays: 30 });
    expect(r).toEqual({ jobs: 1, transfers: 1, audit: expect.any(Number) });
    expect(r.audit).toBeGreaterThanOrEqual(1);
    const ids = (await ctx.db.selectFrom('download_jobs').select('id').execute()).map((x) => x.id).sort();
    expect(ids).toEqual([recentId, oldRunning].sort()); // the recent job and the still-running old job remain
    expect(await ctx.db.selectFrom('file_transfers').select('id').where('job_id', '=', recentId).execute()).toHaveLength(1);
    expect(await ctx.db.selectFrom('audit_events').select('id').where('occurred_at', '<', new Date(Date.now() - 30 * day)).execute()).toHaveLength(0);
  });
});
