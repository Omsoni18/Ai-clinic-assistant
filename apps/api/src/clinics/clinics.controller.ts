import { Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { httpUrl } from '../common/safe-url';
import { AnyStaff, Auth, type AuthContext, Roles } from '../common/auth';
import { dateSchema, emailSchema, mobileSchema, parse, timeSchema } from '../common/validate';
import { dropEmailCodes } from '../auth/email-codes';
import { PrismaService, type Tx } from '../db/prisma.service';
import { AuditService } from '../audit/audit.service';
import { settingsOf } from '../reminders/reminders.service';
import { Role } from '../../generated/prisma/enums';
import { dbDate, minutes } from '../common/time';
import { SubscriptionsService } from '../plans/subscriptions.service';
import { isClinic, specialtySchema } from './specialties';
import { AccessCodesService } from '../access-codes/access-codes.service';
import { orgNeedsCode } from '../access-codes/codes';

const clinicPatch = z.object({
  name: z.string().min(2),
  address: z.string(),
  city: z.string(),
  phone: z.string(),
  mapUrl: httpUrl(),
  gstin: z.string().regex(/^[0-9A-Z]{15}$/, 'GSTIN has 15 characters'),
  specialty: specialtySchema,
  faq: z.string().max(4000),
  whatsappNumber: z.string(),
  whatsappPhoneNumberId: z.string(),
  reminderSettings: z.object({
    appointment24h: z.boolean(),
    appointment2h: z.boolean(),
    followUp: z.boolean(),
    followUpMissed: z.boolean(),
  }).partial(),
}).partial();

const doctorInput = z.object({
  name: z.string().min(2),
  qualification: z.string().min(2),
  registrationNumber: z.string().min(2),
  registrationCouncil: z.string().min(2),
  specialty: z.string().min(2),
  feePaise: z.number().int().min(0),
  slotMinutes: z.number().int().min(5).max(120).default(15),
  /** Doctor's own mobile so they can sign in; optional for visiting doctors */
  mobile: mobileSchema.optional(),
});

/** Businesses that are not clinics have no medical registration; these details are optional. */
const staffInput = doctorInput.extend({
  qualification: z.string().max(200).optional(),
  registrationNumber: z.string().max(200).optional(),
  registrationCouncil: z.string().max(200).optional(),
  specialty: z.string().max(200).optional(),
});

const scheduleInput = z.array(
  z.object({
    weekday: z.number().int().min(0).max(6),
    startTime: timeSchema,
    endTime: timeSchema,
    branchId: z.uuid().optional(),
  }).refine((b) => minutes(b.endTime) > minutes(b.startTime), 'End time must be after start time'),
);

@Controller()
export class ClinicsController {
  constructor(
    private readonly db: PrismaService, private readonly auditLog: AuditService, private readonly subs: SubscriptionsService,
    private readonly codes: AccessCodesService,
  ) {}

  // ----- Clinic profile -----

  /** Whether this business is a medical clinic (and so needs doctor registration details). */
  private async clinical(clinicId: string) {
    const c = await this.db.tenant(clinicId, (tx) => tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { specialty: true } }));
    return isClinic(c.specialty);
  }

  @AnyStaff() @Get('clinic')
  getClinic(@Auth() auth: AuthContext) {
    return this.db.tenant(auth.clinicId, (tx) =>
      tx.clinic.findUniqueOrThrow({ where: { id: auth.clinicId }, include: { branches: true } })
        .then(({ razorpaySecretEnc: _s, razorpayWebhookSecretEnc: _w, ...c }) => ({ ...c, reminderSettings: settingsOf(c.reminderSettings) })),
    );
  }

  @Roles() @Patch('clinic')
  async updateClinic(@Auth() auth: AuthContext, @Body() body: unknown) {
    const data = parse(clinicPatch, body);
    if (data.whatsappNumber) data.whatsappNumber = data.whatsappNumber.replace(/\D/g, '');
    const updated = await this.db.tenant(auth.clinicId, async (tx) => {
      if (data.reminderSettings) {
        const current = await tx.clinic.findUniqueOrThrow({ where: { id: auth.clinicId }, select: { reminderSettings: true } });
        data.reminderSettings = settingsOf({ ...settingsOf(current.reminderSettings), ...data.reminderSettings });
      }
      const { razorpaySecretEnc: _s, razorpayWebhookSecretEnc: _w, ...updated } = await tx.clinic.update({ where: { id: auth.clinicId }, data });
      return updated;
    });
    // A business whose kind changed (for example a client business that becomes a clinic, or a
    // clinic that becomes a hospital) needs a code of its new type: it gets one now, shown to the
    // owner once, and this session counts as having proved it, so the owner is not locked out.
    if (orgNeedsCode(updated)) {
      const issued = await this.db.system(async (tx) => {
        if (await this.codes.hasActiveLoginCode(auth.clinicId, tx)) return null;
        const out = await this.codes.rotateOrgCode({ userId: auth.userId, ip: auth.ip }, auth.clinicId, {}, tx);
        await tx.session.update({ where: { id: auth.sessionId }, data: { accessCodeId: out.id, accessVerifiedAt: new Date() } });
        return out;
      });
      if (issued) return { ...updated, accessCode: { code: issued.code, type: issued.type, expiresAt: issued.expiresAt } };
    }
    return updated;
  }

  // ----- Plan and subscription (owner) -----

  @Roles() @Get('clinic/subscription')
  subscription(@Auth() auth: AuthContext) {
    return this.subs.overview(auth.clinicId);
  }

  @Roles() @Get('clinic/subscription/payments/:id')
  subscriptionInvoice(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.subs.invoice(auth.clinicId, id);
  }

  @Roles() @Post('clinic/branches')
  addBranch(@Auth() auth: AuthContext, @Body() body: unknown) {
    const data = parse(z.object({ name: z.string().min(2), address: z.string().optional() }), body);
    return this.db.tenant(auth.clinicId, async (tx) => {
      await this.subs.assertWithinLimit(tx, auth.clinicId, 'branches');
      return tx.branch.create({ data: { ...data, clinicId: auth.clinicId } });
    });
  }

  // ----- Staff -----

  @Roles() @Get('clinic/staff')
  listStaff(@Auth() auth: AuthContext) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const rows = await tx.membership.findMany({ where: { clinicId: auth.clinicId }, orderBy: { createdAt: 'asc' } });
      // users is a global table; read names through a narrow select
      const users = await tx.$queryRaw<{ id: string; mobile: string; name: string | null; email: string | null }[]>`
        SELECT id::text, mobile, name, email FROM users WHERE id = ANY(${rows.map((r) => r.userId)}::uuid[])`;
      const byId = new Map(users.map((u) => [u.id, u]));
      return rows.map((r) => ({ ...r, user: byId.get(r.userId) }));
    });
  }

  @Roles() @Post('clinic/staff')
  async addStaff(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(
      z.object({ mobile: mobileSchema, name: z.string().min(2), role: z.enum(Role).exclude([Role.OWNER]).or(z.literal(Role.OWNER)), email: emailSchema.optional() }),
      body,
    );
    const member = await this.addMember(auth.clinicId, input.mobile, input.name, input.role);
    if (input.email) await this.setMemberEmail(auth, member.userId, input.email);
    return member;
  }

  @Roles() @Patch('clinic/staff/:id')
  updateStaff(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const data = parse(z.object({ role: z.enum(Role), active: z.boolean() }).partial(), body);
    return this.db.tenant(auth.clinicId, async (tx) => {
      const m = await tx.membership.findFirst({ where: { id, clinicId: auth.clinicId } });
      if (!m) throw new NotFoundException();
      if (m.userId === auth.userId && (data.active === false || (data.role && data.role !== Role.OWNER))) {
        throw new NotFoundException('You cannot remove your own owner access');
      }
      const updated = await tx.membership.update({ where: { id }, data });
      if (data.active === false) await this.endSessions(tx, auth.clinicId, m.userId);
      await this.auditLog.log(tx, auth, 'update', 'membership', id, data);
      return updated;
    });
  }

  /**
   * Owner adds the email a staff member's sign-in codes go to (while codes are sent by email).
   * Only when the person has no email yet: an owner can never move someone's existing email,
   * because the same account may belong to other organisations. They change it themselves.
   */
  @Roles() @Put('clinic/staff/:id/email')
  async staffEmail(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { email } = parse(z.object({ email: emailSchema }), body);
    const m = await this.db.tenant(auth.clinicId, (tx) => tx.membership.findFirst({ where: { id, clinicId: auth.clinicId } }));
    if (!m) throw new NotFoundException();
    return this.setMemberEmail(auth, m.userId, email);
  }

  private async setMemberEmail(auth: AuthContext, userId: string, email: string) {
    const result = await this.db.system(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true } });
      if (user.email === email) return { email, changed: false };
      if (user.email) throw new ConflictException({ message: 'This person already has an email. They can change it themselves in Account.', code: 'EMAIL_ALREADY_SET' });
      const other = await tx.user.findUnique({ where: { email }, select: { id: true } });
      if (other) throw new ConflictException({ message: 'That email is used by another account.', code: 'EMAIL_IN_USE' });
      await tx.user.update({ where: { id: userId }, data: { email, emailVerifiedAt: null } });
      await dropEmailCodes(tx, email);
      return { email, changed: true };
    });
    if (result.changed) await this.db.tenant(auth.clinicId, (tx) => this.auditLog.log(tx, auth, 'update', 'user_email', userId, { set: true }));
    return result;
  }

  /** Owner signs a staff member out of this clinic on every device (lost phone, shared desk). */
  @Roles() @Post('clinic/staff/:id/sign-out') @HttpCode(200)
  signOutStaff(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const m = await tx.membership.findFirst({ where: { id, clinicId: auth.clinicId } });
      if (!m) throw new NotFoundException();
      const count = await this.endSessions(tx, auth.clinicId, m.userId);
      await this.auditLog.log(tx, auth, 'sign-out', 'membership', id, { sessions: count });
      return { signedOut: count };
    });
  }

  private async endSessions(tx: Tx, clinicId: string, userId: string) {
    const { count } = await tx.session.updateMany({
      where: { clinicId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return count;
  }

  @Roles() @Get('clinic/audit')
  audit(@Auth() auth: AuthContext, @Query('entityId') entityId?: string) {
    return this.db.tenant(auth.clinicId, (tx) =>
      tx.auditLog.findMany({
        where: { clinicId: auth.clinicId, ...(entityId ? { entityId } : {}) },
        orderBy: { at: 'desc' },
        take: 200,
      }),
    );
  }

  // ----- Doctors -----

  @AnyStaff() @Get('doctors')
  listDoctors(@Auth() auth: AuthContext) {
    return this.db.tenant(auth.clinicId, (tx) =>
      tx.doctor.findMany({
        where: { clinicId: auth.clinicId },
        include: { schedules: { orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }] } },
        orderBy: { name: 'asc' },
      }),
    );
  }

  @Roles() @Post('doctors')
  async addDoctor(@Auth() auth: AuthContext, @Body() body: unknown) {
    const clinical = await this.clinical(auth.clinicId);
    const { mobile, ...data } = parse(clinical ? doctorInput : staffInput, body);
    await this.db.tenant(auth.clinicId, (tx) => this.subs.assertWithinLimit(tx, auth.clinicId, 'doctors'));
    let userId: string | undefined;
    if (mobile) userId = (await this.addMember(auth.clinicId, mobile, data.name, Role.DOCTOR, true)).userId;
    const blank = { qualification: '', registrationNumber: '', registrationCouncil: '', specialty: '' };
    return this.db.tenant(auth.clinicId, (tx) => tx.doctor.create({ data: { ...blank, ...data, clinicId: auth.clinicId, userId } }));
  }

  @Roles() @Patch('doctors/:id')
  async updateDoctor(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const clinical = await this.clinical(auth.clinicId);
    const data = parse((clinical ? doctorInput : staffInput).omit({ mobile: true }).partial().extend({ active: z.boolean().optional() }), body);
    return this.db.tenant(auth.clinicId, async (tx) => {
      const d = await tx.doctor.findFirst({ where: { id, clinicId: auth.clinicId } });
      if (!d) throw new NotFoundException();
      if (data.active && !d.active) await this.subs.assertWithinLimit(tx, auth.clinicId, 'doctors');
      return tx.doctor.update({ where: { id }, data });
    });
  }

  /** Replaces the doctor's weekly timings. */
  @Roles() @Put('doctors/:id/schedule')
  setSchedule(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const blocks = parse(scheduleInput, body);
    return this.db.tenant(auth.clinicId, async (tx) => {
      const d = await tx.doctor.findFirst({ where: { id, clinicId: auth.clinicId } });
      if (!d) throw new NotFoundException();
      await tx.doctorSchedule.deleteMany({ where: { doctorId: id } });
      await tx.doctorSchedule.createMany({ data: blocks.map((b) => ({ ...b, doctorId: id, clinicId: auth.clinicId })) });
      return tx.doctorSchedule.findMany({ where: { doctorId: id }, orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }] });
    });
  }

  // ----- Holidays -----

  @AnyStaff() @Get('holidays')
  listHolidays(@Auth() auth: AuthContext) {
    return this.db.tenant(auth.clinicId, (tx) =>
      tx.holiday.findMany({ where: { clinicId: auth.clinicId, date: { gte: dbDate(new Date().toISOString().slice(0, 10)) } }, orderBy: { date: 'asc' } }),
    );
  }

  @Roles(Role.RECEPTIONIST) @Post('holidays')
  addHoliday(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(z.object({ date: dateSchema, doctorId: z.uuid().optional(), reason: z.string().optional() }), body);
    return this.db.tenant(auth.clinicId, async (tx) => {
      if (input.doctorId && !(await tx.doctor.count({ where: { id: input.doctorId, clinicId: auth.clinicId } }))) throw new NotFoundException('Doctor not found');
      return tx.holiday.create({ data: { clinicId: auth.clinicId, date: dbDate(input.date), doctorId: input.doctorId, reason: input.reason } });
    });
  }

  @Roles(Role.RECEPTIONIST) @Delete('holidays/:id')
  async deleteHoliday(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.db.tenant(auth.clinicId, (tx) => tx.holiday.deleteMany({ where: { id, clinicId: auth.clinicId } }));
    return { ok: true };
  }

  /** Creates the user if needed and adds them to the clinic. users is global, so this runs as system with an explicit clinicId. */
  private addMember(clinicId: string, mobile: string, name: string, role: Role, keepExistingRole = false) {
    return this.db.system(async (tx) => {
      const user = await tx.user.upsert({ where: { mobile }, create: { mobile, name }, update: {} });
      if (!user.name) await tx.user.update({ where: { id: user.id }, data: { name } });
      return tx.membership.upsert({
        where: { userId_clinicId: { userId: user.id, clinicId } },
        create: { userId: user.id, clinicId, role },
        update: keepExistingRole ? { active: true } : { role, active: true },
      });
    });
  }
}
