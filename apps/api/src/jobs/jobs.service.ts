import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID } from 'crypto';
import { decrypt, encrypt, encryptionReady } from '../common/crypto';
import { PrismaService, type Tx } from '../db/prisma.service';
import type { Prisma } from '../../generated/prisma/client';

/** Thrown by a handler when trying again cannot help (e.g. a number that is not on WhatsApp). */
export class PermanentJobError extends Error {}

/** The job was deleted while it ran, because the patient it is about was erased. */
export class JobRemovedError extends Error {}

export interface JobRun<T> {
  payload: T;
  clinicId: string;
  /** 1 on the first try. Above 1 the earlier try failed or its server stopped halfway. */
  attempt: number;
}

interface Handler<T = any> {
  run: (job: JobRun<T>) => Promise<void>;
  /** Called when the job has given up. If it fails it is called again, so it must cope with that. */
  gaveUp?: (job: JobRun<T>, error: Error) => Promise<void>;
}

interface Claimed { id: string; clinic_id: string; kind: string; payload: string; subject: string | null; attempts: number; max_attempts: number; last_error: string | null }

/** Wait before each new try. */
const BACKOFF_SECONDS = [10, 60, 300, 900, 3600];
/** A server holds a job this long and keeps renewing it; if the server dies, another takes over. */
const LEASE_SECONDS = 60;
/** A handler still going after this long is taken to be stuck and stops being renewed. */
const MAX_RUN_MS = 10 * 60_000;
/** Tries at noting that a job gave up, after its own tries are used up. */
const GIVE_UP_TRIES = 10;
const KEEP_FAILED_DAYS = 7;
const SHUTDOWN_WAIT_MS = 20_000;

const seal = (v: unknown) => (encryptionReady() ? encrypt(JSON.stringify(v)) : `json:${JSON.stringify(v)}`);
const unseal = (s: string) => JSON.parse(s.startsWith('json:') ? s.slice(5) : decrypt(s));

/**
 * A job queue in Postgres, so it needs no extra service. Every API server works on the same
 * queue: FOR UPDATE SKIP LOCKED gives each job to one server at a time.
 *
 * `enqueue` takes the caller's transaction, so a job exists exactly when the change it belongs to
 * was saved. Jobs run at least once: a server that stops halfway leaves its job to another, so a
 * handler must cope with being run again (see JobRun.attempt).
 */
