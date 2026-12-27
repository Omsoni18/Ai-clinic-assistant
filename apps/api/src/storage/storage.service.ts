import { Injectable, Logger } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'fs/promises';
import { basename, dirname, join, resolve } from 'path';
import { env } from '../config/env';
import { dataKey, encryptionReady } from '../common/crypto';
import { bucketFromEnv } from './s3';

/** Marks an encrypted file: magic, then 12-byte IV, 16-byte GCM tag, then the ciphertext. */
const MAGIC = Buffer.from('CAE1');

/**
 * File storage for prescriptions, X-rays and reports. Files are encrypted with AES-256-GCM
 * (DATA_ENCRYPTION_KEY) before they touch the disk, so a copied disk or backup is unreadable
 * without the key. Files written before encryption was switched on are still read as they are.
 *
 * Files go to an S3-compatible bucket when STORAGE_S3_* is set, which every server can reach, or
 * else to STORAGE_DIR on this server's disk. The encryption is the same either way. After a switch
 * to a bucket, files still only on the disk keep being read from there. Keep both in an Indian region.
 */
@Injectable()
export class StorageService {
  private readonly log = new Logger(StorageService.name);
  private root = resolve(env.storageDir);
  private readonly bucket = bucketFromEnv();
  private warned = false;

  async put(key: string, data: Buffer): Promise<string> {
    const path = this.path(key);
    if (this.bucket) {
      await this.bucket.put(key, this.seal(data));
      return key;
    }
    await mkdir(dirname(path), { recursive: true });
    // Write then rename, so a crash never leaves half a file under the real name.
    const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmp, this.seal(data));
    await rename(tmp, path);
    return key;
  }

  async get(key: string): Promise<Buffer> {
    const path = this.path(key);
    const stored = this.bucket ? await this.bucket.get(key) : null;
    return this.open(stored ?? await readFile(path));
  }

  /** Deletes a file for good. Missing files are ignored. */
  async delete(key: string): Promise<void> {
    const path = this.path(key);
    await rm(path, { force: true });
    // Halves left by a write that a crash cut off (see put).
    const dir = dirname(path);
    const halves = (await readdir(dir).catch(() => [])).filter((n) => n.startsWith(`${basename(path)}.`) && n.endsWith('.tmp'));
    await Promise.all(halves.map((n) => rm(join(dir, n), { force: true })));
    await this.bucket?.delete(key);
  }

  /** Whether files written now are encrypted. */
  get encrypted() {
    return encryptionReady();
  }

  private seal(data: Buffer): Buffer {
    if (!encryptionReady()) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error('DATA_ENCRYPTION_KEY is not set: refusing to store patient files unencrypted');
      }
      if (!this.warned) {
        this.log.warn('DATA_ENCRYPTION_KEY is not set: files are stored unencrypted (development only)');
        this.warned = true;
      }
      return data;
    }
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', dataKey(), iv);
    const body = Buffer.concat([c.update(data), c.final()]);
    return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
  }

  private open(raw: Buffer): Buffer {
    if (raw.length < 32 || !raw.subarray(0, 4).equals(MAGIC)) return raw; // written before encryption
    const iv = raw.subarray(4, 16);
    const tag = raw.subarray(16, 32);
    const d = createDecipheriv('aes-256-gcm', dataKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(raw.subarray(32)), d.final()]);
  }

  private path(key: string): string {
    const p = resolve(join(this.root, key));
    if (!p.startsWith(this.root + '/')) throw new Error('Invalid storage key');
    return p;
  }
}
