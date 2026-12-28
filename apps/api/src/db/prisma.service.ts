import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma } from '../../generated/prisma/client';
import { env } from '../config/env';
import { inSpan } from '../observability/tracing';

export type Tx = Prisma.TransactionClient;

/** Wait this long for a database connection before giving up, instead of forever. */
const CONNECT_TIMEOUT_MS = 10_000;
/**
 * The database stops a query after this long. Prisma already gives up on a transaction after five
 * seconds, but without this the query would keep running and holding its locks.
 */
const STATEMENT_TIMEOUT = '10s';

/**
 * Every database access goes through `tenant()` or `system()`.
 *
 * `tenant(clinicId, fn)` runs fn in a transaction with `app.clinic_id` set, so Postgres
 * row-level security only lets it see that clinic's rows, even if a query forgets a filter.
 * `system(fn)` bypasses RLS and is only for paths that must look across clinics before a
 * clinic is known: OTP login, routing an incoming WhatsApp message, background jobs, the
 * patient portal (finding a patient's records by their verified mobile) and platform admin.
 */
@Injectable()
export class PrismaService implements OnApplicationShutdown {
  readonly client: PrismaClient;

  constructor() {
    this.client = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.databaseUrl, connectionTimeoutMillis: CONNECT_TIMEOUT_MS, max: env.dbPoolMax }) });
  }

  async tenant<T>(clinicId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return inSpan('db.transaction', { 'app.db.scope': 'tenant' }, () => this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.clinic_id', ${clinicId}, true), set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`;
      return fn(tx);
    }));
  }

  /**
   * Looks across clinics for one step inside a `tenant()` transaction, for a check that must see the
   * same moment as the write that follows it. Row-level security is back on when it returns; if fn
   * throws, the caller must let the whole transaction fail.
   */
  async acrossClinics<T>(tx: Tx, fn: (tx: Tx) => Promise<T>): Promise<T> {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
    const out = await fn(tx);
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'off', true)`;
    return out;
  }

  async system<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return inSpan('db.transaction', { 'app.db.scope': 'system' }, () => this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true), set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`;
      return fn(tx);
    }));
  }

  /** Last of all: requests and jobs still finishing during a shutdown need the database. */
  async onApplicationShutdown() {
    await this.client.$disconnect();
  }
}
