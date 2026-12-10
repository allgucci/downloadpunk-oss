import { AuthService } from './auth/authService.js';
import type { AppConfig } from './config.js';
import type { Db } from './db/database.js';
import { JobManager, type JobManagerOptions } from './jobs/jobManager.js';
import { SettingsService } from './settings.js';
import { AnalyticsService } from './usage/analytics.js';
import { UsageService } from './usage/usageService.js';
import { UserService } from './users/userService.js';

export interface Services {
  db: Db;
  settings: SettingsService;
  usage: UsageService;
  jobs: JobManager;
  auth: AuthService;
  users: UserService;
  analytics: AnalyticsService;
}

/** Wires the services together. Job lifecycle events feed usage accounting; revoking access cancels jobs. */
export function createServices(db: Db, config: Pick<AppConfig, 'sessionTtlMs' | 'adminSessionTtlMs'>, jobOptions: Omit<JobManagerOptions, 'hooks'>): Services {
  const logger = jobOptions.logger ?? console;
  const settings = new SettingsService(db);
  const usage = new UsageService(db, settings, logger);
  // Database time of each job's background lifecycle writes, reported in one line once the job is recorded.
  const startDbMs = new Map<string, Promise<number>>();
  const elapsed = (p: Promise<unknown>) => {
    const start = performance.now();
    return p.then(() => Math.round(performance.now() - start));
  };
  const jobs = new JobManager({
    ...jobOptions,
    hooks: {
      onStarted: (job) => {
        startDbMs.set(job.id, elapsed(usage.markStarted(job.id)));
      },
      onSettled: (job, outcome) => {
        const started = startDbMs.get(job.id) ?? Promise.resolve(0);
        startDbMs.delete(job.id);
        const queueMs = job.startedAt ? job.startedAt - job.createdAt : undefined;
        const settled = usage.settle(
          job.id,
          outcome.status === 'succeeded'
            ? {
                status: 'succeeded',
                processingMs: outcome.processingMs,
                result: {
                  width: outcome.result.width,
                  height: outcome.result.height,
                  durationSec: outcome.result.durationSec,
                  sizeBytes: outcome.result.sizeBytes,
                  sourceBytes: outcome.result.sourceBytes,
                  videoCodec: outcome.result.videoCodec,
                  audioCodec: outcome.result.audioCodec,
                  reencoded: outcome.result.reencoded.video || outcome.result.reencoded.audio,
                },
              }
            : outcome,
        );
        void Promise.all([started, elapsed(settled)]).then(([startMs, settleMs]) => {
          logger.info(
            `[job ${job.id}] recorded ${outcome.status}: queue ${queueMs ?? '-'}ms, preparation ${outcome.processingMs ?? '-'}ms (db start ${startMs}ms, settle ${settleMs}ms)`,
          );
        });
      },
    },
  });
  const auth = new AuthService(db, { appSessionTtlMs: config.sessionTtlMs, adminSessionTtlMs: config.adminSessionTtlMs, logger });
  const users = new UserService(db, settings, async (userId) => {
    await jobs.removeForUser(userId);
  });
  const analytics = new AnalyticsService(db, settings);
  return { db, settings, usage, jobs, auth, users, analytics };
}
