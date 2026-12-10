import { useState } from 'react';
import { AdminLink, useAdmin } from '../AdminApp';
import type { AuditItem } from '../adminApi';
import { fmtData, fmtDate } from '../format';
import { DataState, EmptyState, PageHeader, Pagination } from '../ui';
import { useLoad } from '../useLoad';

const ACTION_TEXT: Record<string, string> = {
  'admin.bootstrap': 'First administrator created (bootstrap)',
  'admin.login': 'Administrator signed in',
  'admin.login_failed': 'Failed administrator sign-in',
  'admin.logout': 'Administrator signed out',
  'admin.password_changed': 'Administrator changed own password',
  'user.created': 'Account created',
  'user.username_changed': 'Username changed',
  'user.role_changed': 'Role changed',
  'user.password_reset': 'Password reset',
  'user.disabled': 'Account disabled',
  'user.enabled': 'Account re-enabled',
  'user.deleted': 'Account deleted',
  'user.sessions_revoked': 'Sessions signed out',
  'user.limits_changed': 'Limits changed',
  'settings.changed': 'Settings changed',
};

function detailText(e: AuditItem): string {
  const d = e.details ?? {};
  if (e.action === 'admin.login_failed') return d.reason === 'not-admin' ? 'not an administrator' : d.reason === 'disabled' ? 'account disabled' : 'wrong username or password';
  if (e.action === 'user.role_changed') return `${String(d.from)} → ${String(d.to)}`;
  if (typeof d.sessionsRevoked === 'number') return `${d.sessionsRevoked} session(s) signed out`;
  if (e.action === 'user.limits_changed') {
    const parts = [
      d.dailyDownloads != null && `${d.dailyDownloads}/day`,
      d.monthlyDownloads != null && `${d.monthlyDownloads}/month`,
      d.monthlyTransferBytes != null && `${fmtData(Number(d.monthlyTransferBytes))}/month`,
      d.maxConcurrentJobs != null && `${d.maxConcurrentJobs} at a time`,
    ].filter(Boolean);
    return parts.length ? parts.join(', ') : 'no limits';
  }
  if (e.action === 'settings.changed') return Object.entries(d).map(([k, v]) => `${k}: ${String(v)}`).join(', ');
  if (d.via === 'cli') return 'via command line';
  return '';
}

function Who({ id, name, fallback }: { id: string | null; name: string | null; fallback: string }) {
  if (!id) return <span className="text-dim">{fallback}</span>;
  if (!name) return <span className="text-dim">Deleted user</span>;
  return (
    <AdminLink to={`/users/${id}`} className="text-ink hover:underline">
      {name}
    </AdminLink>
  );
}

export function AuditPage() {
  const { api } = useAdmin();
  const [page, setPage] = useState(1);
  const [state, reload] = useLoad(() => api.audit({ page, pageSize: 50 }), [api, page]);
  return (
    <>
      <PageHeader title="Audit log" subtitle="Administrator actions and administrator sign-ins. Passwords, tokens and secrets are never recorded." />
      <DataState state={state} onRetry={reload}>
        {(d) =>
          d.items.length === 0 ? (
            <EmptyState message="No administrator actions recorded yet." />
          ) : (
            <>
              <div className="panel overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <thead className="text-[11px] text-dim uppercase">
                    <tr className="border-b border-line">
                      <th className="px-3 py-2.5 font-normal">When</th>
                      <th className="px-3 py-2.5 font-normal">Administrator</th>
                      <th className="px-3 py-2.5 font-normal">Action</th>
                      <th className="px-3 py-2.5 font-normal">Account</th>
                      <th className="px-3 py-2.5 font-normal">Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.items.map((e) => (
                      <tr key={e.id} className="border-b border-line/50 last:border-0">
                        <td className="px-3 py-2.5 whitespace-nowrap text-muted">{fmtDate(e.occurredAt)}</td>
                        <td className="px-3 py-2.5">
                          <Who id={e.actorUserId} name={e.actorUsername} fallback="System" />
                        </td>
                        <td className="px-3 py-2.5 text-ink">{ACTION_TEXT[e.action] ?? e.action}</td>
                        <td className="px-3 py-2.5">
                          <Who id={e.targetUserId} name={e.targetUsername} fallback="—" />
                        </td>
                        <td className="px-3 py-2.5 text-xs text-muted">{detailText(e)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />
            </>
          )
        }
      </DataState>
    </>
  );
}
