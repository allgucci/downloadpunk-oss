import { randomUUID } from 'node:crypto';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { z } from 'zod';
import type { AuthContext } from './auth/authService.js';
import { createDownloadToken, verifyDownloadToken } from './auth/crypto.js';
import { normalizeUsername } from './auth/passwords.js';
import type { AppConfig } from './config.js';
import type { TransferPurpose } from './db/database.js';
import { AppError, toAppError } from './errors.js';
import { bearer, KeyedMutex, meterResponse, noStore, route, UUID } from './http.js';
import type { Job } from './jobs/jobManager.js';
import { parseVideoUrl } from './platforms/detect.js';
import { adminLinks, createAdminRouter, type AdminLinks } from './routes/admin.js';
import type { Services } from './services.js';
import type { TempStore } from './storage/tempStore.js';

export interface HealthInfo {
  ytdlp: string | null;
  ffmpeg: string | null;
}

export interface AppDeps {
  config: AppConfig;
  services: Services;
  store: TempStore;
  health: () => HealthInfo;
  /** Resolves true when the database answers. */
  dbHealthy?: () => Promise<boolean>;
  links?: AdminLinks;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

const loginBody = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(1024) });
/** Message for a cached copy of the old single-password app, which sends a password without a username. */
export const OUTDATED_APP_MESSAGE = 'DownloadPunk has been updated. Close the app completely and reopen it, then sign in with the username and password from your administrator.';
const jobBody = z.object({ url: z.string().min(1).max(4096) });
const PURPOSES: ReadonlySet<string> = new Set(['download', 'share-preload']);

type AuthedRequest = Request & { auth?: AuthContext };

function rateLimitHandler(_req: Request, _res: Response, next: NextFunction) {
  next(new AppError('RATE_LIMITED', 'Too many requests. Please wait a moment and try again.'));
}

