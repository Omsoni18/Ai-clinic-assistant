import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Auth, type AuthContext, PlatformAdmin, Public, Roles, type UserOnlyContext } from '../common/auth';
import { parse } from '../common/validate';
import { PlatformRole, Role } from '../../generated/prisma/enums';
import { CHANNELS, PREFERRED, PURPOSES } from './contact-rules';
import { ContactsService } from './contacts.service';

const opt = (max: number) => z.string().trim().max(max).nullable().optional();
const number = z.string().trim().max(32).nullable().optional();

const fields = {
  purpose: z.enum(PURPOSES),
  label: opt(80),
  contactPerson: opt(80),
  department: opt(80),
  phone: number,
  whatsapp: number,
  email: z.string().trim().max(120).email('Enter a valid email').nullable().optional().or(z.literal('').transform(() => null)),
  workingHours: opt(200),
  preferredMethod: z.enum(PREFERRED).nullable().optional(),
  isPrimary: z.boolean().optional(),
  isPublic: z.boolean().optional(),
};
const createBody = z.object({ ...fields, branchId: z.uuid().nullable().optional(), doctorId: z.uuid().nullable().optional() });
const updateBody = z.object(fields).partial();
const channelBody = z.object({ channel: z.enum(CHANNELS) });

const actor = (a: AuthContext) => ({ userId: a.userId, clinicId: a.clinicId, role: a.role, ip: a.ip });

/**
 * Contact Information in each organisation's dashboard. The owner manages the organisation's
 * and its branches' contacts; each doctor manages their own professional contact (see
 * ContactsService.assertCanEdit). Other roles cannot open it.
 */
@Controller('contacts')
@Roles(Role.DOCTOR)
export class ContactsController {
  constructor(private readonly svc: ContactsService) {}

  @Get()
  overview(@Auth() a: AuthContext) {
    return this.svc.overview(actor(a));
  }

  @Post()
  create(@Auth() a: AuthContext, @Body() body: unknown) {
    return this.svc.create(actor(a), parse(createBody, body));
  }

  @Patch(':id')
  update(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.update(actor(a), id, parse(updateBody, body));
  }

  @Delete(':id')
  remove(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.remove(actor(a), id);
  }

  @Get(':id/history')
  history(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.history(actor(a), id);
  }

  @Post(':id/verify/request') @HttpCode(200)
  requestCode(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.requestCode(actor(a), id, parse(channelBody, body).channel);
  }

  @Post(':id/verify/confirm') @HttpCode(200)
  confirmCode(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { channel, code } = parse(channelBody.extend({ code: z.string().regex(/^\d{6}$/, 'The code has 6 digits') }), body);
    return this.svc.confirmCode(actor(a), id, channel, code);
  }

  @Post(':id/dispute')
  dispute(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.dispute(actor(a), id, parse(z.object({ note: z.string().trim().min(10, 'Explain the dispute in a sentence or two').max(1000) }), body).note);
  }

  @Roles() @Put('policy')
  policy(@Auth() a: AuthContext, @Body() body: unknown) {
    return this.svc.setPolicy(actor(a), parse(z.object({ doctorContactPolicy: z.enum(['doctor_choice', 'clinic_only']) }), body).doctorContactPolicy);
  }

  @Put('doctors/:doctorId/settings')
  doctorSettings(@Auth() a: AuthContext, @Param('doctorId', ParseUUIDPipe) doctorId: string, @Body() body: unknown) {
    return this.svc.doctorSettings(actor(a), doctorId, parse(z.object({
      contactMode: z.enum(['clinic', 'own']).optional(),
      clinicContactId: z.uuid().nullable().optional(),
      directEnquiries: z.boolean().optional(),
      consultationPrefs: opt(300),
    }), body));
  }
}

/** A visitor reports a wrong or fraudulent listed contact. No sign-in needed; rate limited. */
@Controller('directory/contacts')
export class ContactReportsController {
  constructor(private readonly svc: ContactsService) {}

  @Public() @Post(':id/report')
  report(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(z.object({
      reason: z.enum(['wrong_number', 'not_this_provider', 'fraud', 'other']),
      details: z.string().trim().max(1000).optional(),
    }), body);
    return this.svc.report(id, input, req.ip ?? 'unknown');
  }
}

type Req_ = { auth: UserOnlyContext };
const admin = (req: Req_) => ({ userId: req.auth.userId, ip: req.auth.ip });
const reason = z.object({ reason: z.string().trim().min(3, 'Give a reason').max(500) });

/**
 * Platform admin review of contact listings. There is deliberately no endpoint that edits a
 * provider's numbers: admins suspend, reinstate, withdraw a verification or resolve reports,
 * and every action is audited.
 */
@Controller('admin/contacts')
@PlatformAdmin(PlatformRole.SECURITY, PlatformRole.SUPPORT)
export class ContactsAdminController {
  constructor(private readonly svc: ContactsService) {}

  @Get()
  list(@Query() q: unknown) {
    return this.svc.adminList(parse(z.object({
      filter: z.enum(['reported', 'disputed', 'suspended', 'unverified', 'all']).optional(),
      q: z.string().trim().max(80).optional(),
    }), q));
  }

  @Get('audit')
  audit(@Query('clinicId') clinicId?: string) {
    return this.svc.adminAudit(clinicId ? parse(z.uuid(), clinicId) : undefined);
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.adminDetail(id);
  }

  @PlatformAdmin(PlatformRole.SECURITY) @Post(':id/suspend') @HttpCode(200)
  suspend(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.suspend(admin(req), id, parse(reason, body).reason);
  }

  @PlatformAdmin(PlatformRole.SECURITY) @Post(':id/reinstate') @HttpCode(200)
  reinstate(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.reinstate(admin(req), id, parse(reason, body).reason);
  }

  @PlatformAdmin(PlatformRole.SECURITY) @Post(':id/revoke-verification') @HttpCode(200)
  revoke(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { channel, reason: r } = parse(reason.extend({ channel: z.enum(CHANNELS) }), body);
    return this.svc.revokeVerification(admin(req), id, channel, r);
  }

  @Post('reports/:reportId/resolve') @HttpCode(200)
  resolve(@Req() req: Req_, @Param('reportId', ParseUUIDPipe) reportId: string, @Body() body: unknown) {
    const { outcome, note } = parse(z.object({ outcome: z.enum(['dismissed', 'actioned']), note: z.string().trim().min(3).max(500) }), body);
    return this.svc.resolveReport(admin(req), reportId, outcome, note);
  }
}
