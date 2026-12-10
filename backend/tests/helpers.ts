import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import request from 'supertest';
import { afterEach } from 'vitest';
import { createApp } from '../src/app.js';
import { hashPassword, normalizeUsername, setHashParams } from '../src/auth/passwords.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { createDb, type Db, type Role } from '../src/db/database.js';
import type { JobPipeline, JobResult } from '../src/jobs/jobManager.js';
import { createServices } from '../src/services.js';
import { TempStore } from '../src/storage/tempStore.js';

// Cheap Argon2 parameters keep the suite fast; production uses DEFAULT_HASH_PARAMS (tested separately).
setHashParams({ memoryCost: 1024, timeCost: 1, parallelism: 1 });

export const quietLogger = { info: () => undefined, warn: () => undefined, error: () => undefined };
export const TEST_PASSWORD = 'correct horse battery staple';
export const TEST_SECRET = 'test-secret-test-secret-test-secret-1234';

/** All test folders live under one parent that tests/globalSetup.ts removes after the run. */
export const TEST_TMP_PARENT = path.join(os.tmpdir(), 'downloadpunk-tests');

export async function tempRoot(): Promise<string> {
  await fs.mkdir(TEST_TMP_PARENT, { recursive: true });
  return fs.mkdtemp(path.join(TEST_TMP_PARENT, 'dp-test-'));
}

const openDbs: Db[] = [];
afterEach(async () => {
  // Give fire-and-forget usage writes a moment, then close every pool opened by the test.
  await new Promise((r) => setTimeout(r, 20));
  await Promise.all(openDbs.splice(0).map((db) => db.destroy().catch(() => undefined)));
});

let dbCounter = 0;
/** A brand-new database on the test server: migrated (cloned from the template) unless `empty` is set. */
export async function createTestDatabase(opts: { empty?: boolean } = {}): Promise<{ db: Db; url: string; name: string }> {
  const base = process.env.TEST_PG_BASE_URL;
  if (!base) throw new Error('TEST_PG_BASE_URL is not set (tests/globalSetup.ts did not run)');
  const name = `t_${process.pid}_${Date.now()}_${dbCounter++}`;
  const admin = new pg.Client({ connectionString: `${base}/postgres` });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}"${opts.empty ? '' : ' TEMPLATE dp_template'}`);
  } finally {
    await admin.end();
  }
  const url = `${base}/${name}`;
  const db = createDb(url, { max: 6 });
  openDbs.push(db);
  return { db, url, name };
}

export async function seedUser(db: Db, username: string, role: Role = 'user', password = TEST_PASSWORD): Promise<{ id: string; username: string }> {
  const id = randomUUID();
  await db
    .insertInto('users')
    .values({ id, username, username_normalized: normalizeUsername(username), password_hash: await hashPassword(password), role, status: 'active' })
    .execute();
  return { id, username };
}

/** A pipeline that writes a small fake MP4 into the job directory after `delayMs`. */
export function fakePipeline(opts: { delayMs?: number; fail?: Error; calls?: string[]; sizeBytes?: number } = {}): JobPipeline {
  return async (ctx) => {
    opts.calls?.push(ctx.parsed.url);
    ctx.update('extracting');
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, opts.delayMs ?? 5);
      ctx.signal.addEventListener('abort', () => {
        clearTimeout(t);
        reject(ctx.signal.reason);
      });
    });
    // Leave a partial file behind before failing, to prove cleanup happens.
    await fs.writeFile(path.join(ctx.dir, 'stream-partial.mp4'), 'partial');
    if (opts.fail) throw opts.fail;
    const size = opts.sizeBytes ?? 4096;
    const filePath = path.join(ctx.dir, 'DownloadPunk_tiktok_1.mp4');
    await fs.writeFile(filePath, Buffer.alloc(size, 7));
    const result: JobResult = {
      filePath,
      fileName: 'DownloadPunk_tiktok_1.mp4',
      sizeBytes: size,
      width: 1080,
      height: 1920,
      fps: 30,
      durationSec: 10,
      videoCodec: 'h264',
      audioCodec: 'aac',
      sourceUrl: ctx.parsed.url,
      watermark: 'clean-source',
      reencoded: { video: false, audio: false },
      audioStatus: 'present',
      sourceFormat: 'x',
      sourceBytes: size + 1000,
    };
    return result;
  };
}

export interface TestAppOverrides {
  pipeline?: JobPipeline;
  env?: Record<string, string>;
  maxConcurrent?: number;
  maxQueued?: number;
  jobTimeoutMs?: number;
  fileTtlMs?: number;
  /** Captures server log lines (default: silent). */
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

export async function buildTestApp(overrides: TestAppOverrides = {}) {
  const root = await tempRoot();
  const { db, url } = await createTestDatabase();
  const config: AppConfig = loadConfig({
    NODE_ENV: 'test',
    SESSION_SECRET: TEST_SECRET,
    DATABASE_URL: url,
    TEMP_DIR: root,
    ALLOWED_ORIGINS: 'https://app.example.com',
    ...overrides.env,
  });
  const store = new TempStore(config.tempDir);
  await store.init();
  const services = createServices(db, config, {
    pipeline: overrides.pipeline ?? fakePipeline(),
    store,
    maxConcurrent: overrides.maxConcurrent ?? 2,
    maxQueued: overrides.maxQueued ?? 4,
    jobTimeoutMs: overrides.jobTimeoutMs ?? 5000,
    fileTtlMs: overrides.fileTtlMs ?? 60_000,
    logger: overrides.logger ?? quietLogger,
  });
  const app = createApp({
    config,
    services,
    store,
    health: () => ({ ytdlp: '2026.11.23', ffmpeg: 'ffmpeg 9' }),
    dbHealthy: async () => true,
    links: { railwayProject: 'https://railway.com/project/test', railwayUsage: 'https://railway.com/workspace/usage', vercelUsage: 'https://vercel.com/dashboard/usage' },
    logger: overrides.logger ?? quietLogger,
  });
  const owner = await seedUser(db, 'owner', 'admin');
  const alice = await seedUser(db, 'alice');
  const bob = await seedUser(db, 'bob');
  return { app, jobs: services.jobs, services, store, config, root, db, url, users: { owner, alice, bob } };
}

export type TestApp = Awaited<ReturnType<typeof buildTestApp>>;

/** Signs in to the downloader. Returns the token and a ready-made Authorization header. */
export async function login(app: TestApp['app'], username: string, password = TEST_PASSWORD) {
  const res = await request(app).post('/api/auth/login').send({ username, password });
  if (res.status !== 200) throw new Error(`login ${username} failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { token: res.body.token as string, auth: { Authorization: `Bearer ${res.body.token as string}` }, body: res.body };
}

/** Signs in to the administrator portal. */
export async function adminLogin(app: TestApp['app'], username = 'owner', password = TEST_PASSWORD) {
  const res = await request(app).post('/api/admin/auth/login').send({ username, password });
  if (res.status !== 200) throw new Error(`admin login ${username} failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { token: res.body.token as string, auth: { Authorization: `Bearer ${res.body.token as string}` } };
}

export async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}
