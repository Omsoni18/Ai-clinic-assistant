/**
 * Backups from the command line (see docs/BACKUP.md):
 *   pnpm --filter @clinic/api backup                      make an encrypted backup, keep the newest BACKUP_KEEP
 *   pnpm --filter @clinic/api backup:verify [file]        restore drill into a throwaway database (latest by default)
 *   pnpm --filter @clinic/api backup:list                 backups in the off-site bucket (BACKUP_S3_*)
 *   pnpm --filter @clinic/api backup:fetch [name]         download one into BACKUP_DIR (latest by default)
 *   pnpm --filter @clinic/api restore <file> --target <database url> [--storage <dir>] [--force]
 */
import { mkdir } from 'fs/promises';
import { basename, join } from 'path';
import { loadEnv } from '../config/load-env';
import { backupKey, createBackup, latestBackup, restoreBackup, verifyBackup } from './backup';
import { offsiteConfig, OffsiteStore } from './offsite';

loadEnv();

const ownerUrl = () => {
  const u = process.env.MIGRATION_DATABASE_URL;
  if (!u) throw new Error('MIGRATION_DATABASE_URL (the database owner) is needed for backups');
  return u;
};
const backupDir = () => process.env.BACKUP_DIR ?? './backups';
const flag = (args: string[], name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

const offsite = () => {
  const c = offsiteConfig();
  if (!c) throw new Error('No off-site storage: set BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY');
  return new OffsiteStore(c);
};

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === 'list') {
    for (const f of await offsite().list()) console.log(`${f.name}  ${mb(f.bytes)}  ${f.modifiedAt.toISOString()}`);
    return;
  }
  if (cmd === 'fetch') {
    const store = offsite();
    const name = args[0] ?? (await store.list()).at(-1)?.name;
    if (!name) throw new Error('No backups in the off-site bucket');
    await mkdir(backupDir(), { recursive: true });
    const to = join(backupDir(), name);
    await store.download(name, to);
    console.log(`Downloaded ${to}. Check it with: backup:verify ${to}`);
    return;
  }
  const key = backupKey();
  if (cmd === 'backup') {
    const r = await createBackup({
      dbUrl: ownerUrl(),
      storageDir: process.env.STORAGE_DIR ?? './storage',
      outDir: backupDir(),
      key,
      keep: Number(process.env.BACKUP_KEEP ?? 14),
    });
    const rows = Object.values(r.manifest.rows).reduce((a, b) => a + b, 0);
    console.log(`Backup written: ${r.path} (${mb(r.bytes)}; ${rows} rows, ${r.manifest.files.count} files)`);
    if (r.pruned.length) console.log(`Removed ${r.pruned.length} older backup(s)`);
    if (offsiteConfig()) {
      await offsite().upload(r.path, basename(r.path));
      const old = await offsite().prune(Number(process.env.BACKUP_KEEP ?? 14));
      console.log(`Copied to the off-site bucket${old.length ? `; removed ${old.length} older there` : ''}`);
    }
    return;
  }
  if (cmd === 'verify') {
    const file = args[0] ?? (await latestBackup(backupDir()));
    if (!file) throw new Error(`No backups in ${backupDir()}`);
    const r = await verifyBackup({ file, key, adminDbUrl: ownerUrl() });
    if (r.problems.length) {
      console.error(`Restore check FAILED for ${file}:\n- ${r.problems.join('\n- ')}`);
      process.exitCode = 1;
    } else {
      const rows = Object.values(r.manifest.rows).reduce((a, b) => a + b, 0);
      console.log(`Restore check passed for ${file}: ${rows} rows in ${Object.keys(r.manifest.rows).length} tables and ${r.manifest.files.count} files restored and matched in ${r.seconds}s (backup taken ${r.manifest.createdAt}, schema ${r.manifest.migration}).`);
    }
    return;
  }
  if (cmd === 'restore') {
    const file = args[0];
    const target = flag(args, '--target');
    if (!file || !target) throw new Error('Usage: restore <backup file> --target <database url> [--storage <dir>] [--force]');
    const r = await restoreBackup({ file, key, targetDbUrl: target, storageDir: flag(args, '--storage') ?? process.env.STORAGE_DIR ?? './storage', force: args.includes('--force') });
    if (r.problems.length) {
      console.error(`Restored, but it does not match the backup:\n- ${r.problems.join('\n- ')}`);
      process.exitCode = 1;
    } else console.log(`Restored backup from ${r.manifest.createdAt}; row counts and files match.`);
    return;
  }
  throw new Error('Commands: backup | verify [file] | list | fetch [name] | restore <file> --target <url> [--storage <dir>] [--force]');
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
