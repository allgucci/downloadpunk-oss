import os from 'node:os';
import path from 'node:path';

export interface AppConfig {
  nodeEnv: string;
  port: number;
  /** HMAC secret used to sign short-lived download tokens. */
  sessionSecret: string;
  /** PostgreSQL connection string (Railway: reference the Postgres service's private DATABASE_URL). */
  databaseUrl: string;
  /** One-time first-administrator bootstrap (ignored once any administrator exists). */
  adminBootstrapUsername?: string;
  /** Argon2id hash from `npm run hash-password`; the plaintext password is never configured anywhere. */
  adminBootstrapPasswordHash?: string;
  allowedOrigins: string[];
  tempDir: string;
  /** How long a prepared file stays downloadable. */
  fileTtlMs: number;
  maxFileSizeBytes: number;
  maxConcurrentJobs: number;
  maxQueuedJobs: number;
  jobTimeoutMs: number;
  sessionTtlMs: number;
  adminSessionTtlMs: number;
  downloadTokenTtlMs: number;
  ytdlpPath: string;
  ffmpegPath: string;
  ffprobePath: string;
  /** Route yt-dlp through the local DNS-pinning proxy (default on; YTDLP_EGRESS_PINNING=off disables). */
  ytdlpEgressPinning: boolean;
  /** Optional Netscape cookie file contents (base64) for the owner's own accounts. */
  cookiesB64?: string;
  /**
   * Optional Netscape cookie file (base64) for the owner's own Instagram account, used ONLY as a fallback for
   * public Instagram videos that Instagram age-gates or serves without audio to logged-out viewers.
   */
  instagramCookiesB64?: string;
  /** Longest X video accepted (seconds). Checked from metadata before anything is downloaded. */
  maxVideoDurationSec: number;
  trustProxyHops: number;
  /** libx264 preset for the rare case where conversion is unavoidable (e.g. VP9-only sources). */
  transcodePreset: string;
  /** FFmpeg thread count; undefined keeps FFmpeg's automatic choice (default). */
  ffmpegThreads?: number;
  /** Optional privacy retention: delete finished job and transfer records older than this many days (>= 31). */
  usageRetentionDays?: number;
  /** Optional privacy retention: delete audit events older than this many days (>= 30). */
  auditRetentionDays?: number;
}

function int(name: string, fallback: number, env: NodeJS.ProcessEnv): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Environment variable ${name} must be a non-negative number`);
  return Math.floor(n);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const isProd = nodeEnv === 'production';

  const sessionSecret = env.SESSION_SECRET ?? '';
  const databaseUrl = env.DATABASE_URL?.trim() ?? '';

  const problems: string[] = [];
  if (sessionSecret.length < 32) problems.push('SESSION_SECRET must be at least 32 characters');
  if (!databaseUrl.startsWith('postgres://') && !databaseUrl.startsWith('postgresql://')) problems.push('DATABASE_URL must be set to a PostgreSQL connection string (postgresql://…)');
  if (problems.length > 0) {
    // Refuse to start insecurely. In development we still fail loudly so misconfiguration is obvious.
    throw new Error(`Invalid configuration:\n - ${problems.join('\n - ')}`);
  }

  const origins = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (!isProd && origins.length === 0) origins.push('http://localhost:5173', 'http://127.0.0.1:5173');

  return {
    nodeEnv,
    port: int('PORT', 8080, env),
    sessionSecret,
    databaseUrl,
    adminBootstrapUsername: env.ADMIN_BOOTSTRAP_USERNAME?.trim() || undefined,
    adminBootstrapPasswordHash: env.ADMIN_BOOTSTRAP_PASSWORD_HASH?.trim() || undefined,
    allowedOrigins: origins,
    tempDir: env.TEMP_DIR?.trim() || path.join(os.tmpdir(), 'downloadpunk-work'),
    fileTtlMs: int('FILE_TTL_MINUTES', 30, env) * 60_000,
    maxFileSizeBytes: int('MAX_FILE_SIZE_MB', 1024, env) * 1024 * 1024,
    maxConcurrentJobs: Math.max(1, int('MAX_CONCURRENT_JOBS', 2, env)),
    maxQueuedJobs: int('MAX_QUEUED_JOBS', 6, env),
    jobTimeoutMs: int('JOB_TIMEOUT_SECONDS', 600, env) * 1000,
    sessionTtlMs: Math.max(1, int('SESSION_TTL_DAYS', 30, env)) * 24 * 60 * 60_000,
    adminSessionTtlMs: Math.max(1, int('ADMIN_SESSION_TTL_HOURS', 12, env)) * 60 * 60_000,
    downloadTokenTtlMs: int('DOWNLOAD_TOKEN_TTL_MINUTES', 20, env) * 60_000,
    ytdlpPath: env.YTDLP_PATH?.trim() || 'yt-dlp',
    ffmpegPath: env.FFMPEG_PATH?.trim() || 'ffmpeg',
    ffprobePath: env.FFPROBE_PATH?.trim() || 'ffprobe',
    ytdlpEgressPinning: !['off', 'false', '0', 'no'].includes((env.YTDLP_EGRESS_PINNING ?? '').trim().toLowerCase()),
    cookiesB64: env.YTDLP_COOKIES_B64?.trim() || undefined,
    instagramCookiesB64: env.INSTAGRAM_COOKIES_B64?.trim() || undefined,
    maxVideoDurationSec: Math.max(1, int('MAX_VIDEO_DURATION_SECONDS', 300, env)),
    trustProxyHops: int('TRUST_PROXY_HOPS', isProd ? 1 : 0, env),
    transcodePreset: ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow'].includes(env.TRANSCODE_PRESET ?? '')
      ? env.TRANSCODE_PRESET!
      : 'veryfast',
    usageRetentionDays: retentionDays('USAGE_RETENTION_DAYS', 31, env),
    auditRetentionDays: retentionDays('AUDIT_RETENTION_DAYS', 30, env),
    ffmpegThreads: (() => {
      const n = Number(env.FFMPEG_THREADS);
      return Number.isInteger(n) && n >= 1 && n <= 64 ? n : undefined;
    })(),
  };
}

/**
 * Optional retention period in days. Unset (or empty) keeps records indefinitely. Values below the minimum are
 * refused at start-up, because the monthly usage limits need at least a month of records.
 */
function retentionDays(name: string, min: number, env: NodeJS.ProcessEnv): number | undefined {
  const raw = env[name]?.trim();
  if (!raw) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > 36_500) throw new Error(`Invalid configuration:\n - ${name} must be a whole number of days, at least ${min}`);
  return n;
}
