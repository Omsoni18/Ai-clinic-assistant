import { AwsClient } from 'aws4fetch';
import { circuit } from '../common/circuit-breaker';
import { env } from '../config/env';

const TIMEOUT_MS = 20_000;

/**
 * The few calls needed from an S3-compatible bucket (Backblaze B2, Supabase Storage, AWS S3, Cloudflare R2).
 * Addresses are path-style: {endpoint}/{bucket}/{key}.
 */
export class S3Bucket {
  private readonly aws: AwsClient;
  private readonly base: string;

  constructor(o: { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string }) {
    this.aws = new AwsClient({ accessKeyId: o.accessKeyId, secretAccessKey: o.secretAccessKey, region: o.region, service: 's3', retries: 2 });
    this.base = `${o.endpoint.replace(/\/+$/, '')}/${encodeURIComponent(o.bucket)}`;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const res = await this.call('PUT', key, data);
    if (!res.ok) throw await failure('save', res);
  }

  /** Null when there is no such file. */
  async get(key: string): Promise<Buffer | null> {
    const res = await this.call('GET', key);
    if (res.status === 404) return null;
    if (!res.ok) throw await failure('read', res);
    return Buffer.from(await res.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const res = await this.call('DELETE', key);
    if (!res.ok && res.status !== 404) throw await failure('delete', res);
  }

  private call(method: string, key: string, body?: Buffer): Promise<Response> {
    const url = `${this.base}/${key.split('/').map(encodeURIComponent).join('/')}`;
    return circuit('File storage').fetch(() => this.aws.fetch(url, {
      method,
      body: body && new Uint8Array(body),
      headers: body ? { 'Content-Type': 'application/octet-stream' } : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }));
  }
}

async function failure(what: string, res: Response) {
  const code = (await res.text().catch(() => '')).match(/<Code>([^<]{1,60})<\/Code>/)?.[1];
  return new Error(`Could not ${what} the file in the bucket: HTTP ${res.status}${code ? ` ${code}` : ''}`);
}

/** The configured bucket, or null when files are kept on this server's disk. */
export function bucketFromEnv(): S3Bucket | null {
  const s = env.storageS3;
  return s.endpoint && s.bucket && s.accessKeyId && s.secretAccessKey ? new S3Bucket(s) : null;
}
