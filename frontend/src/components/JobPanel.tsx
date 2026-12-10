import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { RunnerState } from '../hooks/useJobRunner';
import { useShareFile } from '../hooks/useShareFile';
import { absoluteApiUrl, type JobStatus, type JobView } from '../lib/api';
import { autoPreloadLimit, isAndroid, isIOS, isSamsungInternet, saveMethod } from '../lib/device';
import { audioNote, codecLabel, formatBytes, formatDuration, formatFps, qualityLabel } from '../lib/format';
import { PLATFORM_LABEL, type Platform } from '../lib/platform';
import { androidDownloadNote, downloadFile, shareOutcomeNote } from '../lib/save';
import { shouldReplaceTokenUrl } from '../lib/tokenUrl';
import type { Prefs } from '../lib/storage';
import { IconAlert, IconCheck, IconDownload, IconPlus, IconRetry, PlatformGlyph } from './icons';

const STEPS: { key: JobStatus[]; label: string }[] = [
  { key: ['queued', 'resolving'], label: 'Resolve' },
  { key: ['extracting'], label: 'Extract' },
  { key: ['downloading'], label: 'Download' },
  { key: ['processing'], label: 'Finalize' },
];

/** Error card titles for errors that have a clearer name than the generic one. */
const ERROR_TITLE: Record<string, string> = {
  LIMIT_REACHED: 'Limit reached',
  VIDEO_TOO_LONG: 'Video too long',
  LIVE_UNSUPPORTED: 'Live video not supported',
  DURATION_UNKNOWN: 'Video length unknown',
  AGE_RESTRICTED: 'Age-restricted video',
  PRIVATE_OR_LOGIN_REQUIRED: 'Private or restricted video',
  NO_VIDEO: 'No video in this post',
  TOO_LARGE: 'File too large',
  TIMEOUT: 'Processing timed out',
};

const STATUS_TEXT: Partial<Record<JobStatus, string>> = {
  queued: 'Queued…',
  resolving: 'Resolving link…',
  extracting: 'Finding the best quality…',
  downloading: 'Pulling the original stream…',
  processing: 'Building iPhone-ready MP4…',
};

interface Props {
  state: RunnerState;
  prefs: Prefs;
  onRetry: () => void;
  onNew: () => void;
}

export function JobPanel({ state, prefs, onRetry, onNew }: Props) {
  const { job, error, submitting, input } = state;
  if (!input && !job) return null;

  if (error) return <ErrorCard title={ERROR_TITLE[error.code] ?? 'Request failed'} message={error.message} code={error.code} onRetry={onRetry} onNew={onNew} />;
  if (job?.status === 'failed')
    return (
      <ErrorCard
        title={ERROR_TITLE[job.error?.code ?? ''] ?? 'Could not get this video'}
        message={job.error?.message ?? 'Unknown error.'}
        code={job.error?.code}
        onRetry={onRetry}
        onNew={onNew}
      />
    );
  if (job?.status === 'expired')
    return <ErrorCard title="Download expired" message="Prepared videos are deleted after a while. Tap retry to prepare it again." onRetry={onRetry} onNew={onNew} />;
  if (job?.status === 'ready' && job.result) return <ResultCard key={job.id} job={job} prefs={prefs} onNew={onNew} />;
  return <ProgressCard job={job} submitting={submitting} platform={input?.platform ?? job?.platform} />;
}

