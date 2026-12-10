/**
 * Real end-to-end extraction check against live platforms (no mocks).
 *
 *   npm run smoke -- <url> [<url> ...]            # prepares each video, prints verified metadata, deletes files
 *   KEEP=1 npm run smoke -- <url>                 # keeps the prepared MP4s and prints their paths
 *
 * Uses YTDLP_PATH / FFMPEG_PATH / FFPROBE_PATH when set, otherwise binaries on PATH. INSTAGRAM_COOKIES_FILE enables
 * the opt-in Instagram session fallback. Each job's diagnostics line is printed after its result.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { YtDlp } from '../src/extract/ytdlp.js';
import { JobManager } from '../src/jobs/jobManager.js';
import { createPipeline } from '../src/jobs/pipeline.js';
import { Ffmpeg } from '../src/media/ffmpeg.js';
import { TempStore } from '../src/storage/tempStore.js';
import { closePinnedFetch, startPinnedProxy } from '../src/net/egress.js';

const urls = process.argv.slice(2);
if (urls.length === 0) {
  console.error('Usage: npm run smoke -- <url> [<url> ...]');
  process.exit(1);
}

const ytdlpPath = process.env.YTDLP_PATH || 'yt-dlp';
const ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobePath = process.env.FFPROBE_PATH || 'ffprobe';
const root = path.join(os.tmpdir(), `downloadpunk-smoke-${process.pid}`);
const store = new TempStore(root);
await store.init();

// Same egress pinning as production (YTDLP_EGRESS_PINNING=off to compare without it).
const pinning = !['off', 'false', '0', 'no'].includes((process.env.YTDLP_EGRESS_PINNING ?? '').toLowerCase());
const refused: string[] = [];
const egressProxy = pinning
  ? await startPinnedProxy({ allowHost: () => true, maxTunnels: 64, tunnelTimeoutMs: 60_000, onRefused: (h, r) => refused.push(`${h}: ${r}`) })
  : undefined;
const ytdlp = new YtDlp({ binary: ytdlpPath, ffmpegPath, timeoutMs: 300_000, proxyUrl: egressProxy?.url });
console.log(`yt-dlp egress pinning: ${pinning ? 'on' : 'off'}`);
const ffmpeg = new Ffmpeg(ffmpegPath, ffprobePath, 300_000);
console.log(`yt-dlp ${await ytdlp.version()} | ${await ffmpeg.version()}`);

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
const diagnostics = new Map<string, string>();
const log = (m: string) => {
  const match = /^\[job ([0-9a-f-]+)\] diag (.*)$/.exec(m);
  if (match) diagnostics.set(match[1]!, match[2]!);
};
const jobs = new JobManager({
  pipeline: createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: 2 * 1024 ** 3, instagramCookiesFile: process.env.INSTAGRAM_COOKIES_FILE || undefined, log }),
  store,
  maxConcurrent: 1,
  maxQueued: 50,
  jobTimeoutMs: 600_000,
  fileTtlMs: 3_600_000,
  logger: quiet,
});

let failures = 0;
for (const url of urls) {
  const started = Date.now();
  let job;
  try {
    job = jobs.create(url, { userId: 'smoke-test' }).job;
  } catch (err) {
    console.log(`\n✗ ${url}\n  rejected: ${(err as Error).message}`);
    failures++;
    continue;
  }
  while (!['ready', 'failed'].includes(job.status)) await new Promise((r) => setTimeout(r, 250));
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (job.status === 'failed') {
    failures++;
    console.log(`\n✗ ${url}  (${secs}s)\n  ${job.error?.code}: ${job.error?.message}`);
    console.log(`  diag:       ${diagnostics.get(job.id) ?? '-'}`);
    continue;
  }
  const r = job.result!;
  console.log(`\n✓ ${url}  (${secs}s)`);
  console.log(`  title:      ${r.title ?? '-'}`);
  console.log(`  resolution: ${r.width}x${r.height} @ ${r.fps ?? '?'} fps, ${r.durationSec?.toFixed(1) ?? '?'}s`);
  console.log(`  codecs:     ${r.videoCodec} / ${r.audioCodec ?? 'no audio'}  re-encoded: video=${r.reencoded.video} audio=${r.reencoded.audio}  audio status: ${r.audioStatus}${r.audioFallback ? " (fallback stream)" : ""}`);
  console.log(`  size:       ${(r.sizeBytes / 1024 / 1024).toFixed(2)} MiB   source format(s): ${r.sourceFormat}   watermark: ${r.watermark}`);
  console.log(`  diag:       ${diagnostics.get(job.id) ?? '-'}`);
  if (process.env.KEEP) {
    const keepDir = path.join(os.tmpdir(), 'downloadpunk-smoke-kept');
    await fs.mkdir(keepDir, { recursive: true });
    const dest = path.join(keepDir, r.fileName);
    await fs.copyFile(r.filePath, dest);
    console.log(`  kept:       ${dest}`);
  }
}

await fs.rm(root, { recursive: true, force: true });
await egressProxy?.close();
await closePinnedFetch();
if (pinning) console.log(`\negress proxy refusals: ${refused.length ? refused.join('; ') : 'none'}`);
console.log(`\n${urls.length - failures}/${urls.length} succeeded`);
process.exit(failures ? 2 : 0);
