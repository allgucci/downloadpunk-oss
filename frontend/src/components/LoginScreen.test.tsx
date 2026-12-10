import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flush, render } from '../test/dom';

let LoginScreen: typeof import('./LoginScreen').LoginScreen;
let loadSession: typeof import('../lib/storage').loadSession;

beforeAll(async () => {
  vi.stubEnv('VITE_API_BASE_URL', 'https://api.test');
  vi.resetModules();
  ({ LoginScreen } = await import('./LoginScreen'));
  ({ loadSession } = await import('../lib/storage'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  document.body.innerHTML = '';
});

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('login screen (username + password)', () => {
  it('keeps the existing design, adds a username field and the usage notice', async () => {
    const ui = await render(<LoginScreen onLogin={() => undefined} />);
    const user = ui.container.querySelector<HTMLInputElement>('#user')!;
    expect(user.autocomplete).toBe('username');
    expect(ui.container.querySelector<HTMLInputElement>('#pw')!.type).toBe('password');
    expect(ui.container.textContent).toContain('Private access');
    expect(ui.container.textContent).toContain('Jack in');
    expect(ui.container.textContent).toMatch(/administrator.*usage.*Video links and titles are not stored/);
    expect(ui.container.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true);
  });

  it('sends the username and password and stores the account session', async () => {
    const user = { id: 'u1', username: 'alice', role: 'user' };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ token: 'dpa_x', expiresAt: Date.now() + 60_000, user }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const onLogin = vi.fn();
    const ui = await render(<LoginScreen onLogin={onLogin} />);
    await act(async () => {
      type(ui.container.querySelector<HTMLInputElement>('#user')!, ' alice ');
      type(ui.container.querySelector<HTMLInputElement>('#pw')!, 'correct horse battery staple');
    });
    await act(async () => ui.container.querySelector('form')!.requestSubmit());
    await flush();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.test/api/auth/login');
    expect(JSON.parse(String(init.body))).toEqual({ username: 'alice', password: 'correct horse battery staple' });
    expect(init.credentials).toBe('omit');
    expect(onLogin).toHaveBeenCalledWith(expect.objectContaining({ token: 'dpa_x', user }));
    expect(loadSession()?.user.username).toBe('alice');
  });

  it('refuses a response from the previous single-password API with an "updating" message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ token: 's1.old.token', expiresAt: Date.now() + 60_000 }), { status: 200 })));
    const onLogin = vi.fn();
    const ui = await render(<LoginScreen onLogin={onLogin} />);
    await act(async () => {
      type(ui.container.querySelector<HTMLInputElement>('#user')!, 'alice');
      type(ui.container.querySelector<HTMLInputElement>('#pw')!, 'correct horse battery staple');
    });
    await act(async () => ui.container.querySelector('form')!.requestSubmit());
    await flush();
    expect(ui.container.querySelector('[role=alert]')!.textContent).toBe('DownloadPunk is being updated. Please try again in a few minutes.');
    expect(onLogin).not.toHaveBeenCalled();
    expect(loadSession()).toBeNull();
  });

  it('shows the server message on failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Incorrect username or password.' } }), { status: 401 })));
    const ui = await render(<LoginScreen onLogin={() => undefined} />);
    await act(async () => {
      type(ui.container.querySelector<HTMLInputElement>('#user')!, 'alice');
      type(ui.container.querySelector<HTMLInputElement>('#pw')!, 'wrong password 1');
    });
    await act(async () => ui.container.querySelector('form')!.requestSubmit());
    await flush();
    expect(ui.container.querySelector('[role=alert]')!.textContent).toBe('Incorrect username or password.');
    expect(loadSession()).toBeNull();
  });
});
