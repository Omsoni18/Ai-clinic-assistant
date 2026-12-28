import {
  applyDecorators, CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, Injectable,
  SetMetadata, UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import { PlatformRole, Role, Workspace } from '../../generated/prisma/enums';
import { env } from '../config/env';
import { PrismaService, type Tx } from '../db/prisma.service';
import { orgNeedsCode } from '../access-codes/codes';

export interface AuthContext {
  userId: string;
  clinicId: string;
  role: Role;
  sessionId: string;
  ip?: string;
  userAgent?: string;
  deviceHash?: string | null;
}

/** Signed-in user whose endpoint needs no clinic: the patient portal, platform admin, account calls. */
export interface UserOnlyContext {
  userId: string;
  sessionId: string;
  clinicId?: string;
  role?: Role;
  ip?: string;
  userAgent?: string;
  deviceHash?: string | null;
  workspace?: Workspace | null;
  platformRole?: PlatformRole | null;
  mfaAt?: Date | null;
  stepUpAt?: Date | null;
  /** True when the request was signed in with the browser cookie (not an API bearer token). */
  viaCookie?: boolean;
}

export interface SessionMeta { ip?: string; userAgent?: string; deviceHash?: string | null }

/** `h` marks tokens made since the session cookie got its __Host- name (see requestToken). */
interface TokenPayload { sub: string; sid: string; h?: 1 }

const MAX_HOURS = () => Number(process.env.SESSION_MAX_HOURS ?? 12);
const IDLE_MINUTES = () => Number(process.env.SESSION_IDLE_MINUTES ?? 240);
/** A sensitive action (refund, gateway keys, data export) needs a re-check this recent. */
export const STEP_UP_MINUTES = () => Number(process.env.STEP_UP_MINUTES ?? 10);
/** lastSeenAt is only written when it is this stale, to avoid a write on every request. */
const TOUCH_MS = 60_000;

export const SESSION_COOKIE = 'cs_session';
export const CSRF_COOKIE = 'cs_csrf';
export const DEVICE_COOKIE = 'cs_device';
export const CSRF_HEADER = 'x-csrf-token';

/**
 * Over HTTPS the HttpOnly cookies are named with the __Host- prefix. Browsers accept such a cookie
 * only when it is Secure, for the whole site and set by this exact address, so neither another
 * subdomain nor a plain-HTTP page can plant one. Plain names are kept for local http development.
 */
export const cookieName = (name: string) => (secureCookies() ? `__Host-${name}` : name);

export const secureCookies = () => process.env.COOKIE_SECURE === 'true' || (process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false');

/** CSRF token for a session: derived from the session id, so nothing extra is stored. */
export function csrfFor(sessionId: string): string {
  return createHmac('sha256', env.jwtSecret).update(`csrf:${sessionId}`).digest('base64url');
}

export const hashDevice = (raw: string) => createHash('sha256').update(`device:${raw}`).digest('hex');

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

/**
 * Puts the session in an HttpOnly cookie (page scripts cannot read it) and the CSRF token in a
 * readable cookie the web app echoes back in a header on every change.
 */
export function setSessionCookies(res: Response, token: string, sessionId: string) {
  const base = { sameSite: 'strict' as const, secure: secureCookies(), path: '/', maxAge: MAX_HOURS() * 3600_000 };
  res.cookie(cookieName(SESSION_COOKIE), token, { ...base, httpOnly: true });
  res.cookie(CSRF_COOKIE, csrfFor(sessionId), { ...base, httpOnly: false });
}

export function clearSessionCookies(res: Response) {
  const base = { sameSite: 'strict' as const, secure: secureCookies(), path: '/' };
  for (const name of new Set([cookieName(SESSION_COOKIE), SESSION_COOKIE])) res.clearCookie(name, { ...base, httpOnly: true });
  res.clearCookie(CSRF_COOKIE, base);
}

/** A long-lived random id for this browser, so a sign-in from a new device can be noticed. */
export function deviceHashFor(req: Request, res: Response): string {
  let raw = readCookie(req, cookieName(DEVICE_COOKIE));
  const old = raw ? undefined : readCookie(req, DEVICE_COOKIE);
  if (!raw || !/^[A-Za-z0-9_-]{20,64}$/.test(raw)) {
    // A browser known under the old cookie name keeps its id, so it does not look like a new device.
    raw = old && /^[A-Za-z0-9_-]{20,64}$/.test(old) ? old : randomBytes(24).toString('base64url');
    res.cookie(cookieName(DEVICE_COOKIE), raw, { httpOnly: true, sameSite: 'strict', secure: secureCookies(), path: '/', maxAge: 400 * 86_400_000 });
  }
  return hashDevice(raw);
}

/** How this device signed in. 'email': the code went to an email the person signed in with, so it proves no number. */
/** `sms` and `email` say where the code went. Sessions from before that was noted have `otp`. */
export type SignInMethod = 'sms' | 'otp' | 'email' | 'admin_passcode' | 'google';

export interface StartOptions {
  workspace?: Workspace | null; mfaAt?: Date | null; via?: SignInMethod;
  /** The hospital, clinic or administrator access code checked for this session, if any. */
  accessCodeId?: string | null;
}

/**
 * Starts a session (one signed-in device) and returns its token. The token only names the
 * user and session; clinic, role and workspace are read from the database on every request.
 */
export async function startSession(
  tx: Tx, userId: string, clinicId: string | null, meta: SessionMeta = {}, opts: StartOptions = {},
): Promise<{ token: string; sessionId: string }> {
  const session = await tx.session.create({
    data: {
      userId,
      clinicId,
      workspace: opts.workspace ?? (clinicId ? Workspace.CLINIC : null),
      mfaAt: opts.mfaAt ?? null,
      via: opts.via ?? null,
      accessCodeId: opts.accessCodeId ?? null,
      accessVerifiedAt: opts.accessCodeId ? new Date() : null,
      ip: meta.ip?.slice(0, 64),
      userAgent: meta.userAgent?.slice(0, 300),
      deviceHash: meta.deviceHash ?? null,
      expiresAt: new Date(Date.now() + MAX_HOURS() * 3600_000),
    },
  });
  const payload: TokenPayload = { sub: userId, sid: session.id, h: 1 };
  return { token: jwt.sign(payload, env.jwtSecret, { expiresIn: `${MAX_HOURS()}h` }), sessionId: session.id };
}

const ROLES_KEY = 'roles';
const ANY_STAFF_KEY = 'anyStaff';
const PUBLIC_KEY = 'public';
const USER_ONLY_KEY = 'userOnly';
const PLATFORM_KEY = 'platformRoles';
const WORKSPACE_KEY = 'workspace';
const STEP_UP_KEY = 'stepUp';
const PENDING_MFA_KEY = 'allowPendingMfa';

/** Restrict an endpoint to these clinic roles. Owners pass role checks, but never clinical-data checks (see access/clinical-access.ts). */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
/**
 * Any staff member of the clinic, whatever their role (e.g. the clinic's name, doctors, holidays).
 * Said out loud on purpose: a clinic endpoint with neither @Roles nor @AnyStaff is refused.
 */
export const AnyStaff = () => SetMetadata(ANY_STAFF_KEY, true);
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Endpoint needs a signed-in user but not a clinic (e.g. creating the first clinic). */
export const UserOnly = () => SetMetadata(USER_ONLY_KEY, true);
/** Patient portal: the session must have been bound to the patient workspace. */
export const PatientPortal = () => applyDecorators(SetMetadata(USER_ONLY_KEY, true), SetMetadata(WORKSPACE_KEY, Workspace.PATIENT));
/**
 * Platform staff only. The session must be in the admin workspace and have passed the
 * authenticator check; the admin's role must be one of these (SUPER passes all). Gives no clinic access.
 */
export const PlatformAdmin = (...roles: PlatformRole[]) =>
  applyDecorators(SetMetadata(USER_ONLY_KEY, true), SetMetadata(PLATFORM_KEY, roles), SetMetadata(WORKSPACE_KEY, Workspace.ADMIN));
/** Sensitive action: the session must have re-verified (OTP or authenticator) in the last few minutes. */
export const StepUp = () => SetMetadata(STEP_UP_KEY, true);

/**
 * Security settings (authenticator set-up, device and sign-in dashboards) are not part of the
 * patient/client portal. The protections themselves (OTP, an authenticator already turned on,
 * session expiry, rate limits, audit) still apply to every patient session; only the settings
 * screens and their endpoints are closed to it.
 */
export function refuseInPatientPortal(auth: { workspace?: Workspace | null }) {
  if (auth.workspace === Workspace.PATIENT) {
    throw new ForbiddenException({ message: 'Security settings are not available in the patient portal.', code: 'NOT_IN_PATIENT_PORTAL' });
  }
}
/** Usable before the authenticator check is passed (reading who you are, signing out, passing MFA). */
export const AllowPendingMfa = () => SetMetadata(PENDING_MFA_KEY, true);

/** The session token a request carries: an API bearer token, else the browser's session cookie. */
export function requestToken(req: Request): { token?: string; viaCookie: boolean } {
  const header = req.headers.authorization ?? '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : undefined;
  let cookie = bearer ? undefined : readCookie(req, cookieName(SESSION_COOKIE));
  if (!bearer && !cookie && secureCookies()) {
    // People signed in before the cookie was renamed stay signed in until that session ends (12
    // hours at most). A token made since then is refused under the old name.
    const old = readCookie(req, SESSION_COOKIE);
    const p = peekToken(old);
    if (p && !p.h) cookie = old;
  }
  return { token: bearer ?? cookie, viaCookie: !!cookie };
}

/** Reads a token's user and session if our server signed it (expired or not). Null otherwise. */
export function peekToken(token: string | undefined): TokenPayload | null {
  if (!token) return null;
  try {
    const p = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'], ignoreExpiration: true }) as TokenPayload;
    return p.sub && p.sid ? p : null;
  } catch {
    return null;
  }
}

/** True when a change made with the session cookie carries the CSRF token only our pages can read. */
export function csrfOk(req: Request, sessionId: string): boolean {
  const sent = String(req.headers[CSRF_HEADER] ?? '');
  const expected = csrfFor(sessionId);
  return sent.length === expected.length && timingSafeEqual(Buffer.from(sent), Buffer.from(expected));
}

const unauthorized = (message: string, code = 'UNAUTHENTICATED') => new UnauthorizedException({ message, code });

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly db: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const req = ctx.switchToHttp().getRequest<Request & { auth?: unknown }>();
    const { token, viaCookie: cookie } = requestToken(req);
    if (!token) throw unauthorized('Sign in first');

    let payload: TokenPayload;
    try {
      payload = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] }) as TokenPayload;
    } catch {
      throw unauthorized('Session expired, sign in again');
    }
    if (!payload.sid) throw unauthorized('Session expired, sign in again');

    // A cookie is sent by the browser automatically, so a change made with it must also carry
    // the CSRF token that only our own pages can read.
    if (cookie && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (!csrfOk(req, payload.sid)) {
        throw new ForbiddenException({ message: 'Security check failed. Reload the page and try again.', code: 'CSRF' });
      }
    }

    // The session decides the clinic and workspace; the membership decides the role. Both are
    // checked on every request, so signing out, removing staff or changing a role takes effect at once.
    const found = await this.db.system(async (tx) => {
      const session = await tx.session.findUnique({ where: { id: payload.sid } });
      const now = Date.now();
      if (
        !session || session.userId !== payload.sub || session.revokedAt ||
        session.expiresAt.getTime() < now || session.lastSeenAt.getTime() < now - IDLE_MINUTES() * 60_000
      ) return null;
      if (now - session.lastSeenAt.getTime() > TOUCH_MS) {
        await tx.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date(now) } });
      }
      const membership = session.clinicId
        ? await tx.membership.findUnique({
            where: { userId_clinicId: { userId: session.userId, clinicId: session.clinicId } },
            include: { clinic: { select: { suspendedAt: true, specialty: true, facilityType: true } } },
          })
        : null;
      const user = await tx.user.findUnique({
        where: { id: session.userId },
        select: { platformAdmin: true, platformRole: true, mfaEnabledAt: true, mobile: true },
      });
      return { session, membership: membership?.active ? membership : null, user };
    });
    if (!found || !found.user) throw unauthorized('Session expired, sign in again');
    const { session, membership, user } = found;
    const platformRole = user.platformRole ?? (user.platformAdmin ? PlatformRole.SUPER : null);
    const workspace = session.workspace ?? (session.clinicId ? Workspace.CLINIC : null);

    // Anyone with an authenticator turned on must pass it before using this session.
    if (user.mfaEnabledAt && !session.mfaAt && !this.reflector.getAllAndOverride<boolean>(PENDING_MFA_KEY, targets)) {
      throw unauthorized('Enter the code from your authenticator app', 'MFA_REQUIRED');
    }

    const wantRoles = this.reflector.getAllAndOverride<PlatformRole[] | undefined>(PLATFORM_KEY, targets);
    if (wantRoles) {
      if (!platformRole) throw new ForbiddenException('Platform admins only');
      if (workspace !== Workspace.ADMIN) throw new ForbiddenException({ message: 'Open the platform admin workspace first', code: 'WORKSPACE' });
      // Admin is reachable only through the admin passcode, for the number it is set for.
      if (session.via !== 'admin_passcode' || !env.adminPasscodeHash || user.mobile !== env.adminPasscodeMobile) {
        throw new ForbiddenException({ message: 'Platform admin is opened with the admin passcode only.', code: 'ADMIN_PASSCODE_ONLY' });
      }
      if (!user.mfaEnabledAt) throw new ForbiddenException({ message: 'Platform admins must set up an authenticator app first', code: 'MFA_ENROLMENT_REQUIRED' });
      if (!session.mfaAt) throw unauthorized('Enter the code from your authenticator app', 'MFA_REQUIRED');
      // And the administrator's own access code, checked at this session's sign-in.
      if (!session.accessVerifiedAt) {
        throw new ForbiddenException({ message: 'Platform admin needs your administrator access code. Sign in again at the administrator page.', code: 'ADMIN_ACCESS_CODE_REQUIRED' });
      }
      if (wantRoles.length && platformRole !== PlatformRole.SUPER && !wantRoles.includes(platformRole)) {
        throw new ForbiddenException('Your admin role cannot do this');
      }
    }
    // A hospital or clinic workspace is usable only by a session that proved the organisation's
    // access code. Sessions from before access codes, or opened any other way, must sign in again.
    if (workspace === Workspace.CLINIC && membership && orgNeedsCode(membership.clinic) && !session.accessVerifiedAt) {
      throw unauthorized('Sign in again with your organisation access code.', 'ACCESS_CODE_REQUIRED');
    }
    const wantWorkspace = this.reflector.getAllAndOverride<Workspace | undefined>(WORKSPACE_KEY, targets);
    if (wantWorkspace && workspace !== wantWorkspace) {
      throw new ForbiddenException({ message: 'This page belongs to another portal. Switch portal first.', code: 'WORKSPACE' });
    }
    // Checked after the role checks, so a role that may never do this gets a plain refusal.
    const assertStepUp = () => {
      if (!this.reflector.getAllAndOverride<boolean>(STEP_UP_KEY, targets)) return;
      const fresh = session.stepUpAt && session.stepUpAt.getTime() > Date.now() - STEP_UP_MINUTES() * 60_000;
      if (!fresh) throw new ForbiddenException({ message: 'Confirm it is you to continue', code: 'STEP_UP_REQUIRED' });
    };

    const common = {
      userId: session.userId, sessionId: session.id, ip: req.ip,
      userAgent: req.headers['user-agent'], deviceHash: session.deviceHash,
    };
    if (this.reflector.getAllAndOverride<boolean>(USER_ONLY_KEY, targets)) {
      assertStepUp();
      req.auth = {
        ...common,
        clinicId: membership?.clinicId, role: membership?.role,
        workspace, platformRole, mfaAt: session.mfaAt, stepUpAt: session.stepUpAt, viaCookie: !!cookie,
      } satisfies UserOnlyContext;
      return true;
    }
    if (!session.clinicId || workspace !== Workspace.CLINIC) throw new ForbiddenException('Pick a clinic first');
    if (!membership) throw unauthorized('You no longer have access to this clinic');
    if (membership.clinic.suspendedAt) throw new ForbiddenException("This clinic's account is paused. Please contact support.");

    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, targets);
    if (!roles && !this.reflector.getAllAndOverride<boolean>(ANY_STAFF_KEY, targets)) {
      throw new ForbiddenException('This action has no access rule, so it is closed.');
    }
    if (roles && membership.role !== Role.OWNER && !roles.includes(membership.role)) {
      throw new ForbiddenException('Your role cannot do this');
    }
    assertStepUp();
    req.auth = { ...common, clinicId: membership.clinicId, role: membership.role } satisfies AuthContext;
    return true;
  }
}

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest<{ auth: AuthContext }>().auth;
});
