import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { byText, click, flush, render } from '../test/dom';

let AdminApp: typeof import('./AdminApp').default;

beforeAll(async () => {
  vi.stubEnv('VITE_API_BASE_URL', 'https://api.test');
  vi.resetModules();
  AdminApp = (await import('./AdminApp')).default;
});

const ADMIN = { id: '11111111-1111-4111-8111-111111111111', username: 'owner', role: 'admin' };
const range = { preset: '30d', from: '2026-10-30', to: '2026-11-29', tz: 'UTC' };
const zeroSeries = { unit: 'day', points: [{ bucket: '2026-11-28', succeeded: 3, failed: 1, outputBytes: 9_000_000, bytesSent: 12_000_000, processingMs: 5000 }] };
const totals = { succeeded: 3, failed: 1, cancelled: 0, inProgress: 0, successRate: 0.75, outputBytes: 9_000_000, averageOutputBytes: 3_000_000, sourceBytes: 0, sourceMeasuredJobs: 0, processingMs: 5000 };
const transfers = { bytesSent: 12_000_000, transfers: 4, deliveries: 3, repeatDeliveries: 1, partialTransfers: 0, interruptedTransfers: 0, repeatBytes: 3_000_000, partialBytes: 0, interruptedBytes: 0, sharePreloadBytes: 0, previewBytes: 0 };
const links = { railwayProject: null, railwayUsage: 'https://railway.com/workspace/usage', vercelUsage: 'https://vercel.com/dashboard/usage' };

/** Test double for the API (fixture data for the UI only; production reads real statistics from the server). */
function api(routes: Record<string, (init: RequestInit) => [number, unknown]>) {
  const calls: { path: string; init: RequestInit }[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.replace('https://api.test', '');
    calls.push({ path, init });
    const key = Object.keys(routes).find((k) => path.split('?')[0] === k || (k.endsWith('*') && path.startsWith(k.slice(0, -1))));
    const [status, body] = key ? routes[key]!(init) : [404, { error: { code: 'NOT_FOUND', message: 'Not found.' } }];
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

function signedIn() {
  sessionStorage.setItem('dp.admin.session.v1', JSON.stringify({ token: 'dpx_test', expiresAt: Date.now() + 3_600_000, user: ADMIN }));
}

const overview = () =>
  [
    200,
    {
      range,
      settings: { egressPriceUsdPerGb: 0.05, reportingTimezone: 'UTC' },
      users: { total: 3, active: 2, disabled: 1, activeToday: 1 },
      jobs: totals,
      transfers,
      downloadsToday: 2,
      downloadsThisMonth: 3,
      estimatedEgressCostUsd: 0.0006,
      byPlatform: [
        { platform: 'tiktok', succeeded: 2, failed: 0, outputBytes: 6_000_000 },
        { platform: 'instagram', succeeded: 1, failed: 1, outputBytes: 3_000_000 },
        { platform: 'facebook', succeeded: 0, failed: 0, outputBytes: 0 },
        { platform: 'x', succeeded: 0, failed: 0, outputBytes: 0 },
      ],
      series: zeroSeries,
      topUsersByDownloads: [{ userId: ADMIN.id, username: 'owner', succeeded: 3 }],
      topUsersByBandwidth: [{ userId: ADMIN.id, username: null, bytesSent: 12_000_000 }],
      links,
    },
  ] as [number, unknown];

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => window.history.replaceState(null, '', '/admin'));
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  document.body.innerHTML = '';
});

