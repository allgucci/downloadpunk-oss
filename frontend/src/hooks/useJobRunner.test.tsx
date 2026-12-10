import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { flush, render } from '../test/dom';

let useJobRunner: typeof import('./useJobRunner').useJobRunner;
let POLL_TIMEOUT_MS: number;

beforeAll(async () => {
  vi.stubEnv('VITE_API_BASE_URL', 'https://api.test');
  vi.resetModules();
  ({ useJobRunner, POLL_TIMEOUT_MS } = await import('./useJobRunner'));
});

const ID = '22222222-2222-4222-8222-222222222222';
const URL_TT = 'https://www.tiktok.com/@nasa/video/7600000000000000001';
const jobBody = (status: string) => ({ job: { id: ID, status, platform: 'tiktok', sourceUrl: URL_TT, createdAt: 0, updatedAt: 0, progress: {} } });
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

let visibility: DocumentVisibilityState = 'visible';
let statusQueue: (string | 'hang')[] = [];
let fetchMock: ReturnType<typeof vi.fn>;
const gets = () => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith(`/api/jobs/${ID}`) && (c[1] as RequestInit | undefined)?.method === undefined);

beforeEach(() => {
  visibility = 'visible';
  statusQueue = [];
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  fetchMock = vi.fn((_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return Promise.resolve(json(jobBody('queued')));
    const next = statusQueue.shift() ?? 'downloading';
    if (next === 'hang') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    }
    return Promise.resolve(json(jobBody(next)));
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const microtasks = async (n = 10) => {
  for (let i = 0; i < n; i++) await act(async () => Promise.resolve());
};

async function mount(fakeTimers = false) {
  let submit!: (t: string) => boolean;
  function Harness() {
    const r = useJobRunner({ token: 'dpa_x', onUnauthorized: () => undefined, onFinished: () => undefined });
    submit = r.submit;
    return <p id="status">{r.state.job?.status ?? 'none'}</p>;
  }
  const ui = await render(<Harness />);
  const status = () => ui.container.querySelector('#status')!.textContent;
  await act(async () => void submit(URL_TT));
  if (fakeTimers) await microtasks();
  else await flush();
  return { ui, status };
}

const fire = async (target: EventTarget, type: string) => {
  await act(async () => void target.dispatchEvent(new Event(type)));
  await flush();
};

describe('foreground recovery', () => {
  it('refreshes the job immediately when the app becomes visible again and shows the finished video', async () => {
    const { status, ui } = await mount();
    expect(status()).toBe('downloading');
    expect(gets()).toHaveLength(1);
    visibility = 'hidden';
    await fire(document, 'visibilitychange');
    expect(gets()).toHaveLength(1); // nothing while hidden
    statusQueue.push('ready');
    visibility = 'visible';
    await fire(document, 'visibilitychange'); // well before the next 900 ms poll
    expect(gets()).toHaveLength(2);
    expect(status()).toBe('ready');
    await ui.unmount();
  });

  it('focus, visibility and pageshow firing together cause a single status request (no overlapping polls)', async () => {
    const { ui } = await mount();
    statusQueue.push('hang');
    await fire(document, 'visibilitychange');
    await fire(window, 'focus');
    await fire(window, 'online');
    expect(gets()).toHaveLength(2); // the first resume started one request; the others saw it in flight
    await ui.unmount();
  });

  it('replaces a request frozen while the app was in the background', async () => {
    const { status, ui } = await mount();
    statusQueue.push('hang');
    await fire(document, 'visibilitychange');
    expect(gets()).toHaveLength(2);
    const real = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(real + 10_000); // the hanging request is now 10 s old
    statusQueue.push('ready');
    await fire(document, 'visibilitychange');
    expect(gets()).toHaveLength(3);
    expect((gets()[1]![1] as RequestInit).signal!.aborted).toBe(true);
    expect(status()).toBe('ready');
    await ui.unmount();
  });

  it('abandons a stalled request after the timeout and keeps polling', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    statusQueue.push('downloading', 'hang', 'ready');
    const { status, ui } = await mount(true);
    expect(gets()).toHaveLength(1);
    await act(async () => void vi.advanceTimersByTime(950)); // next poll -> hangs
    await microtasks();
    expect(gets()).toHaveLength(2);
    await act(async () => void vi.advanceTimersByTime(POLL_TIMEOUT_MS + 10)); // timeout -> abandoned
    await microtasks();
    expect(gets()).toHaveLength(2);
    await act(async () => void vi.advanceTimersByTime(1100)); // back-off -> retry
    await microtasks();
    expect(gets()).toHaveLength(3);
    expect(status()).toBe('ready');
    await ui.unmount();
  });
});
