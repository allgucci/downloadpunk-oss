import { useState, type FormEvent } from 'react';
import { AdminLink, useAdmin } from '../AdminApp';
import type { AdminUserDetail, Limits, Platform, RangeQuery, SeriesPoint } from '../adminApi';
import { HBarList, TimeBars } from '../charts';
import { bucketLabeler, errorMessage, fmtData, fmtDate, fmtDurationMs, fmtInt, fmtPct, fmtUsd, inputClass, PLATFORM_COLOR, PLATFORM_LABEL, PLATFORM_ORDER, rangeText, SERIES_COLOR, STATUS_COLOR } from '../format';
import { Card, ConfirmDialog, DataState, ErrorState, Field, Modal, PageHeader, RangePicker, Stat, StatusBadge } from '../ui';
import { useLoad } from '../useLoad';
import { ActivityBrowser } from './ActivityPage';

type Dialog = null | 'rename' | 'password' | 'disable' | 'enable' | 'revoke' | 'delete' | 'promote' | 'demote';

export function UserDetailPage({ id }: { id: string }) {
  const { api, session, navigate } = useAdmin();
  const [state, reload] = useLoad(() => api.user(id), [api, id]);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const close = () => setDialog(null);

  return (
    <>
      <p className="mb-3 text-xs">
        <AdminLink to="/users" className="text-muted hover:text-ink">
          ← Users
        </AdminLink>
      </p>
      <DataState state={state} onRetry={reload}>
        {({ user }) => {
          const self = user.id === session.user.id;
          return (
            <>
              <PageHeader
                title={user.username}
                subtitle={
                  <span className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={user.status} />
                    {user.role === 'admin' && <StatusBadge status="admin" />}
                    {self && <span className="text-xs text-dim">(you)</span>}
                  </span>
                }
              />
              {notice && (
                <p role="status" className="mb-4 rounded-xl bg-ok/10 px-4 py-2 text-sm text-ok ring-1 ring-ok/40">
                  {notice}
                </p>
              )}
              <div className="grid gap-4 lg:grid-cols-3">
                <Card title="Account" className="lg:col-span-1">
                  <dl className="space-y-2 text-sm">
                    <Row label="Registered" value={fmtDate(user.createdAt)} />
                    <Row label="Last login" value={fmtDate(user.lastLoginAt)} />
                    <Row label="Last download activity" value={fmtDate(user.lastDownloadActivityAt)} />
                    <Row label="Active sessions" value={fmtInt(user.activeSessions)} />
                    <Row label="Downloads (lifetime)" value={fmtInt(user.stats.lifetimeDownloads)} />
                    <Row label="Downloads (this month)" value={fmtInt(user.stats.monthlyDownloads)} />
                    <Row label="Data (this month)" value={fmtData(user.stats.monthlyBytesSent)} />
                    <Row label="Data (lifetime)" value={fmtData(user.stats.lifetimeBytesSent)} />
                  </dl>
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <ActionButton onClick={() => setDialog('rename')}>Change username</ActionButton>
                    <ActionButton onClick={() => setDialog('password')}>Reset password</ActionButton>
                    <ActionButton onClick={() => setDialog('revoke')}>Sign out everywhere</ActionButton>
                    {user.status === 'active' ? (
                      <ActionButton onClick={() => setDialog('disable')} disabled={self} danger>
                        Disable
                      </ActionButton>
                    ) : (
                      <ActionButton onClick={() => setDialog('enable')}>Re-enable</ActionButton>
                    )}
                    {user.role === 'user' ? (
                      <ActionButton onClick={() => setDialog('promote')}>Make administrator</ActionButton>
                    ) : (
                      <ActionButton onClick={() => setDialog('demote')} disabled={self}>
                        Remove administrator
                      </ActionButton>
                    )}
                    <ActionButton onClick={() => setDialog('delete')} disabled={self} danger>
                      Delete account
                    </ActionButton>
                  </div>
                  {self && <p className="mt-2 text-[11px] text-dim">You cannot disable, demote or delete your own account.</p>}
                </Card>
                <LimitsCard user={user} onSaved={() => (setNotice('Limits saved.'), reload())} />
              </div>

              <UserAnalytics id={user.id} />

              <Card title="Recent activity" className="mt-4">
                <ActivityBrowser userId={user.id} initialRange={{ range: 'all' }} />
              </Card>

              {dialog === 'rename' && <RenameDialog user={user} onClose={close} onDone={() => (setNotice('Username changed.'), reload())} />}
              {dialog === 'password' && <PasswordDialog user={user} onClose={close} onDone={() => (setNotice('Password reset. All of this user’s sessions were signed out.'), reload())} />}
              {dialog === 'disable' && (
                <ConfirmDialog
                  title="Disable account"
                  danger
                  confirmLabel="Disable"
                  message={<>Disable <b className="text-ink">{user.username}</b>? They are signed out immediately, running downloads are cancelled and existing download links stop working. You can re-enable the account later.</>}
                  onConfirm={async () => {
                    await api.setStatus(user.id, 'disabled');
                    setNotice('Account disabled.');
                    reload();
                  }}
                  onClose={close}
                />
              )}
              {dialog === 'enable' && (
                <ConfirmDialog
                  title="Re-enable account"
                  confirmLabel="Re-enable"
                  message={<>Allow <b className="text-ink">{user.username}</b> to sign in again?</>}
                  onConfirm={async () => {
                    await api.setStatus(user.id, 'active');
                    setNotice('Account re-enabled.');
                    reload();
                  }}
                  onClose={close}
                />
              )}
              {dialog === 'revoke' && (
                <ConfirmDialog
                  title="Sign out everywhere"
                  confirmLabel="Sign out"
                  message={<>End every active session of <b className="text-ink">{user.username}</b>{self ? ' except this one' : ''}? Their download links stop working too.</>}
                  onConfirm={async () => {
                    const r = await api.revokeSessions(user.id);
                    setNotice(`${r.revoked} session${r.revoked === 1 ? '' : 's'} signed out.`);
                    reload();
                  }}
                  onClose={close}
                />
              )}
              {(dialog === 'promote' || dialog === 'demote') && (
                <ConfirmDialog
                  title={dialog === 'promote' ? 'Make administrator' : 'Remove administrator'}
                  confirmLabel={dialog === 'promote' ? 'Make administrator' : 'Remove'}
                  danger={dialog === 'promote'}
                  message={
                    dialog === 'promote' ? (
                      <>Give <b className="text-ink">{user.username}</b> full administrator access, including managing every account and viewing all statistics? Their current sessions are signed out.</>
                    ) : (
                      <>Make <b className="text-ink">{user.username}</b> a standard user? Their current sessions are signed out. The last active administrator can never be removed.</>
                    )
                  }
                  onConfirm={async () => {
                    await api.updateUser(user.id, { role: dialog === 'promote' ? 'admin' : 'user' });
                    setNotice('Role changed.');
                    reload();
                  }}
                  onClose={close}
                />
              )}
              {dialog === 'delete' && <DeleteDialog user={user} onClose={close} onDone={() => navigate('/users')} />}
            </>
          );
        }}
      </DataState>
    </>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className="readout text-right text-ink">{value}</dd>
    </div>
  );
}

