import { useState, type FormEvent } from 'react';
import { AdminLink, useAdmin } from '../AdminApp';
import { errorMessage, fmtDate, inputClass } from '../format';
import { Card, ErrorState, Field, PageHeader } from '../ui';

export function AccountPage() {
  const { api, session, logout } = useAdmin();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== repeat) {
      setError('The new passwords do not match.');
      return;
    }
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      await api.changePassword(current, next);
      setCurrent('');
      setNext('');
      setRepeat('');
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Administrator account" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Signed in">
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Username</dt>
              <dd className="readout text-ink">{session.user.username}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted">This session ends</dt>
              <dd className="readout text-ink">{fmtDate(new Date(session.expiresAt).toISOString())}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs leading-relaxed text-dim">
            Portal sessions are separate from the downloader app and end when this tab closes or after 12 hours. Your statistics and limits are on{' '}
            <AdminLink to={`/users/${session.user.id}`} className="text-cyan hover:underline">
              your user page
            </AdminLink>
            .
          </p>
          <button type="button" className="btn btn-ghost mt-4 px-4 py-2 text-[0.72rem] text-bad" onClick={logout}>
            Logout
          </button>
        </Card>
        <Card title="Change password">
          <form onSubmit={submit} className="space-y-4">
            <Field label="Current password">
              <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={inputClass} />
            </Field>
            <Field label="New password" hint="At least 12 characters. Your other sessions (including the downloader app) are signed out.">
              <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={inputClass} />
            </Field>
            <Field label="Repeat new password">
              <input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} className={inputClass} />
            </Field>
            {error && <ErrorState message={error} compact />}
            {done && (
              <p role="status" className="text-sm text-ok">
                Password changed. Other sessions were signed out.
              </p>
            )}
            <div className="flex justify-end">
              <button type="submit" className="btn btn-primary px-4 py-2 text-[0.72rem]" disabled={busy || !current || next.length < 12}>
                {busy ? 'Saving…' : 'Change password'}
              </button>
            </div>
          </form>
        </Card>
      </div>
    </>
  );
}
