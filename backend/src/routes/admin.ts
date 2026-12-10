import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import type { AuthContext } from '../auth/authService.js';
import type { AppConfig } from '../config.js';
import { AppError } from '../errors.js';
import { bearer, idParam, noStore, queryInt, queryString, route } from '../http.js';
import type { Services } from '../services.js';
import { JOB_STATUSES, PLATFORMS, type PlatformFilter } from '../usage/analytics.js';
import { resolveRange } from '../usage/time.js';

const loginBody = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(1024) });
const ownPasswordBody = z.object({ currentPassword: z.string().min(1).max(1024), newPassword: z.string().max(1024) }).strict();

type AdminRequest = Request & { admin?: AuthContext };

export interface AdminLinks {
  railwayProject: string | null;
  railwayUsage: string;
  vercelUsage: string;
}

export function adminLinks(env: NodeJS.ProcessEnv = process.env): AdminLinks {
  const projectId = env.RAILWAY_PROJECT_ID?.trim();
  return {
    railwayProject: projectId && /^[0-9a-f-]{36}$/.test(projectId) ? `https://railway.com/project/${projectId}` : null,
    railwayUsage: env.RAILWAY_USAGE_URL?.trim() || 'https://railway.com/workspace/usage',
    vercelUsage: env.VERCEL_USAGE_URL?.trim() || 'https://vercel.com/dashboard/usage',
  };
}

function platformQuery(req: Request): PlatformFilter | undefined {
  const p = queryString(req, 'platform');
  return (PLATFORMS as readonly string[]).includes(p ?? '') ? (p as PlatformFilter) : undefined;
}

/**
 * Administrator API. Every route except login is behind `requireAdmin`, which validates an administrator
 * session token against the database on each request and re-checks the account's CURRENT role, so a demoted,
 * disabled or deleted administrator loses access immediately. Frontend route guards are only cosmetic.
 */
