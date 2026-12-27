import { maskEmail } from '../email/email-sender';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService, type Tx } from '../db/prisma.service';

export type Severity = 'info' | 'warn' | 'critical';

export interface EventInput {
  type: string;
  severity?: Severity;
  userId?: string | null;
  mobile?: string;
  clinicId?: string | null;
  ip?: string;
  userAgent?: string;
  deviceHash?: string | null;
  meta?: Record<string, unknown>;
}

/** Last four digits only: enough for a person to recognise their number, useless to anyone else. */
export const maskMobile = (m: string) => (m.includes('@') ? maskEmail(m) : m.length > 4 ? `••••••${m.slice(-4)}` : m);
/** How an account is named where its number was shown: masked mobile, or masked email for an email-only account. */
export const maskContact = (u: { mobile: string | null; email: string | null }) => maskMobile(u.mobile ?? u.email ?? '');

/**
 * Security event log: sign-ins, failures, lockouts, new devices, MFA changes, emergency access,
 * revocations. Shown in the Security Center and to platform security admins. Never holds a code.
 */
@Injectable()
export class SecurityEventsService {
  constructor(private readonly db: PrismaService) {}

  async record(e: EventInput, tx?: Tx) {
    const data: Prisma.SecurityEventUncheckedCreateInput = {
      type: e.type,
      severity: e.severity ?? 'info',
      userId: e.userId ?? null,
      mobileHint: e.mobile ? maskMobile(e.mobile) : null,
      clinicId: e.clinicId ?? null,
      ip: e.ip?.slice(0, 64),
      userAgent: e.userAgent?.slice(0, 300),
      deviceHash: e.deviceHash ?? null,
      meta: e.meta as Prisma.InputJsonValue | undefined,
    };
    if (tx) return tx.securityEvent.create({ data });
    return this.db.system((t) => t.securityEvent.create({ data }));
  }
}
