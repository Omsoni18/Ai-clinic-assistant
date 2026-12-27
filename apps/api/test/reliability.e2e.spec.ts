import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createServer, type IncomingMessage, type Server } from 'http';
import { mkdtemp, readFile } from 'fs/promises';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { backupKey, checkBackupFile, createBackup, verifyBackup } from '../src/backup/backup';
import { offsiteConfig, OffsiteStore, signV4 } from '../src/backup/offsite';
import { BackupScheduler } from '../src/backup/scheduler';
import { PrismaService } from '../src/db/prisma.service';
import { configureApp } from '../src/main';
import { WhatsAppSender } from '../src/whatsapp/whatsapp.sender';
import { adminLogin, bootApp, http, login, owner, resetDb, seedClinic } from './helpers';

/** A bucket in memory that speaks the four S3 calls backups use. */
class FakeBucket {
  files = new Map<string, { data: Buffer; at: Date }>();
  fail = false;
  unsigned = 0;
  server!: Server;
  async start() {
    this.server = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      if (!/^AWS4-HMAC-SHA256 Credential=id\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/.test(req.headers.authorization ?? '')) this.unsigned++;
      if (this.fail) { res.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>'); return; }
      const url = new URL(req.url!, 'http://x');
      const key = url.pathname.replace(/^\/backups\/?/, '');
      const f = this.files.get(key);
      if (req.method === 'PUT') { this.files.set(key, { data: Buffer.concat(chunks), at: new Date() }); res.end(); }
      else if (req.method === 'DELETE') { this.files.delete(key); res.writeHead(204).end(); }
      else if (!key) {
        const items = [...this.files].map(([k, v]) => `<Contents><Key>${k}</Key><LastModified>${v.at.toISOString()}</LastModified><Size>${v.data.length}</Size></Contents>`);
        res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${items.join('')}</ListBucketResult>`);
      } else if (!f) res.writeHead(404).end();
      else { res.writeHead(200, { 'content-length': f.data.length }); res.end(req.method === 'HEAD' ? undefined : f.data); }
    });
    await new Promise<void>((ok) => this.server.listen(0, '127.0.0.1', ok));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
}

describe('reliability', () => {
  let app: INestApplication;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let adminTok: string;
  const bucket = new FakeBucket();
  const ownerUrl = process.env.MIGRATION_DATABASE_URL!;
  const s3 = ['BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY', 'BACKUP_DIR'];

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Reliable Clinic', '97000');
    ({ app } = await bootApp(configureApp));
    adminTok = (await adminLogin(app, '9700099999')).token;
  });
  afterAll(async () => {
    s3.forEach((k) => delete process.env[k]);
    bucket.server?.close();
    await app.close();
    await owner.$disconnect();
  });

  describe('daily backup', () => {
    it('says backups are off until storage is set, and refuses half-filled settings', async () => {
      const r = await http(app, adminTok).get('/admin/reliability').expect(200);
      expect(r.body.backup).toMatchObject({ configured: false, lastAt: null });
      expect(await app.get(BackupScheduler).tick()).toBe('off');
      expect(() => offsiteConfig({ BACKUP_S3_BUCKET: 'b' })).toThrow(/BACKUP_S3_ENDPOINT/);
      expect(() => offsiteConfig({ BACKUP_S3_ENDPOINT: 'http://far.example', BACKUP_S3_BUCKET: 'b', BACKUP_S3_ACCESS_KEY_ID: 'a', BACKUP_S3_SECRET_ACCESS_KEY: 's' })).toThrow(/https/);
    });

    it('works out the address and region from what the storage company shows', () => {
      const cfg = (endpoint: string, region?: string) =>
        offsiteConfig({ BACKUP_S3_ENDPOINT: endpoint, BACKUP_S3_REGION: region, BACKUP_S3_BUCKET: 'b', BACKUP_S3_ACCESS_KEY_ID: 'a', BACKUP_S3_SECRET_ACCESS_KEY: 's' });
      expect(cfg('s3.us-east-005.backblazeb2.com')).toMatchObject({ endpoint: 'https://s3.us-east-005.backblazeb2.com', region: 'us-east-005' });
      expect(cfg('https://s3.ap-south-1.amazonaws.com/')).toMatchObject({ endpoint: 'https://s3.ap-south-1.amazonaws.com', region: 'ap-south-1' });
      expect(cfg('https://abc.r2.cloudflarestorage.com')).toMatchObject({ region: 'auto' });
      expect(cfg('https://storage.example', 'eu-1')).toMatchObject({ region: 'eu-1' });
    });

    it('signs requests as in the example AWS publishes', () => {
      const h = signV4(
        { region: 'us-east-1', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
        { method: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J'), payloadSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', now: new Date('2013-05-24T00:00:00Z') },
      );
      expect(h.authorization).toContain('Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
    });

    it('makes one encrypted backup a day in the bucket, which restores exactly', async () => {
      process.env.BACKUP_S3_ENDPOINT = await bucket.start();
      process.env.BACKUP_S3_BUCKET = 'backups';
      process.env.BACKUP_S3_ACCESS_KEY_ID = 'id';
      process.env.BACKUP_S3_SECRET_ACCESS_KEY = 'secret';
      process.env.BACKUP_DIR = await mkdtemp(join(tmpdir(), 'auto-backup-'));
      const jobs = app.get(BackupScheduler);
      expect(await jobs.tick()).toBe('made');
      expect(await jobs.tick()).toBe('not-due');
      expect(bucket.unsigned).toBe(0);
      expect(bucket.files.size).toBe(1);

      const store = new OffsiteStore(offsiteConfig()!);
      const [f] = await store.list();
      const to = join(process.env.BACKUP_DIR, 'fetched.cab');
      await store.download(f.name, to);
      expect((await readFile(to)).includes(Buffer.from('Amit Joshi'))).toBe(false);
      const v = await verifyBackup({ file: to, key: backupKey(), adminDbUrl: ownerUrl });
      expect(v.problems).toEqual([]);
      expect(v.manifest.rows.patients).toBe(2);

      const r = await http(app, adminTok).get('/admin/reliability').expect(200);
      expect(r.body.backup).toMatchObject({ configured: true, stored: 1, overdue: false, error: null });
    });

    it('makes the next one a day later and reports a failure without retrying at once', async () => {
      const jobs = app.get(BackupScheduler);
      const tomorrow = new Date(Date.now() + 25 * 3600_000);
      expect(await jobs.tick(tomorrow)).toBe('made');
      expect(bucket.files.size).toBe(2);
      bucket.fail = true;
      const later = new Date(Date.now() + 80 * 3600_000);
      expect(await jobs.tick(later)).toBe('failed');
      expect(await jobs.tick(new Date(later.getTime() + 60_000))).toBe('busy');
      const r = await http(app, adminTok).get('/admin/reliability').expect(200);
      expect(r.body.backup).toMatchObject({ configured: true, overdue: true });
      expect(r.body.backup.error).toMatch(/403 AccessDenied/);
      bucket.fail = false;
      expect(await jobs.tick(new Date(later.getTime() + 2 * 3600_000))).toBe('made');
    });

    it('does nothing while another server is making the backup', async () => {
      const other = new Client({ connectionString: ownerUrl });
      await other.connect();
      await other.query('SELECT pg_advisory_lock(7202612)');
      expect(await app.get(BackupScheduler).tick(new Date(Date.now() + 200 * 3600_000))).toBe('busy');
      await other.end();
    });

    it('keeps only the newest copies in the bucket and leaves other files alone', async () => {
      const store = new OffsiteStore(offsiteConfig()!);
      bucket.files.set('clinic-backups/notes.txt', { data: Buffer.from('x'), at: new Date() });
      const names = (await store.list()).map((f) => f.name);
      expect(await store.prune(1)).toEqual(names.slice(0, -1));
      expect([...bucket.files.keys()].sort()).toEqual([`clinic-backups/${names.at(-1)}`, 'clinic-backups/notes.txt'].sort());
    });

    it('works on a host with its own locked schema and roles, as on Supabase', async () => {
      const id = Math.random().toString(36).slice(2, 8);
      const role = `host_role_${id}`;
      const plain = `host_owner_${id}`;
      const admin = new Client({ connectionString: ownerUrl });
      await admin.connect();
      const url = new URL(ownerUrl);
      try {
        // The owner here is not a superuser and may not read the host's schema.
        await admin.query(`CREATE ROLE ${plain} LOGIN PASSWORD 'x'; CREATE ROLE ${role} NOLOGIN;`);
        await admin.query(`CREATE SCHEMA host_private; CREATE TABLE host_private.secrets (v text)`);
        await admin.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${plain}; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO ${plain}; GRANT SELECT ON patients TO ${role}`);
        await admin.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${role}`);
        url.username = plain;
        url.password = 'x';
        const dir = await mkdtemp(join(tmpdir(), 'host-backup-'));
        const b = await createBackup({ dbUrl: url.toString(), storageDir: await mkdtemp(join(tmpdir(), 'no-files-')), outDir: dir, key: backupKey() });
        expect((await checkBackupFile(b.path, backupKey())).rows.patients).toBe(2);
        // A new server knows neither role; the restore must not stop at the grants.
        await admin.query(`DROP SCHEMA host_private CASCADE; DROP OWNED BY ${plain}, ${role}; DROP ROLE ${plain}, ${role}`);
        const v = await verifyBackup({ file: b.path, key: backupKey(), adminDbUrl: ownerUrl });
        expect(v.problems).toEqual([]);
      } finally {
        await admin.query(`DROP SCHEMA IF EXISTS host_private CASCADE`);
        for (const r of [plain, role]) {
          if ((await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [r])).rowCount) await admin.query(`DROP OWNED BY ${r}; DROP ROLE ${r}`);
        }
        await admin.end();
      }
    });
  });

  describe('logs and speed', () => {
    it('logs a request by its route, never by address, search words or person', async () => {
      const { token } = await login(app, c.users.receptionist.mobile);
      process.env.LOG_FORMAT = 'json';
      const written: string[] = [];
      const spy = vi.spyOn(process.stdout, 'write').mockImplementation((l) => (written.push(String(l)), true));
      let id = '';
      try {
        const r = await http(app, token).get('/patients?q=Amit%20Joshi').expect(200);
        id = r.headers['x-request-id'];
        await http(app, token).get(`/patients/${c.patients[0].id}`);
        await http(app).get('/nothing/9876543210').expect(404);
        await http(app).get('/health').expect(200);
      } finally {
        spy.mockRestore();
        delete process.env.LOG_FORMAT;
      }
      const all = written.join('');
      const lines = written.filter((l) => l.includes('"context":"Request"')).map((l) => JSON.parse(l));
      expect(lines.map((l) => `${l.method} ${l.route} ${l.status}`)).toEqual(['GET /patients 200', 'GET /patients/:id 200', 'GET unmatched 404']);
      expect(lines[0].requestId).toBe(id);
      expect(all).not.toMatch(/Amit|9876543210/);
      expect(all).not.toContain(c.patients[0].id);
    });

    it('shows p95 to security admins only', async () => {
      const r = await http(app, adminTok).get('/admin/reliability?hours=1').expect(200);
      expect(r.body.latency.overall.count).toBeGreaterThan(3);
      expect(r.body.latency.overall.p95).toBeGreaterThan(0);
      expect(r.body.latency.routes.map((x: any) => x.route)).toContain('GET /patients/:id');
      expect(r.body.latency.routes.some((x: any) => x.route.includes('/health'))).toBe(false);
      const { token } = await login(app, c.users.owner.mobile);
      await http(app, token).get('/admin/reliability').expect(403);
      await http(app).get('/admin/reliability').expect(401);
    });
  });

  describe('timeouts', () => {
    it('stops a database query that runs too long', async () => {
      const db = app.get(PrismaService);
      const [row] = await db.system((tx) => tx.$queryRaw<{ t: string }[]>`SELECT current_setting('statement_timeout') AS t`);
      expect(row.t).toBe('10s');
      const [t] = await db.tenant(c.clinic.id, (tx) => tx.$queryRaw<{ t: string }[]>`SELECT current_setting('statement_timeout') AS t`);
      expect(t.t).toBe('10s');
    });

    it('answers 503 when a request hangs, instead of never answering', async () => {
      process.env.REQUEST_TIMEOUT_MS = '150';
      const spy = vi.spyOn(app.get(PrismaService), 'system').mockImplementation(() => new Promise(() => undefined));
      try {
        const r = await http(app).get('/directory/featured').expect(503);
        expect(r.body.message).toMatch(/took too long/);
      } finally {
        spy.mockRestore();
        delete process.env.REQUEST_TIMEOUT_MS;
      }
    });

    it('gives WhatsApp a time limit', async () => {
      process.env.WHATSAPP_MODE = 'cloud';
      process.env.WHATSAPP_ACCESS_TOKEN = 't';
      const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ messages: [{ id: 'm' }] })));
      try {
        await new WhatsAppSender().send('1', '919876543210', { kind: 'text', text: 'hi' });
        expect(f.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
      } finally {
        f.mockRestore();
        process.env.WHATSAPP_MODE = 'simulator';
        process.env.WHATSAPP_ACCESS_TOKEN = '';
      }
    });
  });
});
