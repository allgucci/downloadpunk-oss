import type { NextFunction, Request, Response } from 'express';
import { AppError } from './errors.js';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function bearer(req: Request): string | undefined {
  const h = req.get('authorization');
  return h?.startsWith('Bearer ') ? h.slice(7).trim() : undefined;
}

export function idParam(req: Request, name = 'id'): string {
  const v = req.params[name];
  if (typeof v !== 'string' || !UUID.test(v)) throw new AppError('NOT_FOUND', 'Not found.');
  return v;
}

export function queryString(req: Request, name: string): string | undefined {
  const v = req.query[name];
  return typeof v === 'string' && v.length <= 200 ? v : undefined;
}

export function queryInt(req: Request, name: string): number | undefined {
  const v = queryString(req, name);
  if (v === undefined || !/^\d{1,7}$/.test(v)) return undefined;
  return Number(v);
}

/** Wraps an async route handler so rejections reach the error middleware. */
export function route(fn: (req: Request, res: Response) => Promise<void> | void) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve()
      .then(() => fn(req, res))
      .catch(next);
  };
}

/** Responses that must never be stored by browsers, proxies or CDNs. */
export function noStore(_req: Request, res: Response, next: NextFunction) {
  res.set({ 'Cache-Control': 'no-store, private, max-age=0', Pragma: 'no-cache', Expires: '0' });
  next();
}

/** Serialises async work per key (single-instance; used so one user's parallel requests are handled in turn). */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>();
  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    const tail = prev.then(() => mine);
    this.tails.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

/**
 * Counts the response body bytes handed to the socket by this response (application level: excludes HTTP
 * headers and TLS overhead) and reports once, when the response finishes or the connection closes early.
 */
export function meterResponse(res: Response, onDone: (bytes: number, finished: boolean) => void): void {
  let bytes = 0;
  const size = (chunk: unknown) => (typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk instanceof Uint8Array ? chunk.byteLength : 0);
  const write = res.write.bind(res) as (...args: unknown[]) => boolean;
  const end = res.end.bind(res) as (...args: unknown[]) => Response;
  res.write = ((chunk: unknown, ...rest: unknown[]) => {
    bytes += size(chunk);
    return write(chunk, ...rest);
  }) as Response['write'];
  res.end = ((chunk?: unknown, ...rest: unknown[]) => {
    if (chunk !== undefined && typeof chunk !== 'function') bytes += size(chunk);
    return end(chunk, ...rest);
  }) as Response['end'];
  let reported = false;
  const report = (finished: boolean) => {
    if (reported) return;
    reported = true;
    onDone(bytes, finished);
  };
  res.on('finish', () => report(true));
  res.on('close', () => report(res.writableFinished));
}
