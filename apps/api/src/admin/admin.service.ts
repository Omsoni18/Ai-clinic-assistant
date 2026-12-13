import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService, type Tx } from '../db/prisma.service';
import { Role } from '../../generated/prisma/enums';
import { fromDbDate } from '../common/time';
import { planOf, subscriptionStatus } from '../plans/plans';
import { SubscriptionsService } from '../plans/subscriptions.service';
import type { Cycle, PlanCode } from '../plans/plans';

const DAY = 24 * 3600_000;

export interface AdminActor { userId: string | null; ip?: string }

/**
 * Platform admin: sees clinics as accounts (size, activity, contact) and can pause or resume
 * them. It never returns patient names, numbers or clinical data.
 */
@Injectable()
export class AdminService {
  constructor(private readonly db: PrismaService, private readonly subs: SubscriptionsService = new SubscriptionsService(db)) {}

  async clinics(q?: string) {
    return this.db.system(async (tx) => {
      const clinics = await tx.clinic.findMany({
        where: q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { city: { contains: q, mode: 'insensitive' } }] } : {},
        orderBy: { createdAt: 'desc' },
        take: 200,
        select: {
          id: true, name: true, city: true, phone: true, plan: true, createdAt: true,
          suspendedAt: true, suspendedReason: true, whatsappPhoneNumberId: true,
          billingCycle: true, trialEndsAt: true, paidUntil: true,
          memberships: { where: { active: true }, select: { role: true, user: { select: { name: true, mobile: true } } } },
        },
      });
      const ids = clinics.map((c) => c.id);
      const since = new Date(Date.now() - 30 * DAY);
      const [patients, appts] = await Promise.all([
        tx.patient.groupBy({ by: ['clinicId'], where: { clinicId: { in: ids }, erasedAt: null }, _count: true }),
        tx.appointment.groupBy({ by: ['clinicId'], where: { clinicId: { in: ids }, startsAt: { gte: since } }, _count: true }),
      ]);
      const count = (rows: { clinicId: string; _count: number }[], id: string) => rows.find((r) => r.clinicId === id)?._count ?? 0;
      return clinics.map((c) => {
        const owner = c.memberships.find((m) => m.role === Role.OWNER)?.user;
        return {
          id: c.id, name: c.name, city: c.city, phone: c.phone, plan: c.plan, planName: planOf(c.plan).name, createdAt: c.createdAt,
          cycle: c.billingCycle, paidUntil: c.paidUntil ? fromDbDate(c.paidUntil) : null, trialEndsAt: c.trialEndsAt,
          subscription: subscriptionStatus(c),
          suspendedAt: c.suspendedAt, suspendedReason: c.suspendedReason,
          whatsappConnected: !!c.whatsappPhoneNumberId,
          owner: owner ? { name: owner.name, mobile: owner.mobile } : null,
          staff: c.memberships.length,
          patients: count(patients, c.id),
          appointments30d: count(appts, c.id),
        };
      });
    });
  }

  async suspend(actor: AdminActor, clinicId: string, reason: string) {
    return this.db.system(async (tx) => {
      const clinic = await tx.clinic.findUnique({ where: { id: clinicId } });
      if (!clinic) throw new NotFoundException('Clinic not found');
      if (clinic.suspendedAt) throw new BadRequestException('Clinic is already paused');
      const updated = await tx.clinic.update({ where: { id: clinicId }, data: { suspendedAt: new Date(), suspendedReason: reason } });
      await this.record(tx, actor, 'suspend', clinicId, { reason });
      return { id: updated.id, suspendedAt: updated.suspendedAt, suspendedReason: updated.suspendedReason };
    });
  }

  async reactivate(actor: AdminActor, clinicId: string) {
    return this.db.system(async (tx) => {
      const clinic = await tx.clinic.findUnique({ where: { id: clinicId } });
      if (!clinic) throw new NotFoundException('Clinic not found');
      if (!clinic.suspendedAt) throw new BadRequestException('Clinic is not paused');
      await tx.clinic.update({ where: { id: clinicId }, data: { suspendedAt: null, suspendedReason: null } });
      await this.record(tx, actor, 'reactivate', clinicId, { pausedSince: clinic.suspendedAt });
      return { id: clinicId, suspendedAt: null };
    });
  }

  async log(limit = 100) {
    return this.db.system(async (tx) => {
      const rows = await tx.platformAuditLog.findMany({ orderBy: { at: 'desc' }, take: limit });
      const users = await tx.user.findMany({ where: { id: { in: rows.flatMap((r) => (r.userId ? [r.userId] : [])) } }, select: { id: true, name: true, mobile: true } });
      const clinics = await tx.clinic.findMany({ where: { id: { in: rows.flatMap((r) => (r.clinicId ? [r.clinicId] : [])) } }, select: { id: true, name: true } });
      return rows.map((r) => ({
        ...r,
        user: users.find((u) => u.id === r.userId) ?? null,
        clinic: clinics.find((c) => c.id === r.clinicId) ?? null,
      }));
    });
  }

  subscription(clinicId: string) {
    return this.subs.overview(clinicId);
  }

  async setPlan(actor: AdminActor, clinicId: string, input: { plan?: PlanCode; cycle?: Cycle; trialEndsOn?: string | null }) {
    const r = await this.subs.setPlan(clinicId, input);
    await this.db.system((tx) => this.record(tx, actor, 'set_plan', clinicId, r as unknown as Record<string, unknown>));
    return r.after;
  }

  async recordPayment(actor: AdminActor, clinicId: string, input: { method: string; reference?: string }) {
    const p = await this.subs.recordPayment(clinicId, actor.userId, input);
    await this.db.system((tx) => this.record(tx, actor, 'subscription_payment', clinicId, { number: p.number, totalPaise: p.totalPaise, periodEnd: p.periodEnd, method: p.method }));
    return p;
  }

  /** Grant or remove platform admin. Only the command line calls this. */
  async setAdmin(mobile: string, on: boolean) {
    return this.db.system(async (tx) => {
      const user = on
        ? await tx.user.upsert({ where: { mobile }, create: { mobile, platformAdmin: true }, update: { platformAdmin: true } })
        : await tx.user.update({ where: { mobile }, data: { platformAdmin: false } }).catch(() => null);
      if (!user) throw new NotFoundException('No user with that mobile');
      await tx.platformAuditLog.create({ data: { userId: null, action: on ? 'grant_admin' : 'revoke_admin', meta: { targetUserId: user.id } } });
      return user;
    });
  }

  private async record(tx: Tx, actor: AdminActor, action: string, clinicId: string, meta: Record<string, unknown>) {
    await tx.platformAuditLog.create({ data: { userId: actor.userId, action, clinicId, ip: actor.ip, meta: meta as object } });
    // The clinic's own audit log shows it too, so the owner can see who paused the account.
    await tx.auditLog.create({ data: { clinicId, userId: actor.userId, action, entity: 'clinic', entityId: clinicId, ip: actor.ip, meta: { ...meta, by: 'platform' } as object } });
  }
}
