import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma } from '../../generated/prisma/client';
import { env } from '../config/env';

export type Tx = Prisma.TransactionClient;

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
    this.client = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.databaseUrl, max: env.dbPoolMax }) });
  }

  async tenant<T>(clinicId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.clinic_id', ${clinicId}, true)`;
      return fn(tx);
    });
  }

  async system<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
      return fn(tx);
    });
  }

  /** Last of all: requests and jobs still finishing during a shutdown need the database. */
  async onApplicationShutdown() {
    await this.client.$disconnect();
  }
}
