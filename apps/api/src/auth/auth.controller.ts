import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { specialtySchema } from '../clinics/specialties';
import { AuthService } from './auth.service';
import { Public, type SessionMeta, UserOnly, type UserOnlyContext } from '../common/auth';

type AuthedReq = Request & { auth: UserOnlyContext };
const meta = (req: Request): SessionMeta => ({ ip: req.ip, userAgent: req.headers['user-agent'] });
import { mobileSchema, parse } from '../common/validate';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public() @Post('otp/request') @HttpCode(200)
  request(@Body() body: unknown) {
    const { mobile } = parse(z.object({ mobile: mobileSchema }), body);
    return this.auth.requestOtp(mobile);
  }

  @Public() @Post('otp/verify') @HttpCode(200)
  verify(@Req() req: Request, @Body() body: unknown) {
    const { mobile, code } = parse(z.object({ mobile: mobileSchema, code: z.string().regex(/^\d{6}$/) }), body);
    return this.auth.verifyOtp(mobile, code, meta(req));
  }

  @UserOnly() @Post('switch') @HttpCode(200)
  switch(@Req() req: AuthedReq, @Body() body: unknown) {
    const { clinicId } = parse(z.object({ clinicId: z.uuid() }), body);
    return this.auth.switchClinic(req.auth.userId, req.auth.sessionId, clinicId, meta(req));
  }

  @UserOnly() @Post('clinics')
  createClinic(@Req() req: AuthedReq, @Body() body: unknown) {
    const input = parse(
      z.object({
        clinicName: z.string().min(2),
        ownerName: z.string().min(2),
        city: z.string().optional(),
        address: z.string().optional(),
        phone: z.string().optional(),
        specialty: specialtySchema.optional(),
      }),
      body,
    );
    return this.auth.createClinic(req.auth.userId, req.auth.sessionId, input, meta(req));
  }

  @UserOnly() @Post('logout') @HttpCode(200)
  logout(@Req() req: AuthedReq) {
    return this.auth.logout(req.auth.sessionId);
  }

  @UserOnly() @Get('sessions')
  sessions(@Req() req: AuthedReq) {
    return this.auth.sessions(req.auth.userId, req.auth.sessionId);
  }

  /** Sign out one of your devices; use 'others' to sign out everywhere else. */
  @UserOnly() @Delete('sessions/:id')
  revoke(@Req() req: AuthedReq, @Param('id') id: string) {
    if (id !== 'others') parse(z.uuid(), id);
    return this.auth.revoke(req.auth.userId, req.auth.sessionId, id);
  }

  @UserOnly() @Get('me')
  me(@Req() req: { auth: UserOnlyContext }) {
    return this.auth.me(req.auth.userId, req.auth.clinicId, req.auth.role);
  }
}
