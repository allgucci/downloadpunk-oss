import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { adminLogin, buildTestApp, login, seedUser, TEST_PASSWORD, waitFor } from './helpers.js';

const TT = 'https://www.tiktok.com/@nasa/video/7600000000000000001';
const NEW_PW = 'a brand new passphrase';

const ADMIN_ENDPOINTS = [
  ['get', '/api/admin/auth/session'],
  ['post', '/api/admin/auth/logout'],
  ['post', '/api/admin/account/password'],
  ['get', '/api/admin/overview'],
  ['get', '/api/admin/users'],
  ['post', '/api/admin/users'],
  ['get', '/api/admin/users/11111111-1111-4111-8111-111111111111'],
  ['patch', '/api/admin/users/11111111-1111-4111-8111-111111111111'],
  ['post', '/api/admin/users/11111111-1111-4111-8111-111111111111/password'],
  ['post', '/api/admin/users/11111111-1111-4111-8111-111111111111/disable'],
  ['post', '/api/admin/users/11111111-1111-4111-8111-111111111111/enable'],
  ['post', '/api/admin/users/11111111-1111-4111-8111-111111111111/revoke-sessions'],
  ['put', '/api/admin/users/11111111-1111-4111-8111-111111111111/limits'],
  ['delete', '/api/admin/users/11111111-1111-4111-8111-111111111111'],
  ['get', '/api/admin/users/11111111-1111-4111-8111-111111111111/analytics'],
  ['get', '/api/admin/activity'],
  ['get', '/api/admin/audit'],
  ['get', '/api/admin/settings'],
  ['put', '/api/admin/settings'],
] as const;

