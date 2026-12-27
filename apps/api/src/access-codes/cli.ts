/**
 * Access codes from the server's command line (deployment bootstrap and recovery):
 *   pnpm --filter @clinic/api access-code org <organisation id or exact name> [days]
 *       New staff sign-in code for a hospital, clinic or client business (the old one stops working).
 *   pnpm --filter @clinic/api access-code orgs-missing
 *       Lists organisations that have no working sign-in code yet (their staff cannot sign in).
 *   pnpm --filter @clinic/api access-code issue-missing [days]
 *       Gives each of those organisations its own new code (HSP-, CLN- or CLT-) and prints them.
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
  const { mobileSchema } = await import('../common/validate');
  const [cmd, arg, daysArg] = process.argv.slice(2);
  const db = new PrismaService();
  const svc = new AccessCodesService(db, new RateLimitService(db), new SecurityEventsService(db));
  const days = daysArg ? Number(daysArg) : undefined;
  try {
    if (cmd === 'orgs-missing') {
      for (const o of await svc.orgsMissingCode()) console.log(`${o.id}  ${o.portal.padEnd(8)}  ${o.name}`);
      return;
    }
    if (cmd === 'issue-missing') {
      const n = arg ? Number(arg) : undefined;
      const issued = await svc.issueMissing({ userId: null }, { days: n });
      for (const i of issued) console.log(`${i.portal.padEnd(8)}  ${i.code}  ${i.name}${i.city ? ` (${i.city})` : ''}  ${i.clinicId}`);
      console.log(`${issued.length} code(s) issued. Hand each one to that organisation's owner; they are not shown again.`);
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
    console.error('Usage: access-code org <id|name> [days] | orgs-missing | issue-missing [days] | admin <mobile> [days]');
    process.exitCode = 2;
  } finally {
    await db.onApplicationShutdown();
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
