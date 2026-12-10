import { useState } from 'react';
import { useAdmin } from '../AdminApp';
import type { RangeQuery, SeriesPoint } from '../adminApi';
import { TimeBars } from '../charts';
import { bucketLabeler, fmtData, fmtDurationMs, fmtInt, fmtUsd, rangeText, SERIES_COLOR } from '../format';
import { Card, DataState, ExternalLink, PageHeader, RangePicker, Stat } from '../ui';
import { useLoad } from '../useLoad';

export function UsagePage() {
  const { api } = useAdmin();
  const [range, setRange] = useState<RangeQuery>({ range: 'month' });
  const [state, reload] = useLoad(() => api.overview(range), [api, range.range, range.from, range.to]);

  return (
    <>
      <PageHeader title="Usage & analytics" subtitle={state.data ? rangeText(state.data.range) : 'Bandwidth, estimated egress cost and processing time'} actions={<RangePicker value={range} onChange={setRange} />} />
      <DataState state={state} onRetry={reload}>
        {(d) => {
          const t = d.transfers;
          const label = bucketLabeler(d.series.unit);
          return (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="Data delivered" value={fmtData(t.bytesSent)} hint="Video payload sent by the API to devices (all requests)" />
                <Stat label="Est. egress cost" value={fmtUsd(d.estimatedEgressCostUsd)} hint={`Estimate: delivered GB × $${d.settings.egressPriceUsdPerGb}/GB`} />
                <Stat label="Video data generated" value={fmtData(d.jobs.outputBytes)} hint="Size of the prepared MP4 files" />
                <Stat
                  label="Source media received"
                  value={fmtData(d.jobs.sourceBytes)}
                  hint={`Stream files downloaded from platforms; measured for ${fmtInt(d.jobs.sourceMeasuredJobs)} job(s). Excludes metadata and probe requests.`}
                />
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="Complete deliveries" value={fmtInt(t.deliveries)} hint="First full transfer of each video" />
                <Stat label="Repeated transfers" value={fmtInt(t.repeatDeliveries)} hint={`${fmtData(t.repeatBytes)} re-sent`} />
                <Stat label="Partial (preview) requests" value={fmtInt(t.partialTransfers)} hint={`${fmtData(t.partialBytes)} sent as Range requests`} />
                <Stat label="Interrupted transfers" value={fmtInt(t.interruptedTransfers)} tone={t.interruptedTransfers ? 'warn' : undefined} hint={`${fmtData(t.interruptedBytes)} sent before the connection closed`} />
                <Stat label="Share-sheet preloads" value={fmtData(t.sharePreloadBytes)} hint="Bytes fetched for the instant share sheet" />
                <Stat label="In-app previews" value={fmtData(t.previewBytes)} hint="Bytes streamed to the video preview" />
                <Stat label="Processing time" value={fmtDurationMs(d.jobs.processingMs)} hint="Wall-clock job duration. Not billed CPU time." />
                <Stat label="HTTP requests with video" value={fmtInt(t.transfers)} />
              </div>
              <div className="grid gap-4 lg:grid-cols-2">
                <Card title="Data delivered over time">
                  <TimeBars<SeriesPoint> title="Video data delivered over time" points={d.series.points} bucketLabel={label} format={fmtData} series={[{ key: 'sent', label: 'Delivered', color: SERIES_COLOR, value: (p) => p.bytesSent }]} />
                </Card>
                <Card title="Video data generated over time">
                  <TimeBars<SeriesPoint> title="Prepared video data over time" points={d.series.points} bucketLabel={label} format={fmtData} series={[{ key: 'out', label: 'Generated', color: SERIES_COLOR, value: (p) => p.outputBytes }]} />
                </Card>
              </div>

              <Card title="How these figures are measured">
                <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted">
                  <li>
                    <b className="text-ink">Units:</b> decimal throughout: 1 MB = 1,000,000 bytes, 1 GB = 1,000,000,000 bytes.
                  </li>
                  <li>
                    <b className="text-ink">Data delivered</b> is counted by the API itself for every response that carries video: the body bytes it actually sent, including share-sheet preloads, previews, repeats, partial Range requests (only the requested part) and
                    interrupted transfers (only what was sent before the connection closed). It does not rely on anything the app reports.
                  </li>
                  <li>
                    <b className="text-ink">Prepared ≠ delivered ≠ saved.</b> A video is “prepared” when the server finishes the MP4, and “delivered” when a complete copy was sent to the device. Whether the user then saved it into Photos happens
                    on the phone and cannot be verified by the server.
                  </li>
                  <li>
                    <b className="text-ink">Estimated egress cost</b> = data delivered (GB) × the configured price (${d.settings.egressPriceUsdPerGb}/GB, Railway’s published network egress rate, editable in Settings). It is an estimate of the
                    directly attributable video payload only.
                  </li>
                  <li>
                    <b className="text-ink">Not included:</b> HTTP/TLS overhead, API JSON responses, the PWA’s own files, yt-dlp metadata and probe requests, CPU, memory, database storage and other shared infrastructure. These are real costs but
                    cannot be attributed to individual users, so this page never equals your Railway invoice.
                  </li>
                  <li>
                    <b className="text-ink">Processing time</b> is how long jobs took from start to finish. Several jobs share the same CPU and much of the time is spent waiting for the platform, so it is not billable CPU time.
                  </li>
                  <li>
                    <b className="text-ink">Source media received</b> is the size of the stream files the server downloaded from the platform (all attempts). Platform metadata requests are not included.
                  </li>
                </ul>
                <p className="mt-3 text-sm">
                  Actual billing: <ExternalLink href={d.links.railwayUsage}>Railway usage dashboard</ExternalLink>
                  {d.links.railwayProject && (
                    <>
                      {' '}
                      · <ExternalLink href={d.links.railwayProject}>Railway project</ExternalLink>
                    </>
                  )}
                </p>
              </Card>

              <Card title="Vercel">
                <div className="space-y-2 text-sm leading-relaxed text-muted">
                  <p>
                    Vercel serves only the DownloadPunk app itself: the HTML page, JavaScript, CSS, fonts, icons and launch images (most of it cached on the device by the service worker after the first visit). Videos never pass through
                    Vercel: the app asks the Railway API to prepare them, and the MP4 streams directly from Railway to the device.
                  </p>
                  <p>Vercel does not report usage per DownloadPunk account, so no per-user Vercel figures are shown here. Use Vercel’s own dashboard for its actual usage.</p>
                  <p>
                    <ExternalLink href={d.links.vercelUsage}>Vercel usage dashboard</ExternalLink>
                  </p>
                </div>
              </Card>
            </div>
          );
        }}
      </DataState>
    </>
  );
}
