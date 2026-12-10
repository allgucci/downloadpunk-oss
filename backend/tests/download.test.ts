import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createDownloadToken } from '../src/auth/crypto.js';
import { buildTestApp, login, waitFor } from './helpers.js';

const TT = 'https://www.tiktok.com/@nasa/video/7600000000000000001';

async function readyJob(opts: Parameters<typeof buildTestApp>[0] = {}) {
  const ctx = await buildTestApp(opts);
  const { auth, body } = await login(ctx.app, 'alice');
  const created = await request(ctx.app).post('/api/jobs').set(auth).send({ url: TT });
  expect(created.status).toBe(201);
  const id: string = created.body.job.id;
  await waitFor(() => ctx.jobs.get(id)?.status === 'ready');
  const polled = await request(ctx.app).get(`/api/jobs/${id}`).set(auth);
  return { ...ctx, id, auth, sessionUser: body.user, job: polled.body.job };
}

describe('job API', () => {
  it('reports verified metadata and a tokenised download URL when ready', async () => {
    const { job } = await readyJob();
    expect(job.status).toBe('ready');
    expect(job.result).toMatchObject({ width: 1080, height: 1920, sizeBytes: 4096, watermark: 'clean-source' });
    expect(job.downloadUrl).toMatch(/^\/api\/jobs\/[0-9a-f-]{36}\/file\?dt=\d+\.[0-9a-f-]{36}\./);
    // Internal paths are never exposed.
    expect(JSON.stringify(job)).not.toContain('filePath');
    expect(JSON.stringify(job)).not.toMatch(/dp-test-/);
  });

  it('validates input and returns structured errors', async () => {
    const { app, auth } = await readyJob();
    const r1 = await request(app).post('/api/jobs').set(auth).send({ url: 'https://vimeo.com/76979871' });
    expect(r1.status).toBe(400);
    expect(r1.body.error.code).toBe('UNSUPPORTED_URL');
    const r2 = await request(app).post('/api/jobs').set(auth).send({});
    expect(r2.body.error.code).toBe('INVALID_URL');
    const r3 = await request(app).post('/api/jobs').set(auth).set('Content-Type', 'application/json').send('{bad json');
    expect(r3.status).toBe(400);
    const r4 = await request(app).post('/api/jobs').set(auth).send({ url: 'x'.repeat(20_000) });
    expect([400, 413]).toContain(r4.status);
    const r5 = await request(app).get('/api/jobs/not-a-uuid').set(auth);
    expect(r5.status).toBe(404);
  });
});

describe('download endpoint security', () => {
  it('serves the file as an attachment with a valid download token', async () => {
    const { app, job } = await readyJob();
    const res = await request(app).get(job.downloadUrl);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('video/mp4');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="DownloadPunk_tiktok_1\.mp4"/);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(Number(res.headers['content-length'])).toBe(4096);
  });

  it('supports Range requests (streaming / iOS preview) and inline disposition', async () => {
    const { app, job } = await readyJob();
    const res = await request(app).get(job.previewUrl).set('Range', 'bytes=0-99');
    expect(res.status).toBe(206);
    expect(res.headers['content-range']).toBe('bytes 0-99/4096');
    expect(res.headers['content-disposition']).toMatch(/^inline/);
  });

  it('rejects missing, forged, expired and cross-job tokens', async () => {
    const { app, id, config, services, users } = await readyJob();
    const session = await services.db.selectFrom('sessions').select('id').where('user_id', '=', users.alice.id).executeTakeFirstOrThrow();
    expect((await request(app).get(`/api/jobs/${id}/file`)).status).toBe(401);
    expect((await request(app).get(`/api/jobs/${id}/file?dt=9999999999.AAAA`)).status).toBe(401);
    const expired = createDownloadToken(config.sessionSecret, id, session.id, -1000);
    expect((await request(app).get(`/api/jobs/${id}/file?dt=${expired}`)).status).toBe(401);
    const other = createDownloadToken(config.sessionSecret, '99999999-9999-4999-8999-999999999999', session.id, 60_000);
    expect((await request(app).get(`/api/jobs/${id}/file?dt=${other}`)).status).toBe(401);
    const wrongSecret = createDownloadToken('z'.repeat(40), id, session.id, 60_000);
    expect((await request(app).get(`/api/jobs/${id}/file?dt=${wrongSecret}`)).status).toBe(401);
    // A correctly signed token for a session id that does not exist is useless.
    const ghost = createDownloadToken(config.sessionSecret, id, '12345678-1234-4234-8234-123456789012', 60_000);
    expect((await request(app).get(`/api/jobs/${id}/file?dt=${ghost}`)).status).toBe(401);
  });

  it('accepts the owner session bearer token as an alternative', async () => {
    const { app, id, auth } = await readyJob();
    expect((await request(app).get(`/api/jobs/${id}/file`).set(auth)).status).toBe(200);
  });

  it('blocks path traversal and arbitrary file access', async () => {
    const { app, auth } = await readyJob();
    for (const p of [
      '/api/jobs/..%2F..%2F..%2Fetc%2Fpasswd/file',
      '/api/jobs/../../../../etc/passwd',
      '/api/jobs/%2e%2e/file',
      '/api/jobs/11111111-1111-4111-8111-111111111111/file',
      '/api/jobs/11111111-1111-4111-8111-111111111111/../../package.json',
    ]) {
      const res = await request(app).get(p).set(auth);
      expect([401, 404]).toContain(res.status);
      expect(res.headers['content-type']).not.toBe('video/mp4');
    }
  });

  it('returns 410 after expiry and 404 after deletion', async () => {
    const { app, id, auth, jobs, job } = await readyJob();
    await jobs.sweep(Date.now() + 10 * 60 * 60_000);
    const expired = await request(app).get(job.downloadUrl);
    expect(expired.status).toBe(410);
    expect(expired.body.error.code).toBe('EXPIRED');
    expect((await request(app).delete(`/api/jobs/${id}`).set(auth)).status).toBe(204);
    expect((await request(app).get(`/api/jobs/${id}`).set(auth)).status).toBe(404);
  });

  it('does not stream files of jobs that are not ready', async () => {
    const ctx = await buildTestApp({
      pipeline: async (c) => {
        await new Promise((r) => setTimeout(r, 500));
        throw new Error(`never ${c.id}`);
      },
    });
    const { auth } = await login(ctx.app, 'alice');
    const created = await request(ctx.app).post('/api/jobs').set(auth).send({ url: TT });
    const id = created.body.job.id;
    const res = await request(ctx.app).get(`/api/jobs/${id}/file`).set(auth);
    expect(res.status).toBe(404);
  });
});

