import { createHmac, randomBytes } from 'crypto';
import type { Tx } from '../db/prisma.service';
import { encrypt } from '../common/crypto';
import { newTotpSecret, otpauthUri } from '../common/totp';
import { env } from '../config/env';
import { maskMobile } from './security-events.service';

const RECOVERY_CODES = 10;

export const hashRecovery = (code: string) =>
  createHmac('sha256', env.otpPepper).update(`recovery:${code.replace(/[^a-z0-9]/gi, '').toLowerCase()}`).digest('hex');

/** Ten fresh one-time recovery codes (replacing any old ones). Only their hashes are stored. */
export async function newRecoveryCodes(tx: Tx, userId: string): Promise<string[]> {
  await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
  const codes = Array.from({ length: RECOVERY_CODES }, () => {
    const raw = randomBytes(8).toString('hex');
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12)}`;
  });
  await tx.mfaRecoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: hashRecovery(c) })) });
  return codes;
}

/** Sets up a new authenticator for a user directly (server command line for platform admins). */
export async function enrolMfa(tx: Tx, userId: string, mobile: string) {
  const secret = newTotpSecret();
  await tx.user.update({ where: { id: userId }, data: { mfaSecretEnc: encrypt(secret), mfaPendingEnc: null, mfaEnabledAt: new Date() } });
  const recoveryCodes = await newRecoveryCodes(tx, userId);
  return { secret, otpauthUri: otpauthUri(secret, maskMobile(mobile)), recoveryCodes };
}
