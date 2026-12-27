import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { basename } from 'path';
import { Client } from 'pg';
import { env } from '../config/env';
import { backupKey, checkBackupFile, createBackup } from './backup';
import { offsiteConfig, OffsiteStore } from './offsite';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How often to look whether a backup is due, and how long to wait after a failure. */
const CHECK_EVERY = 15 * MINUTE;
const RETRY_AFTER = HOUR;
/** Any fixed number: only one server at a time may hold this Postgres lock. */
const LOCK_ID = 7_202_612;

export interface BackupStatus {
  configured: boolean;
  lastAt: string | null;
  lastBytes: number | null;
  stored: number;
  /** No backup for two days although backups are on. */
  overdue: boolean;
  error: string | null;
}

/**
 * Makes one encrypted backup a day and copies it to the backup bucket. Off until BACKUP_S3_* is
 * set: a free server has no lasting disk, so a backup kept only there would vanish with it.
 *
 * The bucket itself says when the last backup was made, so restarts neither skip nor repeat one.
 */
@Injectable()
export class BackupScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Backup');
  private timers: NodeJS.Timeout[] = [];
  private running = false;
  private failedAt = 0;
  private error: string | null = null;

  onModuleInit() {
    if (process.env.BACKUP_SCHEDULE_ENABLED === 'false') return;
    if (!this.store()) {
      if (process.env.NODE_ENV === 'production') this.log.warn(this.error ?? 'Automatic backups are off: set BACKUP_S3_* (docs/BACKUP.md)');
      return;
    }
    // Not straight at start-up, so a new release is not slowed down while it warms up.
    this.timers.push(setTimeout(() => void this.tick(), 3 * MINUTE), setInterval(() => void this.tick(), CHECK_EVERY));
    this.timers.forEach((t) => t.unref());
  }

  onModuleDestroy() {
    this.timers.forEach((t) => clearTimeout(t));
  }

  /** Makes a backup when the newest one is a day old. Returns what happened. */
  async tick(now = new Date()): Promise<'made' | 'not-due' | 'busy' | 'off' | 'failed'> {
    const store = this.store();
    if (!store) return 'off';
    if (this.running || now.getTime() - this.failedAt < RETRY_AFTER) return 'busy';
    this.running = true;
    try {
      const made = await this.withLock(async () => {
        const last = (await store.list()).at(-1);
        if (last && now.getTime() - last.modifiedAt.getTime() < 24 * HOUR) return 'not-due' as const;
        await this.make(store, now);
        return 'made' as const;
      });
      this.error = null;
      this.failedAt = 0;
      return made ?? 'busy';
    } catch (e) {
      this.error = (e as Error).message.slice(0, 300);
      this.failedAt = now.getTime();
      this.log.error(`Backup failed: ${this.error}`);
      return 'failed';
    } finally {
      this.running = false;
    }
  }

  async status(now = new Date()): Promise<BackupStatus> {
    const store = this.store();
    const none = { lastAt: null, lastBytes: null, stored: 0 };
    if (!store) return { configured: false, ...none, overdue: false, error: this.error };
    try {
      const files = await store.list();
      const last = files.at(-1);
      return {
        configured: true,
        lastAt: last?.modifiedAt.toISOString() ?? null,
        lastBytes: last?.bytes ?? null,
        stored: files.length,
        overdue: !last || now.getTime() - last.modifiedAt.getTime() > 48 * HOUR,
        error: this.error,
      };
    } catch (e) {
      return { configured: true, ...none, overdue: true, error: (e as Error).message.slice(0, 300) };
    }
  }

  private store(): OffsiteStore | null {
    try {
      const c = offsiteConfig();
      return c && new OffsiteStore(c);
    } catch (e) {
      this.error = (e as Error).message;
      return null;
    }
  }

  private async make(store: OffsiteStore, now: Date) {
    const keep = Number(process.env.BACKUP_KEEP ?? 14);
    const key = backupKey();
    const b = await createBackup({ dbUrl: this.ownerUrl(), storageDir: env.storageDir, outDir: process.env.BACKUP_DIR ?? './backups', key, keep, now });
    // Open it again before trusting it: a file that cannot be read back is not a backup.
    await checkBackupFile(b.path, key);
    await store.upload(b.path, basename(b.path));
    const removed = await store.prune(keep);
    const rows = Object.values(b.manifest.rows).reduce((x, y) => x + y, 0);
    this.log.log(`Backup stored: ${basename(b.path)}, ${b.bytes} bytes, ${rows} rows, ${b.manifest.files.count} files, ${removed.length} old removed`);
  }

  private ownerUrl() {
    const u = process.env.MIGRATION_DATABASE_URL;
    if (!u) throw new Error('MIGRATION_DATABASE_URL (the database owner) is needed for backups');
    return u;
  }

  /** Runs fn if no other server is making a backup now; otherwise returns null. */
  private async withLock<T>(fn: () => Promise<T>): Promise<T | null> {
    const c = new Client({ connectionString: this.ownerUrl(), connectionTimeoutMillis: 10_000 });
    // A dropped connection only loses the lock; it must not crash the server.
    c.on('error', (e) => this.log.warn(`Backup lock connection lost: ${e.message}`));
    await c.connect();
    try {
      const r = await c.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_ID]);
      return r.rows[0].ok ? await fn() : null;
    } finally {
      await c.end().catch(() => undefined);
    }
  }
}
