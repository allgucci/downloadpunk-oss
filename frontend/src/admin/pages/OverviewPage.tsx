import { useState } from 'react';
import { AdminLink, useAdmin } from '../AdminApp';
import type { RangeQuery, SeriesPoint } from '../adminApi';
import { HBarList, TimeBars } from '../charts';
import { bucketLabeler, fmtData, fmtDurationMs, fmtInt, fmtPct, fmtUsd, PLATFORM_COLOR, PLATFORM_LABEL, rangeText, SERIES_COLOR, STATUS_COLOR, userLabel } from '../format';
import { Card, DataState, PageHeader, RangePicker, Stat } from '../ui';
import { useLoad } from '../useLoad';

export function OverviewPage() {
  const { api } = useAdmin();
  const [range, setRange] = useState<RangeQuery>({ range: '30d' });
  const [state, reload] = useLoad(() => api.overview(range), [api, range.range, range.from, range.to]);

  return (
    <>
      <PageHeader title="Overview" subtitle={state.data ? rangeText(state.data.range) : 'Accounts, downloads and data delivered'} actions={<RangePicker value={range} onChange={setRange} />} />
      <DataState state={state} onRetry={reload}>
        {(d) => {
          const label = bucketLabeler(d.series.unit);
          return (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="Total users" value={fmtInt(d.users.total)} hint={`${fmtInt(d.users.active)} active · ${fmtInt(d.users.disabled)} disabled`} />
                <Stat label="Active users" value={fmtInt(d.users.active)} />
                <Stat label="Disabled users" value={fmtInt(d.users.disabled)} tone={d.users.disabled > 0 ? 'warn' : undefined} />
                <Stat label="Active today" value={fmtInt(d.users.activeToday)} hint="Signed in or downloaded today" />
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="Successful downloads" value={fmtInt(d.jobs.succeeded)} hint="Videos prepared in this period" />
                <Stat label="Downloads today" value={fmtInt(d.downloadsToday)} />
                <Stat label="Downloads this month" value={fmtInt(d.downloadsThisMonth)} />
                <Stat label="Failed attempts" value={fmtInt(d.jobs.failed)} tone={d.jobs.failed > 0 ? 'bad' : undefined} hint="Includes jobs cut off by a restart" />
                <Stat label="Success rate" value={fmtPct(d.jobs.successRate)} hint="Succeeded ÷ (succeeded + failed)" />
                <Stat label="Video data generated" value={fmtData(d.jobs.outputBytes)} hint="Size of prepared MP4s" />
                <Stat label="Data delivered" value={fmtData(d.transfers.bytesSent)} hint="Video bytes sent to devices" />
                <Stat label="Est. egress cost" value={fmtUsd(d.estimatedEgressCostUsd)} hint={`Estimate · $${d.settings.egressPriceUsdPerGb}/GB · video payload only`} />
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="Processing time" value={fmtDurationMs(d.jobs.processingMs)} hint="Wall-clock job time, not billed CPU" />
                <Stat label="Deliveries" value={fmtInt(d.transfers.deliveries)} hint={`${fmtInt(d.transfers.repeatDeliveries)} repeated · ${fmtInt(d.transfers.interruptedTransfers)} interrupted`} />
                <Stat label="In progress" value={fmtInt(d.jobs.inProgress)} />
                <Stat label="Cancelled" value={fmtInt(d.jobs.cancelled)} />
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <Card title="Downloads over time">
                  <TimeBars<SeriesPoint>
                    title="Successful and failed downloads over time"
                    points={d.series.points}
                    bucketLabel={label}
                    integer
                    format={(v) => fmtInt(Math.round(v))}
                    series={[
                      { key: 'succeeded', label: 'Succeeded', color: STATUS_COLOR.succeeded, value: (p) => p.succeeded },
                      { key: 'failed', label: 'Failed', color: STATUS_COLOR.failed, value: (p) => p.failed },
                    ]}
                  />
                </Card>
                <Card title="Data delivered over time">
                  <TimeBars<SeriesPoint>
                    title="Video data delivered to devices over time"
                    points={d.series.points}
                    bucketLabel={label}
                    format={fmtData}
                    series={[{ key: 'bytes', label: 'Data delivered', color: SERIES_COLOR, value: (p) => p.bytesSent }]}
                  />
                </Card>
                <Card title="Downloads by platform">
                  <HBarList
                    format={(v) => fmtInt(v)}
                    rows={d.byPlatform.map((p) => ({
                      key: p.platform,
                      label: PLATFORM_LABEL[p.platform],
                      value: p.succeeded,
                      color: PLATFORM_COLOR[p.platform],
                      detail: p.failed ? `${fmtInt(p.failed)} failed` : undefined,
                    }))}
                  />
                </Card>
                <Card title="Successful vs failed">
                  <SuccessSplit succeeded={d.jobs.succeeded} failed={d.jobs.failed} />
                </Card>
                <Card title="Most active users">
                  <HBarList
                    format={(v) => fmtInt(v)}
                    rows={d.topUsersByDownloads.map((u) => ({
                      key: u.userId,
                      label: u.username ? <AdminLink to={`/users/${u.userId}`} className="hover:text-ink hover:underline">{u.username}</AdminLink> : userLabel(null),
                      value: u.succeeded,
                      color: SERIES_COLOR,
                    }))}
                  />
                </Card>
                <Card title="Highest bandwidth users">
                  <HBarList
                    format={fmtData}
                    rows={d.topUsersByBandwidth.map((u) => ({
                      key: u.userId,
                      label: u.username ? <AdminLink to={`/users/${u.userId}`} className="hover:text-ink hover:underline">{u.username}</AdminLink> : userLabel(null),
                      value: u.bytesSent,
                      color: SERIES_COLOR,
                    }))}
                  />
                </Card>
              </div>
            </div>
          );
        }}
      </DataState>
    </>
  );
}

/** One 100% bar split into succeeded / failed, labelled with counts and shares (never colour alone). */
export function SuccessSplit({ succeeded, failed }: { succeeded: number; failed: number }) {
  const total = succeeded + failed;
  if (total === 0) return <p className="py-6 text-center text-xs text-dim">No finished jobs in this period</p>;
  const ok = (succeeded / total) * 100;
  return (
    <div>
      <div className="flex h-3 w-full gap-[2px] overflow-hidden rounded-full" role="img" aria-label={`${succeeded} succeeded, ${failed} failed`}>
        {succeeded > 0 && <div style={{ width: `${ok}%`, background: STATUS_COLOR.succeeded }} />}
        {failed > 0 && <div style={{ width: `${100 - ok}%`, background: STATUS_COLOR.failed }} />}
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="flex items-center gap-1.5 text-xs text-muted">
            <span className="inline-block size-2.5 rounded-sm" style={{ background: STATUS_COLOR.succeeded }} aria-hidden="true" />
            Succeeded
          </dt>
          <dd className="readout text-ink">
            {fmtInt(succeeded)} <span className="text-dim">({ok.toFixed(1)}%)</span>
          </dd>
        </div>
        <div>
          <dt className="flex items-center gap-1.5 text-xs text-muted">
            <span className="inline-block size-2.5 rounded-sm" style={{ background: STATUS_COLOR.failed }} aria-hidden="true" />
            Failed
          </dt>
          <dd className="readout text-ink">
            {fmtInt(failed)} <span className="text-dim">({(100 - ok).toFixed(1)}%)</span>
          </dd>
        </div>
      </dl>
    </div>
  );
}
