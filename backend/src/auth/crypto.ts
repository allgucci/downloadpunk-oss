import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const b64u = (b: Buffer) => b.toString('base64url');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ---------------------------------------------------------------------------------------------------------------
// Session tokens: 256 random bits, opaque. Only their SHA-256 is stored in the database. The prefix says which
// kind of session it is, so an app token is never even looked up as an administrator token (and vice versa).
// ---------------------------------------------------------------------------------------------------------------

export const SESSION_PREFIX = { app: 'dpa_', admin: 'dpx_' } as const;

export function newSessionToken(kind: keyof typeof SESSION_PREFIX): string {
  return `${SESSION_PREFIX[kind]}${b64u(randomBytes(32))}`;
}

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

export function looksLikeSessionToken(kind: keyof typeof SESSION_PREFIX, token: string | undefined): token is string {
  return typeof token === 'string' && token.length === SESSION_PREFIX[kind].length + 43 && token.startsWith(SESSION_PREFIX[kind]) && /^[A-Za-z0-9_-]+$/.test(token.slice(4));
}

// ---------------------------------------------------------------------------------------------------------------
// Download tokens: short-lived, HMAC-signed, bound to ONE job and to the session that requested it. The server
// still checks on every request that the session is live and owns the job, so revoking a session (logout,
// password reset, disabling or deleting the account) immediately invalidates its download links too.
// ---------------------------------------------------------------------------------------------------------------

function subkey(secret: string, purpose: string): Buffer {
  return createHmac('sha256', secret).update(`downloadpunk:${purpose}:v2`).digest();
}

function sign(key: Buffer, data: string): string {
  return b64u(createHmac('sha256', key).update(data).digest());
}

function safeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function createDownloadToken(secret: string, jobId: string, sessionId: string, ttlMs: number, now = Date.now()): string {
  const exp = Math.floor((now + ttlMs) / 1000);
  return `${exp}.${sessionId}.${sign(subkey(secret, 'download'), `d2.${jobId}.${sessionId}.${exp}`)}`;
}

/** Returns the session id the token was issued to, or null when it is invalid, expired or for another job. */
export function verifyDownloadToken(secret: string, jobId: string, token: string | undefined, now = Date.now()): string | null {
  if (!token || token.length > 160) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [expStr, sessionId, sig] = parts as [string, string, string];
  if (!/^\d{1,12}$/.test(expStr) || !UUID.test(sessionId)) return null;
  const exp = Number(expStr);
  if (exp * 1000 <= now) return null;
  return safeEqualStr(sig, sign(subkey(secret, 'download'), `d2.${jobId}.${sessionId}.${exp}`)) ? sessionId : null;
}
