import { spawn } from 'child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import { cp, mkdir, mkdtemp, open, readdir, readFile, rm, stat, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { pipeline } from 'stream/promises';
import { Client } from 'pg';

/**
 * Encrypted backups of the database and stored files, and restore.
 *
 * A backup file is: "CABACKUP" + version byte + 12-byte IV, then an AES-256-GCM encrypted tar of
 * { db.dump (pg_dump custom format), manifest.json (row counts, file totals), storage/ }, then the
 * 16-byte GCM tag. Stored files are already encrypted on their own; the database dump is
 * plaintext inside the tar, so the whole tar is encrypted. Any change to the file makes
 * decryption fail before anything is restored.
 */
const MAGIC = Buffer.from('CABACKUP');
const VERSION = 1;
const HEADER = MAGIC.length + 1 + 12;
/** Lets the clinic owner role read and write every row despite FORCE ROW LEVEL SECURITY. */
const BYPASS = { PGOPTIONS: '-c app.bypass_rls=on' };

export interface Manifest {
  version: number;
  createdAt: string;
  migration: string | null;
  rows: Record<string, number>;
  files: { count: number; bytes: number };
  /** Database roles the tables are granted to. Missing in backups made before this was recorded. */
  roles?: string[];
}

export function backupKey(raw = process.env.BACKUP_ENCRYPTION_KEY || process.env.DATA_ENCRYPTION_KEY || ''): Buffer {
  const k = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (k.length !== 32) throw new Error('Set BACKUP_ENCRYPTION_KEY or DATA_ENCRYPTION_KEY (32 bytes, 64 hex characters)');
  return k;
}

function run(cmd: string, args: string[], opts: { env?: Record<string, string>; stdin?: NodeJS.ReadableStream; stdout?: NodeJS.WritableStream } = {}) {
  return new Promise<void>((done, fail) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...opts.env }, stdio: [opts.stdin ? 'pipe' : 'ignore', opts.stdout ? 'pipe' : 'ignore', 'pipe'] });
    let err = '';
    p.stderr!.on('data', (d) => (err += d));
    if (opts.stdin) (opts.stdin as NodeJS.ReadableStream).pipe(p.stdin!).on('error', () => undefined);
    if (opts.stdout) p.stdout!.pipe(opts.stdout as NodeJS.WritableStream);
    p.on('error', fail);
    p.on('close', (code) => (code === 0 ? done() : fail(Object.assign(new Error(`${cmd} failed (${code}): ${err.trim().slice(0, 500)}`), { stderr: err }))));
  });
}

/** Row counts of every table, read as the owner with row security bypassed. */
async function rowCounts(dbUrl: string): Promise<{ rows: Record<string, number>; migration: string | null }> {
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    await c.query(`SET app.bypass_rls = 'on'`);
    const t = await c.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`);
    const rows: Record<string, number> = {};
    for (const { tablename } of t.rows) {
      rows[tablename] = Number((await c.query(`SELECT count(*)::int AS n FROM "${tablename.replace(/"/g, '""')}"`)).rows[0].n);
    }
    let migration: string | null = null;
    if (rows._prisma_migrations !== undefined) {
      migration = (await c.query(`SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1`)).rows[0]?.migration_name ?? null;
    }
    return { rows, migration };
  } finally {
    await c.end();
  }
}

/** Roles that hold rights on the app's tables. A restore needs them to exist before it can grant. */
async function grantedRoles(dbUrl: string): Promise<string[]> {
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    const r = await c.query<{ rolname: string }>(`
      SELECT DISTINCT r.rolname FROM pg_class k
      JOIN pg_namespace n ON n.oid = k.relnamespace AND n.nspname = 'public',
      LATERAL aclexplode(k.relacl) a JOIN pg_roles r ON r.oid = a.grantee
      UNION SELECT DISTINCT r.rolname FROM pg_proc f
      JOIN pg_namespace n ON n.oid = f.pronamespace AND n.nspname = 'public',
      LATERAL aclexplode(f.proacl) a JOIN pg_roles r ON r.oid = a.grantee
      UNION SELECT r.rolname FROM pg_policy p JOIN pg_class k ON k.oid = p.polrelid
      JOIN pg_namespace n ON n.oid = k.relnamespace AND n.nspname = 'public', unnest(p.polroles) o JOIN pg_roles r ON r.oid = o
      ORDER BY 1`);
    return r.rows.map((x) => x.rolname);
  } finally {
    await c.end();
  }
}

/** Creates the roles a backup grants rights to, without a login, when this server lacks them. */
async function ensureRoles(dbUrl: string, roles: string[]) {
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    const have = new Set((await c.query<{ rolname: string }>('SELECT rolname FROM pg_roles')).rows.map((r) => r.rolname));
    for (const r of roles) if (!have.has(r)) await c.query(`CREATE ROLE "${r.replace(/"/g, '""')}" NOLOGIN`);
  } finally {
    await c.end();
  }
}

