import { describe, expect, it } from 'vitest';
import { shouldReplaceTokenUrl, tokenExpiry } from './tokenUrl';

const u = (exp: number) => `/api/jobs/x/file?dt=${exp}.11111111-1111-4111-8111-111111111111.sig&disposition=inline`;

describe('download token URLs', () => {
  it('reads the token expiry', () => {
    expect(tokenExpiry(u(1_800_000_000))).toBe(1_800_000_000_000);
    expect(tokenExpiry('/api/jobs/x/file')).toBeUndefined();
  });

  it('keeps a still-valid URL and replaces one close to expiry (or missing)', () => {
    const now = 1_800_000_000_000;
    expect(shouldReplaceTokenUrl(u(1_800_001_000), u(1_800_001_240), now)).toBe(false);
    expect(shouldReplaceTokenUrl(u(1_800_000_060), u(1_800_001_240), now)).toBe(true);
    expect(shouldReplaceTokenUrl(undefined, u(1_800_001_240), now)).toBe(true);
    expect(shouldReplaceTokenUrl(u(1), u(1), now)).toBe(false);
  });
});