function ActionButton({ children, onClick, disabled, danger }: { children: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={`btn btn-ghost px-2 py-2 text-[0.66rem] ${danger ? 'text-bad' : ''}`}>
      {children}
    </button>
  );
}

function RenameDialog({ user, onClose, onDone }: { user: AdminUserDetail; onClose: () => void; onDone: () => void }) {
  const { api } = useAdmin();
  const [username, setUsername] = useState(user.username);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.updateUser(user.id, { username: username.trim() });
      onDone();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }
  return (
    <Modal title="Change username" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="New username" hint="The user signs in with the new name from now on. History stays with the account.">
          <input autoFocus autoCapitalize="none" spellCheck={false} maxLength={32} value={username} onChange={(e) => setUsername(e.target.value)} className={inputClass} />
        </Field>
        {error && <ErrorState message={error} compact />}
        <DialogButtons onClose={onClose} busy={busy} label="Save" disabled={!username.trim() || username.trim() === user.username} />
      </form>
    </Modal>
  );
}

function PasswordDialog({ user, onClose, onDone }: { user: AdminUserDetail; onClose: () => void; onDone: () => void }) {
  const { api } = useAdmin();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.resetPassword(user.id, password);
      setPassword('');
      onDone();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }
  return (
    <Modal title="Reset password" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label={`New password for ${user.username}`} hint="At least 12 characters. All of the user’s sessions and download links end immediately.">
          <input autoFocus type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
        </Field>
        {error && <ErrorState message={error} compact />}
        <DialogButtons onClose={onClose} busy={busy} label="Reset password" disabled={password.length < 12} danger />
      </form>
    </Modal>
  );
}