export function createApp(deps: AppDeps) {
  const { config, store, services } = deps;
  const { jobs, auth, usage } = services;
  const logger = deps.logger ?? console;
  const app = express();

  app.set('trust proxy', config.trustProxyHops);
  app.disable('x-powered-by');
  app.disable('etag');

  app.use(
    helmet({
      // The PWA (different origin) needs to embed the prepared video in a <video> element.
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    }),
  );

  // Authentication uses bearer tokens in the Authorization header, never cookies (credentials: false): browsers
  // cannot attach them to cross-site requests on their own, so classic CSRF does not apply. CORS additionally
  // limits which origins may read responses.
  const allowed = new Set(config.allowedOrigins);
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || allowed.has(origin)),
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type', 'Range'],
      exposedHeaders: ['Content-Length', 'Content-Disposition', 'Content-Range', 'Accept-Ranges'],
      credentials: false,
      maxAge: 600,
    }),
  );

  app.use(express.json({ limit: '8kb' }));

  // ----- Health (public, no secrets) ------------------------------------------------------------------------
  app.get(
    '/health',
    route(async (_req, res) => {
      const h = deps.health();
      const database = deps.dbHealthy ? await deps.dbHealthy() : true;
      const ok = Boolean(h.ytdlp && h.ffmpeg && database);
      // `auth` identifies the authentication generation, so deployments can confirm which API version is live.
      res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', auth: 'accounts', ytdlp: h.ytdlp, ffmpeg: Boolean(h.ffmpeg), database, uptimeSec: Math.round(process.uptime()) });
    }),
  );

  // ----- Rate limits ---------------------------------------------------------------------------------------
  const loginPerIp = rateLimit({ windowMs: 15 * 60_000, limit: 10, skipSuccessfulRequests: true, standardHeaders: 'draft-8', legacyHeaders: false, handler: rateLimitHandler });
  // Per account: keyed by the submitted username whether or not it exists, so the limiter itself reveals nothing.
  const loginPerAccount = rateLimit({
    windowMs: 15 * 60_000,
    limit: 10,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `acct:${normalizeUsername(typeof req.body?.username === 'string' ? req.body.username : '').slice(0, 64)}`,
    standardHeaders: false,
    legacyHeaders: false,
    handler: rateLimitHandler,
  });
  const loginGlobal = rateLimit({
    windowMs: 60 * 60_000,
    limit: 200,
    skipSuccessfulRequests: true,
    keyGenerator: () => 'global',
    standardHeaders: false,
    legacyHeaders: false,
    handler: rateLimitHandler,
  });
  const loginLimiters = [loginGlobal, loginPerIp, loginPerAccount];
  const jobCreateLimit = rateLimit({ windowMs: 10 * 60_000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false, handler: rateLimitHandler });
  const apiLimit = rateLimit({ windowMs: 60_000, limit: 240, standardHeaders: 'draft-8', legacyHeaders: false, handler: rateLimitHandler });
  app.use('/api', apiLimit);

  // ----- Administrator API (separate router, separate session kind) -----------------------------------------
  app.use('/api/admin', createAdminRouter(services, { config, loginLimiters, links: deps.links ?? adminLinks() }));

  // ----- User auth -----------------------------------------------------------------------------------------
  const requireUser = (req: AuthedRequest, _res: Response, next: NextFunction) => {
    auth
      .authenticate(bearer(req), 'app')
      .then((ctx) => {
        if (!ctx) return next(new AppError('UNAUTHORIZED', 'Please sign in.'));
        req.auth = ctx;
        next();
      })
      .catch(next);
  };
  const who = (req: Request) => (req as AuthedRequest).auth!;

  app.post(
    '/api/auth/login',
    ...loginLimiters,
    noStore,
    route(async (req, res) => {
      const parsed = loginBody.safeParse(req.body);
      if (!parsed.success) {
        const body = req.body as { username?: unknown; password?: unknown } | undefined;
        if (body && typeof body.password === 'string' && body.username === undefined) throw new AppError('UNAUTHORIZED', OUTDATED_APP_MESSAGE);
        throw new AppError('UNAUTHORIZED', 'Incorrect username or password.');
      }
      const out = await auth.login(parsed.data.username, parsed.data.password, 'app');
      res.json(out);
    }),
  );

  app.get('/api/auth/session', requireUser, noStore, (req, res) => {
    const ctx = who(req);
    res.json({ authenticated: true, expiresAt: ctx.expiresAt.getTime(), user: ctx.user });
  });

  app.post(
    '/api/auth/logout',
    requireUser,
    noStore,
    route(async (req, res) => {
      await auth.logout(who(req));
      res.status(204).end();
    }),
  );

  /** The signed-in user's own account details, usage and limits (never anyone else's). */
  app.get(
    '/api/me',
    requireUser,
    noStore,
    route(async (req, res) => {
      const ctx = who(req);
      res.json({ user: ctx.user, ...(await usage.accountSummary(ctx.user.id)) });
    }),
  );

  // ----- Jobs ------------------------------------------------------------------------------------------------
  const view = (job: Job, sessionId: string) => {
    const ready = job.status === 'ready' && job.result;
    const dt = ready ? createDownloadToken(config.sessionSecret, job.id, sessionId, config.downloadTokenTtlMs) : undefined;
    const base = `/api/jobs/${job.id}/file?dt=${encodeURIComponent(dt ?? '')}`;
    return {
      id: job.id,
      status: job.status,
      platform: job.platform,
      sourceUrl: job.parsed.url,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      expiresAt: job.expiresAt,
      progress: job.progress,
      title: job.result?.title ?? job.title,
      thumbnail: job.result?.thumbnail ?? job.thumbnail,
      error: job.error,
      result: ready
        ? {
            fileName: job.result!.fileName,
            sizeBytes: job.result!.sizeBytes,
            width: job.result!.width,
            height: job.result!.height,
            fps: job.result!.fps,
            durationSec: job.result!.durationSec,
            videoCodec: job.result!.videoCodec,
            audioCodec: job.result!.audioCodec,
            uploader: job.result!.uploader,
            watermark: job.result!.watermark,
            reencoded: job.result!.reencoded,
            audioStatus: job.result!.audioStatus,
            audioFallback: job.result!.audioFallback,
            item: job.result!.item,
          }
        : undefined,
      downloadUrl: ready ? base : undefined,
      previewUrl: ready ? `${base}&disposition=inline` : undefined,
    };
  };

  /** A job is visible only to its owner. Anyone else gets the same 404 as for a job that does not exist. */
  const loadOwnJob = (id: string | undefined, userId: string): Job => {
    if (!id || !UUID.test(id)) throw new AppError('NOT_FOUND', 'That download no longer exists.');
    const job = jobs.get(id);
    if (!job || job.userId !== userId) throw new AppError('NOT_FOUND', 'That download no longer exists.');
    return job;
  };

  const creation = new KeyedMutex();
  app.post(
    '/api/jobs',
    requireUser,
    jobCreateLimit,
    noStore,
    route(async (req, res) => {
      const requestStart = performance.now();
      let dbMs = 0;
      const ctx = who(req);
      const parsedBody = jobBody.safeParse(req.body);
      if (!parsedBody.success) throw new AppError('INVALID_URL', 'Paste a TikTok, Instagram, Facebook or X video link.');
      const parsed = parseVideoUrl(parsedBody.data.url);
      // One user's job creations are handled one at a time, so a double tap cannot slip past de-duplication.
      const { job, deduped } = await creation.run(ctx.user.id, async () => {
        const existing = jobs.findLive(ctx.user.id, parsed.dedupeKey);
        if (existing) return { job: existing, deduped: true };
        if (!jobs.hasCapacity()) throw new AppError('BUSY', 'DownloadPunk is busy with other videos. Try again in a minute.');
        const id = randomUUID();
        const dbStart = performance.now();
        await usage.reserveJob({ id, userId: ctx.user.id, platform: parsed.platform });
        dbMs = performance.now() - dbStart;
        try {
          return jobs.create(parsed, { userId: ctx.user.id, id });
        } catch (err) {
          await usage.settle(id, { status: 'failed', code: toAppError(err).code });
          throw err;
        }
      });
      res.status(deduped ? 200 : 201).json({ job: view(job, ctx.sessionId), deduped });
      if (!deduped) logger.info(`[job ${job.id}] created ${parsed.platform} in ${Math.round(performance.now() - requestStart)}ms (db ${Math.round(dbMs)}ms)`);
    }),
  );

  app.get('/api/jobs/:id', requireUser, noStore, (req, res, next) => {
    try {
      const ctx = who(req);
      res.json({ job: view(loadOwnJob(req.params.id as string | undefined, ctx.user.id), ctx.sessionId) });
    } catch (err) {
      next(err);
    }
  });

  app.delete(
    '/api/jobs/:id',
    requireUser,
    route(async (req, res) => {
      const job = loadOwnJob(req.params.id as string | undefined, who(req).user.id);
      await jobs.remove(job.id);
      res.status(204).end();
    }),
  );

  /**
   * Streams the prepared MP4 straight from Railway to the device (Range requests supported, so iOS can preview
   * without holding the whole file). Access needs a download token bound to this job and to a still-valid
   * session of the job's owner (or that owner's bearer token). Every response that carries video payload is
   * metered server-side and recorded as one transfer event.
   */
  app.get(
    '/api/jobs/:id/file',
    route(async (req, res) => {
      const id = req.params.id as string | undefined;
      if (!id || !UUID.test(id)) throw new AppError('NOT_FOUND', 'That download no longer exists.');
      const dt = typeof req.query.dt === 'string' ? req.query.dt : undefined;
      const sessionId = verifyDownloadToken(config.sessionSecret, id, dt);
      const dbStart = performance.now();
      const ctx = sessionId ? await auth.sessionById(sessionId) : await auth.authenticate(bearer(req), 'app');
      if (!ctx) throw new AppError('UNAUTHORIZED', 'This download link has expired. Reopen DownloadPunk to get a fresh one.');

      const job = loadOwnJob(id, ctx.user.id);
      if (job.status === 'expired') throw new AppError('EXPIRED', 'This download has expired. Paste the link again to re-create it.');
      if (job.status !== 'ready' || !job.result) throw new AppError('NOT_FOUND', 'That video is not ready yet.');
      const file = job.result.filePath;
      if (!store.contains(job.id, file)) throw new AppError('NOT_FOUND', 'That download no longer exists.');
      await usage.assertTransferAllowed(ctx.user.id);
      const dbMs = Math.round(performance.now() - dbStart);

      const inline = req.query.disposition === 'inline';
      const requested = typeof req.query.purpose === 'string' ? req.query.purpose : '';
      const purpose: TransferPurpose = inline ? 'preview' : PURPOSES.has(requested) ? (requested as TransferPurpose) : 'unknown';
      const fileBytes = job.result.sizeBytes;
      const startedAt = new Date();
      const eventId = randomUUID();
      if (req.method === 'GET') {
        meterResponse(res, (bytesSent, finished) => {
          if (res.statusCode !== 200 && res.statusCode !== 206) return;
          let rangeStart: number | null = null;
          let rangeEnd: number | null = null;
          const cr = /^bytes (\d+)-(\d+)\/\d+$/.exec(String(res.getHeader('Content-Range') ?? ''));
          if (res.statusCode === 206 && cr) {
            rangeStart = Number(cr[1]);
            rangeEnd = Number(cr[2]);
          }
          const expected = Number(res.getHeader('Content-Length'));
          const complete = finished && (!Number.isFinite(expected) || bytesSent >= expected);
          const fullFile = res.statusCode === 200 || (rangeStart === 0 && rangeEnd === fileBytes - 1);
          // One concise line per payload response (no tokens or URLs): purpose, status, bytes, time, completion.
          if (bytesSent > 0) {
            const ms = Date.now() - startedAt.getTime();
            const range = rangeStart !== null ? ` bytes=${rangeStart}-${rangeEnd}` : '';
            const rate = ms > 0 ? ` (${(bytesSent / 1e6 / (ms / 1000)).toFixed(1)} MB/s)` : '';
            logger.info(
              `[job ${job.id}] delivery ${purpose} ${res.statusCode}${range} sent=${bytesSent}/${fileBytes} in ${ms}ms${rate} ${complete ? 'complete' : 'interrupted'} (db ${dbMs}ms)`,
            );
          }
          void usage.recordTransfer({
            id: eventId,
            jobId: job.id,
            userId: ctx.user.id,
            sessionId: ctx.sessionId,
            startedAt,
            endedAt: new Date(),
            httpStatus: res.statusCode,
            rangeStart,
            rangeEnd,
            fileBytes,
            bytesSent,
            complete,
            fullFile,
            purpose,
          });
        });
      }

      const name = job.result.fileName;
      res.set({
        'Content-Type': 'video/mp4',
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      await new Promise<void>((resolve, reject) => {
        res.sendFile(file, { dotfiles: 'deny', lastModified: false, cacheControl: false, acceptRanges: true }, (err) => {
          if (err && !res.headersSent) reject(new AppError('NOT_FOUND', 'That download no longer exists.'));
          else resolve();
        });
      });
    }),
  );

  // ----- Fallbacks -------------------------------------------------------------------------------------------
  app.use((_req, _res, next) => next(new AppError('NOT_FOUND', 'Not found.')));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    // Malformed JSON bodies and oversized payloads from express.json
    const status = (err as { status?: number; type?: string })?.status;
    let appErr: AppError;
    if (!(err instanceof AppError) && status === 413) appErr = new AppError('INVALID_URL', 'Request too large.');
    else if (!(err instanceof AppError) && status === 400) appErr = new AppError('INVALID_URL', 'Malformed request.');
    else appErr = toAppError(err);
    if (appErr.code === 'INTERNAL') logger.error('Unhandled error', err);
    if (res.headersSent) return;
    res.status(appErr.status).set('Cache-Control', 'no-store').json({ error: { code: appErr.code, message: appErr.message } });
  });

  return app;
}
