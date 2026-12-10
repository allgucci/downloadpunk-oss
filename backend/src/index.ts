import fs from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'kysely';
import { createApp, type HealthInfo } from './app.js';
import { bootstrapAdmin } from './bootstrap.js';
import { loadConfig } from './config.js';
import { createDb, migrateToLatest } from './db/database.js';
import { YtDlp } from './extract/ytdlp.js';
import { createPipeline } from './jobs/pipeline.js';
import { createServices } from './services.js';
import { Ffmpeg } from './media/ffmpeg.js';
import { TempStore } from './storage/tempStore.js';
import { cpuResources } from './util/cpuSampler.js';
import { closePinnedFetch, startPinnedProxy } from './net/egress.js';

async function main() {
  const config = loadConfig();

  // Database first: migrate (additive only, under a lock), then make sure an administrator exists. If either
  // step fails the process exits before listening, so Railway keeps serving the previous healthy deployment.
  const db = createDb(config.databaseUrl);
  const applied = await migrateToLatest(db);
  console.info(applied.length ? `Applied database migrations: ${applied.join(', ')}` : 'Database schema is up to date.');
  const bootstrap = await bootstrapAdmin(db, { username: config.adminBootstrapUsername, passwordHash: config.adminBootstrapPasswordHash });
  if (bootstrap === 'not-configured') {
    throw new Error(
      'No administrator account exists. Set ADMIN_BOOTSTRAP_USERNAME and ADMIN_BOOTSTRAP_PASSWORD_HASH (see README: "First administrator") and redeploy.',
    );
  }

  const store = new TempStore(config.tempDir);
  const leftovers = await store.init();
  if (leftovers > 0) console.info(`Removed ${leftovers} leftover temporary job folder(s) from a previous run.`);

  // Optional cookies for the owner's own accounts, written outside the job folders with owner-only permissions.
  let cookiesFile: string | undefined;
  if (config.cookiesB64) {
    cookiesFile = path.join(store.root, 'cookies.txt');
    await fs.writeFile(cookiesFile, Buffer.from(config.cookiesB64, 'base64'), { mode: 0o600 });
  }

  // Optional Instagram-only session, used solely by the Instagram fallback (never for the first attempt).
  let instagramCookiesFile: string | undefined;
  if (config.instagramCookiesB64) {
    instagramCookiesFile = path.join(store.root, 'instagram-session.txt');
    await fs.writeFile(instagramCookiesFile, Buffer.from(config.instagramCookiesB64, 'base64'), { mode: 0o600 });
  }
  console.info(`Instagram session fallback: ${instagramCookiesFile ? 'enabled' : 'not configured'}`);

  // yt-dlp does its own networking: route it through the local DNS-pinning proxy so every connection it makes goes
  // to a validated public address (any hostname, port 443 only, no IP literals).
  const egressProxy = config.ytdlpEgressPinning
    ? await startPinnedProxy({
        allowHost: () => true,
        maxTunnels: 64,
        tunnelTimeoutMs: 60_000,
        onRefused: (host, reason) => console.warn(`[egress] yt-dlp tunnel to ${host} refused: ${reason}`),
      })
    : undefined;
  console.info(`yt-dlp egress pinning: ${egressProxy ? 'on' : 'OFF (YTDLP_EGRESS_PINNING)'}`);
  const ytdlp = new YtDlp({ binary: config.ytdlpPath, ffmpegPath: config.ffmpegPath, cookiesFile, timeoutMs: config.jobTimeoutMs, proxyUrl: egressProxy?.url });
  const ffmpeg = new Ffmpeg(config.ffmpegPath, config.ffprobePath, config.jobTimeoutMs, config.transcodePreset, config.ffmpegThreads);
  const res = cpuResources();
  console.info(
    `CPU: ${res.cpus} visible${res.quotaCpus ? `, quota ${res.quotaCpus}` : ''}${res.memLimitMb ? ` | memory limit ${res.memLimitMb} MB` : ''} | FFmpeg threads: ${config.ffmpegThreads ?? 'auto'} | x264 preset: ${config.transcodePreset}`,
  );
  console.info(
    `Trusted reverse proxies: ${config.trustProxyHops}${config.trustProxyHops > 0 ? ' (client IPs come from X-Forwarded-For; set TRUST_PROXY_HOPS=0 if the API is reachable directly)' : ''}`,
  );

  const health: HealthInfo = { ytdlp: null, ffmpeg: null };
  const refreshHealth = async () => {
    health.ytdlp = await ytdlp.version();
    health.ffmpeg = await ffmpeg.version();
  };
  await refreshHealth();
  console.info(`yt-dlp: ${health.ytdlp ?? 'NOT FOUND'} | ffmpeg: ${health.ffmpeg ?? 'NOT FOUND'}`);

  const services = createServices(db, config, {
    pipeline: createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: config.maxFileSizeBytes, instagramCookiesFile, maxVideoDurationSec: config.maxVideoDurationSec, log: (m) => console.info(m) }),
    store,
    maxConcurrent: config.maxConcurrentJobs,
    maxQueued: config.maxQueuedJobs,
    jobTimeoutMs: config.jobTimeoutMs,
    fileTtlMs: config.fileTtlMs,
  });
  const { jobs } = services;
  // Jobs live in memory: any that were queued or running when the previous process stopped can never finish.
  const interrupted = await services.usage.reconcileInterrupted();
  if (interrupted > 0) console.info(`Marked ${interrupted} unfinished job record(s) from a previous run as interrupted.`);
  jobs.startSweeper(60_000);
  const sessionCleanup = setInterval(() => {
    services.auth.cleanup().catch((err: unknown) => console.error('Session cleanup failed', (err as Error).message));
  }, 6 * 60 * 60_000);
  sessionCleanup.unref();

  // Optional privacy retention (USAGE_RETENTION_DAYS / AUDIT_RETENTION_DAYS): at start-up and then daily.
  const retention = { usageDays: config.usageRetentionDays, auditDays: config.auditRetentionDays };
  const purge = () =>
    services.usage
      .purgeOlderThan(retention)
      .then((r) => {
        if (r.jobs || r.transfers || r.audit) console.info(`Retention: removed ${r.jobs} job, ${r.transfers} transfer and ${r.audit} audit record(s).`);
      })
      .catch((err: unknown) => console.error('Retention cleanup failed', (err as Error).message));
  let retentionTimer: NodeJS.Timeout | undefined;
  if (retention.usageDays || retention.auditDays) {
    console.info(`Retention: usage records ${retention.usageDays ?? 'kept'} day(s), audit log ${retention.auditDays ?? 'kept'} day(s).`);
    void purge();
    retentionTimer = setInterval(() => void purge(), 24 * 60 * 60_000);
    retentionTimer.unref();
  }

  const dbHealthy = async () => {
    try {
      await Promise.race([sql`SELECT 1`.execute(db), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000))]);
      return true;
    } catch {
      return false;
    }
  };

  const app = createApp({ config, services, store, health: () => health, dbHealthy });
  const server = app.listen(config.port, () => {
    console.info(`DownloadPunk API listening on :${config.port} (${config.nodeEnv}); origins: ${config.allowedOrigins.join(', ') || '(none)'}`);
  });
  server.requestTimeout = 0; // large file downloads must not be cut off
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 65_000;

  const shutdown = (signal: string) => {
    console.info(`${signal} received, shutting down`);
    jobs.stopSweeper();
    clearInterval(sessionCleanup);
    if (retentionTimer) clearInterval(retentionTimer);
    jobs.abortAll();
    server.close(() => {
      // Prepared files are temporary: never leave them behind.
      void services.usage
        .flush()
        .then(() => db.destroy())
        .then(() => closePinnedFetch())
        .then(() => egressProxy?.close())
        .catch(() => undefined)
        .finally(() => fs.rm(store.root, { recursive: true, force: true }).finally(() => process.exit(0)));
    });
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
