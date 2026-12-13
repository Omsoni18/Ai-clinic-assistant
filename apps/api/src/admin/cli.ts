/**
 * Platform admins are granted from the server's command line only, never from the app:
 *   pnpm --filter @clinic/api platform-admin grant 98XXXXXXXX
 *   pnpm --filter @clinic/api platform-admin revoke 98XXXXXXXX
 */
import { loadEnv } from '../config/load-env';

loadEnv();

async function main() {
  // Imported after loadEnv so the database settings are read from .env.
  const { PrismaService } = await import('../db/prisma.service');
  const { AdminService } = await import('./admin.service');
  const { mobileSchema } = await import('../common/validate');
  const [cmd, raw] = process.argv.slice(2);
  const parsed = mobileSchema.safeParse(raw ?? '');
  if ((cmd !== 'grant' && cmd !== 'revoke') || !parsed.success) {
    console.error('Usage: platform-admin grant|revoke <mobile>');
    process.exit(2);
  }
  const db = new PrismaService();
  try {
    const user = await new AdminService(db).setAdmin(parsed.data, cmd === 'grant');
    console.log(`${cmd === 'grant' ? 'Granted' : 'Removed'} platform admin for ${user.mobile}`);
  } finally {
    await db.onModuleDestroy();
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
