import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createDownloadToken, hashToken, looksLikeSessionToken, newSessionToken, verifyDownloadToken } from '../src/auth/crypto.js';
import {
  DEFAULT_HASH_PARAMS,
  hashPassword,
  isArgon2idHash,
  needsRehash,
  setHashParams,
  validateNewPassword,
  validateUsername,
  verifyPassword,
} from '../src/auth/passwords.js';
import { OUTDATED_APP_MESSAGE } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { adminLogin, buildTestApp, login, TEST_PASSWORD } from './helpers.js';

const SECRET = 'x'.repeat(40);
const SID = '0b1a3c6e-0000-4000-8000-0000000000aa';
const DB = 'postgresql://u:p@localhost:5432/db';

describe('password hashing (Argon2id)', () => {
  it('hashes with Argon2id, verifies, and rejects wrong passwords and junk', async () => {
    const h = await hashPassword('my long password 1');
    expect(isArgon2idHash(h)).toBe(true);
    expect(h).not.toContain('my long password');
    expect(await verifyPassword(h, 'my long password 1')).toBe(true);
    expect(await verifyPassword(h, 'my long password 2')).toBe(false);
    expect(await verifyPassword('garbage', 'x')).toBe(false);
    expect(await verifyPassword('scrypt$32768$8$1$AAAA$AAAA', 'x')).toBe(false);
  });

  it('production parameters meet the OWASP Argon2id baseline and old hashes are flagged for upgrade', async () => {
    expect(DEFAULT_HASH_PARAMS.memoryCost).toBeGreaterThanOrEqual(19_456);
    expect(DEFAULT_HASH_PARAMS.timeCost).toBeGreaterThanOrEqual(2);
    const cheap = await hashPassword('another long password');
    setHashParams(DEFAULT_HASH_PARAMS);
    try {
      expect(needsRehash(cheap)).toBe(true);
      const strong = await hashPassword('another long password');
      expect(strong).toContain('m=19456,t=2,p=1');
      expect(needsRehash(strong)).toBe(false);
    } finally {
      setHashParams({ memoryCost: 1024, timeCost: 1, parallelism: 1 });
    }
  });

  it('enforces password and username rules', () => {
    expect(() => validateNewPassword('short')).toThrow(/at least 12/);
    expect(() => validateNewPassword('a'.repeat(300))).toThrow(/at most/);
    expect(() => validateNewPassword('aaaaaaaaaaaaaaa')).toThrow(/easy/);
    expect(() => validateNewPassword('alice-is-my-password', 'Alice')).toThrow(/username/);
    expect(validateNewPassword('a long passphrase here')).toBe('a long passphrase here');
    expect(validateUsername('  Alice_01 ')).toBe('Alice_01');
    for (const bad of ['ab', '-alice', 'al ice', 'a'.repeat(33), 'alice@x', '', 42]) expect(() => validateUsername(bad)).toThrow(/Usernames/);
  });
});

describe('tokens', () => {
  it('session tokens are 256-bit random, prefixed by kind, and only their hash is stored', () => {
    const a = newSessionToken('app');
    const b = newSessionToken('app');
    expect(a).not.toBe(b);
    expect(looksLikeSessionToken('app', a)).toBe(true);
    expect(looksLikeSessionToken('admin', a)).toBe(false);
    expect(looksLikeSessionToken('admin', newSessionToken('admin'))).toBe(true);
    expect(hashToken(a)).toHaveLength(32);
    expect(looksLikeSessionToken('app', 's1.e30.AAAA')).toBe(false);
  });

  it('download tokens are bound to one job and one session, and expire', () => {
    const now = Date.now();
    const jobA = '11111111-1111-4111-8111-111111111111';
    const jobB = '22222222-2222-4222-8222-222222222222';
    const dt = createDownloadToken(SECRET, jobA, SID, 60_000, now);
    expect(verifyDownloadToken(SECRET, jobA, dt, now)).toBe(SID);
    expect(verifyDownloadToken(SECRET, jobB, dt, now)).toBeNull();
    expect(verifyDownloadToken(SECRET, jobA, dt, now + 120_000)).toBeNull();
    expect(verifyDownloadToken('y'.repeat(40), jobA, dt, now)).toBeNull();
    // Swapping in another session id breaks the signature.
    const [exp, , sig] = dt.split('.');
    expect(verifyDownloadToken(SECRET, jobA, `${exp}.0b1a3c6e-0000-4000-8000-0000000000bb.${sig}`, now)).toBeNull();
  });
});

