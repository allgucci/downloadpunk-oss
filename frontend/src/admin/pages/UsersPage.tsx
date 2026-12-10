import { useEffect, useState, type FormEvent } from 'react';
import { AdminLink, useAdmin } from '../AdminApp';
import { errorMessage, fmtData, fmtDate, fmtInt, inputClass } from '../format';
import { DataState, EmptyState, ErrorState, Field, Modal, PageHeader, Pagination, StatusBadge } from '../ui';
import { useLoad } from '../useLoad';

export function UsersPage() {
  const { api, navigate } = useAdmin();
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'all' | 'active' | 'disabled'>('all');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);

  // Debounced search.
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(query.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  const [state, reload] = useLoad(() => api.users({ q, status, page, pageSize: 25 }), [api, q, status, page]);

  return (
    <>
      <PageHeader
        title="Users"
        subtitle="Accounts are created by administrators only. There is no public registration."
        actions={
          <button type="button" className="btn btn-primary px-4 py-2 text-[0.72rem]" onClick={() => setCreating(true)}>
            Create user
          </button>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input type="search" placeholder="Search usernames" aria-label="Search usernames" value={query} onChange={(e) => setQuery(e.target.value)} className={`${inputClass} max-w-xs`} />
        <div className="flex gap-1 rounded-xl bg-void/70 p-1 ring-1 ring-line" role="group" aria-label="Status filter">
          {(['all', 'active', 'disabled'] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={status === s}
              onClick={() => {
                setStatus(s);
                setPage(1);
              }}
              className={`rounded-lg px-3 py-1.5 text-xs capitalize ${status === s ? 'bg-magenta/20 text-ink ring-1 ring-magenta' : 'text-muted hover:text-ink'}`}
            >
              {s}
            </button>
          ))}
        </div>
      </div>
      <DataState state={state} onRetry={reload}>
        {(d) =>
          d.users.length === 0 ? (
            <EmptyState message={q || status !== 'all' ? 'No users match these filters.' : 'No users yet.'} />
          ) : (
            <>
              {/* Desktop table */}
              <div className="panel hidden overflow-x-auto md:block">
                <table className="w-full min-w-[900px] text-left text-sm">
                  <thead className="text-[11px] text-dim uppercase">
                    <tr className="border-b border-line">
                      <th className="px-3 py-2.5 font-normal">Username</th>
                      <th className="px-3 py-2.5 font-normal">Status</th>
                      <th className="px-3 py-2.5 font-normal">Registered</th>
                      <th className="px-3 py-2.5 font-normal">Last login</th>
                      <th className="px-3 py-2.5 font-normal">Last download</th>
                      <th className="px-3 py-2.5 text-right font-normal">Downloads (life / month)</th>
                      <th className="px-3 py-2.5 text-right font-normal">Data (month / life)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.users.map((u) => (
                      <tr key={u.id} className="cursor-pointer border-b border-line/50 last:border-0 hover:bg-white/[0.03]" onClick={() => navigate(`/users/${u.id}`)}>
                        <td className="px-3 py-2.5">
                          <AdminLink to={`/users/${u.id}`} className="font-medium text-ink hover:underline">
                            {u.username}
                          </AdminLink>
                          {u.role === 'admin' && (
                            <span className="ml-2">
                              <StatusBadge status="admin" />
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <StatusBadge status={u.status} />
                        </td>
                        <td className="px-3 py-2.5 text-muted">{fmtDate(u.createdAt, false)}</td>
                        <td className="px-3 py-2.5 text-muted">{fmtDate(u.lastLoginAt)}</td>
                        <td className="px-3 py-2.5 text-muted">{fmtDate(u.lastDownloadActivityAt)}</td>
                        <td className="readout px-3 py-2.5 text-right text-ink">
                          {fmtInt(u.stats.lifetimeDownloads)} <span className="text-dim">/ {fmtInt(u.stats.monthlyDownloads)}</span>
                        </td>
                        <td className="readout px-3 py-2.5 text-right text-ink">
                          {fmtData(u.stats.monthlyBytesSent)} <span className="text-dim">/ {fmtData(u.stats.lifetimeBytesSent)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {/* Mobile cards */}
              <ul className="space-y-2 md:hidden">
                {d.users.map((u) => (
                  <li key={u.id}>
                    <AdminLink to={`/users/${u.id}`} className="panel block p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-ink">{u.username}</span>
                        <span className="flex shrink-0 gap-1">
                          {u.role === 'admin' && <StatusBadge status="admin" />}
                          <StatusBadge status={u.status} />
                        </span>
                      </div>
                      <dl className="readout mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-dim">
                        <dt>Downloads</dt>
                        <dd className="text-right text-muted">
                          {fmtInt(u.stats.lifetimeDownloads)} life · {fmtInt(u.stats.monthlyDownloads)} month
                        </dd>
                        <dt>Data</dt>
                        <dd className="text-right text-muted">
                          {fmtData(u.stats.monthlyBytesSent)} month · {fmtData(u.stats.lifetimeBytesSent)} life
                        </dd>
                        <dt>Last login</dt>
                        <dd className="text-right text-muted">{fmtDate(u.lastLoginAt)}</dd>
                        <dt>Last download</dt>
                        <dd className="text-right text-muted">{fmtDate(u.lastDownloadActivityAt)}</dd>
                      </dl>
                    </AdminLink>
                  </li>
                ))}
              </ul>
              <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />
            </>
          )
        }
      </DataState>
      {creating && (
        <CreateUserDialog
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            reload();
            navigate(`/users/${id}`);
          }}
        />
      )}
    </>
  );
}

function CreateUserDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { api } = useAdmin();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { user } = await api.createUser(username.trim(), password);
      setPassword('');
      onCreated(user.id);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="Create user" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Username" hint="3–32 characters: letters, numbers, dots, dashes, underscores. Not case-sensitive.">
          <input autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={32} value={username} onChange={(e) => setUsername(e.target.value)} className={inputClass} />
        </Field>
        <Field label="Initial password" hint="At least 12 characters. Share it with the user privately.">
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
        </Field>
        <p className="text-xs text-dim">New accounts are standard users with no extra limits. You can set limits on the user’s page.</p>
        {error && <ErrorState message={error} compact />}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-ghost px-4 py-2 text-[0.72rem]" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary px-4 py-2 text-[0.72rem]" disabled={busy || !username.trim() || password.length < 12}>
            {busy ? 'Creating…' : 'Create user'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
