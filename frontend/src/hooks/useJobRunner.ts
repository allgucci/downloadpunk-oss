import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type JobView } from '../lib/api';
import { detectPlatform, type Detected } from '../lib/platform';
import { SubmissionGuard } from '../lib/submissionGuard';

export interface RunnerState {
  input?: Detected;
  job?: JobView;
  error?: { code: string; message: string };
  submitting: boolean;
}

const TERMINAL = new Set(['ready', 'failed', 'expired']);
const POLL_MS = 900;
/** While a result is on screen, refresh it so the short-lived download token never goes stale. */
const READY_REFRESH_MS = 4 * 60_000;
/** A status request that has not answered by then is abandoned and retried (e.g. a stalled mobile connection). */
export const POLL_TIMEOUT_MS = 15_000;
/** On return to the foreground, a request older than this is assumed frozen by the OS and replaced. */
const STALE_REQUEST_MS = 4_000;

interface PollState {
  timer?: number;
  abort?: AbortController;
  jobId?: string;
  input?: Detected;
  /** onFinished has been reported for this job. */
  finished?: boolean;
  /** No more polling: the job failed, expired or is gone. */
  done?: boolean;
  /** When the in-flight request started (undefined when none is in flight). */
  inFlightSince?: number;
}

export function useJobRunner(opts: {
  token: string;
  onUnauthorized: () => void;
  onFinished: (job: JobView, input: Detected) => void;
}) {
  const guard = useMemo(() => new SubmissionGuard(), []);
  const [state, setState] = useState<RunnerState>({ submitting: false });
  const pollRef = useRef<PollState>({});
  const optsRef = useRef(opts);
  useEffect(() => {
    optsRef.current = opts;
  });

  const stopPolling = useCallback(() => {
    const p = pollRef.current;
    if (p.timer) window.clearTimeout(p.timer);
    p.abort?.abort();
    pollRef.current = {};
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  /**
   * One status request at a time: any pending timer is cleared first, and the request is abandoned after
   * POLL_TIMEOUT_MS (then retried with back-off), so a stalled connection never stops the updates.
   */
  const poll = useCallback(
    (jobId: string, input: Detected, failures = 0) => {
      const p = pollRef.current;
      if (p.timer) window.clearTimeout(p.timer);
      p.abort?.abort();
      const abort = new AbortController();
      let timedOut = false;
      const timeout = window.setTimeout(() => {
        timedOut = true;
        abort.abort();
      }, POLL_TIMEOUT_MS);
      pollRef.current = { ...p, timer: undefined, abort, jobId, input, inFlightSince: Date.now() };
      const current = () => pollRef.current.jobId === jobId && pollRef.current.abort === abort;
      const schedule = (delay: number, nextFailures: number) => {
        pollRef.current.timer = window.setTimeout(() => poll(jobId, input, nextFailures), delay);
      };
      api
        .getJob(optsRef.current.token, jobId, abort.signal)
        .then(({ job }) => {
          window.clearTimeout(timeout);
          if (!current()) return;
          pollRef.current.inFlightSince = undefined;
          setState((s) => ({ ...s, job, submitting: false }));
          const terminal = TERMINAL.has(job.status);
          if (terminal && !pollRef.current.finished) {
            pollRef.current.finished = true;
            guard.end(input.key);
            optsRef.current.onFinished(job, input);
          }
          if (!terminal || job.status === 'ready') schedule(terminal ? READY_REFRESH_MS : POLL_MS, 0);
          else pollRef.current.done = true;
        })
        .catch((err: unknown) => {
          window.clearTimeout(timeout);
          // Superseded (a newer request replaced this one) or stopped: nothing to do.
          if (!current() || ((err as Error).name === 'AbortError' && !timedOut)) return;
          pollRef.current.inFlightSince = undefined;
          if (err instanceof ApiError && err.status === 401) {
            pollRef.current.done = true;
            guard.end(input.key);
            optsRef.current.onUnauthorized();
            return;
          }
          if (err instanceof ApiError && err.status === 404) {
            pollRef.current.done = true;
            guard.end(input.key);
            setState((s) => ({ ...s, submitting: false, error: { code: 'NOT_FOUND', message: 'The server restarted and lost this video. Paste the link again.' } }));
            return;
          }
          // Transient network trouble (e.g. phone switching networks, or a timeout): back off and keep trying.
          if (failures < 20) {
            schedule(Math.min(8000, 1000 * 2 ** Math.min(failures, 3)), failures + 1);
          } else {
            pollRef.current.done = true;
            guard.end(input.key);
            setState((s) => ({ ...s, submitting: false, error: { code: 'NETWORK', message: 'Lost connection to DownloadPunk.' } }));
          }
        });
    },
    [guard],
  );

  /**
   * Foreground recovery. iOS suspends timers and network activity while the app is in the background, so on
   * return the job status is refreshed at once instead of waiting for the next (possibly frozen) timer. A
   * request that is still fresh is left alone, so focus + visibility events firing together cause one request.
   */
  const resume = useCallback(() => {
    const p = pollRef.current;
    if (!p.jobId || !p.input || p.done) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (p.inFlightSince !== undefined && Date.now() - p.inFlightSince < STALE_REQUEST_MS) return;
    poll(p.jobId, p.input, 0);
  }, [poll]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') resume();
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) resume();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', resume);
    window.addEventListener('online', resume);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume);
    };
  }, [resume]);

  /**
   * Submits pasted text. Returns false when it was ignored (not a supported link, or a duplicate event).
   * `force` re-submits a link that was recently processed (explicit user action), but never one in flight.
   */
  const submit = useCallback(
    (text: string, submitOpts: { force?: boolean } = {}): boolean => {
      const detected = detectPlatform(text);
      if (!detected) return false;
      if (!guard.tryBegin(detected.key, submitOpts)) return false;
      stopPolling();
      setState({ input: detected, submitting: true });
      api
        .createJob(optsRef.current.token, detected.url)
        .then(({ job }) => {
          setState((s) => ({ ...s, job }));
          poll(job.id, detected);
        })
        .catch((err: unknown) => {
          guard.end(detected.key);
          if (err instanceof ApiError && err.status === 401) {
            optsRef.current.onUnauthorized();
            return;
          }
          const e = err instanceof ApiError ? { code: err.code, message: err.message } : { code: 'UNKNOWN', message: 'Something went wrong.' };
          setState({ input: detected, submitting: false, error: e });
        });
      return true;
    },
    [guard, poll, stopPolling],
  );

  const reset = useCallback(() => {
    stopPolling();
    setState({ submitting: false });
  }, [stopPolling]);

  return { state, submit, reset };
}
