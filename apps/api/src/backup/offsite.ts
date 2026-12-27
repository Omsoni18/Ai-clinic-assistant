import { createHash, createHmac } from 'crypto';
import { createReadStream, createWriteStream, openAsBlob } from 'fs';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';

/**
 * Copies backup files to an S3-compatible bucket away from the server (Backblaze B2, Cloudflare
 * R2, AWS S3...). Files are already encrypted, so the storage company cannot read them.
 * Only the four calls backups need, signed with AWS Signature V4.
 */
export interface OffsiteConfig { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string }
export interface OffsiteFile { name: string; bytes: number; modifiedAt: Date }

export const BACKUP_NAME = /^clinic-backup-\d{8}-\d{6}\.cab$/;
const PREFIX = 'clinic-backups/';
/** Uploads and downloads of large files get longer than the small calls. */
const TRANSFER_MS = 15 * 60_000;
const CALL_MS = 30_000;

/** The region is part of the signature. Backblaze and AWS name it in the address; Cloudflare R2 uses "auto". */
const regionOf = (endpoint: string) => endpoint.match(/\/\/s3[.-]([a-z0-9-]+)\.(?:backblazeb2|amazonaws)\.com$/)?.[1] ?? 'auto';

/** The bucket settings, or null when none are set. Half-filled settings are an error, not "off". */
export function offsiteConfig(e: NodeJS.ProcessEnv = process.env): OffsiteConfig | null {
  const v = (n: string) => (e[n] ?? '').trim();
  const need = ['BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY'];
  const missing = need.filter((n) => !v(n));
  if (missing.length === need.length) return null;
  if (missing.length) throw new Error(`Backup storage is not fully set up: ${missing.join(', ')} missing`);
  // Backblaze shows its endpoint without https://, so a bare address is accepted.
  const given = v('BACKUP_S3_ENDPOINT').replace(/\/+$/, '');
  const endpoint = given.includes('://') ? given : `https://${given}`;
  if (!/^https:\/\//.test(endpoint) && !/^http:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(endpoint)) throw new Error('BACKUP_S3_ENDPOINT must start with https://');
  return { endpoint, bucket: v('BACKUP_S3_BUCKET'), region: v('BACKUP_S3_REGION') || regionOf(endpoint), accessKeyId: v('BACKUP_S3_ACCESS_KEY_ID'), secretAccessKey: v('BACKUP_S3_SECRET_ACCESS_KEY') };
}

const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const EMPTY_SHA = createHash('sha256').update('').digest('hex');

async function fileSha256(path: string) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** Headers for one request, signed for this bucket. Exported for its test against AWS's published example. */
export function signV4(c: Pick<OffsiteConfig, 'region' | 'accessKeyId' | 'secretAccessKey'>, r: { method: string; url: URL; headers?: Record<string, string>; payloadSha256: string; now?: Date }) {
  const amzDate = (r.now ?? new Date()).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = { ...r.headers, host: r.url.host, 'x-amz-content-sha256': r.payloadSha256, 'x-amz-date': amzDate };
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.trim()]));
  const query = [...r.url.searchParams].map(([k, v]) => `${enc(k)}=${enc(v)}`).sort().join('&');
  const canonical = [r.method, r.url.pathname, query, ...names.map((n) => `${n}:${lower[n]}`), '', names.join(';'), r.payloadSha256].join('\n');
  const scope = `${day}/${c.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`, day), c.region), 's3'), 'aws4_request');
  const { host: _host, ...send } = lower;
  return { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${hmac(key, toSign).toString('hex')}` };
}

export class OffsiteStore {
  constructor(private readonly c: OffsiteConfig) {}

  private async call(method: string, key: string, o: { query?: Record<string, string>; body?: Blob; sha?: string; ms?: number } = {}): Promise<Response> {
    const url = new URL(`${this.c.endpoint}/${enc(this.c.bucket)}${key ? `/${key.split('/').map(enc).join('/')}` : ''}`);
    for (const [k, v] of Object.entries(o.query ?? {})) url.searchParams.set(k, v);
    const headers = signV4(this.c, { method, url, payloadSha256: o.sha ?? EMPTY_SHA });
    let res: Response;
    try {
      res = await fetch(url, { method, headers, body: o.body, signal: AbortSignal.timeout(o.ms ?? CALL_MS) });
    } catch (e) {
      throw new Error(`Backup storage could not be reached (${(e as Error).name})`);
    }
    if (!res.ok) {
      const code = (await res.text().catch(() => '')).match(/<Code>([^<]{1,60})<\/Code>/)?.[1];
      throw new Error(`Backup storage refused ${method}: HTTP ${res.status}${code ? ` ${code}` : ''}`);
    }
    return res;
  }

  /** Backups in the bucket, oldest first. */
  async list(): Promise<OffsiteFile[]> {
    const files: OffsiteFile[] = [];
    let token: string | undefined;
    do {
      const xml = await (await this.call('GET', '', { query: { 'list-type': '2', prefix: PREFIX, ...(token ? { 'continuation-token': token } : {}) } })).text();
      for (const [, item] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const tag = (n: string) => item.match(new RegExp(`<${n}>([^<]*)</${n}>`))?.[1] ?? '';
        const name = tag('Key').slice(PREFIX.length);
        if (BACKUP_NAME.test(name)) files.push({ name, bytes: Number(tag('Size')), modifiedAt: new Date(tag('LastModified')) });
      }
      token = /<IsTruncated>true</.test(xml) ? xml.match(/<NextContinuationToken>([^<]*)</)?.[1] : undefined;
    } while (token);
    return files.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Uploads a file and checks that all of it arrived. */
  async upload(path: string, name: string): Promise<void> {
    const body = await openAsBlob(path);
    await this.call('PUT', PREFIX + name, { body, sha: await fileSha256(path), ms: TRANSFER_MS });
    const there = Number((await this.call('HEAD', PREFIX + name)).headers.get('content-length'));
    if (there !== body.size) throw new Error(`Backup upload is incomplete: ${there} of ${body.size} bytes`);
  }

  async download(name: string, to: string): Promise<void> {
    if (!BACKUP_NAME.test(name)) throw new Error(`Not a backup file name: ${name}`);
    const res = await this.call('GET', PREFIX + name, { ms: TRANSFER_MS });
    await pipeline(Readable.fromWeb(res.body as never), createWriteStream(to, { mode: 0o600 }));
  }

  /** Keeps the newest `keep` backups and deletes older ones. */
  async prune(keep: number): Promise<string[]> {
    const all = await this.list();
    const old = all.slice(0, Math.max(0, all.length - Math.max(1, keep))).map((f) => f.name);
    for (const name of old) await this.call('DELETE', PREFIX + name);
    return old;
  }
}
