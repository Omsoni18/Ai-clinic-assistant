import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { AnyStaff, Auth, type AuthContext, Roles, StepUp } from '../common/auth';
import { addDays, dbDate, istDate } from '../common/time';
import { dateSchema, parse } from '../common/validate';
import { env } from '../config/env';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../db/prisma.service';
import { isClinician, myDoctorIds } from '../access/clinical-access';
import { SubscriptionsService } from '../plans/subscriptions.service';
import { PLAN_CODES } from '../plans/plans';
import { SecurityEventsService } from '../security/security-events.service';
import { AppointmentStatus, InvoiceStatus, PaymentStatus, RefundStatus, Role } from '../../generated/prisma/enums';
import { MINUTE, RateLimit } from '../security/rate-limit.guard';

/**
 * The client (clinic) workspace, in three independent areas, each with its own permission:
 *
 *   Software: the clinic's account with the platform (plan, usage, staff, integrations, support). Owner.
 *   Finance:  clinic billing (patients pay the clinic). Owner and accountant. The platform
 *             subscription (the clinic pays the platform) is a separate block, owner only.
 *   Health:   doctors, branches, appointments and follow-ups as counts. Patient records open only
 *             through the clinical-access rules, never because of this area.
 */
const AREA_ROLES = {
  software: [Role.OWNER],
  finance: [Role.OWNER, Role.ACCOUNTANT],
  health: [Role.OWNER, Role.DOCTOR, Role.RECEPTIONIST, Role.NURSE],
} as const;

const ticketInput = z.object({
  kind: z.enum(['support', 'plan_change', 'integration', 'billing']),
  subject: z.string().trim().min(3).max(120),
  body: z.string().trim().min(5).max(4000),
  requestedPlan: z.enum(PLAN_CODES as [string, ...string[]]).optional(),
});

@Controller('client')
export class ClientController {
  constructor(
    private readonly db: PrismaService,
    private readonly subs: SubscriptionsService,
    private readonly audit: AuditService,
    private readonly events: SecurityEventsService,
  ) {}

  /** Which of the three areas this person may open, from their role in this clinic. */
  @AnyStaff() @Get()
  async overview(@Auth() auth: AuthContext) {
    const clinic = await this.db.tenant(auth.clinicId, (tx) => tx.clinic.findUniqueOrThrow({ where: { id: auth.clinicId }, select: { name: true, city: true, specialty: true } }));
    const clinician = await this.db.tenant(auth.clinicId, (tx) => isClinician(tx, auth));
    return {
      clinic,
      role: auth.role,
      clinician,
      areas: Object.fromEntries(Object.entries(AREA_ROLES).map(([k, roles]) => [k, (roles as readonly Role[]).includes(auth.role)])),
    };
  }

  // ----- Software -----

  @Roles() @Get('software')
  async software(@Auth() auth: AuthContext) {
    const subscription = await this.subs.overview(auth.clinicId);
    return this.db.tenant(auth.clinicId, async (tx) => {
      const c = await tx.clinic.findUniqueOrThrow({ where: { id: auth.clinicId } });
      const staff = await tx.membership.groupBy({ by: ['role'], where: { clinicId: auth.clinicId, active: true }, _count: true });
      const since = new Date(Date.now() - 30 * 86_400_000);
      const [appts30d, messages30d, rx30d, tickets, grants] = await Promise.all([
        tx.appointment.count({ where: { clinicId: auth.clinicId, createdAt: { gte: since } } }),
        tx.message.count({ where: { clinicId: auth.clinicId, createdAt: { gte: since } } }),
        tx.prescription.count({ where: { clinicId: auth.clinicId, signedAt: { gte: since } } }),
        tx.supportTicket.findMany({ where: { clinicId: auth.clinicId }, orderBy: { createdAt: 'desc' }, take: 20 }),
        tx.supportAccessGrant.findMany({ where: { clinicId: auth.clinicId, revokedAt: null, expiresAt: { gt: new Date() } } }),
      ]);
      return {
        subscription: { plan: subscription.plan, status: subscription.status, endsOn: subscription.endsOn, daysLeft: subscription.daysLeft, cycle: subscription.cycle, usage: subscription.usage, catalogue: subscription.catalogue },
        usage30d: { appointments: appts30d, whatsappMessages: messages30d, prescriptionsSigned: rx30d },
        staff: Object.fromEntries(staff.map((s) => [s.role, s._count])),
        integrations: {
          whatsapp: { connected: !!c.whatsappPhoneNumberId, mode: env.whatsappMode },
          payments: { connected: !!c.razorpayKeyId, provider: 'Razorpay' },
          ai: { connected: !!env.geminiApiKey, provider: 'Google Gemini' },
          sms: { connected: false, note: 'SMS provider for sign-in codes is set on the server' },
        },
        tickets,
        supportAccess: grants.map((g) => ({ id: g.id, expiresAt: g.expiresAt })),
      };
    });
  }

