import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { saveSession, type StoredSession } from '../lib/storage';
import { LogoMark, Wordmark } from './icons';

export const USAGE_NOTICE = 'Accounts are created by the administrator, who can see each account’s usage: number of downloads, platforms and data volumes. Video links and titles are not stored.';

export function LoginScreen({ onLogin }: { onLogin: (s: StoredSession) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password || busy) return;
    setBusy(true);
    setError(null);
    try {
      const s = await api.login(username.trim(), password);
      saveSession(s);
      setPassword('');
      onLogin(s);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="safe-page flex min-h-dvh flex-col items-center justify-center">
      <div className="w-full max-w-sm animate-rise">
        <div className="mb-10 flex flex-col items-center gap-5 text-center">
          {/* Transparent symbol; the glow follows the symbol's shape instead of a square box. */}
          <LogoMark size={88} bare className="drop-shadow-[0_0_14px_rgb(255_43_214_/_0.45)]" />
          <Wordmark className="text-2xl" />
          <p className="label">Private access</p>
        </div>

        <form onSubmit={submit} className="panel p-5">
          <label htmlFor="user" className="label mb-2 block">
            Username
          </label>
          <input
            id="user"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            maxLength={64}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="readout mb-4 w-full rounded-xl bg-void/80 px-4 py-3.5 text-ink outline-none ring-1 ring-line transition focus:ring-2 focus:ring-magenta"
            placeholder="username"
          />
          <label htmlFor="pw" className="label mb-2 block">
            Passphrase
          </label>
          <input
            id="pw"
            type="password"
            autoComplete="current-password"
            enterKeyHint="go"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="readout w-full rounded-xl bg-void/80 px-4 py-3.5 text-ink outline-none ring-1 ring-line transition focus:ring-2 focus:ring-magenta"
            placeholder="••••••••••••"
          />
          {error && (
            <p role="alert" className="mt-3 text-sm text-bad">
              {error}
            </p>
          )}
          <button type="submit" disabled={busy || !password || !username.trim()} className="btn btn-primary mt-4 w-full">
            {busy ? 'Authenticating…' : 'Jack in'}
          </button>
        </form>
        <p className="mt-5 px-2 text-center text-[11px] leading-relaxed text-dim">{USAGE_NOTICE}</p>
      </div>
    </main>
  );
}
