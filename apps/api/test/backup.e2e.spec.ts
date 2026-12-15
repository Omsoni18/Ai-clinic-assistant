import type { INestApplication } from '@nestjs/common';
import { readFile, writeFile, mkdtemp, readdir } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import { backupKey, createBackup, prune, restoreBackup, verifyBackup } from '../src/backup/backup';
import { bootApp, http, login, owner, resetDb, seedClinic, careLink } from './helpers';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('backup-xray')]);

describe('encrypted backups and restore', () => {
  let app: INestApplication;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let out: string;
  const key = backupKey(process.env.DATA_ENCRYPTION_KEY);
  const ownerUrl = process.env.MIGRATION_DATABASE_URL!;

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Backup Dental', '98000');
    ({ app } = await bootApp());
    await careLink(c, c.patients[0].id);
    const doc = (await login(app, c.users.doctor.mobile)).token;
    await http(app, doc).post(`/patients/${c.patients[0].id}/files`).attach('file', PNG, 'x.png').field('kind', 'XRAY').field('title', 'Backup X-ray').expect(201);
    out = await mkdtemp(join(tmpdir(), 'clinic-backups-test-'));
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('writes an encrypted backup that a restore drill brings back exactly', async () => {
    const b = await createBackup({ dbUrl: ownerUrl, storageDir: process.env.STORAGE_DIR!, outDir: out, key });
    expect(b.manifest.rows.patients).toBe(2);
    expect(b.manifest.files.count).toBeGreaterThan(0);
    const raw = await readFile(b.path);
    expect(raw.subarray(0, 8).toString()).toBe('CABACKUP');
    expect(raw.includes(Buffer.from('Amit Joshi'))).toBe(false); // the database dump is encrypted too

    const v = await verifyBackup({ file: b.path, key, adminDbUrl: ownerUrl });
    expect(v.problems).toEqual([]);
    // The throwaway database is gone afterwards.
    const admin = new Client({ connectionString: ownerUrl });
    await admin.connect();
    const left = await admin.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [v.database]);
    await admin.end();
    expect(left.rowCount).toBe(0);
  });

  it('refuses a wrong key or a changed file', async () => {
    const b = await createBackup({ dbUrl: ownerUrl, storageDir: process.env.STORAGE_DIR!, outDir: out, key, now: new Date(Date.now() + 1000) });
    await expect(verifyBackup({ file: b.path, key: Buffer.alloc(32, 7), adminDbUrl: ownerUrl })).rejects.toThrow(/cannot be decrypted/);
    const raw = await readFile(b.path);
    raw[raw.length - 100] ^= 0xff;
    const bad = join(out, 'tampered.cab');
    await writeFile(bad, raw);
    await expect(verifyBackup({ file: bad, key, adminDbUrl: ownerUrl })).rejects.toThrow(/cannot be decrypted/);
  });

  it('will not restore over a database that has data unless forced', async () => {
    const b = await createBackup({ dbUrl: ownerUrl, storageDir: process.env.STORAGE_DIR!, outDir: out, key, now: new Date(Date.now() + 2000) });
    const files = await mkdtemp(join(tmpdir(), 'restore-files-'));
    await expect(restoreBackup({ file: b.path, key, targetDbUrl: ownerUrl, storageDir: files })).rejects.toThrow(/not empty/);
  });

  it('keeps only the newest backups', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'prune-'));
    for (const d of ['20261201-010000', '20261202-010000', '20261203-010000', '20261204-010000']) await writeFile(join(dir, `clinic-backup-${d}.cab`), 'x');
    await writeFile(join(dir, 'notes.txt'), 'keep me');
    expect(await prune(dir, 2)).toEqual(['clinic-backup-20261201-010000.cab', 'clinic-backup-20261202-010000.cab']);
    expect((await readdir(dir)).sort()).toEqual(['clinic-backup-20261203-010000.cab', 'clinic-backup-20261204-010000.cab', 'notes.txt']);
  });
});
