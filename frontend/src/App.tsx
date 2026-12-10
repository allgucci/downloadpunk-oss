import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { HistoryList } from './components/HistoryList';
import { IconSettings, LogoMark, Wordmark } from './components/icons';
import { JobPanel } from './components/JobPanel';
import { LoginScreen } from './components/LoginScreen';
import { PasteCard } from './components/PasteCard';
import { SettingsSheet } from './components/SettingsSheet';
import { useJobRunner } from './hooks/useJobRunner';
import { api, ApiError, type AccountSummary } from './lib/api';
import {
  addHistory,
  claimLegacyHistory,
  clearHistory,
  clearSession,
  loadHistory,
  loadPrefs,
  loadSession,
  removeHistory,
  savePrefs,
  saveSession,
  type HistoryItem,
  type Prefs,
  type StoredSession,
} from './lib/storage';

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="cyber-bg relative min-h-dvh overflow-x-hidden">
      <div className="cyber-grid pointer-events-none absolute inset-x-0 top-0 h-[60dvh]" aria-hidden="true" />
      <div className="relative">{children}</div>
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState<StoredSession | null>(loadSession);
  const logout = useCallback(() => {
    // Revoke the session on the server too (best effort: the local copy is removed either way).
    const token = loadSession()?.token;
    if (token) void api.logout(token).catch(() => undefined);
    clearSession();
    setSession(null);
  }, []);
  // Used when the server has already ended the session (401): nothing left to revoke.
  const dropSession = useCallback(() => {
    clearSession();
    setSession(null);
  }, []);

  return (
    <Shell>
      {session ? <Main key={session.user.id} session={session} onLogout={logout} onExpired={dropSession} onSession={setSession} /> : <LoginScreen onLogin={setSession} />}
    </Shell>
  );
}

/**
 * Reads a link handed over by an iOS Shortcut / bookmarklet (https://app/?url=<link>) or by the Android share
 * sheet (manifest share_target: apps usually put the link, often with a caption, in `text` and leave `url` empty).
 */
function takeLaunchUrl(): string | undefined {
  const params = new URLSearchParams(window.location.search);
  const v = params.get('url') || params.get('text') || undefined;
  if (v || params.has('title')) window.history.replaceState(null, '', window.location.pathname);
  return v;
}

function Main({
  session,
  onLogout,
  onExpired,
  onSession,
}: {
  session: StoredSession;
  onLogout: () => void;
  onExpired: () => void;
  onSession: (s: StoredSession) => void;
}) {
  const userId = session.user.id;
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [history, setHistory] = useState<HistoryItem[]>(() => {
    claimLegacyHistory(session.user);
    return loadHistory(userId);
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [summary, setSummary] = useState<AccountSummary | null>(null);
  const [launchUrl] = useState(takeLaunchUrl);
  const panelRef = useRef<HTMLDivElement>(null);

  const { state, submit, reset } = useJobRunner({
    token: session.token,
    onUnauthorized: onExpired,
    onFinished: (job, input) => {
      setHistory(
        addHistory(userId, {
          key: input.key,
          url: input.url,
          platform: job.platform,
          title: job.title,
          status: job.status === 'ready' ? 'ready' : 'failed',
          width: job.result?.width,
          height: job.result?.height,
          sizeBytes: job.result?.sizeBytes,
          error: job.error?.message,
          at: Date.now(),
        }),
      );
    },
  });

  // Validate the stored session once; an expired/rotated secret sends the user back to the login screen.
  useEffect(() => {
    api
      .session(session.token)
      .then((r) => {
        // Pick up a username the administrator changed.
        if (r.user && r.user.username !== session.user.username) {
          const next = { ...session, user: r.user };
          saveSession(next);
          onSession(next);
        }
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) onExpired();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.token, onExpired]);

  // Account usage for the Settings sheet, refreshed each time it opens.
  useEffect(() => {
    if (!settingsOpen) return;
    let live = true;
    api
      .me(session.token)
      .then((s) => live && setSummary(s))
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) onExpired();
      });
    return () => {
      live = false;
    };
  }, [settingsOpen, session.token, onExpired]);

  // Launch parameter (StrictMode double-invocation is absorbed by the submission guard).
  useEffect(() => {
    if (launchUrl) submit(launchUrl);
  }, [launchUrl, submit]);

  // Bring the result into view when it becomes ready.
  const status = state.job?.status;
  useEffect(() => {
    if (status === 'ready' || status === 'failed') panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [status]);

  const busy = state.submitting || Boolean(status && !['ready', 'failed', 'expired'].includes(status));

  return (
    <div className="safe-page mx-auto flex min-h-dvh w-full max-w-md flex-col gap-4">
      <header className="flex items-center justify-between pt-1">
        <div className="flex items-center gap-2.5">
          <LogoMark size={34} />
          <Wordmark className="text-[15px]" />
        </div>
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="grid size-11 place-items-center rounded-xl text-muted ring-1 ring-line active:bg-white/5"
          aria-label="Settings"
        >
          <IconSettings />
        </button>
      </header>

      <PasteCard busy={busy} onSubmit={submit} externalValue={launchUrl} />

      <div ref={panelRef} className="scroll-mt-4">
        <JobPanel
          state={state}
          prefs={prefs}
          onRetry={() => state.input && submit(state.input.url, { force: true })}
          onNew={() => {
            reset();
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
        />
      </div>

      <HistoryList items={history} onOpen={(h) => submit(h.url, { force: true })} onRemove={(h) => setHistory(removeHistory(userId, h.key))} />

      <footer className="mt-auto pt-6 text-center text-[10px] leading-relaxed text-dim">
        For public videos you have the right to save. Private content is never accessed.
      </footer>

      <SettingsSheet
        open={settingsOpen}
        account={session.user}
        summary={summary}
        prefs={prefs}
        onChange={(p) => {
          setPrefs(p);
          savePrefs(p);
        }}
        onClearHistory={() => {
          clearHistory(userId);
          setHistory([]);
        }}
        onLogout={onLogout}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
