import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/errors.js';
import { JobManager } from '../src/jobs/jobManager.js';
import { TempStore } from '../src/storage/tempStore.js';
import { buildTestApp, fakePipeline, login, quietLogger, tempRoot, waitFor } from './helpers.js';

const TT = 'https://www.tiktok.com/@nasa/video/7600000000000000001';
const OWNER = { userId: '0b1a3c6e-0000-4000-8000-000000000001' };

async function manager(opts: Partial<ConstructorParameters<typeof JobManager>[0]> = {}) {
  const store = new TempStore(await tempRoot());
  await store.init();
  const jobs = new JobManager({
    pipeline: fakePipeline(),
    store,
    maxConcurrent: 1,
    maxQueued: 2,
    jobTimeoutMs: 5000,
    fileTtlMs: 60_000,
    logger: quietLogger,
    ...opts,
  });
  return { jobs, store };
}

async function dirs(root: string) {
  return (await fs.readdir(root)).filter((n) => n.startsWith('job-'));
}

describe('duplicate request prevention', () => {
  it('returns the same job for repeated and equivalent submissions', async () => {
    const calls: string[] = [];
    const { jobs } = await manager({ pipeline: fakePipeline({ delayMs: 50, calls }) });
    const a = jobs.create(TT, OWNER);
    const b = jobs.create(`${TT}?is_from_webapp=1`, OWNER);
    const c = jobs.create(`Look at this ${TT} !`, OWNER);
    expect(a.deduped).toBe(false);
    expect(b.deduped).toBe(true);
    expect(c.deduped).toBe(true);
    expect(b.job.id).toBe(a.job.id);
    await waitFor(() => a.job.status === 'ready');
    // Still deduplicated once ready (the prepared file is reused).
    expect(jobs.create(TT, OWNER).job.id).toBe(a.job.id);
    expect(calls).toHaveLength(1);
  });

  it('allows a retry after a failure', async () => {
    const { jobs } = await manager({ pipeline: fakePipeline({ fail: new AppError('UNAVAILABLE', 'gone') }) });
    const a = jobs.create(TT, OWNER);
    await waitFor(() => a.job.status === 'failed');
    const b = jobs.create(TT, OWNER);
    expect(b.deduped).toBe(false);
    expect(b.job.id).not.toBe(a.job.id);
  });

  it('never de-duplicates across users: each account gets its own job', async () => {
    const calls: string[] = [];
    const { jobs } = await manager({ pipeline: fakePipeline({ delayMs: 50, calls }), maxQueued: 3 });
    const a = jobs.create(TT, { userId: 'user-a' });
    const b = jobs.create(TT, { userId: 'user-b' });
    expect(b.deduped).toBe(false);
    expect(b.job.id).not.toBe(a.job.id);
    expect(jobs.findLive('user-b', a.job.parsed.dedupeKey)?.id).toBe(b.job.id);
    await waitFor(() => a.job.status === 'ready' && b.job.status === 'ready');
    expect(calls).toHaveLength(2);
  });

  it("removeForUser cancels and deletes only that user's jobs", async () => {
    const settled: string[] = [];
    const { jobs, store } = await manager({ pipeline: fakePipeline({ delayMs: 2000 }), maxConcurrent: 2, hooks: { onSettled: (j, o) => settled.push(`${j.userId}:${o.status}`) } });
    jobs.create(TT, { userId: 'user-a' });
    const keep = jobs.create(TT, { userId: 'user-b' }).job;
    await waitFor(() => jobs.stats().running === 2);
    expect(await jobs.removeForUser('user-a')).toBe(1);
    expect(jobs.list().map((j) => j.id)).toEqual([keep.id]);
    expect(settled).toEqual(['user-a:cancelled']);
    await waitFor(async () => (await dirs(store.root)).length === 1);
  });

  it('deduplicates concurrent HTTP submissions', async () => {
    const calls: string[] = [];
    const { app } = await buildTestApp({ pipeline: fakePipeline({ delayMs: 100, calls }) });
    const { token } = await login(app, 'alice');
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => request(app).post('/api/jobs').set('Authorization', `Bearer ${token}`).send({ url: TT })),
    );
    const ids = new Set(responses.map((r) => r.body.job.id));
    expect(ids.size).toBe(1);
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.body.deduped)).toHaveLength(4);
    await new Promise((r) => setTimeout(r, 200));
    expect(calls).toHaveLength(1);
  });
});

