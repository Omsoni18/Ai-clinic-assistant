/**
 * Access codes from the server's command line (deployment bootstrap and recovery):
 *   pnpm --filter @clinic/api access-code org <organisation id or exact name> [days]
 *       New staff sign-in code for a hospital or clinic (the old one stops working).
 *   pnpm --filter @clinic/api access-code orgs-missing
 *       Lists hospitals and clinics that have no working sign-in code yet (their staff cannot sign in).
 *   pnpm --filter @clinic/api access-code admin <mobile> [days]
 *       New administrator access code for an existing platform admin (old ones stop working).
 * Each code is printed once. Only its hash is stored. Hand it over directly.
 */
import { loadEnv } from '../config/load-env';

loadEnv();

async function main() {
  const { PrismaService } = await import('../db/prisma.service');
  const { RateLimitService } = await import('../security/rate-limit.service');
  const { SecurityEventsService } = await import('../security/security-events.service');
  const { AccessCodesService } = await import('./access-codes.service');
  const { orgPortal } = await import('./codes');
  const { mobileSchema } = await import('../common/validate');
  const [cmd, arg, daysArg] = process.argv.slice(2);
  const db = new PrismaService();
  const svc = new AccessCodesService(db, new RateLimitService(db), new SecurityEventsService(db));
  const days = daysArg ? Number(daysArg) : undefined;
  try {
    if (cmd === 'orgs-missing') {
      const orgs = await db.system((tx) => tx.clinic.findMany({ select: { id: true, name: true, specialty: true, facilityType: true } }));
      for (const o of orgs) {
        if (orgPortal(o) !== 'client' && !(await svc.hasActiveLoginCode(o.id))) console.log(`${o.id}  ${orgPortal(o).padEnd(8)}  ${o.name}`);
      }
      return;
    }
    if (cmd === 'org' && arg) {
      const org = await db.system((tx) => tx.clinic.findFirst({ where: /^[0-9a-f-]{36}$/i.test(arg) ? { id: arg } : { name: arg } }));
      if (!org) throw new Error('Organisation not found');
      const out = await svc.rotateOrgCode({ userId: null }, org.id, { days: days ?? undefined });
      console.log(`${out.type} sign-in code for ${org.name}: ${out.code}${out.expiresAt ? ` (expires ${out.expiresAt.toISOString().slice(0, 10)})` : ''}`);
      return;
    }
    if (cmd === 'admin' && arg) {
      const mobile = mobileSchema.parse(arg);
      const user = await db.system((tx) => tx.user.findUnique({ where: { mobile } }));
      if (!user || !(user.platformRole || user.platformAdmin)) throw new Error('That number is not a platform admin (grant it first with platform-admin grant).');
      const out = await svc.issueAdminCode({ userId: null }, user.id, { days, reason: 'cli' });
      await db.system((tx) => tx.platformAuditLog.create({ data: { userId: user.id, action: 'admin_access_code_issued', meta: { codeId: out.id, via: 'cli' } } }));
      console.log(`Administrator access code for ${user.mobile}: ${out.code}`);
      return;
    }
    console.error('Usage: access-code org <id|name> [days] | orgs-missing | admin <mobile> [days]');
    process.exitCode = 2;
  } finally {
    await db.onModuleDestroy();
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
