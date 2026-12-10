import { ApiError, call, type AccountUser } from '../lib/api';

/**
 * Administrator session. Kept in sessionStorage (not localStorage): it ends when the browser tab/window closes,
 * it is separate from the downloader session, and the server additionally expires it after 12 hours.
 */
const KEY = 'dp.admin.session.v1';

export interface AdminSession {
  token: string;
  expiresAt: number;
  user: AccountUser;
}

export function loadAdminSession(): AdminSession | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    const s = raw ? (JSON.parse(raw) as AdminSession) : null;
    if (!s?.token || !s.expiresAt || s.expiresAt <= Date.now() || s.user?.role !== 'admin') return null;
    return s;
  } catch {
    return null;
  }
}

export function saveAdminSession(s: AdminSession): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Private mode: the session simply lasts for this page.
  }
}

export function clearAdminSession(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}

export type RangePreset = 'today' | '7d' | '30d' | 'month' | 'all' | 'custom';
export interface RangeQuery {
  range: RangePreset;
  from?: string;
  to?: string;
}
export type Platform = 'tiktok' | 'instagram' | 'facebook' | 'x';

export interface Limits {
  dailyDownloads: number | null;
  monthlyDownloads: number | null;
  monthlyTransferBytes: number | null;
  maxConcurrentJobs: number | null;
}

export interface AdminUser {
  id: string;
  username: string;
  role: 'admin' | 'user';
  status: 'active' | 'disabled';
  createdAt: string;
  lastLoginAt: string | null;
  lastDownloadActivityAt: string | null;
  stats: { lifetimeDownloads: number; monthlyDownloads: number; monthlyBytesSent: number; lifetimeBytesSent: number };
}

export interface AdminUserDetail extends AdminUser {
  limits: Limits;
  activeSessions: number;
}

export interface SeriesPoint {
  bucket: string;
  succeeded: number;
  failed: number;
  outputBytes: number;
  bytesSent: number;
  processingMs: number;
}
export interface Series {
  unit: 'day' | 'month';
  points: SeriesPoint[];
}

export interface JobTotals {
  succeeded: number;
  failed: number;
  cancelled: number;
  inProgress: number;
  successRate: number | null;
  outputBytes: number;
  averageOutputBytes: number | null;
  sourceBytes: number;
  sourceMeasuredJobs: number;
  processingMs: number;
}

export interface TransferTotals {
  bytesSent: number;
  transfers: number;
  deliveries: number;
  repeatDeliveries: number;
  partialTransfers: number;
  interruptedTransfers: number;
  repeatBytes: number;
  partialBytes: number;
  interruptedBytes: number;
  sharePreloadBytes: number;
  previewBytes: number;
}

export interface Settings {
  egressPriceUsdPerGb: number;
  reportingTimezone: string;
}

export interface Links {
  railwayProject: string | null;
  railwayUsage: string;
  vercelUsage: string;
}

export interface PlatformRow {
  platform: Platform;
  succeeded: number;
  failed: number;
  outputBytes: number;
}

export interface Overview {
  range: { preset: RangePreset; from: string | null; to: string | null; tz: string };
  settings: Settings;
  users: { total: number; active: number; disabled: number; activeToday: number };
  jobs: JobTotals;
  transfers: TransferTotals;
  downloadsToday: number;
  downloadsThisMonth: number;
  estimatedEgressCostUsd: number;
  byPlatform: PlatformRow[];
  series: Series;
  topUsersByDownloads: { userId: string; username: string | null; succeeded: number }[];
  topUsersByBandwidth: { userId: string; username: string | null; bytesSent: number }[];
  links: Links;
}

export interface UserAnalytics {
  range: Overview['range'];
  platform: Platform | null;
  settings: Settings;
  jobs: JobTotals;
  transfers: TransferTotals;
  downloadsToday: number;
  downloadsThisMonth: number;
  estimatedEgressCostUsd: number;
  byPlatform: PlatformRow[];
  daily: Series;
  monthly: Series;
}

