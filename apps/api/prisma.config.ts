import { defineConfig, env } from 'prisma/config';
import { loadEnv } from './src/config/load-env';

loadEnv();

// Migrations run as the database owner (MIGRATION_DATABASE_URL). The app itself connects
// as a restricted role (DATABASE_URL) so Postgres row-level security applies to it.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'ts-node prisma/seed.ts' },
  datasource: { url: process.env.MIGRATION_DATABASE_URL ?? env('DATABASE_URL') },
});
