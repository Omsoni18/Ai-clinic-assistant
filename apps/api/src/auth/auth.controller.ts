import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException, HttpStatus, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { specialtySchema } from '../clinics/specialties';
import { AuthService } from './auth.service';
import { GOOGLE_COOKIE, GoogleAuthService, type NewAccountTicket, seal, unseal } from './google';
import { RateLimitService } from '../security/rate-limit.service';
import {
  AllowPendingMfa, clearSessionCookies, cookieName, csrfOk, deviceHashFor, peekToken, requestToken, hashDevice, Public, readCookie, DEVICE_COOKIE,
  refuseInPatientPortal, secureCookies, type SessionMeta, setSessionCookies, StepUp, STEP_UP_MINUTES, UserOnly, type UserOnlyContext,
} from '../common/auth';
import { emailSchema, mobileSchema, parse } from '../common/validate';
import { Workspace } from '../../generated/prisma/enums';
import { env } from '../config/env';
import { MINUTE, RateLimit } from '../security/rate-limit.guard';

type AuthedReq = Request & { auth: UserOnlyContext };

const meta = (req: Request): SessionMeta => {
  const device = (readCookie(req, cookieName(DEVICE_COOKIE)) ?? readCookie(req, DEVICE_COOKIE));
  return { ip: req.ip, userAgent: req.headers['user-agent'], deviceHash: device ? hashDevice(device) : null };
};
/** The portal chosen on the login page. A request only: the server decides what opens. ('doctor' is the old clinic name.) */
const portalSchema = z.enum(['patient', 'client', 'hospital', 'clinic', 'admin', 'doctor']);
const intentSchema = portalSchema.optional();
/** True on the Register page. Only then may a new account be made; Log in never makes one. */
const registerSchema = z.boolean().optional();
const accessCodeSchema = z.string().trim().min(1).max(64);
/** A mobile number or an email address (or both, see otp/request). */
const contactInput = <S extends z.ZodRawShape>(shape: S) =>
  z.object({ mobile: mobileSchema.optional(), email: emailSchema.optional(), ...shape })
    .refine((x) => !!(x as { mobile?: string }).mobile || !!(x as { email?: string }).email, { message: 'Enter your mobile number or email address', path: ['mobile'] });
const codeSchema = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');

/**
 * A browser gets its session as an HttpOnly cookie and never sees the token. API clients (and
 * tests) that sign in with `tokenMode: "bearer"`, or already use a bearer token, get it in the body.
 */
