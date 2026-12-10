import type { AccountUser } from './api';
import { isPlatform, type Platform } from './platform';

const KEYS = {
  session: 'dp.session.v2',
  prefs: 'dp.prefs.v1',
} as const;

/** Keys from the single-password version. The old session token no longer works and is deleted. */
const LEGACY = { session: 'dp.session.v1', history: 'dp.history.v1' } as const;

/** Download history is kept per account, so people sharing a device never see each other's history. */
const historyKey = (userId: string) => `dp.history.v2.${userId}`;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? ({ ...fallback, ...JSON.parse(raw) } as T) : fallback;
  } catch {
    return fallback;
  }
}

function readArray<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or unavailable (private mode): non-fatal.
  }
}

// ---- Session --------------------------------------------------------------------------------------------------
export interface StoredSession {
  token: string;
  expiresAt: number;
  user: AccountUser;
}

export function loadSession(): StoredSession | null {
  try {
    localStorage.removeItem(LEGACY.session);
  } catch {
    // ignore
  }
  const s = read<StoredSession | null>(KEYS.session, null);
  if (!s?.token || !s.expiresAt || s.expiresAt <= Date.now() || typeof s.user?.id !== 'string') return null;
  return s;
}
export function saveSession(s: StoredSession): void {
  write(KEYS.session, s);
}
export function clearSession(): void {
  try {
    localStorage.removeItem(KEYS.session);
  } catch {
    // ignore
  }
}

// ---- Preferences ----------------------------------------------------------------------------------------------
export interface Prefs {
  /** Start the download automatically where the browser allows it without another tap (not iOS). */
  autoDownload: boolean;
  /** Pre-load small videos in the background so the iOS share sheet opens instantly. */
  prepareShare: boolean;
  /** Largest video (MB) that is pre-loaded into memory for sharing. */
  prepareShareMaxMb: number;
}

export const DEFAULT_PREFS: Prefs = { autoDownload: true, prepareShare: true, prepareShareMaxMb: 150 };

export function loadPrefs(): Prefs {
  return read(KEYS.prefs, DEFAULT_PREFS);
}
export function savePrefs(p: Prefs): void {
  write(KEYS.prefs, p);
}

// ---- History --------------------------------------------------------------------------------------------------
export interface HistoryItem {
  key: string;
  url: string;
  platform: Platform;
  title?: string;
  status: 'ready' | 'failed';
  width?: number;
  height?: number;
  sizeBytes?: number;
  error?: string;
  at: number;
}

const MAX_HISTORY = 40;

export function loadHistory(userId: string): HistoryItem[] {
  // Entries for platforms that are no longer supported (YouTube) are dropped: they cannot be prepared again.
  return readArray<HistoryItem>(historyKey(userId)).filter((h) => h && typeof h.url === 'string' && typeof h.at === 'number' && isPlatform(h.platform));
}

export function addHistory(userId: string, item: HistoryItem): HistoryItem[] {
  const next = [item, ...loadHistory(userId).filter((h) => h.key !== item.key)].slice(0, MAX_HISTORY);
  write(historyKey(userId), next);
  return next;
}

export function removeHistory(userId: string, key: string): HistoryItem[] {
  const next = loadHistory(userId).filter((h) => h.key !== key);
  write(historyKey(userId), next);
  return next;
}

export function clearHistory(userId: string): void {
  write(historyKey(userId), []);
}

/**
 * The history saved by the single-password version belonged to the owner, who becomes the first administrator.
 * It is handed over once, to an administrator account, and then removed; standard accounts never receive it.
 */
export function claimLegacyHistory(user: AccountUser): void {
  if (user.role !== 'admin') return;
  try {
    if (localStorage.getItem(LEGACY.history) === null) return;
    const legacy = readArray<HistoryItem>(LEGACY.history).filter((h) => h && typeof h.url === 'string' && typeof h.at === 'number' && isPlatform(h.platform));
    const mine = loadHistory(user.id);
    const keys = new Set(mine.map((h) => h.key));
    write(historyKey(user.id), [...mine, ...legacy.filter((h) => !keys.has(h.key))].sort((a, b) => b.at - a.at).slice(0, MAX_HISTORY));
    localStorage.removeItem(LEGACY.history);
  } catch {
    // Storage unavailable: nothing to hand over.
  }
}