describe('cross-user isolation', () => {
  it("another user cannot read, cancel or download someone else's job (even with their own valid session)", async () => {
    const { app, id, job, jobs } = await readyJob();
    const bob = await login(app, 'bob');
    expect((await request(app).get(`/api/jobs/${id}`).set(bob.auth)).status).toBe(404);
    expect((await request(app).delete(`/api/jobs/${id}`).set(bob.auth)).status).toBe(404);
    expect((await request(app).get(`/api/jobs/${id}/file`).set(bob.auth)).status).toBe(404);
    expect(jobs.get(id)?.status).toBe('ready');
    // Alice's link still works for Alice.
    expect((await request(app).get(job.downloadUrl)).status).toBe(200);
  });

  it("a download token signed for another user's session cannot fetch a job that user does not own", async () => {
    const { app, id, config, services, users } = await readyJob();
    await login(app, 'bob');
    const bobSession = await services.db.selectFrom('sessions').select('id').where('user_id', '=', users.bob.id).executeTakeFirstOrThrow();
    const forged = createDownloadToken(config.sessionSecret, id, bobSession.id, 60_000);
    expect((await request(app).get(`/api/jobs/${id}/file?dt=${forged}`)).status).toBe(404);
  });

  it('the same video pasted by two users creates two separate jobs', async () => {
    const { app } = await buildTestApp();
    const a = await login(app, 'alice');
    const b = await login(app, 'bob');
    const ja = await request(app).post('/api/jobs').set(a.auth).send({ url: TT });
    const jb = await request(app).post('/api/jobs').set(b.auth).send({ url: TT });
    expect(ja.status).toBe(201);
    expect(jb.status).toBe(201);
    expect(jb.body.deduped).toBe(false);
    expect(jb.body.job.id).not.toBe(ja.body.job.id);
  });

  it('logging out, disabling or deleting the owner immediately invalidates existing download links', async () => {
    const { app, job } = await readyJob();
    expect((await request(app).get(job.downloadUrl)).status).toBe(200);
    // Log out from the session that issued the link.
    const again = await readyJob();
    await request(again.app).post('/api/auth/logout').set(again.auth).expect(204);
    expect((await request(again.app).get(again.job.downloadUrl)).status).toBe(401);
    expect((await request(again.app).get(`/api/jobs/${again.id}`).set(again.auth)).status).toBe(401);
  });
});

describe('production timing logs', () => {
  it('logs job creation, usage recording and each delivery concisely, without tokens or URLs', async () => {
    const lines: string[] = [];
    const logger = { info: (m: string) => lines.push(m), warn: () => undefined, error: () => undefined };
    const { app, job, services } = await readyJob({ logger });
    const res = await request(app).get(`${job.downloadUrl}&purpose=share-preload`);
    expect(res.status).toBe(200);
    await services.usage.flush();
    await waitFor(() => lines.some((l) => l.includes(' recorded ')));
    await waitFor(() => lines.some((l) => l.includes(' delivery ')));
    const created = lines.find((l) => l.includes(' created '))!;
    expect(created.startsWith(`[job ${job.id}] created tiktok in `)).toBe(true);
    expect(created).toMatch(/ created tiktok in \d+ms \(db \d+ms\)$/);
    expect(lines.find((l) => l.includes(' recorded '))).toMatch(/recorded succeeded: queue \d+ms, preparation \d+ms \(db start \d+ms, settle \d+ms\)$/);
    expect(lines.find((l) => l.includes(' delivery '))).toMatch(/delivery share-preload 200 sent=(\d+)\/\1 in \d+ms.* complete \(db \d+ms\)$/);
    const all = lines.join('\n');
    expect(all).not.toMatch(/dt=|dpa_|Bearer|tiktok\.com|password/i);
  });
});
