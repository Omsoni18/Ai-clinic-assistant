import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { PlatformAdmin, StepUp, type UserOnlyContext } from '../common/auth';
import { pageQuery, sendPage } from '../common/paging';
import { dateSchema, emailSchema, mobileSchema, parse } from '../common/validate';
import { PLAN_CODES } from '../plans/plans';
import { PlatformRole } from '../../generated/prisma/enums';
import { Idempotent } from '../idempotency/idempotency.interceptor';
import { BackupScheduler } from '../backup/scheduler';
import { LatencyMonitor } from '../observability/latency-monitor';
import { AdminService } from './admin.service';

type Req_ = { auth: UserOnlyContext };
const actor = (req: Req_) => ({ userId: req.auth.userId, ip: req.auth.ip });
const { SUPPORT, BILLING, SECURITY } = PlatformRole;

/**
 * Platform admin. Every call needs the admin workspace, a passed authenticator check, and a
 * role that covers it (SUPER covers all). Nothing here returns patient records.
 */
@Controller('admin')
@PlatformAdmin()
export class AdminController {
  constructor(
    private readonly svc: AdminService,
    private readonly latency: LatencyMonitor,
    private readonly backups: BackupScheduler,
  ) {}

  @Get('clinics')
  async clinics(@Query() query: unknown, @Res({ passthrough: true }) res: Response) {
    const { q, ...page } = parse(pageQuery(50).extend({ q: z.string().trim().max(120).optional() }), query);
    return sendPage(res, await this.svc.clinics(q || undefined, page), page);
  }

  @PlatformAdmin(SECURITY) @Post('clinics/:id/suspend') @HttpCode(200)
  suspend(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { reason } = parse(z.object({ reason: z.string().trim().min(3, 'Give a reason').max(300) }), body);
    return this.svc.suspend(actor(req), id, reason);
  }

  @PlatformAdmin(SECURITY) @Post('clinics/:id/reactivate') @HttpCode(200)
  reactivate(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.reactivate(actor(req), id);
  }

  /** Deletes a paused organisation and all it holds; a full copy is kept so it can be restored. */
  @PlatformAdmin(SECURITY) @StepUp() @Post('clinics/:id/delete') @HttpCode(200)
  deleteOrganisation(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(z.object({
      confirmName: z.string().min(1, 'Type the organisation name'),
      reason: z.string().trim().min(3, 'Give a reason').max(300),
    }), body);
    return this.svc.deleteOrganisation(actor(req), id, input);
  }

  @PlatformAdmin(SECURITY) @Get('deleted-organisations')
  deletedOrganisations() {
    return this.svc.deletedOrganisations();
  }

  @PlatformAdmin(SECURITY) @StepUp() @Post('deleted-organisations/:id/restore') @HttpCode(200)
  restoreOrganisation(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.restoreOrganisation(actor(req), id);
  }

  @PlatformAdmin(BILLING) @Get('clinics/:id/subscription')
  subscription(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.subscription(id);
  }

  @PlatformAdmin(BILLING) @Post('clinics/:id/plan') @HttpCode(200)
  setPlan(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(z.object({
      plan: z.enum(PLAN_CODES as [string, ...string[]]).optional(),
      cycle: z.enum(['MONTHLY', 'YEARLY']).optional(),
      trialEndsOn: dateSchema.nullable().optional(),
    }), body);
    return this.svc.setPlan(actor(req), id, input as never);
  }

  @PlatformAdmin(BILLING) @Idempotent() @Post('clinics/:id/payments')
  recordPayment(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(z.object({
      method: z.enum(['upi', 'bank_transfer', 'card', 'cash', 'cheque']),
      reference: z.string().trim().max(100).optional(),
    }), body);
    return this.svc.recordPayment(actor(req), id, input);
  }

  @PlatformAdmin(SECURITY) @Get('log')
  log() {
    return this.svc.log();
  }

  /** Answer times (p95) and the state of the daily backup. Figures only, no records. */
  @PlatformAdmin(SECURITY) @Get('reliability')
  async reliability(@Query() q: unknown) {
    const { hours } = parse(z.object({ hours: z.coerce.number().int().min(1).max(24).default(24) }), q);
    return { latency: this.latency.report(hours), backup: await this.backups.status() };
  }

  // ----- Security -----

  @PlatformAdmin(SECURITY) @Get('security/events')
  events(@Query() q: unknown) {
    const f = parse(z.object({
      severity: z.enum(['info', 'warn', 'critical']).optional(),
      type: z.string().regex(/^[a-z_]{2,40}$/).optional(),
      limit: z.coerce.number().int().min(1).max(500).optional(),
    }), q);
    return this.svc.securityEvents(f);
  }

  @PlatformAdmin(SECURITY) @Get('security/access-review')
  accessReview() {
    return this.svc.accessReview();
  }

  @PlatformAdmin(SECURITY) @Post('security/revoke-sessions') @HttpCode(200)
  revokeSessions(@Req() req: Req_, @Body() body: unknown) {
    const reason = z.string().trim().min(3).max(300);
    const input = parse(z.union([z.object({ mobile: mobileSchema, reason }), z.object({ email: emailSchema, reason })]), body);
    return this.svc.revokeUserSessions(actor(req), 'mobile' in input ? { mobile: input.mobile } : { email: input.email }, input.reason);
  }

  /**
   * Sets the email a person's sign-in codes go to (while codes are sent by email), for someone who
   * cannot sign in yet. Replacing an existing email signs them out everywhere. Audited.
   */
  @PlatformAdmin(SECURITY) @Post('users/email') @HttpCode(200)
  setUserEmail(@Req() req: Req_, @Body() body: unknown) {
    const input = parse(z.object({ mobile: mobileSchema, email: emailSchema, reason: z.string().trim().min(3).max(300) }), body);
    return this.svc.setUserEmail(actor(req), input.mobile, input.email, input.reason);
  }

  // ----- Support -----

  @PlatformAdmin(SUPPORT) @Get('tickets')
  tickets(@Query('status') status?: string) {
    const s = parse(z.enum(['OPEN', 'ANSWERED', 'CLOSED']).optional(), status || undefined);
    return this.svc.tickets(s);
  }

  @PlatformAdmin(SUPPORT) @Post('tickets/:id/reply') @HttpCode(200)
  reply(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(z.object({ reply: z.string().trim().min(2).max(4000), close: z.boolean().optional() }), body);
    return this.svc.replyTicket(actor(req), id, input);
  }

  @PlatformAdmin(SUPPORT) @Get('clinics/:id/support-view')
  supportView(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.supportView(actor(req), id);
  }
}