describe('configuration', () => {
  it('refuses to start without a strong secret or a database', () => {
    expect(() => loadConfig({ SESSION_SECRET: 'short', DATABASE_URL: DB })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ SESSION_SECRET: SECRET })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ SESSION_SECRET: SECRET, DATABASE_URL: 'mysql://x' })).toThrow(/DATABASE_URL/);
    const c = loadConfig({ SESSION_SECRET: SECRET, DATABASE_URL: DB, APP_PASSWORD_HASH: 'scrypt$1$1$1$a$b' });
    expect(c.databaseUrl).toBe(DB);
    // The old shared password is no longer part of the configuration at all.
    expect(JSON.stringify(c)).not.toContain('scrypt$');
    expect(c.adminSessionTtlMs).toBe(12 * 3_600_000);
  });
});

describe('login', () => {
  it('signs in with username and password (case-insensitive username) and returns the account', async () => {
    const { app, users } = await buildTestApp();
    const ok = await request(app).post('/api/auth/login').send({ username: 'ALICE', password: TEST_PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toContain('no-store');
    expect(ok.body.token).toMatch(/^dpa_/);
    expect(ok.body.user).toEqual({ id: users.alice.id, username: 'alice', role: 'user' });
    expect(JSON.stringify(ok.body)).not.toMatch(/argon2|password/i);
    const session = await request(app).get('/api/auth/session').set('Authorization', `Bearer ${ok.body.token}`);
    expect(session.status).toBe(200);
    expect(session.body.user.username).toBe('alice');
  });

  it('gives the same answer for an unknown user and a wrong password (no username enumeration)', async () => {
    const { app } = await buildTestApp();
    const unknown = await request(app).post('/api/auth/login').send({ username: 'nobody-here', password: TEST_PASSWORD });
    const wrong = await request(app).post('/api/auth/login').send({ username: 'alice', password: 'wrong password 123' });
    const missing = await request(app).post('/api/auth/login').send({ username: '', password: TEST_PASSWORD });
    for (const r of [unknown, wrong, missing]) {
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ error: { code: 'UNAUTHORIZED', message: 'Incorrect username or password.' } });
    }
  });

  it('stores only a hash of the session token and never the password', async () => {
    const { app, db } = await buildTestApp();
    const { token } = await login(app, 'alice');
    const rows = await db.selectFrom('sessions').selectAll().execute();
    expect(rows).toHaveLength(1);
    expect(Buffer.compare(rows[0]!.token_hash, hashToken(token))).toBe(0);
    const dump = JSON.stringify(await db.selectFrom('users').selectAll().execute());
    expect(dump).not.toContain(TEST_PASSWORD);
    expect(dump).not.toContain(token);
  });

  it('issues a fresh token at every login and supports logout (session revocation)', async () => {
    const { app } = await buildTestApp();
    const a = await login(app, 'alice');
    const b = await login(app, 'alice');
    expect(a.token).not.toBe(b.token);
    await request(app).post('/api/auth/logout').set(a.auth).expect(204);
    expect((await request(app).get('/api/auth/session').set(a.auth)).status).toBe(401);
    expect((await request(app).get('/api/auth/session').set(b.auth)).status).toBe(200);
  });

  it('expired sessions are rejected', async () => {
    const { app, db } = await buildTestApp();
    const { auth } = await login(app, 'alice');
    await db.updateTable('sessions').set({ expires_at: new Date(Date.now() - 1000) }).execute();
    expect((await request(app).get('/api/auth/session').set(auth)).status).toBe(401);
  });

  it('old shared-password session tokens are no longer accepted', async () => {
    const { app } = await buildTestApp();
    // Format of the previous single-password tokens ("s1.<payload>.<sig>").
    const legacy = 's1.eyJpYXQiOjE3OTk5OTk5OTk5OTksImV4cCI6OTk5OTk5OTk5OTk5OSwic2lkIjoieCJ9.c2lnbmF0dXJl';
    expect((await request(app).get('/api/auth/session').set('Authorization', `Bearer ${legacy}`)).status).toBe(401);
    // A cached copy of the old app (password only) is told to reopen the app, and gets no token.
    const old = await request(app).post('/api/auth/login').send({ password: TEST_PASSWORD });
    expect(old.status).toBe(401);
    expect(old.body.token).toBeUndefined();
    expect(old.body.error.message).toBe(OUTDATED_APP_MESSAGE);
  });

  it('a disabled account is told so only when the password is right', async () => {
    const { app, db } = await buildTestApp();
    await db.updateTable('users').set({ status: 'disabled' }).where('username', '=', 'alice').execute();
    const right = await request(app).post('/api/auth/login').send({ username: 'alice', password: TEST_PASSWORD });
    expect(right.status).toBe(403);
    expect(right.body.error.code).toBe('ACCOUNT_DISABLED');
    const wrong = await request(app).post('/api/auth/login').send({ username: 'alice', password: 'wrong password 123' });
    expect(wrong.status).toBe(401);
  });

  it('rate-limits repeated failures per IP', async () => {
    const { app } = await buildTestApp();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await request(app).post('/api/auth/login').send({ username: `user${i}`, password: `wrong-${i}` })).status);
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  }, 30_000);

  it('rate-limits repeated failures per account, even from different IPs', async () => {
    const { app } = await buildTestApp({ env: { TRUST_PROXY_HOPS: '1' } });
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await request(app).post('/api/auth/login').set('X-Forwarded-For', `203.0.113.${i + 1}`).send({ username: 'Alice', password: `wrong-${i}` })).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
    // Other accounts are unaffected.
    const other = await request(app).post('/api/auth/login').set('X-Forwarded-For', '203.0.113.99').send({ username: 'bob', password: TEST_PASSWORD });
    expect(other.status).toBe(200);
  }, 30_000);

  it.each([
    ['post', '/api/jobs'],
    ['get', '/api/jobs/11111111-1111-4111-8111-111111111111'],
    ['delete', '/api/jobs/11111111-1111-4111-8111-111111111111'],
    ['get', '/api/auth/session'],
    ['get', '/api/me'],
    ['post', '/api/auth/logout'],
  ] as const)('%s %s requires a session', async (method, url) => {
    const { app } = await buildTestApp();
    const res = await request(app)[method](url).send({ url: 'https://www.tiktok.com/@nasa/video/7600000000000000001' });
    expect(res.status).toBe(401);
    const forged = await request(app)[method](url).set('Authorization', `Bearer ${newSessionToken('app')}`);
    expect(forged.status).toBe(401);
  });

  it('an administrator-portal token cannot be used for the downloader API and vice versa', async () => {
    const { app } = await buildTestApp();
    const adminTok = await adminLogin(app);
    const appTok = await login(app, 'owner');
    expect((await request(app).get('/api/auth/session').set(adminTok.auth)).status).toBe(401);
    expect((await request(app).get('/api/admin/auth/session').set(appTok.auth)).status).toBe(401);
  });

  it('/api/me shows the signed-in user only their own usage and limits', async () => {
    const { app, users } = await buildTestApp();
    const { auth } = await login(app, 'alice');
    const me = await request(app).get('/api/me').set(auth);
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(users.alice.id);
    expect(me.body.usage).toEqual({ downloadsToday: 0, downloadsThisMonth: 0, bytesThisMonth: 0 });
    expect(me.body.limits).toEqual({ dailyDownloads: null, monthlyDownloads: null, monthlyTransferBytes: null, maxConcurrentJobs: null });
  });

  it('only allows the configured CORS origin and the methods the API uses', async () => {
    const { app } = await buildTestApp();
    const good = await request(app).options('/api/admin/users').set('Origin', 'https://app.example.com').set('Access-Control-Request-Method', 'PATCH');
    expect(good.headers['access-control-allow-origin']).toBe('https://app.example.com');
    expect(good.headers['access-control-allow-credentials']).toBeUndefined();
    const bad = await request(app).options('/api/jobs').set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'POST');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('health is public and leaks no secrets', async () => {
    const { app, config } = await buildTestApp();
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', auth: 'accounts', database: true });
    expect(JSON.stringify(res.body)).not.toContain(config.sessionSecret);
    expect(JSON.stringify(res.body)).not.toContain('postgresql://');
  });
});