export interface ActivityItem {
  id: string;
  userId: string;
  username: string | null;
  platform: Platform;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  failureCode: string | null;
  requestedAt: string;
  completedAt: string | null;
  processingMs: number | null;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  outputBytes: number | null;
  sourceBytes: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  audioPresent: boolean | null;
  bytesSent: number;
  transfers: number;
  deliveries: number;
  repeatDeliveries: number;
  partialTransfers: number;
  interruptedTransfers: number;
  delivery: 'delivered' | 'partial' | 'interrupted' | 'not-transferred';
}

export interface Page<T> {
  page: number;
  pageSize: number;
  total: number;
  items: T[];
}

export interface AuditItem {
  id: number;
  occurredAt: string;
  action: string;
  details: Record<string, unknown>;
  actorUserId: string | null;
  actorUsername: string | null;
  targetUserId: string | null;
  targetUsername: string | null;
}

export interface GlobalLimits {
  maxConcurrentJobs: number;
  maxQueuedJobs: number;
  maxFileSizeBytes: number;
  jobTimeoutSec: number;
  fileTtlMin: number;
  maxXVideoDurationSec: number;
  appSessionTtlDays: number;
  adminSessionTtlHours: number;
}

function qs(params: Record<string, string | number | undefined | null>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
}

const rangeParams = (r: RangeQuery) => (r.range === 'custom' ? { range: r.range, from: r.from, to: r.to } : { range: r.range });

/** Thin client over /api/admin. Every call is authorised by the server; a 401 ends the portal session. */
export function adminApi(token: string, onUnauthorized: () => void) {
  const req = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    try {
      return await call<T>(`/api/admin${path}`, { ...init, token });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      throw err;
    }
  };
  const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
  return {
    logout: () => req<void>('/auth/logout', { method: 'POST' }),
    session: () => req<{ authenticated: boolean; expiresAt: number; user: AccountUser }>('/auth/session'),
    changePassword: (currentPassword: string, newPassword: string) => req<void>('/account/password', json('POST', { currentPassword, newPassword })),
    overview: (r: RangeQuery) => req<Overview>(`/overview${qs(rangeParams(r))}`),
    users: (q: { q?: string; status?: string; page?: number; pageSize?: number }) =>
      req<{ users: AdminUser[]; total: number; page: number; pageSize: number }>(`/users${qs(q)}`),
    createUser: (username: string, password: string) => req<{ user: AdminUser }>('/users', json('POST', { username, password })),
    user: (id: string) => req<{ user: AdminUserDetail }>(`/users/${encodeURIComponent(id)}`),
    updateUser: (id: string, patch: { username?: string; role?: 'admin' | 'user' }) => req<{ user: AdminUser }>(`/users/${encodeURIComponent(id)}`, json('PATCH', patch)),
    resetPassword: (id: string, password: string) => req<void>(`/users/${encodeURIComponent(id)}/password`, json('POST', { password })),
    setStatus: (id: string, status: 'active' | 'disabled') => req<{ user: AdminUser }>(`/users/${encodeURIComponent(id)}/${status === 'active' ? 'enable' : 'disable'}`, { method: 'POST' }),
    revokeSessions: (id: string) => req<{ revoked: number }>(`/users/${encodeURIComponent(id)}/revoke-sessions`, { method: 'POST' }),
    setLimits: (id: string, limits: Limits) => req<{ limits: Limits }>(`/users/${encodeURIComponent(id)}/limits`, json('PUT', limits)),
    deleteUser: (id: string) => req<void>(`/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    userAnalytics: (id: string, r: RangeQuery, platform?: Platform | '') => req<UserAnalytics>(`/users/${encodeURIComponent(id)}/analytics${qs({ ...rangeParams(r), platform })}`),
    activity: (q: RangeQuery & { userId?: string; platform?: string; status?: string; page?: number; pageSize?: number }) =>
      req<Page<ActivityItem>>(`/activity${qs({ ...rangeParams(q), userId: q.userId, platform: q.platform, status: q.status, page: q.page, pageSize: q.pageSize })}`),
    audit: (q: { page?: number; pageSize?: number; userId?: string }) => req<Page<AuditItem>>(`/audit${qs(q)}`),
    settings: () => req<{ settings: Settings; links: Links; limits: GlobalLimits }>('/settings'),
    updateSettings: (patch: Partial<Settings>) => req<{ settings: Settings }>('/settings', json('PUT', patch)),
  };
}

export type AdminApi = ReturnType<typeof adminApi>;