describe('administrator authentication', () => {
  it('administrators sign in to the portal with their own credentials; standard users cannot', async () => {
    const { app } = await buildTestApp();
    const ok = await request(app).post('/api/admin/auth/login').send({ username: 'Owner', password: TEST_PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toMatch(/^dpx_/);
    expect(ok.body.user.role).toBe('admin');
    expect(ok.body.expiresAt - Date.now()).toBeLessThanOrEqual(12 * 3_600_000 + 5_000);
    const user = await request(app).post('/api/admin/auth/login').send({ username: 'alice', password: TEST_PASSWORD });
    expect(user.status).toBe(401);
    expect(user.body.error.message).toBe('Incorrect username or password.');
    expect(user.body.token).toBeUndefined();
  });

  it('records administrator sign-ins and failures in the audit log (without secrets)', async () => {
    const { app, db } = await buildTestApp();
    await request(app).post('/api/admin/auth/login').send({ username: 'owner', password: 'wrong password 123' });
    await request(app).post('/api/admin/auth/login').send({ username: 'alice', password: TEST_PASSWORD });
    const { auth, token } = await adminLogin(app);
    await request(app).post('/api/admin/auth/logout').set(auth).expect(204);
    const rows = await db.selectFrom('audit_events').selectAll().orderBy('id').execute();
    expect(rows.map((r) => [r.action, r.details])).toEqual([
      ['admin.login_failed', { reason: 'credentials' }],
      ['admin.login_failed', { reason: 'not-admin' }],
      ['admin.login', {}],
      ['admin.logout', {}],
    ]);
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(TEST_PASSWORD);
    expect(dump).not.toContain('wrong password');
    expect(dump).not.toContain(token);
  });

  it('administrator sessions expire', async () => {
    const { app, db } = await buildTestApp();
    const { auth } = await adminLogin(app);
    await db.updateTable('sessions').set({ expires_at: new Date(Date.now() - 1) }).where('kind', '=', 'admin').execute();
    expect((await request(app).get('/api/admin/users').set(auth)).status).toBe(401);
  });

  it('an administrator can change their own password; their other sessions end', async () => {
    const { app } = await buildTestApp();
    const a = await adminLogin(app);
    const other = await adminLogin(app);
    const appSession = await login(app, 'owner');
    const bad = await request(app).post('/api/admin/account/password').set(a.auth).send({ currentPassword: 'nope nope nope', newPassword: NEW_PW });
    expect(bad.status).toBe(400);
    await request(app).post('/api/admin/account/password').set(a.auth).send({ currentPassword: TEST_PASSWORD, newPassword: NEW_PW }).expect(204);
    expect((await request(app).get('/api/admin/auth/session').set(a.auth)).status).toBe(200);
    expect((await request(app).get('/api/admin/auth/session').set(other.auth)).status).toBe(401);
    expect((await request(app).get('/api/auth/session').set(appSession.auth)).status).toBe(401);
    await adminLogin(app, 'owner', NEW_PW);
  });
});

describe('administrator permissions are enforced by the backend', () => {
  it.each(ADMIN_ENDPOINTS)('%s %s: no token -> 401', async (method, url) => {
    const { app } = await buildTestApp();
    expect((await request(app)[method](url).send({})).status).toBe(401);
  });

  it('a standard user (with a valid downloader session) gets nothing from any administrator endpoint', async () => {
    const { app } = await buildTestApp();
    const { auth } = await login(app, 'alice');
    for (const [method, url] of ADMIN_ENDPOINTS) {
      const res = await request(app)[method](url).set(auth).send({ username: 'mallory', password: 'mallory password 1', role: 'admin' });
      expect([401, 403]).toContain(res.status);
      expect(res.body.users ?? res.body.user ?? res.body.items).toBeUndefined();
    }
    // Nothing was created or changed.
    const admin = await adminLogin(app);
    const list = await request(app).get('/api/admin/users').set(admin.auth);
    expect(list.body.users.map((u: { username: string }) => u.username).sort()).toEqual(['alice', 'bob', 'owner']);
  });

  it('a demoted administrator loses portal access immediately', async () => {
    const ctx = await buildTestApp();
    await seedUser(ctx.db, 'second', 'admin');
    const second = await adminLogin(ctx.app, 'second');
    const owner = await adminLogin(ctx.app);
    const secondId = (await ctx.db.selectFrom('users').select('id').where('username', '=', 'second').executeTakeFirstOrThrow()).id;
    await request(ctx.app).patch(`/api/admin/users/${secondId}`).set(owner.auth).send({ role: 'user' }).expect(200);
    expect((await request(ctx.app).get('/api/admin/users').set(second.auth)).status).toBe(401);
    expect((await request(ctx.app).post('/api/admin/auth/login').send({ username: 'second', password: TEST_PASSWORD })).status).toBe(401);
  });

  it('administrator responses are never cacheable', async () => {
    const { app } = await buildTestApp();
    const { auth } = await adminLogin(app);
    for (const url of ['/api/admin/users', '/api/admin/overview', '/api/admin/settings', '/api/admin/audit', '/api/admin/activity']) {
      const res = await request(app).get(url).set(auth);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store, private, max-age=0');
      expect(res.headers['pragma']).toBe('no-cache');
      expect(res.headers['etag']).toBeUndefined();
    }
    const denied = await request(app).get('/api/admin/users');
    expect(denied.headers['cache-control']).toContain('no-store');
  });
});

describe('user management', () => {
  it('creates standard users with case-insensitively unique usernames; hashes are never returned', async () => {
    const { app, db } = await buildTestApp();
    const { auth } = await adminLogin(app);
    const res = await request(app).post('/api/admin/users').set(auth).send({ username: 'Charlie', password: NEW_PW });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ username: 'Charlie', role: 'user', status: 'active', stats: { lifetimeDownloads: 0 } });
    expect(JSON.stringify(res.body)).not.toMatch(/argon2|password_hash|passwordHash/);
    const dup = await request(app).post('/api/admin/users').set(auth).send({ username: 'cHaRlIe', password: NEW_PW });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('CONFLICT');
    const weak = await request(app).post('/api/admin/users').set(auth).send({ username: 'dave', password: 'short' });
    expect(weak.status).toBe(400);
    const row = await db.selectFrom('users').select('password_hash').where('username', '=', 'Charlie').executeTakeFirstOrThrow();
    expect(row.password_hash).toMatch(/^\$argon2id\$/);
    // The new user can sign in (with any capitalisation of the username).
    await login(app, 'CHARLIE', NEW_PW);
    // The database enforces uniqueness too.
    await expect(seedUser(db, 'CHARLIE')).rejects.toThrow(/unique|duplicate/i);
  });

  it('rejects mass assignment: unknown fields such as role, status or password_hash are refused', async () => {
    const { app } = await buildTestApp();
    const { auth } = await adminLogin(app);
    for (const extra of [{ role: 'admin' }, { status: 'active' }, { password_hash: 'x' }, { id: '11111111-1111-4111-8111-111111111111' }]) {
      const res = await request(app).post('/api/admin/users').set(auth).send({ username: 'eve', password: NEW_PW, ...extra });
      expect(res.status).toBe(400);
    }
    const list = await request(app).get('/api/admin/users').set(auth);
    expect(list.body.users.find((u: { username: string }) => u.username === 'eve')).toBeUndefined();
    const alice = list.body.users.find((u: { username: string }) => u.username === 'alice');
    expect((await request(app).patch(`/api/admin/users/${alice.id}`).set(auth).send({ status: 'disabled' })).status).toBe(400);
    expect((await request(app).put(`/api/admin/users/${alice.id}/limits`).set(auth).send({ dailyDownloads: 1, monthlyDownloads: null, monthlyTransferBytes: null, maxConcurrentJobs: null, user_id: 'x' })).status).toBe(400);
  });

  it('searches, filters and paginates users', async () => {
    const { app, db } = await buildTestApp();
    for (let i = 0; i < 6; i++) await seedUser(db, `tester${i}`);
    const { auth } = await adminLogin(app);
    const search = await request(app).get('/api/admin/users?q=TESTER').set(auth);
    expect(search.body.total).toBe(6);
    const page = await request(app).get('/api/admin/users?q=tester&page=2&pageSize=4').set(auth);
    expect(page.body.users.map((u: { username: string }) => u.username)).toEqual(['tester4', 'tester5']);
    const wildcard = await request(app).get(`/api/admin/users?q=${encodeURIComponent('%')}`).set(auth);
    expect(wildcard.body.total).toBe(0);
    await db.updateTable('users').set({ status: 'disabled' }).where('username', '=', 'tester0').execute();
    const disabled = await request(app).get('/api/admin/users?status=disabled').set(auth);
    expect(disabled.body.users.map((u: { username: string }) => u.username)).toEqual(['tester0']);
    const active = await request(app).get('/api/admin/users?status=active').set(auth);
    expect(active.body.total).toBe(8);
  });

  it('renames users (uniqueness enforced) and the new name signs in', async () => {
    const { app, users } = await buildTestApp();
    const { auth } = await adminLogin(app);
    expect((await request(app).patch(`/api/admin/users/${users.alice.id}`).set(auth).send({ username: 'BOB' })).status).toBe(409);
    const ok = await request(app).patch(`/api/admin/users/${users.alice.id}`).set(auth).send({ username: 'alicia' });
    expect(ok.status).toBe(200);
    expect(ok.body.user.username).toBe('alicia');
    await login(app, 'alicia');
    expect((await request(app).post('/api/auth/login').send({ username: 'alice', password: TEST_PASSWORD })).status).toBe(401);
  });

  it('password reset sets the new password and revokes all existing sessions and download links', async () => {
    const { app, users } = await buildTestApp();
    const alice = await login(app, 'alice');
    const job = await request(app).post('/api/jobs').set(alice.auth).send({ url: TT });
    const { auth } = await adminLogin(app);
    expect((await request(app).post(`/api/admin/users/${users.alice.id}/password`).set(auth).send({ password: 'short' })).status).toBe(400);
    await request(app).post(`/api/admin/users/${users.alice.id}/password`).set(auth).send({ password: NEW_PW }).expect(204);
    expect((await request(app).get('/api/auth/session').set(alice.auth)).status).toBe(401);
    expect((await request(app).get(`/api/jobs/${job.body.job.id}`).set(alice.auth)).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ username: 'alice', password: TEST_PASSWORD })).status).toBe(401);
    await login(app, 'alice', NEW_PW);
  });

  it('disabling revokes access immediately (API, jobs, download links); re-enabling allows sign-in again', async () => {
    const ctx = await buildTestApp();
    const { app, users, jobs } = ctx;
    const alice = await login(app, 'alice');
    const created = await request(app).post('/api/jobs').set(alice.auth).send({ url: TT });
    const id = created.body.job.id;
    await waitFor(() => jobs.get(id)?.status === 'ready');
    const ready = (await request(app).get(`/api/jobs/${id}`).set(alice.auth)).body.job;
    expect((await request(app).get(ready.downloadUrl)).status).toBe(200);

    const { auth } = await adminLogin(app);
    const res = await request(app).post(`/api/admin/users/${users.alice.id}/disable`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.user.status).toBe('disabled');
    expect((await request(app).get('/api/auth/session').set(alice.auth)).status).toBe(401);
    expect((await request(app).get(ready.downloadUrl)).status).toBe(401);
    expect(jobs.get(id)).toBeUndefined(); // the prepared file was deleted
    expect((await request(app).post('/api/auth/login').send({ username: 'alice', password: TEST_PASSWORD })).status).toBe(403);

    await request(app).post(`/api/admin/users/${users.alice.id}/enable`).set(auth).expect(200);
    await login(app, 'alice');
    // Old sessions stay revoked after re-enabling.
    expect((await request(app).get('/api/auth/session').set(alice.auth)).status).toBe(401);
  });

  it('revoke-sessions signs a user out everywhere', async () => {
    const { app, users } = await buildTestApp();
    const a = await login(app, 'alice');
    const b = await login(app, 'alice');
    const { auth } = await adminLogin(app);
    const res = await request(app).post(`/api/admin/users/${users.alice.id}/revoke-sessions`).set(auth);
    expect(res.body.revoked).toBe(2);
    for (const s of [a, b]) expect((await request(app).get('/api/auth/session').set(s.auth)).status).toBe(401);
    await login(app, 'alice');
  });

  it('deleting removes credentials and personal data, keeps anonymous statistics, and a re-used username starts fresh', async () => {
    const { app, users, db, jobs, services } = await buildTestApp();
    const alice = await login(app, 'alice');
    const created = await request(app).post('/api/jobs').set(alice.auth).send({ url: TT });
    await waitFor(() => jobs.get(created.body.job.id)?.status === 'ready');
    await services.usage.flush();
    const { auth } = await adminLogin(app);
    await request(app).delete(`/api/admin/users/${users.alice.id}`).set(auth).expect(204);

    expect((await request(app).get('/api/auth/session').set(alice.auth)).status).toBe(401);
    expect((await request(app).get(`/api/admin/users/${users.alice.id}`).set(auth)).status).toBe(404);
    const row = await db.selectFrom('users').selectAll().where('id', '=', users.alice.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'deleted', username: null, username_normalized: null, password_hash: null, last_login_at: null });
    expect(await db.selectFrom('sessions').select('id').where('user_id', '=', users.alice.id).execute()).toEqual([]);
    // Anonymous history still counts in the totals.
    const overview = await request(app).get('/api/admin/overview?range=all').set(auth);
    expect(overview.body.jobs.succeeded).toBe(1);
    expect(overview.body.users.total).toBe(2);
    expect(overview.body.topUsersByDownloads).toEqual([{ userId: users.alice.id, username: null, succeeded: 1 }]);

    // A new "alice" is a different account with no inherited history.
    const fresh = await request(app).post('/api/admin/users').set(auth).send({ username: 'alice', password: NEW_PW });
    expect(fresh.status).toBe(201);
    expect(fresh.body.user.id).not.toBe(users.alice.id);
    expect(fresh.body.user.stats).toEqual({ lifetimeDownloads: 0, monthlyDownloads: 0, monthlyBytesSent: 0, lifetimeBytesSent: 0 });
    const freshAnalytics = await request(app).get(`/api/admin/users/${fresh.body.user.id}/analytics?range=all`).set(auth);
    expect(freshAnalytics.body.jobs.succeeded).toBe(0);
  });

  it('protects the last active administrator and stops administrators removing their own access', async () => {
    const { app, users, db } = await buildTestApp();
    const { auth } = await adminLogin(app);
    for (const [method, path, body] of [
      ['post', `/api/admin/users/${users.owner.id}/disable`, {}],
      ['delete', `/api/admin/users/${users.owner.id}`, {}],
      ['patch', `/api/admin/users/${users.owner.id}`, { role: 'user' }],
    ] as const) {
      const res = await request(app)[method](path).set(auth).send(body);
      expect(res.status).toBe(403);
    }
    // With a second administrator, that administrator can be removed, but the last one still cannot.
    const second = await seedUser(db, 'second', 'admin');
    await request(app).post(`/api/admin/users/${second.id}/disable`).set(auth).expect(200);
    const secondAuth = await (async () => {
      await request(app).post(`/api/admin/users/${second.id}/enable`).set(auth).expect(200);
      return adminLogin(app, 'second');
    })();
    await request(app).patch(`/api/admin/users/${users.owner.id}`).set(secondAuth.auth).send({ role: 'user' }).expect(200);
    // Now "second" is the only administrator.
    const res = await request(app).delete(`/api/admin/users/${second.id}`).set(secondAuth.auth);
    expect(res.status).toBe(403);
    const admins = await db.selectFrom('users').select('username').where('role', '=', 'admin').where('status', '=', 'active').execute();
    expect(admins.map((a) => a.username)).toEqual(['second']);
  });

  it('concurrent attempts cannot remove the last two administrators at once', async () => {
    const { app, db } = await buildTestApp();
    const a = await seedUser(db, 'adminA', 'admin');
    const b = await seedUser(db, 'adminB', 'admin');
    await db.updateTable('users').set({ role: 'user' }).where('username', '=', 'owner').execute();
    const sa = await adminLogin(app, 'adminA');
    const sb = await adminLogin(app, 'adminB');
    const results = await Promise.all([
      request(app).post(`/api/admin/users/${b.id}/disable`).set(sa.auth),
      request(app).post(`/api/admin/users/${a.id}/disable`).set(sb.auth),
    ]);
    const statuses = results.map((r) => r.status).sort();
    // Exactly one succeeds. The other is refused either by the last-administrator check (403) or, if it was
    // authenticated after the first committed, because its own session was revoked by being disabled (401).
    expect(statuses[0]).toBe(200);
    expect([401, 403]).toContain(statuses[1]);
    const active = await db.selectFrom('users').select('id').where('role', '=', 'admin').where('status', '=', 'active').execute();
    expect(active).toHaveLength(1);
  });

  it('sets, changes and removes per-user limits', async () => {
    const { app, users, db } = await buildTestApp();
    const { auth } = await adminLogin(app);
    const set = await request(app)
      .put(`/api/admin/users/${users.alice.id}/limits`)
      .set(auth)
      .send({ dailyDownloads: 5, monthlyDownloads: 50, monthlyTransferBytes: 2_000_000_000, maxConcurrentJobs: 1 });
    expect(set.status).toBe(200);
    expect(set.body.limits).toEqual({ dailyDownloads: 5, monthlyDownloads: 50, monthlyTransferBytes: 2_000_000_000, maxConcurrentJobs: 1 });
    expect((await request(app).put(`/api/admin/users/${users.alice.id}/limits`).set(auth).send({ dailyDownloads: 0, monthlyDownloads: null, monthlyTransferBytes: null, maxConcurrentJobs: null })).status).toBe(400);
    const cleared = await request(app).put(`/api/admin/users/${users.alice.id}/limits`).set(auth).send({ dailyDownloads: null, monthlyDownloads: null, monthlyTransferBytes: null, maxConcurrentJobs: null });
    expect(cleared.body.limits).toEqual({ dailyDownloads: null, monthlyDownloads: null, monthlyTransferBytes: null, maxConcurrentJobs: null });
    expect(await db.selectFrom('user_limits').selectAll().execute()).toEqual([]);
  });

  it('records every administrator action in the audit log, visible only to administrators', async () => {
    const { app, users } = await buildTestApp();
    const { auth } = await adminLogin(app);
    const created = await request(app).post('/api/admin/users').set(auth).send({ username: 'frank', password: NEW_PW });
    const id = created.body.user.id;
    await request(app).patch(`/api/admin/users/${id}`).set(auth).send({ username: 'franky' });
    await request(app).post(`/api/admin/users/${id}/password`).set(auth).send({ password: 'yet another passphrase' });
    await request(app).post(`/api/admin/users/${id}/disable`).set(auth);
    await request(app).post(`/api/admin/users/${id}/enable`).set(auth);
    await request(app).post(`/api/admin/users/${id}/revoke-sessions`).set(auth);
    await request(app).put(`/api/admin/users/${id}/limits`).set(auth).send({ dailyDownloads: 3, monthlyDownloads: null, monthlyTransferBytes: null, maxConcurrentJobs: null });
    await request(app).delete(`/api/admin/users/${id}`).set(auth);
    await request(app).put('/api/admin/settings').set(auth).send({ egressPriceUsdPerGb: 0.06 });

    const audit = await request(app).get('/api/admin/audit').set(auth);
    expect(audit.status).toBe(200);
    const actions = audit.body.items.map((e: { action: string }) => e.action).reverse();
    expect(actions).toEqual([
      'admin.login',
      'user.created',
      'user.username_changed',
      'user.password_reset',
      'user.disabled',
      'user.enabled',
      'user.sessions_revoked',
      'user.limits_changed',
      'user.deleted',
      'settings.changed',
    ]);
    for (const e of audit.body.items) {
      expect(e.actorUserId).toBe(users.owner.id);
      expect(e.actorUsername).toBe('owner');
    }
    // The deleted account is no longer named anywhere in the log.
    expect(JSON.stringify(audit.body)).not.toMatch(/frank/);
    expect(JSON.stringify(audit.body)).not.toContain(NEW_PW);
    expect(JSON.stringify(audit.body)).not.toContain('yet another passphrase');

    const alice = await login(app, 'alice');
    expect((await request(app).get('/api/admin/audit').set(alice.auth)).status).toBe(401);
  });

  it('validates settings', async () => {
    const { app } = await buildTestApp();
    const { auth } = await adminLogin(app);
    const ok = await request(app).put('/api/admin/settings').set(auth).send({ egressPriceUsdPerGb: 0.07, reportingTimezone: 'Europe/London' });
    expect(ok.body.settings).toEqual({ egressPriceUsdPerGb: 0.07, reportingTimezone: 'Europe/London' });
    expect((await request(app).put('/api/admin/settings').set(auth).send({ reportingTimezone: 'Mars/Olympus' })).status).toBe(400);
    expect((await request(app).put('/api/admin/settings').set(auth).send({ egressPriceUsdPerGb: -1 })).status).toBe(400);
    expect((await request(app).put('/api/admin/settings').set(auth).send({ somethingElse: 1 })).status).toBe(400);
    const get = await request(app).get('/api/admin/settings').set(auth);
    expect(get.body.settings.egressPriceUsdPerGb).toBe(0.07);
    expect(get.body.links.railwayUsage).toMatch(/^https:\/\/railway\.com\//);
    expect(get.body.limits.maxConcurrentJobs).toBeGreaterThan(0);
  });
});
