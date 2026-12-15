import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

/**
 * Platform-admin passcode, kept only as a salted scrypt hash in the ADMIN_PASSCODE_HASH setting:
 *   scrypt:<N>:<r>:<p>:<salt base64>:<hash base64>
 * (colons, not dollar signs, so .env files and shells never try to expand it).
 * Make one with `pnpm --filter @clinic/api admin-passcode-hash` (reads the passcode without echo).
 */
const N = 32768, R = 8, P = 1, KEYLEN = 32;
const opts = (n: number, r: number, p: number) => ({ N: n, r, p, maxmem: 128 * n * r * 2 });

export function hashPasscode(passcode: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(passcode.normalize('NFKC'), salt, KEYLEN, opts(N, R, P));
  return ['scrypt', N, R, P, salt.toString('base64'), hash.toString('base64')].join(':');
}

/** True only for a well-formed hash that matches. Constant-time comparison. */
export function verifyPasscode(passcode: string, stored: string): boolean {
  const parts = stored.trim().split(':');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  if (![n, r, p].every((x) => Number.isInteger(x) && x > 0) || n < 16384 || n > 1 << 20) return false;
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  if (salt.length < 16 || expected.length < 32) return false;
  const actual = scryptSync(passcode.normalize('NFKC'), salt, expected.length, opts(n, r, p));
  return timingSafeEqual(actual, expected);
}

