import { ConflictException, BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { pageArgs, type Page } from '../common/paging';
import { dropEmailCodes } from '../auth/email-codes';
import { PrismaService, type Tx } from '../db/prisma.service';
import { PlatformRole, Role, Workspace } from '../../generated/prisma/enums';
import { enrolMfa } from '../security/mfa';
import { maskContact } from '../security/security-events.service';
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

  async clinics(q?: string, page: Page = { limit: 200 }) {
    return this.db.system(async (tx) => {
      const clinics = await tx.clinic.findMany({
        where: q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { city: { contains: q, mode: 'insensitive' } }] } : {},
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...pageArgs(page),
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

  /**
   * Deletes a paused organisation and everything in it. The name must be typed exactly, as a check
   * against deleting the wrong one. A full copy is kept in deleted_organisations for restoreOrganisation.
   */
  async deleteOrganisation(actor: AdminActor, clinicId: string, input: { confirmName: string; reason: string }) {
    return this.db.system(async (tx) => {
      const clinic = await tx.clinic.findUnique({ where: { id: clinicId }, select: { id: true, name: true, suspendedAt: true } });
      if (!clinic) throw new NotFoundException('Organisation not found');
      if (!clinic.suspendedAt) throw new BadRequestException('Pause the organisation before deleting it');
      if (input.confirmName.trim() !== clinic.name.trim()) throw new BadRequestException('The name you typed does not match');
      const [{ id }] = await tx.$queryRaw<{ id: string }[]>`SELECT admin_delete_organisation(${clinicId}::uuid, ${actor.userId}::uuid, ${input.reason}) AS id`;
      const row = await tx.deletedOrganisation.findUniqueOrThrow({ where: { id }, select: { counts: true } });
      await tx.platformAuditLog.create({
        data: { userId: actor.userId, action: 'delete_organisation', clinicId, ip: actor.ip, meta: { name: clinic.name, reason: input.reason, deletionId: id, counts: row.counts } as object },
      });
      return { deletionId: id, name: clinic.name, counts: row.counts };
    });
  }

  /** Deleted organisations, newest first, without their contents. */
  async deletedOrganisations() {
    return this.db.system(async (tx) => {
      // Every organisation that can still be restored, however old, then the latest restored ones.
      const select = { id: true, clinicId: true, name: true, reason: true, counts: true, deletedAt: true, deletedBy: true, restoredAt: true } as const;
      const rows = [
        ...await tx.deletedOrganisation.findMany({ where: { restoredAt: null }, orderBy: { deletedAt: 'desc' }, select }),
        ...await tx.deletedOrganisation.findMany({ where: { restoredAt: { not: null } }, orderBy: { deletedAt: 'desc' }, take: 50, select }),
      ];
      const users = await tx.user.findMany({ where: { id: { in: rows.flatMap((r) => (r.deletedBy ? [r.deletedBy] : [])) } }, select: { id: true, name: true, mobile: true, email: true } });
      return rows.map(({ deletedBy, ...r }) => ({ ...r, deletedBy: users.find((u) => u.id === deletedBy) ?? null }));
    });
  }

  /**
   * Puts a deleted organisation back as it was, still paused. Old sign-ins are not restored and its
   * access codes come back revoked: issue the organisation a new sign-in code from Access management.
   */
  async restoreOrganisation(actor: AdminActor, deletionId: string) {
    return this.db.system(async (tx) => {
      const d = await tx.deletedOrganisation.findUnique({ where: { id: deletionId }, select: { clinicId: true, name: true, restoredAt: true } });
      if (!d) throw new NotFoundException('Deleted organisation not found');
      if (d.restoredAt) throw new ConflictException('Already restored');
      await tx.$queryRaw`SELECT admin_restore_organisation(${deletionId}::uuid, ${actor.userId}::uuid)`;
      await this.record(tx, actor, 'restore_organisation', d.clinicId, { name: d.name, deletionId });
      return { id: d.clinicId, name: d.name };
    });
  }

  async log(limit = 100) {
    return this.db.system(async (tx) => {
      const rows = await tx.platformAuditLog.findMany({ orderBy: { at: 'desc' }, take: limit });
      const users = await tx.user.findMany({ where: { id: { in: rows.flatMap((r) => (r.userId ? [r.userId] : [])) } }, select: { id: true, name: true, mobile: true, email: true } });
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

  /**
   * Grant or remove platform admin, with a role. Only the command line calls this. A new admin
   * gets an authenticator secret and recovery codes here, because admin MFA is never set up in the app.
   * Removing access also signs the person out of every admin session.
   */
  async setAdmin(mobile: string, on: boolean, role: PlatformRole = PlatformRole.SUPER) {
    return this.db.system(async (tx) => {
      const user = on
        ? await tx.user.upsert({ where: { mobile }, create: { mobile, platformAdmin: true, platformRole: role }, update: { platformAdmin: true, platformRole: role } })
        : await tx.user.update({ where: { mobile }, data: { platformAdmin: false, platformRole: null } }).catch(() => null);
      if (!user) throw new NotFoundException('No user with that mobile');
      await tx.platformAuditLog.create({ data: { userId: null, action: on ? 'grant_admin' : 'revoke_admin', meta: { targetUserId: user.id, role: on ? role : null } } });
      if (!on) {
        await tx.session.updateMany({ where: { userId: user.id, workspace: Workspace.ADMIN, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'admin_revoked' } });
        return { user, enrolment: null };
      }
      const enrolment = user.mfaEnabledAt ? null : await enrolMfa(tx, user.id, mobile);
      return { user, enrolment };
    });
  }

  /** New authenticator for someone who lost theirs (command line). Ends all their sessions. */
  async resetMfa(mobile: string) {
    return this.db.system(async (tx) => {
      const user = await tx.user.findUnique({ where: { mobile } });
      if (!user) throw new NotFoundException('No user with that mobile');
      await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'mfa_reset' } });
      await tx.platformAuditLog.create({ data: { userId: null, action: 'reset_mfa', meta: { targetUserId: user.id } } });
      await tx.securityEvent.create({ data: { userId: user.id, type: 'mfa_reset', severity: 'warn', meta: { by: 'server' } } });
      return enrolMfa(tx, user.id, mobile);
    });
  }

  // ----- Security monitoring (SECURITY role) -----

  /** Security events across the platform. Never includes codes, patient names or clinical data. */
  async securityEvents(filter: { severity?: string; type?: string; limit?: number }) {
    return this.db.system(async (tx) => {
      const rows = await tx.securityEvent.findMany({
        where: {
          ...(filter.severity ? { severity: filter.severity } : {}),
          ...(filter.type ? { type: filter.type } : {}),
        },
        orderBy: { at: 'desc' },
        take: Math.min(filter.limit ?? 200, 500),
      });
      const users = await tx.user.findMany({ where: { id: { in: rows.flatMap((r) => (r.userId ? [r.userId] : [])) } }, select: { id: true, name: true, mobile: true, email: true } });
      const clinics = await tx.clinic.findMany({ where: { id: { in: rows.flatMap((r) => (r.clinicId ? [r.clinicId] : [])) } }, select: { id: true, name: true } });
      const summary = await tx.securityEvent.groupBy({ by: ['type'], where: { at: { gt: new Date(Date.now() - DAY) } }, _count: true });
      return {
        last24h: Object.fromEntries(summary.map((s) => [s.type, s._count])),
        events: rows.map((r) => {
          const u = users.find((x) => x.id === r.userId);
          return {
            id: r.id, type: r.type, severity: r.severity, at: r.at, ip: r.ip, userAgent: r.userAgent, meta: r.meta,
            user: u ? { id: u.id, name: u.name, mobile: maskContact(u) } : r.mobileHint ? { mobile: r.mobileHint } : null,
            clinic: clinics.find((c) => c.id === r.clinicId) ?? null,
          };
        }),
      };
    });
  }

  /** Who holds platform access, with MFA status and last sign-in, plus recent emergency-access use. */
  async accessReview() {
    return this.db.system(async (tx) => {
      const admins = await tx.user.findMany({
        where: { OR: [{ platformRole: { not: null } }, { platformAdmin: true }] },
        select: { id: true, name: true, mobile: true, email: true, platformRole: true, platformAdmin: true, mfaEnabledAt: true, createdAt: true },
      });
      const out = [];
      for (const a of admins) {
        const last = await tx.securityEvent.findFirst({ where: { userId: a.id, type: 'login_success' }, orderBy: { at: 'desc' }, select: { at: true, ip: true } });
        const live = await tx.session.count({ where: { userId: a.id, revokedAt: null, expiresAt: { gt: new Date() } } });
        out.push({
          id: a.id, name: a.name, mobile: maskContact(a), role: a.platformRole ?? PlatformRole.SUPER,
          mfaEnabled: !!a.mfaEnabledAt, lastLoginAt: last?.at ?? null, lastLoginIp: last?.ip ?? null, activeSessions: live,
        });
      }
      const since = new Date(Date.now() - 30 * DAY);
      const breakGlass = await tx.accessGrant.groupBy({ by: ['clinicId'], where: { createdAt: { gt: since } }, _count: true });
      const clinics = await tx.clinic.findMany({ where: { id: { in: breakGlass.map((b) => b.clinicId) } }, select: { id: true, name: true } });
      const supportGrants = await tx.supportAccessGrant.findMany({
        where: { revokedAt: null, expiresAt: { gt: new Date() } },
        select: { clinicId: true, expiresAt: true },
      });
      return {
        admins: out,
        emergencyAccess30d: breakGlass.map((b) => ({ clinic: clinics.find((c) => c.id === b.clinicId) ?? { id: b.clinicId, name: '' }, count: b._count })),
        openSupportGrants: supportGrants,
      };
    });
  }

  /** Signs a person out everywhere (lost phone, suspected takeover). Audited on the platform log. */
  async revokeUserSessions(actor: AdminActor, who: { mobile: string } | { email: string }, reason: string) {
    return this.db.system(async (tx) => {
      const user = await tx.user.findUnique({ where: who });
      if (!user) throw new NotFoundException('No account with that mobile number or email');
      const { count } = await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'admin_revoked' } });
      await tx.platformAuditLog.create({ data: { userId: actor.userId, action: 'revoke_sessions', ip: actor.ip, meta: { targetUserId: user.id, reason, count } } });
      await tx.securityEvent.create({ data: { userId: user.id, type: 'session_revoked', severity: 'warn', ip: actor.ip, meta: { by: 'platform', reason, count } } });
      return { signedOut: count };
    });
  }

  async setUserEmail(actor: AdminActor, mobile: string, email: string, reason: string) {
    return this.db.system(async (tx) => {
      const other = await tx.user.findUnique({ where: { email }, select: { id: true, mobile: true } });
      if (other && other.mobile !== mobile) throw new ConflictException({ message: 'That email is used by another account.', code: 'EMAIL_IN_USE' });
      const before = await tx.user.findUnique({ where: { mobile } });
      // A number nobody has signed in with yet gets an account, so its owner can sign in.
      const user = before
        ? await tx.user.update({ where: { id: before.id }, data: { email, emailVerifiedAt: null } })
        : await tx.user.create({ data: { mobile, email } });
      if (before?.email !== email) await dropEmailCodes(tx, before?.email, email);
      const replaced = !!before?.email && before.email !== email;
      let signedOut = 0;
      if (replaced) {
        signedOut = (await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'admin_email_change' } })).count;
      }
      await tx.platformAuditLog.create({ data: { userId: actor.userId, action: 'set_user_email', ip: actor.ip, meta: { targetUserId: user.id, reason, replaced, created: !before } } });
      await tx.securityEvent.create({ data: { userId: user.id, type: 'email_changed', severity: 'warn', ip: actor.ip, meta: { by: 'platform', reason, replaced } } });
      return { mobile, email, created: !before, replaced, signedOut };
    });
  }

  // ----- Support (SUPPORT role) -----

  async tickets(status?: string) {
    return this.db.system(async (tx) => {
      const rows = await tx.supportTicket.findMany({ where: status ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 200 });
      const clinics = await tx.clinic.findMany({ where: { id: { in: rows.map((r) => r.clinicId) } }, select: { id: true, name: true } });
      return rows.map((r) => ({ ...r, clinic: clinics.find((c) => c.id === r.clinicId) ?? null }));
    });
  }

  async replyTicket(actor: AdminActor, id: string, input: { reply: string; close?: boolean }) {
    return this.db.system(async (tx) => {
      const t = await tx.supportTicket.findUnique({ where: { id } });
      if (!t) throw new NotFoundException('Ticket not found');
      const updated = await tx.supportTicket.update({
        where: { id },
        data: { reply: input.reply, repliedById: actor.userId, status: input.close ? 'CLOSED' : 'ANSWERED' },
      });
      await tx.platformAuditLog.create({ data: { userId: actor.userId, action: 'reply_ticket', clinicId: t.clinicId, ip: actor.ip, meta: { ticketId: id } } });
      return updated;
    });
  }

  /**
   * Controlled support access: a clinic's setup (staff, doctors, timings, integrations), only
   * while its owner has granted support access. Never patients, bills or secrets.
   */
  async supportView(actor: AdminActor, clinicId: string) {
    return this.db.system(async (tx) => {
      const grant = await tx.supportAccessGrant.findFirst({ where: { clinicId, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { expiresAt: 'desc' } });
      if (!grant) throw new ForbiddenException('The clinic owner has not allowed support access right now.');
      const clinic = await tx.clinic.findUniqueOrThrow({
        where: { id: clinicId },
        select: {
          id: true, name: true, city: true, specialty: true, plan: true, whatsappNumber: true, whatsappPhoneNumberId: true,
          razorpayKeyId: true, gstin: true, reminderSettings: true, suspendedAt: true,
        },
      });
      const staff = await tx.membership.findMany({ where: { clinicId }, select: { role: true, active: true, user: { select: { name: true } } } });
      const doctors = await tx.doctor.findMany({
        where: { clinicId },
        select: { name: true, specialty: true, active: true, slotMinutes: true, registrationVerifiedAt: true, schedules: { select: { weekday: true, startTime: true, endTime: true } } },
      });
      const branches = await tx.branch.findMany({ where: { clinicId }, select: { name: true, address: true } });
      await tx.platformAuditLog.create({ data: { userId: actor.userId, action: 'support_view', clinicId, ip: actor.ip, meta: { grantId: grant.id } } });
      await tx.auditLog.create({ data: { clinicId, userId: actor.userId, action: 'support_view', entity: 'clinic', entityId: clinicId, ip: actor.ip, meta: { by: 'platform', grantId: grant.id } } });
      const { razorpayKeyId, whatsappPhoneNumberId, ...rest } = clinic;
      return {
        clinic: { ...rest, whatsappConnected: !!whatsappPhoneNumberId, razorpayConnected: !!razorpayKeyId },
        staff: staff.map((m) => ({ name: m.user.name, role: m.role, active: m.active })),
        doctors, branches, accessUntil: grant.expiresAt,
      };
    });
  }

  private async record(tx: Tx, actor: AdminActor, action: string, clinicId: string, meta: Record<string, unknown>) {
    await tx.platformAuditLog.create({ data: { userId: actor.userId, action, clinicId, ip: actor.ip, meta: meta as object } });
    // The clinic's own audit log shows it too, so the owner can see who paused the account.
    await tx.auditLog.create({ data: { clinicId, userId: actor.userId, action, entity: 'clinic', entityId: clinicId, ip: actor.ip, meta: { ...meta, by: 'platform' } as object } });
  }
}
