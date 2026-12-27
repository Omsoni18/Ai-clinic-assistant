import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Algorithm, hashRaw } from '@node-rs/argon2';

/**
 * Platform-admin passcode, kept only as a salted Argon2id hash in the ADMIN_PASSCODE_HASH setting:
 *   argon2id:<memory KiB>:<passes>:<lanes>:<salt base64>:<hash base64>
 * (colons, not dollar signs, so .env files and shells never try to expand it).
 * Make one with `pnpm --filter @clinic/api admin-passcode-hash` (reads the passcode without echo).
 *
 * Hashes made before Argon2id (scrypt:<N>:<r>:<p>:<salt>:<hash>) still sign in, so nobody is locked
 * out; the server suggests replacing them when it starts (config/production-check.ts).
 */
const MEMORY_KIB = 19456, PASSES = 3, LANES = 1, KEYLEN = 32;
const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, o: object) => Promise<Buffer>;

const argon2id = (passcode: string, salt: Buffer, m: number, t: number, p: number, len: number) =>
  hashRaw(passcode.normalize('NFKC'), {
    algorithm: Algorithm.Argon2id, salt, memoryCost: m, timeCost: t, parallelism: p, outputLen: len,
  });

export async function hashPasscode(passcode: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await argon2id(passcode, salt, MEMORY_KIB, PASSES, LANES, KEYLEN);
  return ['argon2id', MEMORY_KIB, PASSES, LANES, salt.toString('base64'), hash.toString('base64')].join(':');
}

/** True only for a well-formed hash that matches. Constant-time comparison. */
export async function verifyPasscode(passcode: string, stored: string): Promise<boolean> {
  const parts = stored.trim().split(':');
  if (parts.length !== 6) return false;
  const [a, b, c] = parts.slice(1, 4).map(Number);
  if (![a, b, c].every((x) => Number.isInteger(x) && x > 0)) return false;
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  if (salt.length < 16 || expected.length < 32 || expected.length > 128) return false;
  let actual: Buffer;
  if (parts[0] === 'argon2id') {
    // Bounds keep a mistyped setting from being too weak or using up the server's memory.
    if (a < 19456 || a > 262144 || b < 2 || b > 20 || c > 8) return false;
    actual = await argon2id(passcode, salt, a, b, c, expected.length);
  } else if (parts[0] === 'scrypt') {
    if (a < 16384 || a > 1 << 20) return false;
    actual = await scryptAsync(passcode.normalize('NFKC'), salt, expected.length, { N: a, r: b, p: c, maxmem: 128 * a * b * 2 });
  } else return false;
  return timingSafeEqual(actual, expected);
}

/** True for a hash made before Argon2id. It still works, but should be replaced. */
export const isOldPasscodeHash = (stored: string) => stored.trim().startsWith('scrypt:');