export function createAdminRouter(s: Services, deps: { config: AppConfig; loginLimiters: RequestHandler[]; links: AdminLinks }) {
  const router = express.Router();
  router.use(noStore);

  const requireAdmin = (req: AdminRequest, _res: Response, next: NextFunction) => {
    s.auth
      .authenticate(bearer(req), 'admin')
      .then((ctx) => {
        if (!ctx) return next(new AppError('UNAUTHORIZED', 'Please sign in as an administrator.'));
        if (ctx.user.role !== 'admin') return next(new AppError('FORBIDDEN', 'Administrator access required.'));
        req.admin = ctx;
        next();
      })
      .catch(next);
  };
  const admin = (req: Request) => (req as AdminRequest).admin!;

  router.post(
    '/auth/login',
    ...deps.loginLimiters,
    route(async (req, res) => {
      const parsed = loginBody.safeParse(req.body);
      if (!parsed.success) throw new AppError('UNAUTHORIZED', 'Incorrect username or password.');
      const out = await s.auth.login(parsed.data.username, parsed.data.password, 'admin');
      res.json(out);
    }),
  );

  router.use(requireAdmin);

  router.get('/auth/session', (req, res) => {
    const ctx = admin(req);
    res.json({ authenticated: true, expiresAt: ctx.expiresAt.getTime(), user: ctx.user });
  });

  router.post(
    '/auth/logout',
    route(async (req, res) => {
      await s.auth.logout(admin(req));
      res.status(204).end();
    }),
  );

  router.post(
    '/account/password',
    route(async (req, res) => {
      const body = ownPasswordBody.safeParse(req.body);
      if (!body.success) throw new AppError('INVALID_INPUT', 'Enter your current password and a new password.');
      await s.auth.changeOwnPassword(admin(req), body.data.currentPassword, body.data.newPassword);
      res.status(204).end();
    }),
  );

  router.get(
    '/overview',
    route(async (req, res) => {
      const { reportingTimezone } = await s.settings.get();
      const range = resolveRange({ range: queryString(req, 'range'), from: queryString(req, 'from'), to: queryString(req, 'to') }, reportingTimezone);
      res.json({ ...(await s.analytics.overview(range)), links: deps.links });
    }),
  );

  // ----- Users ---------------------------------------------------------------------------------------------
  router.get(
    '/users',
    route(async (req, res) => {
      const status = queryString(req, 'status');
      res.json(
        await s.users.list({
          q: queryString(req, 'q'),
          status: status === 'active' || status === 'disabled' ? status : 'all',
          page: queryInt(req, 'page'),
          pageSize: queryInt(req, 'pageSize'),
        }),
      );
    }),
  );

  router.post(
    '/users',
    route(async (req, res) => {
      res.status(201).json({ user: await s.users.create(admin(req).user.id, req.body) });
    }),
  );

  router.get(
    '/users/:id',
    route(async (req, res) => {
      res.json({ user: await s.users.get(idParam(req)) });
    }),
  );

  router.patch(
    '/users/:id',
    route(async (req, res) => {
      res.json({ user: await s.users.update(admin(req).user.id, idParam(req), req.body) });
    }),
  );

  router.post(
    '/users/:id/password',
    route(async (req, res) => {
      await s.users.resetPassword(admin(req).user.id, idParam(req), req.body);
      res.status(204).end();
    }),
  );

  router.post(
    '/users/:id/disable',
    route(async (req, res) => {
      res.json({ user: await s.users.setStatus(admin(req).user.id, idParam(req), 'disabled') });
    }),
  );

  router.post(
    '/users/:id/enable',
    route(async (req, res) => {
      res.json({ user: await s.users.setStatus(admin(req).user.id, idParam(req), 'active') });
    }),
  );

  router.post(
    '/users/:id/revoke-sessions',
    route(async (req, res) => {
      const ctx = admin(req);
      const id = idParam(req);
      // Revoking your own sessions keeps the one you are using right now.
      const revoked = await s.users.revokeSessions(ctx.user.id, id, id === ctx.user.id ? ctx.sessionId : undefined);
      if (id !== ctx.user.id) await s.jobs.removeForUser(id);
      res.json({ revoked });
    }),
  );

  router.put(
    '/users/:id/limits',
    route(async (req, res) => {
      res.json({ limits: await s.users.setLimits(admin(req).user.id, idParam(req), req.body) });
    }),
  );

  router.delete(
    '/users/:id',
    route(async (req, res) => {
      await s.users.delete(admin(req).user.id, idParam(req));
      res.status(204).end();
    }),
  );

  router.get(
    '/users/:id/analytics',
    route(async (req, res) => {
      const id = idParam(req);
      await s.users.get(id); // 404 for unknown or deleted accounts
      const { reportingTimezone } = await s.settings.get();
      const range = resolveRange({ range: queryString(req, 'range'), from: queryString(req, 'from'), to: queryString(req, 'to') }, reportingTimezone);
      res.json(await s.analytics.userAnalytics(id, range, platformQuery(req)));
    }),
  );

  // ----- Activity, audit, settings -------------------------------------------------------------------------
  router.get(
    '/activity',
    route(async (req, res) => {
      const { reportingTimezone } = await s.settings.get();
      const range = resolveRange({ range: queryString(req, 'range') ?? 'all', from: queryString(req, 'from'), to: queryString(req, 'to') }, reportingTimezone);
      const userId = queryString(req, 'userId');
      if (userId !== undefined && !/^[0-9a-f-]{36}$/.test(userId)) throw new AppError('INVALID_INPUT', 'Invalid user filter.');
      const status = queryString(req, 'status');
      res.json(
        await s.analytics.activity({
          range,
          userId,
          platform: platformQuery(req),
          status: (JOB_STATUSES as readonly string[]).includes(status ?? '') ? (status as (typeof JOB_STATUSES)[number]) : undefined,
          page: queryInt(req, 'page'),
          pageSize: queryInt(req, 'pageSize'),
        }),
      );
    }),
  );

  router.get(
    '/audit',
    route(async (req, res) => {
      const target = queryString(req, 'userId');
      res.json(await s.analytics.audit({ page: queryInt(req, 'page'), pageSize: queryInt(req, 'pageSize'), targetUserId: target && /^[0-9a-f-]{36}$/.test(target) ? target : undefined }));
    }),
  );

  router.get(
    '/settings',
    route(async (_req, res) => {
      res.json({ settings: await s.settings.get(), links: deps.links, limits: globalLimits(deps.config) });
    }),
  );

  router.put(
    '/settings',
    route(async (req, res) => {
      res.json({ settings: await s.settings.update(admin(req).user.id, req.body) });
    }),
  );

  return router;
}

/** Application-wide protections (read-only here; configured with Railway variables). */
function globalLimits(c: AppConfig) {
  return {
    maxConcurrentJobs: c.maxConcurrentJobs,
    maxQueuedJobs: c.maxQueuedJobs,
    maxFileSizeBytes: c.maxFileSizeBytes,
    jobTimeoutSec: Math.round(c.jobTimeoutMs / 1000),
    fileTtlMin: Math.round(c.fileTtlMs / 60_000),
    maxXVideoDurationSec: c.maxVideoDurationSec,
    appSessionTtlDays: Math.round(c.sessionTtlMs / 86_400_000),
    adminSessionTtlHours: Math.round(c.adminSessionTtlMs / 3_600_000),
  };
}
