/**
 * Platform admins are granted from the server's command line only, never from the app:
 *   pnpm --filter @clinic/api platform-admin grant 98XXXXXXXX [SUPER|SECURITY|BILLING|SUPPORT]
 *   pnpm --filter @clinic/api platform-admin revoke 98XXXXXXXX
 *   pnpm --filter @clinic/api platform-admin mfa-reset 98XXXXXXXX
 * Granting sets the admin role only: admin itself opens solely through the admin passcode
 * (ADMIN_PASSCODE_HASH / ADMIN_PASSCODE_MOBILE) at /login/admin.
 * A new admin (or a reset) prints an authenticator secret and recovery codes once. Hand them
 * to the person directly; they are not stored in readable form anywhere.
 */
import { loadEnv } from '../config/load-env';

loadEnv();

const ROLES = ['SUPER', 'SECURITY', 'BILLING', 'SUPPORT'] as const;

function printEnrolment(e: { secret: string; otpauthUri: string; recoveryCodes: string[] }) {
  console.log('\nAuthenticator set-up (add to Google/Microsoft Authenticator):');
  console.log(`  Secret: ${e.secret}`);
  console.log(`  Link:   ${e.otpauthUri}`);
  console.log('\nRecovery codes (each works once; keep them offline):');
  for (const c of e.recoveryCodes) console.log(`  ${c}`);
}

async function main() {
  // Imported after loadEnv so the database settings are read from .env.
  const { PrismaService } = await import('../db/prisma.service');
  const { AdminService } = await import('./admin.service');
  const { mobileSchema } = await import('../common/validate');
  const [cmd, raw, roleArg] = process.argv.slice(2);
  const parsed = mobileSchema.safeParse(raw ?? '');
  const role = (roleArg ?? 'SUPER').toUpperCase();
  if (!['grant', 'revoke', 'mfa-reset'].includes(cmd) || !parsed.success || !ROLES.includes(role as never)) {
    console.error('Usage: platform-admin grant <mobile> [SUPER|SECURITY|BILLING|SUPPORT] | revoke <mobile> | mfa-reset <mobile>');
    process.exit(2);
  }
  const db = new PrismaService();
  try {
    const svc = new AdminService(db);
    if (cmd === 'mfa-reset') {
      printEnrolment(await svc.resetMfa(parsed.data));
      console.log('\nAll of this person\'s sessions were signed out.');
      return;
    }
    const { user, enrolment } = await svc.setAdmin(parsed.data, cmd === 'grant', role as (typeof ROLES)[number]);
    console.log(`${cmd === 'grant' ? `Granted ${role}` : 'Removed'} platform admin for ${user.mobile}`);
    if (enrolment) printEnrolment(enrolment);
  } finally {
    await db.onApplicationShutdown();
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
