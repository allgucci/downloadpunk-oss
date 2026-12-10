import type { Platform } from './platform';

/** Public (non-secret) API origin, e.g. https://api.example.com */
export const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '').replace(/\/+$/, '');

export type JobStatus = 'queued' | 'resolving' | 'extracting' | 'downloading' | 'processing' | 'ready' | 'failed' | 'expired';

export interface JobResultView {
  fileName: string;
  sizeBytes: number;
  width: number;
  height: number;
  fps?: number;
  durationSec?: number;
  videoCodec: string;
  audioCodec?: string;
  uploader?: string;
  watermark: 'clean-source' | 'watermarked' | 'not-applicable';
  reencoded: { video: boolean; audio: boolean };
  /** Absent on results from older API versions. */
  audioStatus?: 'present' | 'none' | 'unavailable' | 'retrieval-failed' | 'merge-failed';
  /** A lower-resolution stream with sound was used because the separate audio could not be retrieved. */
  audioFallback?: boolean;
  /** The post held several videos; this is the one that was saved (X). */
  item?: { index: number; count: number };
}

export interface JobView {
  id: string;
  status: JobStatus;
  platform: Platform;
  sourceUrl: string;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number;
  progress: { percent?: number; downloadedBytes?: number; totalBytes?: number };
  title?: string;
  thumbnail?: string;
  error?: { code: string; message: string };
  result?: JobResultView;
  downloadUrl?: string;
  previewUrl?: string;
}

export interface AccountUser {
  id: string;
  username: string;
  role: 'admin' | 'user';
}

export interface LoginResult {
  token: string;
  expiresAt: number;
  user: AccountUser;
}

export interface AccountSummary {
  user: AccountUser;
  timezone: string;
  usage: { downloadsToday: number; downloadsThisMonth: number; bytesThisMonth: number };
  limits: { dailyDownloads: number | null; monthlyDownloads: number | null; monthlyTransferBytes: number | null; maxConcurrentJobs: number | null };
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

export async function call<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  if (!API_BASE) throw new ApiError('CONFIG', 'The API address is not configured (VITE_API_BASE_URL).', 0);
  const headers = new Headers(init.headers);
  if (init.body) headers.set('Content-Type', 'application/json');
  if (init.token) headers.set('Authorization', `Bearer ${init.token}`);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError('NETWORK', 'Cannot reach DownloadPunk. Check your connection.', 0);
  }
  if (res.status === 204) return undefined as T;
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // non-JSON error
  }
  if (!res.ok) {
    const e = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(e?.code ?? 'HTTP_' + res.status, e?.message ?? `Request failed (${res.status}).`, res.status);
  }
  return body as T;
}

/** Shown if this app version talks to the previous (single-password) API, e.g. during a deployment or rollback. */
export const UPDATING_MESSAGE = 'DownloadPunk is being updated. Please try again in a few minutes.';

/** Accepts a login response only from the account-based API (the previous API returned no account). */
export function assertAccountLogin(r: LoginResult): LoginResult {
  if (!r || typeof r.token !== 'string' || typeof r.user?.id !== 'string') throw new ApiError('UPDATING', UPDATING_MESSAGE, 503);
  return r;
}

export const api = {
  login: async (username: string, password: string) =>
    assertAccountLogin(await call<LoginResult>('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) })),
  session: (token: string) => call<{ authenticated: boolean; expiresAt: number; user: AccountUser }>('/api/auth/session', { token }),
  logout: (token: string) => call<void>('/api/auth/logout', { method: 'POST', token }),
  me: (token: string) => call<AccountSummary>('/api/me', { token }),
  createJob: (token: string, url: string) =>
    call<{ job: JobView; deduped: boolean }>('/api/jobs', { method: 'POST', token, body: JSON.stringify({ url }) }),
  getJob: (token: string, id: string, signal?: AbortSignal) => call<{ job: JobView }>(`/api/jobs/${encodeURIComponent(id)}`, { token, signal }),
  deleteJob: (token: string, id: string) => call<void>(`/api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE', token }),
};

/**
 * Absolute URL for a server-relative file path returned by the API. `purpose` tells the server's usage log why the
 * file is fetched (informational only: the bytes are always measured by the server itself).
 */
export function absoluteApiUrl(path: string | undefined, purpose?: 'download' | 'share-preload'): string | undefined {
  if (!path) return undefined;
  if (!path.startsWith('/api/')) return undefined; // never follow arbitrary URLs
  return `${API_BASE}${path}${purpose ? `${path.includes('?') ? '&' : '?'}purpose=${purpose}` : ''}`;
}