  @Roles() @Get('tickets')
  tickets(@Auth() auth: AuthContext) {
    return this.db.tenant(auth.clinicId, (tx) => tx.supportTicket.findMany({ where: { clinicId: auth.clinicId }, orderBy: { createdAt: 'desc' }, take: 100 }));
  }

  /** Help requests, and plan upgrade or downgrade requests that platform billing applies. */
  @RateLimit('ticket', 20, 60 * MINUTE)
  @Roles() @Post('tickets')
  createTicket(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(ticketInput, body);
    if (input.kind === 'plan_change' && !input.requestedPlan) throw new ForbiddenException('Pick the plan you want');
    return this.db.tenant(auth.clinicId, async (tx) => {
      const t = await tx.supportTicket.create({ data: { ...input, clinicId: auth.clinicId, createdById: auth.userId } });
      await this.audit.log(tx, auth, 'create', 'support_ticket', t.id, { kind: t.kind });
      return t;
    });
  }

  /** Lets platform support see this clinic's setup (never patients or bills) for a few hours. */
  @Roles() @StepUp() @Post('support-access') @HttpCode(200)
  grantSupport(@Auth() auth: AuthContext, @Body() body: unknown) {
    const { hours } = parse(z.object({ hours: z.number().int().min(1).max(72) }), body);
    return this.db.tenant(auth.clinicId, async (tx) => {
      const g = await tx.supportAccessGrant.create({ data: { clinicId: auth.clinicId, grantedById: auth.userId, expiresAt: new Date(Date.now() + hours * 3600_000) } });
      await this.audit.log(tx, auth, 'grant', 'support_access', g.id, { hours });
      await this.events.record({ type: 'support_access_granted', severity: 'info', userId: auth.userId, clinicId: auth.clinicId, ip: auth.ip, meta: { hours } }, tx);
      return { id: g.id, expiresAt: g.expiresAt };
    });
  }

  @Roles() @Delete('support-access')
  revokeSupport(@Auth() auth: AuthContext) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const { count } = await tx.supportAccessGrant.updateMany({ where: { clinicId: auth.clinicId, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.log(tx, auth, 'revoke', 'support_access', auth.clinicId, { count });
      return { revoked: count };
    });
  }

  // ----- Finance -----

