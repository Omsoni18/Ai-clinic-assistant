import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { AuthService } from './auth.service';
import { Public, UserOnly, type UserOnlyContext } from '../common/auth';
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
  verify(@Body() body: unknown) {
    const { mobile, code } = parse(z.object({ mobile: mobileSchema, code: z.string().regex(/^\d{6}$/) }), body);
    return this.auth.verifyOtp(mobile, code);
  }

  @UserOnly() @Post('switch') @HttpCode(200)
  switch(@Req() req: { auth: UserOnlyContext }, @Body() body: unknown) {
    const { clinicId } = parse(z.object({ clinicId: z.uuid() }), body);
    return this.auth.switchClinic(req.auth.userId, clinicId);
  }

  @UserOnly() @Post('clinics')
  createClinic(@Req() req: { auth: UserOnlyContext }, @Body() body: unknown) {
    const input = parse(
      z.object({
        clinicName: z.string().min(2),
        ownerName: z.string().min(2),
        city: z.string().optional(),
        address: z.string().optional(),
        phone: z.string().optional(),
      }),
      body,
    );
    return this.auth.createClinic(req.auth.userId, input);
  }

  @UserOnly() @Get('me')
  me(@Req() req: { auth: UserOnlyContext }) {
    return this.auth.me(req.auth.userId, req.auth.clinicId);
  }
}
