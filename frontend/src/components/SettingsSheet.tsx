import { useEffect } from 'react';
import { API_BASE, type AccountSummary, type AccountUser } from '../lib/api';
import { formatDataSize } from '../lib/format';
import { isAndroid, isIOS, isSamsungInternet, isStandalone, saveMethod } from '../lib/device';
import { promptInstall, useInstallState } from '../lib/install';
import type { Prefs } from '../lib/storage';
import { IconX } from './icons';

interface Props {
  open: boolean;
  /** The signed-in account (absent in isolated component tests). */
  account?: AccountUser;
  /** The account's own usage and limits from the server (null while loading). */
  summary?: AccountSummary | null;
  prefs: Prefs;
  onChange: (p: Prefs) => void;
  onClearHistory: () => void;
  onLogout: () => void;
  onClose: () => void;
}

export function SettingsSheet({ open, account, summary, prefs, onChange, onClearHistory, onLogout, onClose }: Props) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const install = useInstallState();
  if (!open) return null;
  const ios = isIOS();
  // Auto-download only applies where "Save Video" downloads directly; share-sheet phones never auto-download.
  const showAutoDownload = !ios && saveMethod() === 'download';
  const android = !ios && isAndroid();

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70" onClick={onClose} role="dialog" aria-modal="true" aria-label="Settings">
      <div
        className="panel max-h-dvh w-full max-w-md animate-rise overflow-y-auto overscroll-contain rounded-b-none bg-deep p-5"
        style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 20px)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-display text-sm font-bold tracking-[0.2em] uppercase">Settings</h2>
          <button type="button" onClick={onClose} className="grid size-10 place-items-center rounded-xl text-muted active:bg-white/5" aria-label="Close settings">
            <IconX />
          </button>
        </div>

        {account && <AccountSection account={account} summary={summary ?? null} />}

        <div className="space-y-1">
          {showAutoDownload && (
            <Toggle
              label="Auto-download"
              hint="Start the download as soon as the video is ready."
              checked={prefs.autoDownload}
              onChange={(v) => onChange({ ...prefs, autoDownload: v })}
            />
          )}
          <Toggle
            label="Instant share sheet"
            hint={`Pre-load videos up to ${prefs.prepareShareMaxMb} MB so “Save Video” opens the share sheet in one tap. Larger videos load when you ask.`}
            checked={prefs.prepareShare}
            onChange={(v) => onChange({ ...prefs, prepareShare: v })}
          />
          {prefs.prepareShare && (
            <label className="flex items-center justify-between gap-3 py-2">
              <span className="text-sm text-muted">Pre-load limit</span>
              <select
                value={prefs.prepareShareMaxMb}
                onChange={(e) => onChange({ ...prefs, prepareShareMaxMb: Number(e.target.value) })}
                className="readout rounded-lg bg-void px-3 py-2 text-ink ring-1 ring-line"
              >
                {[50, 100, 150, 250, 400].map((mb) => (
                  <option key={mb} value={mb}>
                    {mb} MB
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {android && <AndroidInstall state={install} />}

        <div className="mt-4 grid grid-cols-2 gap-2">
          <button type="button" onClick={onClearHistory} className="btn btn-ghost text-[0.72rem]">
            Clear history
          </button>
          <button type="button" onClick={onLogout} className="btn btn-ghost text-[0.72rem] text-bad">
            Sign out
          </button>
        </div>

        <dl className="readout mt-5 space-y-1 text-[11px] text-dim">
          <div className="flex justify-between gap-4">
            <dt>API</dt>
            <dd className="truncate">{API_BASE ? new URL(API_BASE).host : 'not configured'}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt>Mode</dt>
            <dd>{isStandalone() ? 'Installed app' : 'Browser'}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt>Build</dt>
            <dd>{__APP_VERSION__}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

/** Who is signed in, what this account has used, and any limits the administrator set. */
function AccountSection({ account, summary }: { account: AccountUser; summary: AccountSummary | null }) {
  const limits = summary?.limits;
  const limitText = limits
    ? [
        limits.dailyDownloads !== null && `${limits.dailyDownloads} videos per day`,
        limits.monthlyDownloads !== null && `${limits.monthlyDownloads} videos per month`,
        limits.monthlyTransferBytes !== null && `${formatDataSize(limits.monthlyTransferBytes)} per month`,
        limits.maxConcurrentJobs !== null && `${limits.maxConcurrentJobs} at a time`,
      ].filter(Boolean)
    : [];
  return (
    <section className="mb-4 rounded-xl bg-void/60 p-3 ring-1 ring-line" aria-label="Account">
      <div className="flex items-center justify-between gap-3">
        <span className="label">Account</span>
        <span className="readout truncate text-sm text-ink">{account.username}</span>
      </div>
      {summary ? (
        <dl className="readout mt-2 grid grid-cols-3 gap-2 text-center text-[11px] text-dim">
          <div>
            <dd className="text-sm text-ink">{summary.usage.downloadsToday}</dd>
            <dt>today</dt>
          </div>
          <div>
            <dd className="text-sm text-ink">{summary.usage.downloadsThisMonth}</dd>
            <dt>this month</dt>
          </div>
          <div>
            <dd className="text-sm text-ink">{formatDataSize(summary.usage.bytesThisMonth)}</dd>
            <dt>data this month</dt>
          </div>
        </dl>
      ) : (
        <p className="mt-2 text-xs text-dim">Loading usage…</p>
      )}
      {limitText.length > 0 && <p className="mt-2 text-xs text-muted">Limits: {limitText.join(' · ')}</p>}
      <p className="mt-2 text-[11px] leading-relaxed text-dim">Your administrator can see your account’s usage (downloads, platforms and data volumes). Video links and titles are not stored.</p>
    </section>
  );
}

/**
 * Android only. Uses the browser's own install dialog when it offers one; otherwise shows where the browser keeps
 * its install option. Hidden once DownloadPunk runs as an installed app.
 */
function AndroidInstall({ state }: { state: ReturnType<typeof useInstallState> }) {
  if (state === 'installed' || isStandalone()) return null;
  if (state === 'available') {
    return (
      <button type="button" onClick={() => void promptInstall()} className="btn btn-ghost mt-3 w-full text-[0.72rem]">
        Install app
      </button>
    );
  }
  return (
    <p className="mt-3 text-xs leading-relaxed text-dim">
      <span className="text-muted">Install app: </span>
      {isSamsungInternet()
        ? 'tap the menu (☰), then Add page to › Home screen. If an install icon appears in the address bar, you can tap that instead.'
        : 'in Chrome, tap the menu (⋮), then Install app or Add to Home screen › Install.'}
    </p>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 py-2">
      <span>
        <span className="block text-sm text-ink">{label}</span>
        <span className="block text-xs leading-relaxed text-dim">{hint}</span>
      </span>
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span
        aria-hidden="true"
        className="relative mt-1 h-7 w-12 shrink-0 rounded-full bg-void ring-1 ring-line transition peer-checked:bg-magenta/30 peer-checked:ring-magenta after:absolute after:left-1 after:top-1 after:size-5 after:rounded-full after:bg-muted after:transition peer-checked:after:translate-x-5 peer-checked:after:bg-magenta"
      />
    </label>
  );
}
