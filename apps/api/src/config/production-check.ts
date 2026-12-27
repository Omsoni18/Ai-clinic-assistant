import { isOldPasscodeHash } from '../auth/admin-passcode';
import { bucketEndpoint } from './env';

/**
 * Refuses to start a production server with settings that would make it easy to break into:
 * a missing or example secret, an unusable encryption key, or the development database password.
 * Each problem names the setting and how to fix it. Weaker issues are returned as warnings.
 *
 * Only runs when NODE_ENV=production. Development, tests and the Render demo (which runs with
 * NODE_ENV=development so sign-in codes can show on screen) are not blocked.
 */
const PLACEHOLDERS = new Set(['change-me', 'changeme', 'secret', 'test-secret', 'password', 'jwt-secret', 'your-secret']);

export interface CheckResult { errors: string[]; warnings: string[] }

export function checkProductionSettings(e: NodeJS.ProcessEnv = process.env): CheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (e.NODE_ENV !== 'production') return { errors, warnings };

  const jwt = (e.JWT_SECRET ?? '').trim();
  if (!jwt || PLACEHOLDERS.has(jwt.toLowerCase()) || jwt.length < 32) {
    errors.push('JWT_SECRET must be a long random value (at least 32 characters). Generate one with: openssl rand -hex 32');
  }

  const dek = (e.DATA_ENCRYPTION_KEY ?? '').trim();
  const dekBytes = /^[0-9a-fA-F]{64}$/.test(dek) ? 32 : Buffer.from(dek, 'base64').length;
  if (dekBytes !== 32 || /^0+1?$/.test(dek)) {
    errors.push('DATA_ENCRYPTION_KEY must be 32 random bytes (64 hex characters). Generate one with: openssl rand -hex 32');
  }

  const db = e.DATABASE_URL ?? '';
  if (/\/\/clinic_app:clinic_app@/.test(db)) {
    errors.push('DATABASE_URL uses the development password for clinic_app. Set APP_DB_PASSWORD to a long random value.');
  }
  if (/\/\/(postgres|clinic)(:[^@]*)?@/.test(db)) {
    errors.push('DATABASE_URL must connect as the restricted clinic_app role, not the database owner, so clinic isolation applies.');
  }

  const verify = (e.WHATSAPP_VERIFY_TOKEN ?? '').trim();
  if (verify && PLACEHOLDERS.has(verify.toLowerCase())) {
    errors.push('WHATSAPP_VERIFY_TOKEN is the example value. Set a long random value, or leave it empty to turn the webhook check off.');
  }
  if ((e.WHATSAPP_MODE ?? 'simulator') === 'cloud' && !(e.WHATSAPP_APP_SECRET ?? '').trim()) {
    warnings.push('WHATSAPP_MODE=cloud without WHATSAPP_APP_SECRET: incoming WhatsApp messages are refused until it is set.');
  }

  if (!(e.OTP_PEPPER ?? '').trim()) warnings.push('OTP_PEPPER is not set; sign-in codes are hashed with JWT_SECRET instead. Give it its own value.');
  if (!(e.ACCESS_CODE_PEPPER ?? '').trim()) warnings.push('ACCESS_CODE_PEPPER is not set; access codes are hashed with another secret. Give it its own value.');
  if (isOldPasscodeHash(e.ADMIN_PASSCODE_HASH ?? '')) {
    warnings.push('ADMIN_PASSCODE_HASH uses the older scrypt format. It still works; make an Argon2id one with: pnpm --filter @clinic/api admin-passcode-hash');
  }
  if (e.OTP_DEV_MODE === 'true') warnings.push('OTP_DEV_MODE=true is ignored in production (sign-in codes are never shown on screen).');
  if ((e.COOKIE_SECURE ?? '').trim() === 'false') warnings.push('COOKIE_SECURE=false: session cookies can travel over plain HTTP. Use HTTPS and remove it.');
  if (/^\s*\*\s*$/.test(e.WEB_ORIGIN ?? '')) errors.push('WEB_ORIGIN must be the site address, not "*".');

  const s3 = ['ENDPOINT', 'BUCKET', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'].map((n) => `STORAGE_S3_${n}`);
  const unset = s3.filter((n) => !(e[n] ?? '').trim());
  if (unset.length && unset.length < s3.length) {
    errors.push(`File storage is only half set up: also set ${unset.join(', ')}, or clear all STORAGE_S3_ settings to keep files on this server.`);
  } else if (!unset.length && !/^https:\/\/[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(bucketEndpoint(e.STORAGE_S3_ENDPOINT!))) {
    // Over plain HTTP someone in between could swap a patient's file.
    errors.push('STORAGE_S3_ENDPOINT must be an https:// address, such as s3.us-east-005.backblazeb2.com.');
  }

  return { errors, warnings };
}

/** Logs warnings and throws if anything would leave a production server open. */
export function assertProductionSettings(log: (msg: string) => void = console.warn): void {
  const { errors, warnings } = checkProductionSettings();
  for (const w of warnings) log(`[security] ${w}`);
  if (errors.length) {
    throw new Error(`Refusing to start: unsafe production settings.\n - ${errors.join('\n - ')}`);
  }
}