describe('administrator portal', () => {
  it('shows the dedicated administrator login when signed out, and reports refused sign-ins', async () => {
    api({ '/api/admin/auth/login': () => [401, { error: { code: 'UNAUTHORIZED', message: 'Incorrect username or password.' } }] });
    const ui = await render(<AdminApp />);
    expect(ui.container.textContent).toContain('Administrator access');
    await act(async () => {
      type(ui.container.querySelector<HTMLInputElement>('#admin-user')!, 'alice');
      type(ui.container.querySelector<HTMLInputElement>('#admin-pw')!, 'correct horse battery staple');
    });
    await act(async () => ui.container.querySelector('form')!.requestSubmit());
    await flush();
    expect(ui.container.querySelector('[role=alert]')!.textContent).toBe('Incorrect username or password.');
    expect(sessionStorage.getItem('dp.admin.session.v1')).toBeNull();
  });

  it('signs in and shows the overview with navigation, stats, charts and estimates labelled as such', async () => {
    const calls = api({
      '/api/admin/auth/login': () => [200, { token: 'dpx_new', expiresAt: Date.now() + 3_600_000, user: ADMIN }],
      '/api/admin/auth/session': () => [200, { authenticated: true, expiresAt: Date.now() + 3_600_000, user: ADMIN }],
      '/api/admin/overview': overview,
    });
    const ui = await render(<AdminApp />);
    await act(async () => {
      type(ui.container.querySelector<HTMLInputElement>('#admin-user')!, 'owner');
      type(ui.container.querySelector<HTMLInputElement>('#admin-pw')!, 'correct horse battery staple');
    });
    await act(async () => ui.container.querySelector('form')!.requestSubmit());
    await flush(10);
    const text = ui.container.textContent!;
    for (const item of ['Overview', 'Users', 'Download activity', 'Usage & analytics', 'Settings', 'Administrator account', 'Logout']) expect(text).toContain(item);
    expect(text).toContain('Successful downloads');
    expect(text).toContain('Est. egress cost');
    expect(text).toContain('< $0.01');
    expect(text).toContain('75.0%');
    expect(text).toContain('Deleted user');
    // jsdom has no layout, so the SVG is checked in the browser tests; here, the accessible table view.
    await click(byText(ui.container, 'button', 'Show table'));
    const table = [...ui.container.querySelectorAll('table')].find((t) => t.querySelector('caption')?.textContent === 'Successful and failed downloads over time')!;
    expect(table.textContent).toContain('28 Nov');
    expect(table.textContent).toMatch(/Succeeded.*Failed/);
    // Every admin call carries the admin bearer token and never cookies.
    const overviewCall = calls.find((c) => c.path.startsWith('/api/admin/overview'))!;
    expect(new Headers(overviewCall.init.headers).get('Authorization')).toBe('Bearer dpx_new');
    expect(overviewCall.init.credentials).toBe('omit');
    expect(JSON.parse(sessionStorage.getItem('dp.admin.session.v1')!).token).toBe('dpx_new');
  });

  it('changing the date range reloads the statistics for that range', async () => {
    signedIn();
    const calls = api({ '/api/admin/auth/session': () => [200, { user: ADMIN }], '/api/admin/overview': overview });
    const ui = await render(<AdminApp />);
    await flush(10);
    await click(byText(ui.container, 'button', 'All time'));
    await flush(5);
    expect(calls.some((c) => c.path === '/api/admin/overview?range=all')).toBe(true);
    await click(byText(ui.container, 'button', 'Custom'));
    expect(ui.container.querySelector('input[type=date]')).not.toBeNull();
  });

  it('lists users and opens the create-user dialog', async () => {
    signedIn();
    window.history.replaceState(null, '', '/admin/users');
    api({
      '/api/admin/auth/session': () => [200, { user: ADMIN }],
      '/api/admin/users': () => [
        200,
        {
          users: [
            { id: ADMIN.id, username: 'owner', role: 'admin', status: 'active', createdAt: '2026-11-01T00:00:00Z', lastLoginAt: null, lastDownloadActivityAt: null, stats: { lifetimeDownloads: 5, monthlyDownloads: 2, monthlyBytesSent: 1_000_000, lifetimeBytesSent: 5_000_000 } },
            { id: '22222222-2222-4222-8222-222222222222', username: 'alice', role: 'user', status: 'disabled', createdAt: '2026-11-02T00:00:00Z', lastLoginAt: null, lastDownloadActivityAt: null, stats: { lifetimeDownloads: 0, monthlyDownloads: 0, monthlyBytesSent: 0, lifetimeBytesSent: 0 } },
          ],
          total: 2,
          page: 1,
          pageSize: 25,
        },
      ],
    });
    const ui = await render(<AdminApp />);
    await flush(10);
    expect(ui.container.textContent).toContain('alice');
    expect(ui.container.textContent).toContain('disabled');
    expect(ui.container.textContent).toContain('There is no public registration');
    await click(byText(ui.container, 'button', 'Create user'));
    expect(document.querySelector('[role=dialog][aria-label="Create user"]')).not.toBeNull();
  });

  it('a rejected (expired or revoked) administrator session returns to the login screen', async () => {
    signedIn();
    api({ '/api/admin/auth/session': () => [401, { error: { code: 'UNAUTHORIZED', message: 'Please sign in as an administrator.' } }], '/api/admin/overview': () => [401, { error: { code: 'UNAUTHORIZED', message: 'x' } }] });
    const ui = await render(<AdminApp />);
    await flush(10);
    expect(ui.container.textContent).toContain('Administrator access');
    expect(sessionStorage.getItem('dp.admin.session.v1')).toBeNull();
  });

  it('logout revokes the session on the server and clears it locally', async () => {
    signedIn();
    const calls = api({ '/api/admin/auth/session': () => [200, { user: ADMIN }], '/api/admin/overview': overview, '/api/admin/auth/logout': () => [204, null] });
    const ui = await render(<AdminApp />);
    await flush(10);
    await click(byText(ui.container, 'button', 'Logout'));
    await flush();
    expect(calls.some((c) => c.path === '/api/admin/auth/logout' && c.init.method === 'POST')).toBe(true);
    expect(sessionStorage.getItem('dp.admin.session.v1')).toBeNull();
    expect(ui.container.textContent).toContain('Administrator access');
  });

  it('shows an error state with retry when statistics cannot be loaded', async () => {
    signedIn();
    api({ '/api/admin/auth/session': () => [200, { user: ADMIN }], '/api/admin/overview': () => [500, { error: { code: 'INTERNAL', message: 'Database unavailable.' } }] });
    const ui = await render(<AdminApp />);
    await flush(10);
    expect(ui.container.querySelector('[role=alert]')!.textContent).toContain('Database unavailable.');
    expect(byText(ui.container, 'button', 'Retry')).toBeDefined();
  });
});
