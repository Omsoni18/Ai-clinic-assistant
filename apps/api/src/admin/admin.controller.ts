import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { PlatformAdmin, type UserOnlyContext } from '../common/auth';
import { dateSchema, parse } from '../common/validate';
import { PLAN_CODES } from '../plans/plans';
import { AdminService } from './admin.service';

type Req_ = { auth: UserOnlyContext };

@Controller('admin')
@PlatformAdmin()
export class AdminController {
  constructor(private readonly svc: AdminService) {}

  @Get('clinics')
  clinics(@Query('q') q?: string) {
    return this.svc.clinics(q?.trim() || undefined);
  }

  @Post('clinics/:id/suspend') @HttpCode(200)
  suspend(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { reason } = parse(z.object({ reason: z.string().trim().min(3, 'Give a reason').max(300) }), body);
    return this.svc.suspend({ userId: req.auth.userId, ip: req.auth.ip }, id, reason);
  }

  @Post('clinics/:id/reactivate') @HttpCode(200)
  reactivate(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.reactivate({ userId: req.auth.userId, ip: req.auth.ip }, id);
  }

  @Get('clinics/:id/subscription')
  subscription(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.subscription(id);
  }

  @Post('clinics/:id/plan') @HttpCode(200)
  setPlan(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(z.object({
      plan: z.enum(PLAN_CODES as [string, ...string[]]).optional(),
      cycle: z.enum(['MONTHLY', 'YEARLY']).optional(),
      trialEndsOn: dateSchema.nullable().optional(),
    }), body);
    return this.svc.setPlan({ userId: req.auth.userId, ip: req.auth.ip }, id, input as never);
  }

  @Post('clinics/:id/payments')
  recordPayment(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(z.object({
      method: z.enum(['upi', 'bank_transfer', 'card', 'cash', 'cheque']),
      reference: z.string().trim().max(100).optional(),
    }), body);
    return this.svc.recordPayment({ userId: req.auth.userId, ip: req.auth.ip }, id, input);
  }

  @Get('log')
  log() {
    return this.svc.log();
  }
}
