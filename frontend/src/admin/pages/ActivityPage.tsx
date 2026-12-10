import { useState } from 'react';
import { AdminLink, useAdmin } from '../AdminApp';
import type { ActivityItem, Platform, RangeQuery } from '../adminApi';
import { fmtData, fmtDate, fmtDurationMs, inputClass, PLATFORM_LABEL, PLATFORM_ORDER, userLabel } from '../format';
import { DataState, EmptyState, PageHeader, Pagination, RangePicker, StatusBadge } from '../ui';
import { useLoad } from '../useLoad';

const STATUSES = ['succeeded', 'failed', 'interrupted', 'cancelled', 'running', 'queued'] as const;

export function ActivityPage() {
  return (
    <>
      <PageHeader
        title="Download activity"
        subtitle="Every job, newest first. “Prepared” is the server finishing the MP4; “delivered” means the whole file was sent to the device. Saving into Photos happens on the device and cannot be verified by the server."
      />
      <ActivityBrowser />
    </>
  );
}

export function ActivityBrowser({ userId, initialRange = { range: '30d' } }: { userId?: string; initialRange?: RangeQuery }) {
  const { api } = useAdmin();
  const [range, setRange] = useState<RangeQuery>(initialRange);
  const [platform, setPlatform] = useState<Platform | ''>('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [state, reload] = useLoad(() => api.activity({ ...range, userId, platform, status, page, pageSize: 25 }), [api, range.range, range.from, range.to, userId, platform, status, page]);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <RangePicker
          value={range}
          onChange={(r) => {
            setRange(r);
            setPage(1);
          }}
        />
        <select
          aria-label="Platform"
          value={platform}
          onChange={(e) => {
            setPlatform(e.target.value as Platform | '');
            setPage(1);
          }}
          className={`${inputClass} w-auto`}
        >
          <option value="">All platforms</option>
          {PLATFORM_ORDER.map((p) => (
            <option key={p} value={p}>
              {PLATFORM_LABEL[p]}
            </option>
          ))}
        </select>
        <select
          aria-label="Status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
          className={`${inputClass} w-auto`}
        >
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>
      <DataState state={state} onRetry={reload}>
        {(d) =>
          d.items.length === 0 ? (
            <EmptyState message="No download activity matches these filters." />
          ) : (
            <>
              <ActivityTable items={d.items} showUser={!userId} />
              <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />
            </>
          )
        }
      </DataState>
    </div>
  );
}

function resolution(i: ActivityItem) {
  return i.width && i.height ? `${i.width}×${i.height}` : '—';
}

export function ActivityTable({ items, showUser }: { items: ActivityItem[]; showUser: boolean }) {
  return (
    <>
      <div className="panel hidden overflow-x-auto md:block">
        <table className="w-full min-w-[980px] text-left text-sm">
          <thead className="text-[11px] text-dim uppercase">
            <tr className="border-b border-line">
              <th className="px-3 py-2.5 font-normal">Requested</th>
              {showUser && <th className="px-3 py-2.5 font-normal">User</th>}
              <th className="px-3 py-2.5 font-normal">Platform</th>
              <th className="px-3 py-2.5 font-normal">Job</th>
              <th className="px-3 py-2.5 font-normal">Output</th>
              <th className="px-3 py-2.5 text-right font-normal">Size</th>
              <th className="px-3 py-2.5 text-right font-normal">Processing</th>
              <th className="px-3 py-2.5 font-normal">Transfer</th>
              <th className="px-3 py-2.5 text-right font-normal">Sent</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id} className="border-b border-line/50 align-top last:border-0">
                <td className="px-3 py-2.5 whitespace-nowrap text-muted">{fmtDate(i.requestedAt)}</td>
                {showUser && (
                  <td className="px-3 py-2.5">
                    {i.username ? (
                      <AdminLink to={`/users/${i.userId}`} className="text-ink hover:underline">
                        {i.username}
                      </AdminLink>
                    ) : (
                      <span className="text-dim">{userLabel(null)}</span>
                    )}
                  </td>
                )}
                <td className="px-3 py-2.5 text-muted">{PLATFORM_LABEL[i.platform] ?? i.platform}</td>
                <td className="px-3 py-2.5">
                  <StatusBadge status={i.status} />
                  {i.failureCode && <p className="readout mt-1 text-[10px] text-dim">{i.failureCode}</p>}
                </td>
                <td className="readout px-3 py-2.5 text-xs text-muted">
                  {resolution(i)}
                  {i.videoCodec && (
                    <span className="block text-dim">
                      {i.videoCodec}/{i.audioCodec ?? 'no audio'}
                      {i.durationSec ? ` · ${Math.round(i.durationSec)} s` : ''}
                    </span>
                  )}
                </td>
                <td className="readout px-3 py-2.5 text-right text-ink">{fmtData(i.outputBytes)}</td>
                <td className="readout px-3 py-2.5 text-right text-muted">{fmtDurationMs(i.processingMs)}</td>
                <td className="px-3 py-2.5">
                  <StatusBadge status={i.delivery} />
                  {i.transfers > 0 && (
                    <p className="mt-1 text-[10px] text-dim">
                      {i.transfers} request{i.transfers === 1 ? '' : 's'}
                      {i.repeatDeliveries > 0 && ` · ${i.repeatDeliveries} repeat`}
                      {i.partialTransfers > 0 && ` · ${i.partialTransfers} partial`}
                      {i.interruptedTransfers > 0 && ` · ${i.interruptedTransfers} interrupted`}
                    </p>
                  )}
                </td>
                <td className="readout px-3 py-2.5 text-right text-ink">{fmtData(i.bytesSent)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="space-y-2 md:hidden">
        {items.map((i) => (
          <li key={i.id} className="panel p-3.5 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink">
                {PLATFORM_LABEL[i.platform] ?? i.platform}
                {showUser && <span className="text-dim"> · {i.username ?? userLabel(null)}</span>}
              </span>
              <StatusBadge status={i.status} />
            </div>
            <p className="mt-1 text-[11px] text-dim">{fmtDate(i.requestedAt)}</p>
            <dl className="readout mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-dim">
              <dt>Output</dt>
              <dd className="text-right text-muted">
                {resolution(i)} · {fmtData(i.outputBytes)}
              </dd>
              <dt>Transfer</dt>
              <dd className="text-right text-muted">
                {i.delivery.replace('-', ' ')} · {fmtData(i.bytesSent)}
              </dd>
              {i.failureCode && (
                <>
                  <dt>Reason</dt>
                  <dd className="text-right text-muted">{i.failureCode}</dd>
                </>
              )}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}
