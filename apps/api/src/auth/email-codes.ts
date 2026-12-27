import type { Tx } from '../db/prisma.service';

/**
 * Ends unused sign-in codes sent to these addresses. Called whenever an address joins or leaves an
 * account, so a code asked for while it belonged to one account can never open another.
 */
export async function dropEmailCodes(tx: Tx, ...emails: (string | null | undefined)[]) {
  const addresses = emails.filter((e): e is string => !!e);
  if (addresses.length) await tx.otpCode.updateMany({ where: { mobile: { in: addresses }, purpose: 'login', consumedAt: null }, data: { consumedAt: new Date() } });
}
