import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { env } from '../src/config/env';
import { StorageService } from '../src/storage/storage.service';

/** Files in a bucket: written encrypted by one server, readable by another. */
describe('File storage in an S3-compatible bucket', () => {
  const objects = new Map<string, Buffer>();
  const auth: string[] = [];
  let server: Server;
  const names = ['ENDPOINT', 'BUCKET', 'REGION', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'].map((n) => `STORAGE_S3_${n}`);

  beforeAll(async () => {
    server = createServer((req, res) => {
      auth.push(req.headers.authorization ?? '');
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c)).on('end', () => {
        const k = req.url!;
        if (req.method === 'PUT') { objects.set(k, Buffer.concat(chunks)); res.end(); }
        else if (req.method === 'DELETE') { objects.delete(k); res.writeHead(204).end(); }
        else if (objects.has(k)) res.end(objects.get(k));
        else res.writeHead(404).end('<Error><Code>NoSuchKey</Code></Error>');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const values = [`http://127.0.0.1:${(server.address() as AddressInfo).port}/storage/v1/s3`, 'clinic', 'ap-south-1', 'key', 'secret'];
    names.forEach((n, i) => { process.env[n] = values[i]; });
  });
  afterAll(async () => {
    names.forEach((n) => { delete process.env[n]; });
    await new Promise((r) => server.close(r));
  });

  it('shares files between servers, encrypted, with signed requests', async () => {
    const one = new StorageService();
    const two = new StorageService();
    await one.put('files/c1/xray.png', Buffer.from('patient x-ray'));
    const stored = objects.get('/storage/v1/s3/clinic/files/c1/xray.png')!;
    expect(stored.toString()).not.toContain('patient');
    expect((await two.get('files/c1/xray.png')).toString()).toBe('patient x-ray');
    expect(auth[0]).toMatch(/^AWS4-HMAC-SHA256 Credential=key\/\d{8}\/ap-south-1\/s3\/aws4_request/);
    await two.delete('files/c1/xray.png');
    await expect(one.get('files/c1/xray.png')).rejects.toThrow(/ENOENT/);
    await expect(one.put('../outside', Buffer.from('x'))).rejects.toThrow(/Invalid storage key/);
  });

  it('takes the endpoint as Backblaze shows it, and the region from the address', () => {
    const saved = names.map((n) => process.env[n]);
    const read = (endpoint: string, region = '') => {
      process.env.STORAGE_S3_ENDPOINT = endpoint;
      process.env.STORAGE_S3_REGION = region;
      return [env.storageS3.endpoint, env.storageS3.region];
    };
    try {
      expect(read('s3.us-east-005.backblazeb2.com')).toEqual(['https://s3.us-east-005.backblazeb2.com', 'us-east-005']);
      expect(read('https://s3.ap-south-1.amazonaws.com/')).toEqual(['https://s3.ap-south-1.amazonaws.com', 'ap-south-1']);
      expect(read('https://x.storage.supabase.co/storage/v1/s3', 'ap-south-1')[1]).toBe('ap-south-1');
      expect(read('https://x.r2.cloudflarestorage.com')[1]).toBe('auto');
      expect(read('')[0]).toBe('');
    } finally {
      names.forEach((n, i) => { process.env[n] = saved[i]; });
    }
  });

  it('still reads files saved on the disk before the bucket was set up', async () => {
    const saved = names.map((n) => process.env[n]);
    names.forEach((n) => { delete process.env[n]; });
    await new StorageService().put('files/c1/old.pdf', Buffer.from('old file'));
    names.forEach((n, i) => { process.env[n] = saved[i]; });
    expect((await new StorageService().get('files/c1/old.pdf')).toString()).toBe('old file');
  });
});
