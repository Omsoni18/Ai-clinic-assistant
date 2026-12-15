import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { env } from '../config/env';
import { PrismaService } from '../db/prisma.service';
import type { PolicyHit } from './medical-policy';

export interface PolicyEventInput {
  clinicId?: string | null;
  channel: 'whatsapp' | 'website' | 'voice';
  direction: 'request' | 'reply';
  hit: PolicyHit;
  conversationId?: string | null;
  visitorKey?: string | null;
}

/** How many refusals in a day before a WhatsApp chat goes to staff, or a website visitor is told to call. */
export const REPEAT_LIMIT = 3;

/**
 * Records medical-policy refusals and blocked AI replies, and counts repeats. Stores which rule
 * matched, never what the person wrote.
 */
@Injectable()
export class PolicyLogService {
  private readonly log = new Logger('MedicalPolicy');

  constructor(private readonly db: PrismaService) {}

  /** Writes the event and returns how many events this conversation or visitor had in 24 hours. */
  async record(e: PolicyEventInput): Promise<number> {
    this.log.warn(`${e.channel} ${e.direction} blocked: ${e.hit.category}/${e.hit.rule}${e.clinicId ? ` clinic=${e.clinicId}` : ''}`);
    const since = new Date(Date.now() - 24 * 3600_000);
    const write = async (tx: Parameters<Parameters<PrismaService['system']>[0]>[0]) => {
      await tx.aiPolicyEvent.create({
        data: {
          clinicId: e.clinicId ?? null,
          channel: e.channel,
          direction: e.direction,
          category: e.hit.category,
          rule: e.hit.rule,
          conversationId: e.conversationId ?? null,
          visitorKey: e.visitorKey ?? null,
        },
      });
      if (e.conversationId) return tx.aiPolicyEvent.count({ where: { conversationId: e.conversationId, at: { gte: since } } });
      if (e.visitorKey) return tx.aiPolicyEvent.count({ where: { visitorKey: e.visitorKey, at: { gte: since } } });
      return 1;
    };
    return e.clinicId ? this.db.tenant(e.clinicId, write) : this.db.system(write);
  }
}

/** One-way key for a website visitor, so repeats can be counted without storing the address. */
export function visitorKey(ip: string | undefined, userAgent: string | undefined): string {
  const day = new Date().toISOString().slice(0, 10);
  return createHash('sha256').update(`${env.jwtSecret}|${day}|${ip ?? ''}|${userAgent ?? ''}`).digest('hex').slice(0, 32);
}
