import { Injectable } from '@nestjs/common';
import type { Tx } from '../db/prisma.service';
import type { AuthContext } from '../common/auth';

/** Writes who read or changed which patient record, and when. */
@Injectable()
export class AuditService {
  async log(
    tx: Tx,
    auth: Pick<AuthContext, 'clinicId' | 'userId' | 'ip'>,
    action: string,
    entity: string,
    entityId: string,
    meta?: Record<string, unknown>,
  ) {
    await tx.auditLog.create({
      data: {
        clinicId: auth.clinicId,
        userId: auth.userId,
        action,
        entity,
        entityId,
        ip: auth.ip,
        meta: meta as object | undefined,
      },
    });
  }
}