@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(JobsService.name);
  private readonly handlers = new Map<string, Handler>();
  private readonly worker = randomUUID();
  private readonly active = new Set<Promise<void>>();
  private readonly concurrency = Math.max(1, Number(process.env.JOBS_CONCURRENCY) || 4);
  /** The job the current code is running for. */
  private readonly current = new AsyncLocalStorage<{ id: string; subject: string | null; over: boolean }>();
  private timer?: NodeJS.Timeout;
  private pumping?: Promise<void>;
  private again = false;
  private stopping = false;
  private lastCleanup = 0;

  constructor(private readonly db: PrismaService) {}

  onModuleInit() {
    // Local work starts at once through kick(); this finds retries and jobs left by other servers.
    if (process.env.REMINDERS_ENABLED === 'false') return;
    this.timer = setInterval(() => {
      this.kick();
      void this.cleanup().catch((e) => this.log.error(`Job clean-up failed: ${(e as Error).message}`));
    }, (Number(process.env.JOBS_POLL_SECONDS) || 5) * 1000);
  }

  /** Stops taking jobs and lets the running ones finish; anything cut off is picked up again later. */
  async onModuleDestroy() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    await this.pumping;
    let t: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled([...this.active]), new Promise((r) => { t = setTimeout(r, SHUTDOWN_WAIT_MS); })]);
    if (t) clearTimeout(t);
  }

  register<T>(kind: string, run: Handler<T>['run'], gaveUp?: Handler<T>['gaveUp']) {
    this.handlers.set(kind, { run, gaveUp });
  }

  /** Adds a job inside the caller's transaction. Call kick() once that has committed. */
  async enqueue(tx: Tx, job: { clinicId: string; kind: string; payload: unknown; dedupeKey?: string; subject?: string; patientId?: string; delaySeconds?: number; maxAttempts?: number }) {
    await tx.job.createMany({
      data: [{
        clinicId: job.clinicId, kind: job.kind, payload: seal(job.payload), dedupeKey: job.dedupeKey, subject: job.subject, patientId: job.patientId, maxAttempts: job.maxAttempts,
        runAt: job.delaySeconds ? new Date(Date.now() + job.delaySeconds * 1000) : undefined,
      }],
      skipDuplicates: true,
    });
  }

  /**
   * Call before saving something about `subject`. Inside a job about that number it makes sure the
   * job was not removed by an erasure, and holds off an erasure until this transaction is over
   * (which then removes what it saved). Elsewhere it does nothing.
   */
  async assertNotRemoved(tx: Tx, subject: string) {
    const job = this.current.getStore();
    if (!job || job.over || job.subject !== subject) return;
    const rows = await tx.$queryRaw<unknown[]>`SELECT 1 FROM jobs WHERE id = ${job.id}::uuid FOR KEY SHARE`;
    if (!rows.length) throw new JobRemovedError('The patient was erased');
  }

  /** Starts on waiting jobs now instead of at the next poll. */
  kick() {
    if (this.stopping) return;
    if (this.pumping) {
      this.again = true;
      return;
    }
    this.pumping = this.pump()
      .catch((e) => this.log.error(`Could not read the job queue: ${(e as Error).message}`))
      .finally(() => {
        this.pumping = undefined;
        // A kick that came in just as the last pass was ending.
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  /** Runs everything that is due and waits for it. For tests. */
  async drain() {
    do {
      this.kick();
      await this.pumping;
      await Promise.allSettled([...this.active]);
    } while (this.pumping || this.active.size);
  }

  private async pump() {
    do {
      this.again = false;
      while (!this.stopping && this.active.size < this.concurrency) {
        const job = await this.claim();
        if (!job) break;
        const p: Promise<void> = this.run(job)
          .catch((e) => this.log.error(`Job ${job.id} (${job.kind}): ${(e as Error).message}`))
          .finally(() => { this.active.delete(p); this.kick(); });
        this.active.add(p);
      }
    } while (this.again && !this.stopping && this.active.size < this.concurrency);
  }

  private async claim(): Promise<Claimed | null> {
    const kinds = [...this.handlers.keys()];
    const rows = await this.db.system((tx) => tx.$queryRaw<Claimed[]>`
      UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_by = ${this.worker},
             locked_until = now() + make_interval(secs => ${LEASE_SECONDS})
       WHERE id = (
         SELECT id FROM jobs
          WHERE kind = ANY(${kinds})
            AND ((status = 'queued' AND run_at <= now()) OR (status = 'running' AND locked_until < now()))
          ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, clinic_id, kind, payload, subject, attempts, max_attempts, last_error`);
    return rows[0] ?? null;
  }

  private async run(job: Claimed) {
    const mark = { id: job.id, subject: job.subject, over: false };
    await this.current.run(mark, () => this.work(job)).finally(() => { mark.over = true; });
  }

  private async work(job: Claimed) {
    const handler = this.handlers.get(job.kind)!;
    // locked_by and attempts together make sure a server that lost its hold cannot touch the job.
    const mine = { id: job.id, lockedBy: this.worker, attempts: job.attempts, status: 'running' };
    const started = Date.now();
    const renew = setInterval(() => {
      if (Date.now() - started > MAX_RUN_MS) return clearInterval(renew);
      this.db.system((tx) => tx.job.updateMany({ where: mine, data: { lockedUntil: new Date(Date.now() + LEASE_SECONDS * 1000) } }))
        .catch((e) => this.log.warn(`Could not renew job ${job.id}: ${(e as Error).message}`));
    }, (LEASE_SECONDS * 1000) / 3);
    let ctx: JobRun<any> | undefined;
    try {
      ctx = { payload: unseal(job.payload), clinicId: job.clinic_id, attempt: job.attempts };
      // Over the limit already: every earlier try took its server down with it.
      if (job.attempts > job.max_attempts) throw new PermanentJobError(job.last_error ?? 'Stopped partway too many times');
      await handler.run(ctx);
      await this.db.system((tx) => tx.job.deleteMany({ where: mine }));
    } catch (e) {
      const error = e as Error;
      const last = error instanceof PermanentJobError || job.attempts >= job.max_attempts;
      const wait = BACKOFF_SECONDS[Math.min(job.attempts, BACKOFF_SECONDS.length) - 1];
      const lastError = error.message.slice(0, 300);
      const save = async (data: Prisma.JobUpdateManyMutationInput) =>
        (await this.db.system((tx) => tx.job.updateMany({ where: mine, data: { lastError, ...data } }))).count > 0;
      const requeue = (seconds: number) => ({ status: 'queued', lockedBy: null, lockedUntil: null, runAt: new Date(Date.now() + seconds * 1000) });
      if (!last) {
        if (await save(requeue(wait))) this.log.warn(`Job ${job.id} (${job.kind}) try ${job.attempts} failed, again in ${wait}s: ${error.message}`);
        return;
      }
      // All tries are marked as used first. If this server stops before gaveUp is through, the next
      // one to take the job goes straight to gaveUp and does not run the handler again.
      const attempts = Math.max(job.attempts, job.max_attempts);
      if (!(await save({ attempts }))) return;
      mine.attempts = attempts;
      this.log.error(`Job ${job.id} (${job.kind}) try ${job.attempts} failed, giving up: ${error.message}`);
      try {
        if (ctx) await handler.gaveUp?.(ctx, error);
      } catch (x) {
        if (x instanceof JobRemovedError) return;
        this.log.error(`Job ${job.id} (${job.kind}) could not note that it gave up: ${(x as Error).message}`);
        if (attempts < job.max_attempts + GIVE_UP_TRIES) {
          await save(requeue(60));
          return;
        }
      }
      await save({ status: 'failed', lockedBy: null, lockedUntil: null });
    } finally {
      clearInterval(renew);
    }
  }

  /** Removes old failed jobs and day-old idempotency answers, about once an hour. */
  async cleanup(now = Date.now()) {
    if (now - this.lastCleanup < 3600_000) return;
    this.lastCleanup = now;
    await this.db.system(async (tx) => {
      await tx.job.deleteMany({ where: { status: 'failed', createdAt: { lt: new Date(now - KEEP_FAILED_DAYS * 86_400_000) } } });
      await tx.idempotencyKey.deleteMany({ where: { createdAt: { lt: new Date(now - 86_400_000) } } });
    });
  }
}
