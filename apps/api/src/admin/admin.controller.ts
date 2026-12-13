import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { PlatformAdmin, type UserOnlyContext } from '../common/auth';
import { parse } from '../common/validate';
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

  @Get('log')
  log() {
    return this.svc.log();
  }
}
