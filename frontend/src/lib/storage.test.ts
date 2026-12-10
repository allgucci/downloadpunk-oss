import { beforeEach, describe, expect, it } from 'vitest';
import { addHistory, claimLegacyHistory, clearHistory, clearSession, DEFAULT_PREFS, loadHistory, loadPrefs, loadSession, saveSession } from './storage';

beforeEach(() => localStorage.clear());

const ALICE = { id: 'a1', username: 'alice', role: 'user' as const };
const OWNER = { id: 'o1', username: 'owner', role: 'admin' as const };

describe('local storage', () => {
  it('ignores expired sessions and sessions without an account', () => {
    saveSession({ token: 't', expiresAt: Date.now() - 1, user: ALICE });
    expect(loadSession()).toBeNull();
    saveSession({ token: 't', expiresAt: Date.now() + 60_000, user: ALICE });
    expect(loadSession()?.user.username).toBe('alice');
    clearSession();
    expect(loadSession()).toBeNull();
    localStorage.setItem('dp.session.v2', JSON.stringify({ token: 't', expiresAt: Date.now() + 60_000 }));
    expect(loadSession()).toBeNull();
  });

  it('discards the old single-password session token', () => {
    localStorage.setItem('dp.session.v1', JSON.stringify({ token: 's1.x.y', expiresAt: Date.now() + 60_000 }));
    expect(loadSession()).toBeNull();
    expect(localStorage.getItem('dp.session.v1')).toBeNull();
  });

  it('survives corrupted data', () => {
    localStorage.setItem('dp.prefs.v1', '{not json');
    localStorage.setItem('dp.history.v2.a1', '"oops"');
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    expect(loadHistory('a1')).toEqual([]);
  });

  it('keeps history de-duplicated, newest first and bounded', () => {
    for (let i = 0; i < 50; i++) addHistory('a1', { key: `k${i}`, url: `u${i}`, platform: 'tiktok', status: 'ready', at: i });
    addHistory('a1', { key: 'k10', url: 'u10', platform: 'tiktok', status: 'ready', at: 999 });
    const h = loadHistory('a1');
    expect(h).toHaveLength(40);
    expect(h[0]!.key).toBe('k10');
    expect(h.filter((x) => x.key === 'k10')).toHaveLength(1);
  });

  it('never mixes the history of different accounts on the same device', () => {
    addHistory('a1', { key: 'x:1', url: 'https://x.com/a/status/1', platform: 'x', status: 'ready', at: 1 });
    addHistory('b2', { key: 'x:2', url: 'https://x.com/b/status/2', platform: 'x', status: 'ready', at: 2 });
    expect(loadHistory('a1').map((h) => h.key)).toEqual(['x:1']);
    expect(loadHistory('b2').map((h) => h.key)).toEqual(['x:2']);
    clearHistory('a1');
    expect(loadHistory('a1')).toEqual([]);
    expect(loadHistory('b2')).toHaveLength(1);
  });

  it('hands the old device history to an administrator once, never to a standard account', () => {
    localStorage.setItem('dp.history.v1', JSON.stringify([{ key: 'x:1', url: 'https://x.com/a/status/1', platform: 'x', status: 'ready', at: 1 }]));
    claimLegacyHistory(ALICE);
    expect(loadHistory(ALICE.id)).toEqual([]);
    expect(localStorage.getItem('dp.history.v1')).not.toBeNull();
    claimLegacyHistory(OWNER);
    expect(loadHistory(OWNER.id).map((h) => h.key)).toEqual(['x:1']);
    expect(localStorage.getItem('dp.history.v1')).toBeNull();
    claimLegacyHistory(OWNER);
    expect(loadHistory(OWNER.id)).toHaveLength(1);
  });

  it('drops history entries saved for platforms that are no longer supported (YouTube)', () => {
    localStorage.setItem(
      'dp.history.v2.a1',
      JSON.stringify([
        { key: 'youtube:yj6LYpZosRU', url: 'https://www.youtube.com/watch?v=yj6LYpZosRU', platform: 'youtube', status: 'failed', at: 3 },
        { key: 'youtube:k5Z7sFwFF7Q', url: 'https://www.youtube.com/shorts/k5Z7sFwFF7Q', platform: 'youtube-shorts', status: 'failed', at: 2 },
        { key: 'x:1', url: 'https://x.com/a/status/1', platform: 'x', status: 'ready', at: 1 },
        { key: 'fb', url: 'https://fb.watch/abc/', platform: 'facebook', status: 'ready', at: 0 },
      ]),
    );
    expect(loadHistory('a1').map((h) => h.platform)).toEqual(['x', 'facebook']);
  });
});