function ProgressCard({ job, submitting, platform }: { job?: JobView; submitting: boolean; platform?: Platform }) {
  const status: JobStatus = job?.status ?? 'queued';
  const activeIdx = Math.max(0, STEPS.findIndex((s) => s.key.includes(status)));
  const pct = job?.progress.percent;
  const showPct = (status === 'downloading' || status === 'processing') && pct !== undefined;

  return (
    <section className="panel animate-rise overflow-hidden p-4" aria-live="polite" aria-busy="true">
      <div className="mb-4 flex items-center gap-3">
        {platform && (
          <span className="grid size-9 place-items-center rounded-xl bg-purple/15 text-purple ring-1 ring-purple/40">
            <PlatformGlyph platform={platform} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="label">{platform ? PLATFORM_LABEL[platform] : 'Processing'}</p>
          <p className="truncate text-sm text-ink">{job?.title ?? (submitting ? 'Connecting…' : STATUS_TEXT[status])}</p>
        </div>
        <span className="readout text-lg font-bold text-cyan">{showPct ? `${pct}%` : ''}</span>
      </div>

      {/* Progress rail */}
      <div className="relative h-2 overflow-hidden rounded-full bg-void ring-1 ring-line">
        {showPct ? (
          <div
            className="h-full rounded-full bg-gradient-to-r from-magenta via-purple to-cyan transition-[width] duration-500"
            style={{ width: `${Math.max(4, pct ?? 0)}%` }}
          />
        ) : (
          <div className="absolute inset-y-0 w-2/5 animate-scan rounded-full bg-gradient-to-r from-transparent via-magenta to-transparent" />
        )}
      </div>

      <ol className="mt-4 grid grid-cols-4 gap-2">
        {STEPS.map((s, i) => {
          const done = i < activeIdx;
          const active = i === activeIdx;
          return (
            <li key={s.label} className="flex flex-col items-center gap-1.5">
              <span
                className={`grid size-6 place-items-center rounded-full text-[10px] ring-1 transition ${
                  done ? 'bg-cyan/20 text-cyan ring-cyan/60' : active ? 'bg-magenta/20 text-magenta ring-magenta animate-pulse-glow' : 'text-dim ring-line'
                }`}
              >
                {done ? <IconCheck width={12} height={12} /> : i + 1}
              </span>
              <span className={`font-display text-[9px] tracking-[0.18em] uppercase ${active ? 'text-ink' : 'text-dim'}`}>{s.label}</span>
            </li>
          );
        })}
      </ol>

      <p className="readout mt-4 text-center text-xs text-muted">
        {STATUS_TEXT[status]}
        {status === 'downloading' && job?.progress.downloadedBytes ? ` ${formatBytes(job.progress.downloadedBytes)}` : ''}
        {status === 'downloading' && job?.progress.totalBytes ? ` / ${formatBytes(job.progress.totalBytes)}` : ''}
      </p>
    </section>
  );
}

/**
 * Keeps the streaming preview URL stable across status refreshes. Each refresh mints a fresh download token, and a
 * changed `src` would make the player reload (and download) the video again; the URL is only replaced when its
 * token is close to expiring.
 */
function useStablePreviewUrl(url: string | undefined): string | undefined {
  const [kept, setKept] = useState(url);
  const [seen, setSeen] = useState(url);
  // Adjusting state while rendering (React's pattern for deriving state from changed props): only when a new URL
  // arrives is it compared with the one in use.
  if (url !== seen) {
    setSeen(url);
    if (shouldReplaceTokenUrl(kept, url)) setKept(url);
  }
  return kept;
}

function ResultCard({ job, prefs, onNew }: { job: JobView; prefs: Prefs; onNew: () => void }) {
  const r = job.result!;
  const platform = job.platform;
  const ios = isIOS();
  const android = !ios && isAndroid();
  const downloadHref = absoluteApiUrl(job.downloadUrl, 'download');
  const previewSrc = absoluteApiUrl(job.previewUrl);
  // Phones save through the native share sheet (Photos, Files, other apps). Desktop browsers - and phones without
  // file-sharing support - keep the direct download link.
  const shareMode = saveMethod() === 'share';
  // Never above the user's limit; capped on low-memory Android phones and skipped in data-saver mode.
  const autoPrepare = prefs.prepareShare ? autoPreloadLimit(prefs.prepareShareMaxMb * 1024 * 1024) : null;
  const share = useShareFile(job, shareMode ? autoPrepare : null);
  const willAutoPrepare = autoPrepare !== null && r.sizeBytes > 0 && r.sizeBytes <= autoPrepare;
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [shareTried, setShareTried] = useState(false);
  const autoDone = useRef<string | null>(null);
  const anchorRef = useRef<HTMLAnchorElement>(null);
  const stablePreview = useStablePreviewUrl(previewSrc);
  // Set once the user starts the streaming preview: it is then never swapped mid-view.
  const [remoteStarted, setRemoteStarted] = useState(false);
  // The in-memory copy was given up (Android "download instead"): stream the preview instead.
  const [memoryReleased, setMemoryReleased] = useState(false);

  // Desktop only: start the direct download automatically. Never on iOS (it would open an external browser view)
  // and never in share-sheet mode (the Save Video button handles saving there, so nothing is downloaded twice).
  useEffect(() => {
    if (ios || shareMode || !prefs.autoDownload || !downloadHref || autoDone.current === job.id) return;
    autoDone.current = job.id;
    anchorRef.current?.click();
  }, [ios, shareMode, prefs.autoDownload, downloadHref, job.id]);

  const onShare = async () => {
    setShareNote(null);
    setShareTried(true);
    if (share.state.status === 'ready' || share.state.status === 'shared') {
      const outcome = await share.share(job.title);
      const note = shareOutcomeNote(ios ? 'ios' : 'android', outcome);
      if (note) setShareNote(note);
      return;
    }
    if (share.state.status === 'idle' || share.state.status === 'error') {
      // Large files (over the pre-load limit) load on demand; iOS then needs a second tap to open the sheet.
      if (await share.prepare()) setShareNote('Video ready - tap Save Video to open the share sheet.');
    }
  };

  // Android only: share sheets often have no "save to this phone" action, so a direct download is offered in
  // context - once the sheet has been tried, when preparing failed, or when the video is not pre-loaded (too large
  // or pre-loading off). Never shown on iPhone, where the share sheet's "Save Video" is the save action.
  const shareStatus = share.state.status;
  const showDownloadFallback =
    android && shareMode && Boolean(downloadHref) && (shareTried || shareStatus === 'error' || (shareStatus === 'idle' && !willAutoPrepare));
  const androidNote = () => androidDownloadNote(isSamsungInternet());
  const onDownloadFallback = (e: MouseEvent<HTMLAnchorElement>) => {
    if (share.state.status === 'ready' || share.state.status === 'shared') {
      // Already in memory: save it locally instead of downloading it a second time.
      e.preventDefault();
      downloadFile(share.state.file, r.fileName);
    } else {
      // Let Android's download manager stream it, and stop holding a copy in memory.
      share.release();
      setMemoryReleased(true);
    }
    setShareNote(androidNote());
  };

  const shareLabel = (() => {
    switch (share.state.status) {
      case 'loading': {
        const { received, total } = share.state;
        return total ? `Preparing ${Math.floor((received / total) * 100)}%` : `Preparing ${formatBytes(received)}`;
      }
      case 'error':
        return 'Retry Save Video';
      default:
        return 'Save Video';
    }
  })();

  // One transfer per video: when the file is (being) loaded into memory for Save Video, the preview plays that same
  // copy through an object URL instead of streaming the file a second time. Large files (over the pre-load limit),
  // desktop and devices without file sharing keep the streaming preview.
  const memoryPreview = shareMode && willAutoPrepare && !memoryReleased && shareStatus !== 'error';
  const blobSrc = share.objectUrl && !remoteStarted ? share.objectUrl : undefined;
  const videoSrc = blobSrc ?? (memoryPreview ? undefined : stablePreview ? `${stablePreview}#t=0.05` : undefined);
  const loadingPct = share.state.status === 'loading' && share.state.total ? Math.floor((share.state.received / share.state.total) * 100) : undefined;
  const portrait = r.height > r.width;

  const reencodeNote = r.reencoded.video
    ? 'Source was only available in a codec iPhone cannot save (e.g. VP9), so it was converted to high-quality H.264.'
    : r.reencoded.audio
      ? 'Video stream copied untouched; audio converted to AAC for iPhone.'
      : 'Original streams copied bit-for-bit — no re-encoding.';
  const audioMessage = audioNote(r, PLATFORM_LABEL[platform]);

  return (
    <section className="panel panel-hot animate-rise overflow-hidden" aria-live="polite">
      <div className="relative bg-black">
        {videoSrc ? (
          <video
            key={job.id}
            src={videoSrc}
            controls
            playsInline
            preload="metadata"
            onLoadedMetadata={(e) => {
              // Show the first frame (iOS keeps a blank player until playback otherwise); remote URLs use #t=0.05.
              if (blobSrc && e.currentTarget.currentTime === 0) e.currentTarget.currentTime = 0.05;
            }}
            onPlay={() => {
              if (!blobSrc) setRemoteStarted(true);
            }}
            className="mx-auto max-h-[52dvh] w-full object-contain"
          />
        ) : (
          memoryPreview && (
            <div
              className="mx-auto flex max-w-full flex-col items-center justify-center gap-3 px-6"
              style={portrait ? { height: '52dvh', aspectRatio: `${r.width} / ${r.height}` } : { width: '100%', aspectRatio: `${r.width} / ${r.height}`, maxHeight: '52dvh' }}
              role="status"
            >
              <p className="readout text-xs text-muted">Loading video{loadingPct !== undefined ? ` ${loadingPct}%` : '…'}</p>
              <div className="relative h-1.5 w-32 overflow-hidden rounded-full bg-void ring-1 ring-line">
                {loadingPct !== undefined ? (
                  <div className="h-full rounded-full bg-gradient-to-r from-magenta via-purple to-cyan transition-[width] duration-300" style={{ width: `${Math.max(4, loadingPct)}%` }} />
                ) : (
                  <div className="absolute inset-y-0 w-2/5 animate-scan rounded-full bg-gradient-to-r from-transparent via-magenta to-transparent" />
                )}
              </div>
            </div>
          )
        )}
        <span className="readout absolute left-3 top-3 rounded-md bg-black/70 px-2 py-1 text-[11px] font-bold text-cyan ring-1 ring-cyan/50">
          {qualityLabel(r.width, r.height)}
        </span>
      </div>

      <div className="p-4">
        <div className="mb-3 flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-magenta/15 text-magenta ring-1 ring-magenta/40">
            <PlatformGlyph platform={platform} />
          </span>
          <div className="min-w-0">
            <p className="line-clamp-2 text-[15px] font-semibold leading-snug text-ink">{job.title || `${PLATFORM_LABEL[platform]} video`}</p>
            {r.uploader && <p className="truncate text-xs text-muted">@{r.uploader}</p>}
          </div>
        </div>

        {/* Verified readouts (measured from the prepared file) */}
        <dl className="readout grid grid-cols-3 gap-px overflow-hidden rounded-xl bg-line text-center">
          <Readout k="Resolution" v={`${r.width}×${r.height}`} />
          <Readout k="Size" v={formatBytes(r.sizeBytes)} />
          <Readout k="Length" v={formatDuration(r.durationSec)} />
          <Readout k="FPS" v={formatFps(r.fps)} />
          <Readout k="Video" v={codecLabel(r.videoCodec)} />
          <Readout k="Audio" v={r.audioCodec ? codecLabel(r.audioCodec) : 'none'} />
        </dl>

        <ul className="mt-3 space-y-1.5 text-xs leading-relaxed text-muted">
          <li className="flex gap-2">
            <span className={r.reencoded.video ? 'text-warn' : 'text-ok'}>●</span>
            {reencodeNote}
          </li>
          {r.watermark === 'clean-source' && (
            <li className="flex gap-2">
              <span className="text-ok">●</span>
              No-watermark stream selected: TikTok's playback stream was used instead of its watermarked download stream. Very old
              TikToks can still have the logo burned into every stream.
            </li>
          )}
          {r.watermark === 'watermarked' && (
            <li className="flex gap-2">
              <span className="text-warn">●</span>
              TikTok only offered a watermarked stream for this video.
            </li>
          )}
          {r.item && r.item.count > 1 && (
            <li className="flex gap-2">
              <span className="text-cyan">●</span>
              This post has {r.item.count} videos; video {r.item.index} was saved. To save another one, open that video on X and copy its own link.
            </li>
          )}
          {audioMessage && (
            <li className="flex gap-2">
              <span className="text-warn">●</span>
              {audioMessage}
            </li>
          )}
        </ul>

        <div className="mt-4 flex flex-col gap-2.5">
          {shareMode ? (
            <button
              type="button"
              onClick={onShare}
              disabled={share.state.status === 'loading'}
              className="btn btn-primary w-full text-[0.95rem]"
              style={{ minHeight: '3.5rem' }}
            >
              <IconDownload /> {shareLabel}
            </button>
          ) : (
            <a
              ref={anchorRef}
              href={downloadHref}
              download={r.fileName}
              onClick={android ? () => setShareNote(androidNote()) : undefined}
              className="btn btn-primary w-full text-[0.95rem]"
              style={{ minHeight: '3.5rem' }}
            >
              <IconDownload /> Save Video
            </a>
          )}
          {shareNote && <p className="text-center text-xs text-cyan">{shareNote}</p>}
          {share.state.status === 'error' && <p className="text-center text-xs text-bad">{share.state.message}</p>}
          {showDownloadFallback && (
            <a
              href={downloadHref}
              download={r.fileName}
              onClick={onDownloadFallback}
              className="inline-flex min-h-11 items-center gap-1.5 self-center px-3 text-xs text-cyan underline underline-offset-4"
            >
              <IconDownload width={14} height={14} /> Download to this phone instead
            </a>
          )}
          <button type="button" onClick={onNew} className="btn btn-ghost w-full">
            <IconPlus /> New link
          </button>
        </div>

        {shareMode && (
          <p className="mt-3 text-center text-[11px] leading-relaxed text-dim">
            {ios ? 'Save to Photos, Files or share with another app.' : 'Opens the share sheet to send the video to another app.'}
          </p>
        )}
      </div>
    </section>
  );
}

function Readout({ k, v }: { k: string; v: string }) {
  return (
    <div className="bg-deep px-2 py-2.5">
      <dt className="font-display text-[8.5px] tracking-[0.2em] text-dim uppercase">{k}</dt>
      <dd className="mt-0.5 truncate text-[13px] font-semibold text-ink">{v}</dd>
    </div>
  );
}

function ErrorCard({ title, message, code, onRetry, onNew }: { title: string; message: string; code?: string; onRetry: () => void; onNew: () => void }) {
  return (
    <section className="panel animate-rise p-4" role="alert" style={{ boxShadow: '0 0 0 1px rgb(255 77 109 / 0.5), 0 0 30px -12px rgb(255 77 109 / 0.6)' }}>
      <div className="flex gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-bad/15 text-bad ring-1 ring-bad/40">
          <IconAlert />
        </span>
        <div className="min-w-0">
          <p className="font-semibold text-ink">{title}</p>
          <p className="mt-1 text-sm leading-relaxed text-muted">{message}</p>
          {code && <p className="readout mt-2 text-[10px] text-dim">ERR::{code}</p>}
        </div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <button type="button" onClick={onRetry} className="btn btn-ghost">
          <IconRetry width={16} height={16} /> Retry
        </button>
        <button type="button" onClick={onNew} className="btn btn-ghost">
          <IconPlus width={16} height={16} /> New link
        </button>
      </div>
    </section>
  );
}