function DeleteDialog({ user, onClose, onDone }: { user: AdminUserDetail; onClose: () => void; onDone: () => void }) {
  const { api } = useAdmin();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Delete account" onClose={busy ? () => undefined : onClose}>
      <div className="space-y-3 text-sm leading-relaxed text-muted">
        <p>
          This permanently deletes <b className="text-ink">{user.username}</b>: the username, password and sessions are removed and they are signed out at once.
        </p>
        <p>Their past usage stays in the totals as an anonymous “Deleted user”. A new account with the same name starts with an empty history.</p>
        <Field label={`Type ${user.username} to confirm`}>
          <input autoCapitalize="none" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} className={inputClass} />
        </Field>
      </div>
      {error && <ErrorState message={error} compact />}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="btn btn-ghost px-4 py-2 text-[0.72rem]" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="btn bg-bad/20 px-4 py-2 text-[0.72rem] text-bad ring-1 ring-bad"
          disabled={busy || typed !== user.username}
          onClick={async () => {
            setBusy(true);
            try {
              await api.deleteUser(user.id);
              onDone();
            } catch (err) {
              setError(errorMessage(err));
              setBusy(false);
            }
          }}
        >
          {busy ? 'Deleting…' : 'Delete permanently'}
        </button>
      </div>
    </Modal>
  );
}

function DialogButtons({ onClose, busy, label, disabled, danger }: { onClose: () => void; busy: boolean; label: string; disabled?: boolean; danger?: boolean }) {
  return (
    <div className="flex justify-end gap-2">
      <button type="button" className="btn btn-ghost px-4 py-2 text-[0.72rem]" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button type="submit" className={`btn px-4 py-2 text-[0.72rem] ${danger ? 'bg-bad/20 text-bad ring-1 ring-bad' : 'btn-primary'}`} disabled={busy || disabled}>
        {busy ? 'Working…' : label}
      </button>
    </div>
  );
}

const GB = 1_000_000_000;