  @Roles(Role.ACCOUNTANT) @Get('finance')
  async finance(@Auth() auth: AuthContext, @Query() q: unknown) {
    const today = istDate();
    const { from, to } = parse(z.object({ from: dateSchema.optional(), to: dateSchema.optional() }), q);
    const start = from ?? `${today.slice(0, 8)}01`;
    const end = to ?? today;
    if (end < start) throw new ForbiddenException('The end date is before the start date');
    const gte = new Date(`${start}T00:00:00+05:30`);
    const lt = new Date(`${addDays(end, 1)}T00:00:00+05:30`);
    const clinicBilling = await this.db.tenant(auth.clinicId, async (tx) => {
      const invoices = await tx.invoice.findMany({ where: { clinicId: auth.clinicId, createdAt: { gte, lt } }, select: { totalPaise: true, receivedPaise: true, status: true } });
      const payments = await tx.payment.findMany({
        where: { clinicId: auth.clinicId, status: PaymentStatus.SUCCEEDED, createdAt: { gte, lt } },
        select: { id: true, method: true, amountPaise: true, createdAt: true, invoice: { select: { number: true } } },
        orderBy: { createdAt: 'desc' },
      });
      const refunds = await tx.refund.findMany({
        where: { clinicId: auth.clinicId, createdAt: { gte, lt } },
        select: { id: true, amountPaise: true, reason: true, status: true, createdAt: true, payment: { select: { method: true, invoice: { select: { number: true } } } } },
        orderBy: { createdAt: 'desc' },
      });
      const live = invoices.filter((i) => i.status !== InvoiceStatus.CANCELLED);
      const byMethod: Record<string, number> = {};
      for (const p of payments) byMethod[p.method] = (byMethod[p.method] ?? 0) + p.amountPaise;
      const outstanding = await tx.invoice.aggregate({
        where: { clinicId: auth.clinicId, status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID] } },
        _sum: { totalPaise: true, receivedPaise: true },
      });
      return {
        from: start, to: end,
        billedPaise: live.reduce((s, i) => s + i.totalPaise, 0),
        bills: live.length,
        cancelledBills: invoices.length - live.length,
        collectedPaise: payments.reduce((s, p) => s + p.amountPaise, 0),
        refundedPaise: refunds.filter((r) => r.status === RefundStatus.PROCESSED).reduce((s, r) => s + r.amountPaise, 0),
        outstandingPaise: (outstanding._sum.totalPaise ?? 0) - (outstanding._sum.receivedPaise ?? 0),
        byMethod,
        recentPayments: payments.slice(0, 15).map((p) => ({ id: p.id, method: p.method, amountPaise: p.amountPaise, at: p.createdAt, invoiceNumber: p.invoice.number })),
        refunds: refunds.slice(0, 30).map((r) => ({ id: r.id, amountPaise: r.amountPaise, reason: r.reason, status: r.status, at: r.createdAt, method: r.payment.method, invoiceNumber: r.payment.invoice.number })),
      };
    });
    // What the clinic pays the platform is the owner's business, kept apart from patient billing.
    const platform = auth.role === Role.OWNER ? await this.subs.overview(auth.clinicId) : null;
    return {
      clinicBilling,
      platformSubscription: platform
        ? { plan: platform.plan.name, status: platform.status, endsOn: platform.endsOn, cycle: platform.cycle, nextPayment: platform.nextPayment, invoices: platform.payments.map((p) => ({ id: p.id, number: p.number, totalPaise: p.totalPaise, periodStart: p.periodStart, periodEnd: p.periodEnd, method: p.method, createdAt: p.createdAt })) }
        : null,
      permissions: { refunds: true, cancelBills: true, gatewaySettings: auth.role === Role.OWNER, platformSubscription: auth.role === Role.OWNER, stepUpRequired: true },
    };
  }

  // ----- Health -----

  @Roles(Role.DOCTOR, Role.RECEPTIONIST, Role.NURSE) @Get('health')
  health(@Auth() auth: AuthContext) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const today = istDate();
      const mine = new Set(await myDoctorIds(tx, auth));
      const doctors = await tx.doctor.findMany({
        where: { clinicId: auth.clinicId },
        select: { id: true, name: true, specialty: true, qualification: true, active: true, registrationNumber: true, registrationCouncil: true, registrationVerifiedAt: true, userId: true, feePaise: true, schedules: { select: { weekday: true, startTime: true, endTime: true, branchId: true } } },
        orderBy: { name: 'asc' },
      });
      const branches = await tx.branch.findMany({ where: { clinicId: auth.clinicId }, select: { id: true, name: true, address: true } });
      const todayAppts = await tx.appointment.groupBy({ by: ['doctorId', 'status'], where: { clinicId: auth.clinicId, date: dbDate(today) }, _count: true });
      const followUps = await tx.prescription.count({
        where: { clinicId: auth.clinicId, status: 'SIGNED', followUpDate: { gte: dbDate(today), lte: dbDate(addDays(today, 7)) } },
      });
      const byStatus: Record<string, number> = {};
      for (const r of todayAppts) byStatus[r.status] = (byStatus[r.status] ?? 0) + r._count;
      return {
        doctors: doctors.map((d) => ({
          id: d.id, name: d.name, specialty: d.specialty, qualification: d.qualification, active: d.active, feePaise: d.feePaise,
          hasAccount: !!d.userId, isMe: mine.has(d.id), schedules: d.schedules,
          registration: { number: d.registrationNumber, council: d.registrationCouncil, verifiedAt: d.registrationVerifiedAt },
          today: todayAppts.filter((r) => r.doctorId === d.id && r.status !== AppointmentStatus.CANCELLED).reduce((s, r) => s + r._count, 0),
        })),
        branches,
        today: { date: today, byStatus, total: Object.entries(byStatus).filter(([k]) => k !== 'CANCELLED').reduce((s, [, n]) => s + n, 0) },
        followUpsNext7Days: followUps,
        // Records open only for doctors who treat the patient; this tells the screen what to offer.
        myClinicalAccess: mine.size > 0 ? 'treating_patients_only' : auth.role === Role.NURSE ? 'vitals' : 'none',
      };
    });
  }

  /** The owner confirms a doctor's registration was checked against the council register. */
  @Roles() @StepUp() @Post('health/doctors/:id/verify-registration') @HttpCode(200)
  verifyDoctor(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const d = await tx.doctor.findFirst({ where: { id, clinicId: auth.clinicId } });
      if (!d) throw new NotFoundException('Doctor not found');
      if (!d.registrationNumber || !d.registrationCouncil) throw new ForbiddenException('Add the registration number and council first');
      const updated = await tx.doctor.update({ where: { id }, data: { registrationVerifiedAt: new Date(), registrationVerifiedById: auth.userId } });
      await this.audit.log(tx, auth, 'verify_registration', 'doctor', id, { number: d.registrationNumber, council: d.registrationCouncil });
      return { id, registrationVerifiedAt: updated.registrationVerifiedAt };
    });
  }

  /** A doctor's own profile check: account, registration, authenticator, clinics. */
  @Roles(Role.DOCTOR) @Get('doctor-profile')
  doctorProfile(@Auth() auth: AuthContext) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const d = await tx.doctor.findFirst({ where: { clinicId: auth.clinicId, userId: auth.userId } });
      if (!d) throw new NotFoundException('No doctor profile is linked to your account in this clinic');
      const user = await tx.$queryRaw<{ mfa: boolean }[]>`SELECT mfa_enabled_at IS NOT NULL AS mfa FROM users WHERE id = ${auth.userId}::uuid`;
      const today = await tx.appointment.count({ where: { clinicId: auth.clinicId, doctorId: d.id, date: dbDate(istDate()), status: { not: AppointmentStatus.CANCELLED } } });
      return {
        doctor: { id: d.id, name: d.name, qualification: d.qualification, specialty: d.specialty },
        checks: {
          accountLinked: true,
          mobileVerified: true,
          registrationOnFile: !!d.registrationNumber && !!d.registrationCouncil,
          registrationVerifiedAt: d.registrationVerifiedAt,
          authenticatorOn: !!user[0]?.mfa,
        },
        todayAppointments: today,
        access: 'Clinical records of patients you treat in this clinic. Others need emergency access with a reason.',
      };
    });
  }
}