async function fileTotals(dir: string): Promise<{ count: number; bytes: number }> {
  let count = 0;
  let bytes = 0;
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) {
        count++;
        bytes += (await stat(p)).size;
      }
    }
  };
  await walk(dir);
  return { count, bytes };
}

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

export async function createBackup(o: { dbUrl: string; storageDir: string; outDir: string; key: Buffer; keep?: number; now?: Date }) {
  const now = o.now ?? new Date();
  const staging = await mkdtemp(join(tmpdir(), 'clinic-backup-'));
  try {
    // Only the app's own schema: hosts such as Supabase add schemas of their own that the owner may
    // not read, which would make the whole dump fail.
    await run('pg_dump', ['--enable-row-security', '--schema=public', '-Fc', '-f', join(staging, 'db.dump'), o.dbUrl], { env: BYPASS });
    const storage = resolve(o.storageDir);
    await mkdir(storage, { recursive: true });
    const { rows, migration } = await rowCounts(o.dbUrl);
    const manifest: Manifest = { version: VERSION, createdAt: now.toISOString(), migration, rows, files: await fileTotals(storage), roles: await grantedRoles(o.dbUrl) };
    await writeFile(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2));
    await symlink(storage, join(staging, 'storage'));

    await mkdir(o.outDir, { recursive: true });
    const out = join(resolve(o.outDir), `clinic-backup-${stamp(now)}.cab`);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', o.key, iv);
    const file = createWriteStream(out, { mode: 0o600 });
    file.write(Buffer.concat([MAGIC, Buffer.from([VERSION]), iv]));
    // tar -h follows the storage symlink so the files themselves go in.
    const tar = spawn('tar', ['-chf', '-', '-C', staging, 'db.dump', 'manifest.json', 'storage'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let tarErr = '';
    tar.stderr.on('data', (d) => (tarErr += d));
    const tarDone = new Promise<void>((ok, fail) => tar.on('close', (code) => (code === 0 ? ok() : fail(new Error(`tar failed: ${tarErr.trim()}`)))));
    await pipeline(tar.stdout, cipher, file, { end: false });
    await tarDone;
    await new Promise<void>((ok, fail) => file.end(cipher.getAuthTag(), (e?: Error | null) => (e ? fail(e) : ok())));

    const pruned = o.keep ? await prune(o.outDir, o.keep) : [];
    return { path: out, bytes: (await stat(out)).size, manifest, pruned };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Keeps the newest `keep` backups in a folder and deletes older ones. */
export async function prune(dir: string, keep: number) {
  const all = (await readdir(dir)).filter((n) => /^clinic-backup-\d{8}-\d{6}\.cab$/.test(n)).sort();
  const old = all.slice(0, Math.max(0, all.length - keep));
  for (const n of old) await rm(join(dir, n), { force: true });
  return old;
}

export async function latestBackup(dir: string) {
  const all = (await readdir(dir).catch(() => [] as string[])).filter((n) => /^clinic-backup-\d{8}-\d{6}\.cab$/.test(n)).sort();
  return all.length ? join(dir, all[all.length - 1]) : null;
}

/** Decrypts and unpacks a backup into a new temporary folder. Fails on a wrong key or any tampering. */
async function unpack(file: string, key: Buffer): Promise<{ dir: string; manifest: Manifest }> {
  const size = (await stat(file)).size;
  if (size < HEADER + 16) throw new Error('Not a clinic backup file');
  const fh = await open(file, 'r');
  const head = Buffer.alloc(HEADER);
  const tag = Buffer.alloc(16);
  try {
    await fh.read(head, 0, HEADER, 0);
    await fh.read(tag, 0, 16, size - 16);
  } finally {
    await fh.close();
  }
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not a clinic backup file');
  if (head[MAGIC.length] !== VERSION) throw new Error(`Unsupported backup version ${head[MAGIC.length]}`);
  const decipher = createDecipheriv('aes-256-gcm', key, head.subarray(MAGIC.length + 1));
  decipher.setAuthTag(tag);

  const dir = await mkdtemp(join(tmpdir(), 'clinic-restore-'));
  try {
    const plain = join(dir, 'backup.tar');
    // Decrypt fully first: the tag is only checked at the end, and nothing is unpacked or
    // restored from a file that fails it.
    await pipeline(createReadStream(file, { start: HEADER, end: size - 17 }), decipher, createWriteStream(plain, { mode: 0o600 }));
    await run('tar', ['-xf', plain, '-C', dir]);
    await rm(plain);
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as Manifest;
    return { dir, manifest };
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    const msg = (e as Error).message;
    throw new Error(/auth|Unsupported state/i.test(msg) ? 'Backup cannot be decrypted: wrong key, or the file was changed or damaged' : msg);
  }
}

/** What to restore from a dump. The new database already has a "public" schema and its own defaults. */
async function writeRestoreList(dir: string): Promise<string> {
  const all = join(dir, 'contents.txt');
  await run('pg_restore', ['--list', '-f', all, join(dir, 'db.dump')]);
  const lines = (await readFile(all, 'utf8')).split('\n');
  const list = join(dir, 'restore.txt');
  await writeFile(list, lines.filter((l) => !/^\d+; \d+ \d+ (SCHEMA - public |COMMENT - SCHEMA public |ACL - SCHEMA public |DEFAULT ACL )/.test(l)).join('\n'));
  return list;
}

/**
 * Checks that a backup file can be opened with the key and that everything in it is readable,
 * without a database. Quick enough to run after every backup; verifyBackup is the full drill.
 */
export async function checkBackupFile(file: string, key: Buffer): Promise<Manifest> {
  const { dir, manifest } = await unpack(file, key);
  try {
    // Reads the whole dump through, data included.
    await run('pg_restore', ['-f', '/dev/null', join(dir, 'db.dump')]);
    const files = await fileTotals(join(dir, 'storage'));
    if (files.count !== manifest.files.count || files.bytes !== manifest.files.bytes) throw new Error('Backup is missing stored files');
    return manifest;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Loads the dump, stopping at the first error. The tools (18 in the Render image) may be newer than
 * the server: from version 17 on they first send a setting that older servers do not know. There
 * pg_restore has to carry on after an error, and that one is the only error accepted.
 */
async function loadDump(dbUrl: string, args: string[]) {
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  const version = await c.query<{ v: number }>(`SELECT current_setting('server_version_num')::int AS v`).finally(() => c.end());
  if (version.rows[0].v >= 170_000) return run('pg_restore', ['--exit-on-error', ...args], { env: BYPASS });
  try {
    await run('pg_restore', args, { env: BYPASS });
  } catch (e) {
    const errors = ((e as { stderr?: string }).stderr ?? '').split('\n').filter((l) => /^pg_restore: error:/.test(l));
    if (!errors.length || errors.some((l) => !/unrecognized configuration parameter "transaction_timeout"/.test(l))) throw e;
  }
}

async function isEmptyDb(dbUrl: string) {
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    return Number((await c.query(`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`)).rows[0].n) === 0;
  } finally {
    await c.end();
  }
}

function compare(expected: Manifest, rows: Record<string, number>, files: { count: number; bytes: number }) {
  const problems: string[] = [];
  for (const [t, n] of Object.entries(expected.rows)) {
    if (rows[t] !== n) problems.push(`${t}: expected ${n} rows, found ${rows[t] ?? 'no table'}`);
  }
  if (files.count !== expected.files.count || files.bytes !== expected.files.bytes) {
    problems.push(`files: expected ${expected.files.count} (${expected.files.bytes} bytes), found ${files.count} (${files.bytes} bytes)`);
  }
  return problems;
}

/**
 * Restores a backup into an empty database and an empty storage folder (use `force` to restore
 * over existing data). Afterwards row counts and file totals are checked against the manifest.
 */
export async function restoreBackup(o: { file: string; key: Buffer; targetDbUrl: string; storageDir: string; force?: boolean }) {
  const { dir, manifest } = await unpack(o.file, o.key);
  try {
    if (!o.force && !(await isEmptyDb(o.targetDbUrl))) {
      throw new Error('The target database is not empty. Restore into a new database, or pass --force to replace its contents.');
    }
    const storage = resolve(o.storageDir);
    const existing = await readdir(storage).catch(() => [] as string[]);
    if (!o.force && existing.length) throw new Error(`The storage folder ${storage} is not empty. Use an empty folder, or pass --force.`);

    await ensureRoles(o.targetDbUrl, manifest.roles ?? []);
    await loadDump(o.targetDbUrl, ['--no-owner', '-L', await writeRestoreList(dir), ...(o.force ? ['--clean', '--if-exists'] : []), '-d', o.targetDbUrl, join(dir, 'db.dump')]);
    await mkdir(storage, { recursive: true });
    await cp(join(dir, 'storage'), storage, { recursive: true, force: true });

    const { rows } = await rowCounts(o.targetDbUrl);
    const problems = compare(manifest, rows, await fileTotals(storage));
    return { manifest, problems };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Restore drill: restores a backup into a throwaway database on the same server and a temporary
 * folder, checks it against the manifest, then removes both. Production data is not touched.
 */
export async function verifyBackup(o: { file: string; key: Buffer; adminDbUrl: string }) {
  const name = `restore_check_${randomBytes(4).toString('hex')}`;
  const admin = new Client({ connectionString: o.adminDbUrl });
  await admin.connect();
  const storage = await mkdtemp(join(tmpdir(), 'clinic-restore-files-'));
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(o.adminDbUrl);
    url.pathname = `/${name}`;
    const started = Date.now();
    const r = await restoreBackup({ file: o.file, key: o.key, targetDbUrl: url.toString(), storageDir: storage });
    return { ...r, database: name, seconds: Math.round((Date.now() - started) / 100) / 10 };
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => undefined);
    await admin.end();
    await rm(storage, { recursive: true, force: true });
  }
}