describe('concurrency, queueing and timeouts', () => {
  it('runs at most maxConcurrent jobs and rejects when the queue is full', async () => {
    const { jobs } = await manager({ pipeline: fakePipeline({ delayMs: 100 }) });
    jobs.create('https://www.tiktok.com/@a/video/1000000000000000001', OWNER);
    jobs.create('https://www.tiktok.com/@a/video/1000000000000000002', OWNER);
    jobs.create('https://www.tiktok.com/@a/video/1000000000000000003', OWNER);
    expect(jobs.stats()).toMatchObject({ running: 1, queued: 2 });
    expect(() => jobs.create('https://www.tiktok.com/@a/video/1000000000000000004', OWNER)).toThrowError(/busy/i);
    await waitFor(() => jobs.list().every((j) => j.status === 'ready'), 3000);
  });

  it('kills jobs that exceed the timeout and removes their files', async () => {
    const { jobs, store } = await manager({ pipeline: fakePipeline({ delayMs: 10_000 }), jobTimeoutMs: 100 });
    const { job } = jobs.create(TT, OWNER);
    await waitFor(() => job.status === 'failed');
    expect(job.error?.code).toBe('TIMEOUT');
    expect(await dirs(store.root)).toEqual([]);
  });

  it('surfaces pipeline errors with safe messages', async () => {
    const { jobs } = await manager({ pipeline: fakePipeline({ fail: new Error('ENOENT /secret/path/yt-dlp') }) });
    const { job } = jobs.create(TT, OWNER);
    await waitFor(() => job.status === 'failed');
    expect(job.error?.code).toBe('INTERNAL');
    expect(job.error?.message).not.toContain('/secret/path');
  });

  it('rejects unsupported URLs before creating any job', async () => {
    const { jobs } = await manager();
    expect(() => jobs.create('https://example.com/video.mp4', OWNER)).toThrowError(/Only TikTok, Instagram, Facebook or X links are supported/);
    expect(jobs.list()).toHaveLength(0);
  });
});

describe('temporary file cleanup', () => {
  it('removes leftovers from previous runs on startup, but nothing else', async () => {
    const root = await tempRoot();
    await fs.mkdir(path.join(root, 'job-11111111-1111-4111-8111-111111111111'));
    await fs.writeFile(path.join(root, 'job-11111111-1111-4111-8111-111111111111', 'stream.mp4'), 'x');
    await fs.writeFile(path.join(root, 'unrelated.txt'), 'keep me');
    const store = new TempStore(root);
    expect(await store.init()).toBe(1);
    expect(await fs.readdir(root)).toEqual(['unrelated.txt']);
  });

  it('deletes files of failed jobs immediately', async () => {
    const { jobs, store } = await manager({ pipeline: fakePipeline({ fail: new AppError('UNAVAILABLE', 'gone') }) });
    const { job } = jobs.create(TT, OWNER);
    await waitFor(() => job.status === 'failed');
    expect(await dirs(store.root)).toEqual([]);
  });

  it('expires ready files after the TTL', async () => {
    const { jobs, store } = await manager({ fileTtlMs: 1000 });
    const { job } = jobs.create(TT, OWNER);
    await waitFor(() => job.status === 'ready');
    expect(await dirs(store.root)).toHaveLength(1);
    const res = await jobs.sweep(Date.now() + 2000);
    expect(res.expired).toEqual([job.id]);
    expect(job.status).toBe('expired');
    expect(await dirs(store.root)).toEqual([]);
  });

  it('removes orphaned job folders that no live job references', async () => {
    const { jobs, store } = await manager();
    const orphan = path.join(store.root, 'job-33333333-3333-4333-8333-333333333333');
    await fs.mkdir(orphan);
    const past = new Date(Date.now() - 120_000);
    await fs.utimes(orphan, past, past);
    const res = await jobs.sweep();
    expect(res.orphansRemoved).toEqual(['33333333-3333-4333-8333-333333333333']);
  });

  it('deleting a job removes its file', async () => {
    const { jobs, store } = await manager();
    const { job } = jobs.create(TT, OWNER);
    await waitFor(() => job.status === 'ready');
    await jobs.remove(job.id);
    expect(await dirs(store.root)).toEqual([]);
    expect(jobs.get(job.id)).toBeUndefined();
  });

  it('refuses job ids that are not server-generated UUIDs', async () => {
    const { store } = await manager();
    expect(() => store.dirFor('../../etc')).toThrow();
    expect(store.contains('11111111-1111-4111-8111-111111111111', path.join(store.root, 'job-11111111-1111-4111-8111-111111111111', '..', 'x'))).toBe(false);
  });
});
