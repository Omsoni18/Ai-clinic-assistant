import { Injectable } from '@nestjs/common';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { dirname, join, resolve } from 'path';
import { env } from '../config/env';

/**
 * File storage for prescriptions and reports. Local disk for development; in production,
 * swap for S3-compatible storage in an Indian region with encryption at rest.
 */
@Injectable()
export class StorageService {
  private root = resolve(env.storageDir);

  async put(key: string, data: Buffer): Promise<string> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
    return key;
  }

  get(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }

  private path(key: string): string {
    const p = resolve(join(this.root, key));
    if (!p.startsWith(this.root)) throw new Error('Invalid storage key');
    return p;
  }
}
