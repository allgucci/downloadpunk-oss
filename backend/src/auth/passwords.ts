import argon2 from 'argon2';
import { AppError } from '../errors.js';

/**
 * Argon2id with the OWASP-recommended baseline (19 MiB, 2 iterations, 1 lane). Hashes embed their own
 * parameters, so raising these later only affects new hashes; old ones are upgraded at the next login.
 */
export interface HashParams {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
}
export const DEFAULT_HASH_PARAMS: HashParams = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

let params: HashParams = DEFAULT_HASH_PARAMS;
/** Tests use cheaper parameters; production never calls this. */
export function setHashParams(p: HashParams): void {
  params = p;
  dummyHash = undefined;
}

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;
export const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/;

export function normalizePassword(password: string): string {
  return password.normalize('NFKC');
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(normalizePassword(password), { type: argon2.argon2id, ...params });
}

export function isArgon2idHash(hash: string): boolean {
  return /^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/.test(hash);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  if (!isArgon2idHash(hash) || password.length > PASSWORD_MAX * 4) return false;
  try {
    return await argon2.verify(hash, normalizePassword(password));
  } catch {
    return false;
  }
}

export function needsRehash(hash: string): boolean {
  try {
    return argon2.needsRehash(hash, params);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;
/**
 * Verifying against a dummy hash when the username does not exist makes failed logins take the same time
 * whether or not the account exists (protection against username enumeration by timing).
 */
export async function verifyDummy(password: string): Promise<void> {
  dummyHash ??= hashPassword('dummy-password-for-timing-equalisation');
  await verifyPassword(await dummyHash, password);
}

export function normalizeUsername(username: string): string {
  return username.normalize('NFKC').trim().toLowerCase();
}

/** Validates and returns the display form of a new username. */
export function validateUsername(raw: unknown): string {
  const username = typeof raw === 'string' ? raw.normalize('NFKC').trim() : '';
  if (!USERNAME_RE.test(username)) {
    throw new AppError('INVALID_INPUT', 'Usernames are 3–32 characters: letters, numbers, dots, dashes or underscores, starting with a letter or number.');
  }
  return username;
}

/** NIST SP 800-63B style: length is what matters; no composition rules. */
export function validateNewPassword(raw: unknown, username?: string | null): string {
  const password = typeof raw === 'string' ? raw : '';
  const length = [...normalizePassword(password)].length;
  if (length < PASSWORD_MIN) throw new AppError('INVALID_INPUT', `Passwords must be at least ${PASSWORD_MIN} characters.`);
  if (length > PASSWORD_MAX) throw new AppError('INVALID_INPUT', `Passwords can be at most ${PASSWORD_MAX} characters.`);
  if (/^(.)\1+$/u.test(password)) throw new AppError('INVALID_INPUT', 'That password is too easy to guess.');
  if (username && normalizeUsername(password).includes(normalizeUsername(username))) {
    throw new AppError('INVALID_INPUT', 'The password must not contain the username.');
  }
  return password;
}
