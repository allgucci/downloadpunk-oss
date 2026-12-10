import { createContext, useCallback, useContext, useEffect, useMemo, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import { LogoMark, Wordmark } from '../components/icons';
import { ApiError, assertAccountLogin, call, type LoginResult } from '../lib/api';
import { adminApi, clearAdminSession, loadAdminSession, saveAdminSession, type AdminApi, type AdminSession } from './adminApi';
import { AccountPage } from './pages/AccountPage';
import { ActivityPage } from './pages/ActivityPage';
import { AuditPage } from './pages/AuditPage';
import { OverviewPage } from './pages/OverviewPage';
import { SettingsPage } from './pages/SettingsPage';
import { UsagePage } from './pages/UsagePage';
import { UserDetailPage } from './pages/UserDetailPage';
import { UsersPage } from './pages/UsersPage';

// ---- Routing (/admin/...) ------------------------------------------------------------------------------------------
function currentPath(): string {
  const p = window.location.pathname.replace(/^\/admin\/?/, '/').replace(/\/+$/, '');
  return p || '/';
}

interface AdminContextValue {
  api: AdminApi;
  session: AdminSession;
  path: string;
  navigate: (path: string) => void;
  logout: () => void;
}

const AdminContext = createContext<AdminContextValue | null>(null);
export function useAdmin(): AdminContextValue {
  const ctx = useContext(AdminContext);
  if (!ctx) throw new Error('useAdmin outside AdminApp');
  return ctx;
}

export function AdminLink({ to, className, children, ...rest }: { to: string; className?: string; children: ReactNode; 'aria-current'?: 'page' | undefined }) {
  const { navigate } = useAdmin();
  return (
    <a
      href={`/admin${to === '/' ? '' : to}`}
      className={className}
      onClick={(e: MouseEvent) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(to);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}

export default function AdminApp() {
  const [session, setSession] = useState<AdminSession | null>(loadAdminSession);
  const [path, setPath] = useState(currentPath);

  useEffect(() => {
    document.title = 'DownloadPunk · Admin';
    const onPop = () => setPath(currentPath());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((to: string) => {
    window.history.pushState(null, '', `/admin${to === '/' ? '' : to}`);
    setPath(to);
    window.scrollTo({ top: 0 });
  }, []);

  const endSession = useCallback(() => {
    clearAdminSession();
    setSession(null);
  }, []);

  return (
    <div className="cyber-bg min-h-dvh">
      {session ? <Portal session={session} path={path} navigate={navigate} onEnd={endSession} /> : <AdminLogin onLogin={setSession} />}
    </div>
  );
}

function AdminLogin({ onLogin }: { onLogin: (s: AdminSession) => void }) {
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
      const s = assertAccountLogin(await call<LoginResult>('/api/admin/auth/login', { method: 'POST', body: JSON.stringify({ username: username.trim(), password }) }));
      saveAdminSession(s);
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
        <div className="mb-8 flex flex-col items-center gap-4 text-center">
          <LogoMark size={72} bare className="drop-shadow-[0_0_14px_rgb(255_43_214_/_0.45)]" />
          <Wordmark className="text-xl" />
          <p className="label">Administrator access</p>
        </div>
        <form onSubmit={submit} className="panel space-y-4 p-5">
          <div>
            <label htmlFor="admin-user" className="label mb-2 block">
              Username
            </label>
            <input
              id="admin-user"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={username}
              maxLength={64}
              onChange={(e) => setUsername(e.target.value)}
              className="readout w-full rounded-xl bg-void/80 px-4 py-3 text-ink outline-none ring-1 ring-line focus:ring-2 focus:ring-magenta"
            />
          </div>
          <div>
            <label htmlFor="admin-pw" className="label mb-2 block">
              Password
            </label>
            <input
              id="admin-pw"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="readout w-full rounded-xl bg-void/80 px-4 py-3 text-ink outline-none ring-1 ring-line focus:ring-2 focus:ring-magenta"
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-bad">
              {error}
            </p>
          )}
          <button type="submit" disabled={busy || !username.trim() || !password} className="btn btn-primary w-full">
            {busy ? 'Authenticating…' : 'Sign in'}
          </button>
        </form>
        <p className="mt-5 text-center text-xs text-dim">
          <a href="/" className="underline-offset-2 hover:text-muted hover:underline">
            Back to DownloadPunk
          </a>
        </p>
      </div>
    </main>
  );
}

const NAV: { to: string; label: string; match: (p: string) => boolean }[] = [
  { to: '/', label: 'Overview', match: (p) => p === '/' },
  { to: '/users', label: 'Users', match: (p) => p.startsWith('/users') },
  { to: '/activity', label: 'Download activity', match: (p) => p.startsWith('/activity') },
  { to: '/usage', label: 'Usage & analytics', match: (p) => p.startsWith('/usage') },
  { to: '/audit', label: 'Audit log', match: (p) => p.startsWith('/audit') },
  { to: '/settings', label: 'Settings', match: (p) => p.startsWith('/settings') },
  { to: '/account', label: 'Administrator account', match: (p) => p.startsWith('/account') },
];

function Portal({ session, path, navigate, onEnd }: { session: AdminSession; path: string; navigate: (p: string) => void; onEnd: () => void }) {
  const api = useMemo(() => adminApi(session.token, onEnd), [session.token, onEnd]);
  const [menuOpen, setMenuOpen] = useState(false);
  const logout = useCallback(() => {
    void api.logout().catch(() => undefined);
    onEnd();
  }, [api, onEnd]);
  const ctx = useMemo(() => ({ api, session, path, navigate: (p: string) => (setMenuOpen(false), navigate(p)), logout }), [api, session, path, navigate, logout]);

  // Re-validate on load: a revoked or expired administrator session goes straight back to the login screen.
  useEffect(() => {
    api.session().catch(() => undefined);
  }, [api]);

  const userMatch = /^\/users\/([0-9a-f-]{36})$/.exec(path);
  let page: ReactNode;
  if (path === '/') page = <OverviewPage />;
  else if (path === '/users') page = <UsersPage />;
  else if (userMatch) page = <UserDetailPage key={userMatch[1]} id={userMatch[1]!} />;
  else if (path === '/activity') page = <ActivityPage />;
  else if (path === '/usage') page = <UsagePage />;
  else if (path === '/audit') page = <AuditPage />;
  else if (path === '/settings') page = <SettingsPage />;
  else if (path === '/account') page = <AccountPage />;
  else page = <p className="py-20 text-center text-muted">Page not found.</p>;

  const nav = (
    <nav aria-label="Administrator" className="flex flex-col gap-1">
      {NAV.map((n) => {
        const active = n.match(path);
        return (
          <AdminLink
            key={n.to}
            to={n.to}
            aria-current={active ? 'page' : undefined}
            className={`rounded-lg px-3 py-2 text-sm transition ${active ? 'bg-magenta/15 text-ink ring-1 ring-magenta/60' : 'text-muted hover:bg-white/5 hover:text-ink'}`}
          >
            {n.label}
          </AdminLink>
        );
      })}
      <button type="button" onClick={logout} className="mt-2 rounded-lg px-3 py-2 text-left text-sm text-bad hover:bg-bad/10">
        Logout
      </button>
    </nav>
  );

  return (
    <AdminContext.Provider value={ctx}>
      <div className="lg:grid lg:min-h-dvh lg:grid-cols-[240px_1fr]">
        <aside className="hidden border-r border-line/70 bg-deep/70 p-4 lg:block">
          <div className="sticky top-4">
            <div className="mb-6 flex items-center gap-2.5 px-1">
              <LogoMark size={30} />
              <div>
                <Wordmark className="text-[13px]" />
                <p className="label mt-0.5 text-[9px]">Admin</p>
              </div>
            </div>
            {nav}
            <p className="mt-6 truncate px-3 text-[11px] text-dim">Signed in as {session.user.username}</p>
          </div>
        </aside>

        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-line/70 bg-deep/90 px-4 py-3 backdrop-blur lg:hidden">
          <div className="flex items-center gap-2">
            <LogoMark size={26} />
            <Wordmark className="text-[12px]" />
            <span className="label text-[9px]">Admin</span>
          </div>
          <button type="button" className="btn btn-ghost px-3 py-1.5 text-[0.7rem]" aria-expanded={menuOpen} aria-controls="admin-menu" onClick={() => setMenuOpen((o) => !o)}>
            {menuOpen ? 'Close' : 'Menu'}
          </button>
        </header>
        {menuOpen && (
          <div id="admin-menu" className="border-b border-line/70 bg-deep p-3 lg:hidden">
            {nav}
          </div>
        )}

        <main className="mx-auto w-full max-w-6xl min-w-0 px-4 py-5 sm:px-6 lg:py-8">{page}</main>
      </div>
    </AdminContext.Provider>
  );
}