function LimitsCard({ user, onSaved }: { user: AdminUserDetail; onSaved: () => void }) {
  const { api } = useAdmin();
  const toStr = (v: number | null, div = 1) => (v === null ? '' : String(Number((v / div).toFixed(3))));
  const [daily, setDaily] = useState(toStr(user.limits.dailyDownloads));
  const [monthly, setMonthly] = useState(toStr(user.limits.monthlyDownloads));
  const [gb, setGb] = useState(toStr(user.limits.monthlyTransferBytes, GB));
  const [concurrent, setConcurrent] = useState(toStr(user.limits.maxConcurrentJobs));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const parseInt = (s: string) => (s.trim() === '' ? null : Number(s));
  async function save(limits: Limits) {
    setBusy(true);
    setError(null);
    try {
      await api.setLimits(user.id, limits);
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Limits" className="lg:col-span-2">
      <p className="mb-3 text-xs leading-relaxed text-dim">
        Leave a field empty for no limit. By default accounts have no extra limits; the application-wide protections (concurrent jobs, queue length, file size, timeouts, rate limits) always apply. Daily and monthly limits follow the reporting time zone in Settings.
      </p>
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          const g = gb.trim() === '' ? null : Math.round(Number(gb) * GB);
          void save({ dailyDownloads: parseInt(daily), monthlyDownloads: parseInt(monthly), monthlyTransferBytes: g, maxConcurrentJobs: parseInt(concurrent) });
        }}
      >
        <Field label="Successful downloads per day">
          <input inputMode="numeric" type="number" min={1} step={1} value={daily} onChange={(e) => setDaily(e.target.value)} className={inputClass} placeholder="No limit" />
        </Field>
        <Field label="Successful downloads per month">
          <input inputMode="numeric" type="number" min={1} step={1} value={monthly} onChange={(e) => setMonthly(e.target.value)} className={inputClass} placeholder="No limit" />
        </Field>
        <Field label="Video data per month (GB)" hint="1 GB = 1,000,000,000 bytes">
          <input inputMode="decimal" type="number" min={0.001} step="any" value={gb} onChange={(e) => setGb(e.target.value)} className={inputClass} placeholder="No limit" />
        </Field>
        <Field label="Videos at the same time">
          <input inputMode="numeric" type="number" min={1} max={20} step={1} value={concurrent} onChange={(e) => setConcurrent(e.target.value)} className={inputClass} placeholder="No limit" />
        </Field>
        {error && (
          <div className="sm:col-span-2">
            <ErrorState message={error} compact />
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
          <button
            type="button"
            className="btn btn-ghost px-4 py-2 text-[0.72rem]"
            disabled={busy}
            onClick={() => {
              setDaily('');
              setMonthly('');
              setGb('');
              setConcurrent('');
              void save({ dailyDownloads: null, monthlyDownloads: null, monthlyTransferBytes: null, maxConcurrentJobs: null });
            }}
          >
            Remove all limits
          </button>
          <button type="submit" className="btn btn-primary px-4 py-2 text-[0.72rem]" disabled={busy}>
            {busy ? 'Saving…' : 'Save limits'}
          </button>
        </div>
      </form>
    </Card>
  );
}

function UserAnalytics({ id }: { id: string }) {
  const { api } = useAdmin();
  const [range, setRange] = useState<RangeQuery>({ range: '30d' });
  const [platform, setPlatform] = useState<Platform | ''>('');
  const [state, reload] = useLoad(() => api.userAnalytics(id, range, platform), [api, id, range.range, range.from, range.to, platform]);

  return (
    <section className="mt-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-sm font-bold tracking-[0.14em] uppercase">Statistics</h2>
        <div className="flex flex-wrap items-center gap-2">
          <RangePicker value={range} onChange={setRange} />
          <select aria-label="Platform" value={platform} onChange={(e) => setPlatform(e.target.value as Platform | '')} className={`${inputClass} w-auto`}>
            <option value="">All platforms</option>
            {PLATFORM_ORDER.map((p) => (
              <option key={p} value={p}>
                {PLATFORM_LABEL[p]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <DataState state={state} onRetry={reload}>
        {(d) => (
          <div className="space-y-4">
            <p className="text-xs text-dim">
              {rangeText(d.range)}
              {d.platform ? ` · ${PLATFORM_LABEL[d.platform]} only` : ''}
            </p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Successful" value={fmtInt(d.jobs.succeeded)} />
              <Stat label="Failed" value={fmtInt(d.jobs.failed)} tone={d.jobs.failed ? 'bad' : undefined} hint={`Success rate ${fmtPct(d.jobs.successRate)}`} />
              <Stat label="Video data generated" value={fmtData(d.jobs.outputBytes)} />
              <Stat label="Data delivered" value={fmtData(d.transfers.bytesSent)} hint={`${fmtInt(d.transfers.deliveries)} delivered · ${fmtInt(d.transfers.repeatDeliveries)} repeated`} />
              <Stat label="Est. egress cost" value={fmtUsd(d.estimatedEgressCostUsd)} hint="Estimate, video payload only" />
              <Stat label="Average video size" value={fmtData(d.jobs.averageOutputBytes)} />
              <Stat label="Processing time" value={fmtDurationMs(d.jobs.processingMs)} hint="Wall-clock, not billed CPU" />
              <Stat label="Today / this month" value={`${fmtInt(d.downloadsToday)} / ${fmtInt(d.downloadsThisMonth)}`} />
            </div>
            <div className="grid gap-4 lg:grid-cols-3">
              <Card title="Downloads by platform">
                <HBarList
                  format={(v) => fmtInt(v)}
                  rows={d.byPlatform.map((p) => ({ key: p.platform, label: PLATFORM_LABEL[p.platform], value: p.succeeded, color: PLATFORM_COLOR[p.platform], detail: p.failed ? `${fmtInt(p.failed)} failed` : undefined }))}
                />
              </Card>
              <Card title="Daily activity" className="lg:col-span-2">
                <TimeBars<SeriesPoint>
                  title="Daily successful and failed downloads"
                  points={d.daily.points}
                  bucketLabel={bucketLabeler('day')}
                  integer
                    format={(v) => fmtInt(Math.round(v))}
                  series={[
                    { key: 'succeeded', label: 'Succeeded', color: STATUS_COLOR.succeeded, value: (p) => p.succeeded },
                    { key: 'failed', label: 'Failed', color: STATUS_COLOR.failed, value: (p) => p.failed },
                  ]}
                />
              </Card>
              <Card title="Monthly downloads (12 months)" className="lg:col-span-2">
                <TimeBars<SeriesPoint>
                  title="Monthly successful and failed downloads"
                  points={d.monthly.points}
                  bucketLabel={bucketLabeler('month')}
                  integer
                    format={(v) => fmtInt(Math.round(v))}
                  series={[
                    { key: 'succeeded', label: 'Succeeded', color: STATUS_COLOR.succeeded, value: (p) => p.succeeded },
                    { key: 'failed', label: 'Failed', color: STATUS_COLOR.failed, value: (p) => p.failed },
                  ]}
                />
              </Card>
              <Card title="Monthly data delivered">
                <TimeBars<SeriesPoint>
                  title="Monthly video data delivered"
                  points={d.monthly.points}
                  bucketLabel={bucketLabeler('month')}
                  format={fmtData}
                  height={160}
                  series={[{ key: 'bytes', label: 'Data delivered', color: SERIES_COLOR, value: (p) => p.bytesSent }]}
                />
              </Card>
            </div>
          </div>
        )}
      </DataState>
    </section>
  );
}
