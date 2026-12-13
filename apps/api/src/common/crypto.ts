import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { ServiceUnavailableException } from '@nestjs/common';

/**
 * AES-256-GCM for secrets kept in the database (payment gateway keys). The key comes from
 * DATA_ENCRYPTION_KEY: 32 bytes as 64 hex characters or base64. Stored form: v1.<iv>.<tag>.<data>
 */
/** The 32-byte data key (also used for file encryption in StorageService). */
export function dataKey(): Buffer {
  return key();
}

function key(): Buffer {
  const raw = process.env.DATA_ENCRYPTION_KEY ?? '';
  const k = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (k.length !== 32) {
    throw new ServiceUnavailableException('Encryption is not set up on the server (DATA_ENCRYPTION_KEY must be 32 bytes).');
  }
  return k;
}

export function encryptionReady(): boolean {
  try {
    key();
    return true;
  } catch {
    return false;
  }
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}

export function decrypt(stored: string): string {
  const [v, iv, tag, data] = stored.split('.');
  if (v !== 'v1' || !iv || !tag || !data) throw new Error('Unknown encrypted value format');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}
