import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { Auth, type AuthContext, PlatformAdmin, Roles, StepUp, type UserOnlyContext } from '../common/auth';
import { mobileSchema, parse } from '../common/validate';
import { PrismaService } from '../db/prisma.service';
import { specialtySchema } from '../clinics/specialties';
import { trialDays } from '../plans/plans';
import { PlatformRole, Role } from '../../generated/prisma/enums';
import { AccessCodesService } from './access-codes.service';
import { codeTypeFor, orgPortal } from './codes';

const STAFF_ROLES = [Role.DOCTOR, Role.RECEPTIONIST, Role.NURSE, Role.ACCOUNTANT] as const;
const days = z.number().int().min(1).max(730);

/**
 * An organisation owner manages their own hospital's, clinic's or client business's access: the staff sign-in
 * code (rotate, revoke) and one-time staff invitations. They can never invite another owner,
 * touch another organisation's codes, see administrator codes or grant platform admin.
 */
@Controller('organisation/access')
@Roles()
export class OrgAccessController {
  constructor(private readonly codes: AccessCodesService, private readonly db: PrismaService) {}

  @Get()
  async overview(@Auth() auth: AuthContext) {
    const type = await this.db.system((tx) => this.codes.typeOf(tx, auth.clinicId));
    return {
      needsCode: true, type,
      codes: await this.codes.list({ clinicId: auth.clinicId }),
      history: await this.codes.history({ clinicId: auth.clinicId, limit: 50 }),
    };
  }

  /** New staff sign-in code; the old one stops working. Shown once. */
  @StepUp() @Post('rotate') @HttpCode(200)
  rotate(@Auth() auth: AuthContext, @Body() body: unknown) {
    const { days: d } = parse(z.object({ days: days.optional() }), body ?? {});
    return this.codes.rotateOrgCode({ userId: auth.userId, ip: auth.ip }, auth.clinicId, { days: d });
  }

  @Post('invitations')
  invite(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(z.object({
      role: z.enum(STAFF_ROLES), mobile: mobileSchema.optional(), days: z.number().int().min(1).max(30).optional(),
      label: z.string().trim().max(80).optional(),
    }), body);
    return this.codes.createInvite({ userId: auth.userId, ip: auth.ip }, { clinicId: auth.clinicId, ...input }, { byOwner: true });
  }

  @Post('codes/:id/revoke') @HttpCode(200)
  revoke(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.codes.revoke({ userId: auth.userId, ip: auth.ip }, id, 'revoked_by_owner', { clinicId: auth.clinicId });
  }

  @StepUp() @Post('codes/:id/regenerate') @HttpCode(200)
  regenerate(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.codes.regenerate({ userId: auth.userId, ip: auth.ip }, id, { clinicId: auth.clinicId });
  }
}

type Req_ = { auth: UserOnlyContext };
const actor = (req: Req_) => ({ userId: req.auth.userId, ip: req.auth.ip });

/**
 * Access management for platform admins (security role or super): hospital, clinic and client
 * invitations, organisation sign-in codes, membership, revocation, rotation and history.
 * Plaintext codes appear only in the answer to the call that made them.
 */
@Controller('admin/access')
@PlatformAdmin(PlatformRole.SECURITY)
export class AdminAccessController {
  constructor(private readonly codes: AccessCodesService, private readonly db: PrismaService) {}

  private audit(req: Req_, action: string, meta: Record<string, unknown>) {
    return this.db.system((tx) => tx.platformAuditLog.create({ data: { userId: req.auth.userId, action, meta: meta as never } }));
  }

  @Get('codes')
  list(@Query('type') type?: string, @Query('clinicId') clinicId?: string, @Query('status') status?: string) {
    const f = parse(z.object({
      type: z.enum(['HOSPITAL', 'CLINIC', 'CLIENT', 'ADMIN']).optional(), clinicId: z.uuid().optional(),
      status: z.enum(['active', 'expired', 'revoked', 'rotated', 'used']).optional(),
    }), { type: type || undefined, clinicId: clinicId || undefined, status: status || undefined });
    return this.codes.list(f);
  }

  @Get('history')
  history(@Query('codeId') codeId?: string, @Query('clinicId') clinicId?: string) {
    const f = parse(z.object({ codeId: z.uuid().optional(), clinicId: z.uuid().optional() }), { codeId: codeId || undefined, clinicId: clinicId || undefined });
    return this.codes.history({ ...f, limit: 200 });
  }

  /** Hospitals, clinics and client businesses, with whether each has a working sign-in code. */
  @Get('organisations')
  async organisations(@Query('q') q?: string) {
    return this.db.system(async (tx) => {
      const rows = await tx.clinic.findMany({
        where: q?.trim() ? { name: { contains: q.trim(), mode: 'insensitive' } } : {},
        select: { id: true, name: true, city: true, specialty: true, facilityType: true, suspendedAt: true },
        orderBy: { createdAt: 'desc' }, take: 200,
      });
      const have = await this.codes.withActiveLoginCode(tx, rows);
      return rows.map((c) => ({ ...c, portal: orgPortal(c), hasLoginCode: have.has(c.id) }));
    });
  }