function deliver<T extends { token: string; sessionId: string }>(res: Response, out: T, wantsToken: boolean) {
  setSessionCookies(res, out.token, out.sessionId);
  const { token, sessionId, ...rest } = out;
  void sessionId;
  return wantsToken ? { ...rest, token } : rest;
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly google: GoogleAuthService, private readonly limits: RateLimitService) {}

  /** What the sign-in page can offer: Google, and how codes are sent (none: no SMS or email set up). */
  @Public() @Get('options')
  options() {
    const channel = this.auth.codeChannel();
    const codes = channel === 'sms' ? (this.auth.sender.configured ? 'sms' : 'none') : 'email';
    // email: someone can sign in or register with only an email address, whichever way codes go to numbers.
    return { google: this.google.enabled, codes: env.otpDevMode ? 'dev' : codes, email: env.otpDevMode || this.auth.emailSender.configured };
  }

  /** Starts "Sign in with Google": a signed cookie holds the state, nonce and PKCE verifier for 10 minutes. */
  @Public() @Post('google/start') @HttpCode(200)
  async googleStart(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    const { portal, register } = parse(z.object({ portal: intentSchema, register: registerSchema }), body);
    await this.limits.enforce(`google-start:${req.ip ?? 'unknown'}`, 60, 15 * 60_000, 'Too many tries from this network. Try again in 15 minutes.');
    const { url, cookie } = this.google.start(portal, register);
    res.cookie(cookieName(GOOGLE_COOKIE), cookie, { httpOnly: true, sameSite: 'strict', secure: secureCookies(), path: '/', maxAge: 10 * 60_000 });
    return { url };
  }

  /**
   * Finishes Google sign-in. First call: the code and state from Google. When the Google email has
   * no account yet, Log in answers NOT_REGISTERED, and Register answers MOBILE_REQUIRED with a signed 10-minute ticket; the second call
   * sends that ticket with the mobile number.
   */
  @Public() @Post('google/verify') @HttpCode(200)
  async googleVerify(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    const input = parse(z.union([
      z.object({ code: z.string().min(10).max(2000), state: z.string().min(10).max(200), tokenMode: z.enum(['cookie', 'bearer']).optional() }),
      z.object({ ticket: z.string().min(10).max(2000), mobile: mobileSchema, tokenMode: z.enum(['cookie', 'bearer']).optional() }),
    ]), body);
    await this.limits.enforce(`google-verify:${req.ip ?? 'unknown'}`, 60, 15 * 60_000, 'Too many tries from this network. Try again in 15 minutes.');
    let email: string;
    let portal: string | undefined;
    let mobile: string | undefined;
    let register = true; // a ticket is only ever given while registering
    if ('code' in input) {
      ({ email, portal, register } = await this.google.finish(input.code, input.state, readCookie(req, cookieName(GOOGLE_COOKIE))));
      res.clearCookie(cookieName(GOOGLE_COOKIE), { httpOnly: true, sameSite: 'strict', secure: secureCookies(), path: '/' });
    } else {
      const t = unseal<NewAccountTicket>(input.ticket);
      if (!t) throw new BadRequestException({ message: 'That took too long. Please sign in with Google again.', code: 'GOOGLE_FAILED' });
      ({ email, portal } = t);
      mobile = input.mobile;
    }
    const m = { ...meta(req), deviceHash: deviceHashFor(req, res) };
    const intent = intentSchema.safeParse(portal).success ? (portal as z.infer<typeof intentSchema>) : undefined;
    try {
      const out = await this.auth.signInWithGoogle(email, m, intent, mobile, register);
      return { ...deliver(res, out, input.tokenMode === 'bearer'), portal: portal ?? null, register };
    } catch (e) {
      if ((e as { getResponse?: () => { code?: string } }).getResponse?.()?.code === 'MOBILE_REQUIRED') {
        throw new HttpException({
          message: 'Enter your mobile number to finish setting up your account.', code: 'MOBILE_REQUIRED',
          ticket: seal({ email, portal, exp: Date.now() + 10 * 60_000 } satisfies NewAccountTicket), email,
        }, HttpStatus.CONFLICT);
      }
      throw e;
    }
  }

  @Public() @Post('otp/request') @HttpCode(200)
  request(@Req() req: Request, @Body() body: unknown) {
    const { mobile, email, register } = parse(contactInput({ portal: intentSchema, register: registerSchema }), body);
    // Only an email: the person signs in with it. With a number, the email is used only while codes
    // go by email, and only to open a brand-new account.
    return this.auth.requestOtp(mobile ?? email!, meta(req), 'login', mobile ? email : undefined, register);
  }

  /** The portal picked on the login page is only a hint for which workspace to open; it grants nothing. */
  @Public() @Post('otp/verify') @HttpCode(200)
  async verify(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    const { mobile, email, code, portal, register, tokenMode } = parse(
      contactInput({ code: codeSchema, portal: intentSchema, register: registerSchema, tokenMode: z.enum(['cookie', 'bearer']).optional() }),
      body,
    );
    const m = { ...meta(req), deviceHash: deviceHashFor(req, res) };
    const out = await this.auth.verifyOtp(mobile ?? email!, code, m, portal, register);
    return deliver(res, out, tokenMode === 'bearer');
  }

  /** Platform-admin sign-in with the server's admin passcode (instead of an SMS code). */
  @Public() @Post('admin/passcode') @HttpCode(200)
  async adminPasscode(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    const { mobile, passcode, accessCode, tokenMode } = parse(
      z.object({
        mobile: mobileSchema, passcode: z.string().min(1).max(200), accessCode: z.string().trim().max(64).optional(),
        tokenMode: z.enum(['cookie', 'bearer']).optional(),
      }),
      body,
    );
    const m = { ...meta(req), deviceHash: deviceHashFor(req, res) };
    return deliver(res, await this.auth.adminPasscodeLogin(mobile, passcode, m, accessCode), tokenMode === 'bearer');
  }

  /** First admin sign-in only: issues the administrator's own access code after the authenticator check. Shown once. */
  @UserOnly() @Post('admin/access-code/bootstrap') @HttpCode(200)
  adminAccessCodeBootstrap(@Req() req: AuthedReq) {
    return this.auth.adminAccessCodeBootstrap(req.auth.userId, req.auth.sessionId, meta(req));
  }

  /**
   * Opens the portal chosen on the login page (after the OTP): patient, client, or a hospital or
   * clinic with its access code. Refused with PORTAL_DENIED when this account may not open it.
   */
  @UserOnly() @Post('portal') @HttpCode(200)
  async portal(@Req() req: AuthedReq, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    const input = parse(z.object({
      portal: portalSchema, accessCode: accessCodeSchema.optional(), clinicId: z.uuid().optional(), remember: z.boolean().optional(),
    }), body);
    const out = await this.auth.openPortal(req.auth.userId, req.auth.sessionId, input, meta(req));
    if (!out.token || !out.sessionId) return { workspace: null, choices: out.choices };
    return deliver(res, out as typeof out & { token: string; sessionId: string }, !req.auth.viaCookie);
  }

  /** Portals this person may open, from the database. */
  @UserOnly() @Get('workspaces')
  workspaces(@Req() req: AuthedReq) {
    return this.auth.workspaces(req.auth.userId);
  }

  @UserOnly() @Post('workspace') @HttpCode(200)
  async workspace(@Req() req: AuthedReq, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    const input = parse(z.object({ kind: z.enum(Workspace), clinicId: z.uuid().optional(), remember: z.boolean().optional(), accessCode: accessCodeSchema.optional() }), body);
    const out = await this.auth.selectWorkspace(req.auth.userId, req.auth.sessionId, input, meta(req));
    return deliver(res, out, !req.auth.viaCookie);
  }

  @UserOnly() @Post('switch') @HttpCode(200)
  async switch(@Req() req: AuthedReq, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    const { clinicId } = parse(z.object({ clinicId: z.uuid() }), body);
    const out = await this.auth.switchClinic(req.auth.userId, req.auth.sessionId, clinicId, meta(req));
    return deliver(res, out, !req.auth.viaCookie);
  }

  @RateLimit('new-org', 10, 60 * MINUTE)
  @UserOnly() @Post('clinics')
  async createClinic(@Req() req: AuthedReq, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    const input = parse(
      z.object({
        clinicName: z.string().trim().min(2).max(120),
        ownerName: z.string().trim().min(2).max(120),
        city: z.string().trim().max(80).optional(),
        address: z.string().trim().max(300).optional(),
        phone: z.string().trim().max(30).optional(),
        specialty: specialtySchema.optional(),
        portal: z.enum(['hospital', 'clinic', 'client']).optional(),
      }),
      body,
    );
    const out = await this.auth.createClinic(req.auth.userId, req.auth.sessionId, input, meta(req));
    return deliver(res, out, !req.auth.viaCookie);
  }

  /**
   * Signs this device out: the session is revoked on the server (the token can never be used
   * again), the session cookies are cleared and the browser is told to drop cached responses.
   * Open to anyone, so a session that already expired or was revoked still gets its cookies
   * cleared. A live browser session must still send its CSRF token, so another site cannot sign
   * people out.
   */
  @Public() @Post('logout') @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { token, viaCookie } = requestToken(req);
    const payload = peekToken(token);
    if (payload) {
      if (viaCookie && !csrfOk(req, payload.sid) && (await this.auth.isLive(payload.sid))) {
        throw new ForbiddenException({ message: 'Security check failed. Reload the page and try again.', code: 'CSRF' });
      }
      await this.auth.logout(payload.sub, payload.sid, meta(req));
    }
    clearSessionCookies(res);
    res.setHeader('Clear-Site-Data', '"cache"');
    return { ok: true };
  }

  @UserOnly() @Get('sessions')
  sessions(@Req() req: AuthedReq) {
    return this.auth.sessions(req.auth.userId, req.auth.sessionId);
  }

  /** Sign out one of your devices; use 'others' to sign out everywhere else. */
  @UserOnly() @Delete('sessions/:id')
  revoke(@Req() req: AuthedReq, @Param('id') id: string) {
    if (id !== 'others') parse(z.uuid(), id);
    return this.auth.revoke(req.auth.userId, req.auth.sessionId, id, meta(req));
  }

  @UserOnly() @AllowPendingMfa() @Get('me')
  me(@Req() req: AuthedReq) {
    return this.auth.me(req.auth.userId, req.auth.sessionId, req.auth.clinicId, req.auth.role);
  }

  // ----- Authenticator app (MFA) -----

  @UserOnly() @StepUp() @Post('mfa/setup') @HttpCode(200)
  mfaSetup(@Req() req: AuthedReq) {
    refuseInPatientPortal(req.auth);
    return this.auth.mfaSetup(req.auth.userId, req.auth.sessionId);
  }

  @UserOnly() @StepUp() @Post('mfa/enable') @HttpCode(200)
  mfaEnable(@Req() req: AuthedReq, @Body() body: unknown) {
    refuseInPatientPortal(req.auth);
    const { code } = parse(z.object({ code: codeSchema }), body);
    return this.auth.mfaEnable(req.auth.userId, req.auth.sessionId, code, meta(req));
  }

  @UserOnly() @AllowPendingMfa() @Post('mfa/verify') @HttpCode(200)
  mfaVerify(@Req() req: AuthedReq, @Body() body: unknown) {
    const { code } = parse(z.object({ code: codeSchema }), body);
    return this.auth.mfaVerify(req.auth.userId, req.auth.sessionId, code, meta(req));
  }

  /** Lost phone: sign in with one of the recovery codes shown at set-up. */
  @UserOnly() @AllowPendingMfa() @Post('mfa/recover') @HttpCode(200)
  mfaRecover(@Req() req: AuthedReq, @Body() body: unknown) {
    const { recoveryCode } = parse(z.object({ recoveryCode: z.string().trim().min(8).max(40) }), body);
    return this.auth.mfaRecover(req.auth.userId, req.auth.sessionId, recoveryCode, meta(req));
  }

  @UserOnly() @StepUp() @Post('mfa/disable') @HttpCode(200)
  mfaDisable(@Req() req: AuthedReq, @Body() body: unknown) {
    const { code } = parse(z.object({ code: codeSchema }), body);
    return this.auth.mfaDisable(req.auth.userId, code, meta(req));
  }

  // ----- Email for sign-in codes -----

  /** Sends a code to a new email. Replacing an email already on the account needs a fresh step-up. */
  @UserOnly() @Post('email/request') @HttpCode(200)
  async emailRequest(@Req() req: AuthedReq, @Body() body: unknown) {
    const { email } = parse(z.object({ email: emailSchema }), body);
    const current = await this.auth.currentEmail(req.auth.userId);
    const fresh = req.auth.stepUpAt && req.auth.stepUpAt.getTime() > Date.now() - STEP_UP_MINUTES() * 60_000;
    if (current && !fresh) throw new ForbiddenException({ message: 'Confirm it is you to continue', code: 'STEP_UP_REQUIRED' });
    return this.auth.emailChangeRequest(req.auth.userId, email, meta(req));
  }

  @UserOnly() @Post('email/verify') @HttpCode(200)
  emailVerify(@Req() req: AuthedReq, @Body() body: unknown) {
    const { code } = parse(z.object({ code: codeSchema }), body);
    return this.auth.emailChangeVerify(req.auth.userId, code, meta(req));
  }

  // ----- Step-up before sensitive actions -----

  @UserOnly() @Post('step-up/request') @HttpCode(200)
  stepUpRequest(@Req() req: AuthedReq) {
    return this.auth.stepUpRequest(req.auth.userId, meta(req));
  }

  @UserOnly() @Post('step-up/verify') @HttpCode(200)
  stepUpVerify(@Req() req: AuthedReq, @Body() body: unknown) {
    const { code } = parse(z.object({ code: codeSchema }), body);
    return this.auth.stepUpVerify(req.auth.userId, req.auth.sessionId, code, meta(req));
  }
}