  /**
   * One-time invitation to a hospital, clinic or client business. Either for an existing organisation, or a new
   * one created here (its first owner joins with the invitation).
   */
  @Post('invitations')
  async invite(@Req() req: Req_, @Body() body: unknown) {
    const input = parse(z.object({
      type: z.enum(['HOSPITAL', 'CLINIC', 'CLIENT']),
      clinicId: z.uuid().optional(),
      organisation: z.object({
        name: z.string().trim().min(2).max(120), city: z.string().trim().max(80).optional(), specialty: specialtySchema.optional(),
      }).optional(),
      role: z.enum(Role), mobile: mobileSchema.optional(), days: z.number().int().min(1).max(30).optional(), label: z.string().trim().max(80).optional(),
    }), body);
    if (!input.clinicId === !input.organisation) throw new BadRequestException('Choose an existing organisation or describe a new one.');
    const out = await this.db.system(async (tx) => {
      let clinicId = input.clinicId;
      if (input.organisation) {
        const specialty = input.organisation.specialty ?? (input.type === 'HOSPITAL' ? 'multispeciality' : input.type === 'CLINIC' ? 'general' : 'business');
        const org = await tx.clinic.create({
          data: {
            name: input.organisation.name, city: input.organisation.city, specialty,
            facilityType: input.type === 'HOSPITAL' ? 'hospital' : 'clinic',
            plan: 'clinic', trialEndsAt: new Date(Date.now() + trialDays() * 86_400_000),
          },
        });
        if (codeTypeFor(orgPortal(org)) !== input.type) {
          throw new BadRequestException(input.type === 'CLIENT' ? 'That kind of business is a hospital or clinic, not a client business.' : 'That kind of business is not a hospital or clinic.');
        }
        clinicId = org.id;
      }
      return this.codes.createInvite(actor(req), { clinicId: clinicId!, role: input.role, mobile: input.mobile, days: input.days, label: input.label, type: input.type }, {}, tx);
    });
    await this.audit(req, 'access_invite_created', { codeId: out.id, clinicId: out.clinicId, type: out.type, role: input.role, newOrganisation: !!input.organisation });
    return out;
  }

  /** Issues (or rotates) an organisation's staff sign-in code. Shown once. */
  @Post('login-codes') @HttpCode(200)
  async loginCode(@Req() req: Req_, @Body() body: unknown) {
    const input = parse(z.object({ clinicId: z.uuid(), days: days.nullable().optional() }), body);
    const out = await this.codes.rotateOrgCode(actor(req), input.clinicId, { days: input.days });
    await this.audit(req, 'access_login_code_issued', { codeId: out.id, clinicId: input.clinicId });
    return out;
  }

  /**
   * Gives every hospital, clinic and client business that has no working sign-in code its own
   * new code. The codes are in this answer only, to hand to each organisation's owner.
   */
  @Post('login-codes/missing') @HttpCode(200)
  async issueMissing(@Req() req: Req_, @Body() body: unknown) {
    const { days: d } = parse(z.object({ days: days.nullable().optional() }), body ?? {});
    const issued = await this.codes.issueMissing(actor(req), { days: d });
    await this.audit(req, 'access_login_codes_issued_missing', { count: issued.length, clinicIds: issued.map((i) => i.clinicId) });
    return { issued };
  }

  @Post('codes/:id/revoke') @HttpCode(200)
  async revoke(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { reason } = parse(z.object({ reason: z.string().trim().max(200).optional() }), body ?? {});
    const out = await this.codes.revoke(actor(req), id, reason || 'revoked_by_admin');
    await this.audit(req, 'access_code_revoked', { codeId: id, reason });
    return out;
  }

  @Post('codes/:id/regenerate') @HttpCode(200)
  async regenerate(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) {
    const out = await this.codes.regenerate(actor(req), id);
    await this.audit(req, 'access_code_regenerated', { codeId: id, newCodeId: out.id });
    return out;
  }

  /**
   * Adds a person to a hospital, clinic or business with a role. Their roles elsewhere are kept.
   * Never grants platform admin: that is done only from the server's command line.
   */
  @Post('memberships')
  async membership(@Req() req: Req_, @Body() body: unknown) {
    const input = parse(z.object({ clinicId: z.uuid(), mobile: mobileSchema, role: z.enum(Role), name: z.string().trim().max(120).optional() }), body);
    const out = await this.db.system(async (tx) => {
      await tx.clinic.findUniqueOrThrow({ where: { id: input.clinicId }, select: { id: true } });
      const user = await tx.user.upsert({ where: { mobile: input.mobile }, create: { mobile: input.mobile, name: input.name }, update: {} });
      const m = await tx.membership.upsert({
        where: { userId_clinicId: { userId: user.id, clinicId: input.clinicId } },
        create: { userId: user.id, clinicId: input.clinicId, role: input.role },
        update: { role: input.role, active: true },
      });
      await tx.accessCodeEvent.create({ data: { clinicId: input.clinicId, userId: user.id, actorId: req.auth.userId, action: 'membership_assigned', ip: req.auth.ip?.slice(0, 64), meta: { role: input.role } } });
      return { userId: user.id, clinicId: m.clinicId, role: m.role, active: m.active };
    });
    await this.audit(req, 'membership_assigned', { ...out });
    return out;
  }

  /** The signed-in administrator's own code: a new one, shown once; the old one stops working. */
  @PlatformAdmin(PlatformRole.SUPER) @Post('admin-code/rotate') @HttpCode(200)
  async rotateOwn(@Req() req: Req_, @Body() body: unknown) {
    const { days: d } = parse(z.object({ days: days.optional() }), body ?? {});
    const out = await this.codes.issueAdminCode(actor(req), req.auth.userId, { days: d, reason: 'rotated_by_self' });
    await this.db.system((tx) => tx.session.update({ where: { id: req.auth.sessionId }, data: { accessCodeId: out.id } }));
    await this.audit(req, 'admin_access_code_rotated', { codeId: out.id });
    return out;
  }
}
