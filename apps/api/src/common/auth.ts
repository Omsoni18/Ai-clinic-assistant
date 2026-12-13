import {
  applyDecorators, CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, Injectable,
  SetMetadata, UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import jwt from 'jsonwebtoken';
import type { Request } from 'express';
import { Role } from '../../generated/prisma/enums';
import { env } from '../config/env';
import { PrismaService, type Tx } from '../db/prisma.service';

export interface AuthContext {
  userId: string;
  clinicId: string;
  role: Role;
  sessionId: string;
  ip?: string;
}

/** Token for a signed-in user who has not picked (or created) a clinic yet. */
export interface UserOnlyContext {
  userId: string;
  sessionId: string;
  clinicId?: string;
  role?: Role;
  ip?: string;
}

export interface SessionMeta { ip?: string; userAgent?: string }

interface TokenPayload { sub: string; sid: string }

const MAX_HOURS = () => Number(process.env.SESSION_MAX_HOURS ?? 12);
const IDLE_MINUTES = () => Number(process.env.SESSION_IDLE_MINUTES ?? 240);
/** lastSeenAt is only written when it is this stale, to avoid a write on every request. */
const TOUCH_MS = 60_000;

/**
 * Starts a session (one signed-in device) and returns its token. The token only names the
 * user and session; clinic and role are read from the database on every request.
 */
export async function startSession(tx: Tx, userId: string, clinicId: string | null, meta: SessionMeta = {}): Promise<string> {
  const session = await tx.session.create({
    data: {
      userId,
      clinicId,
      ip: meta.ip?.slice(0, 64),
      userAgent: meta.userAgent?.slice(0, 300),
      expiresAt: new Date(Date.now() + MAX_HOURS() * 3600_000),
    },
  });
  const payload: TokenPayload = { sub: userId, sid: session.id };
  return jwt.sign(payload, env.jwtSecret, { expiresIn: `${MAX_HOURS()}h` });
}

const ROLES_KEY = 'roles';
const PUBLIC_KEY = 'public';
const USER_ONLY_KEY = 'userOnly';
const PLATFORM_KEY = 'platformAdmin';

/** Restrict an endpoint to these roles. Owners always pass. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Endpoint needs a signed-in user but not a clinic (e.g. creating the first clinic). */
export const UserOnly = () => SetMetadata(USER_ONLY_KEY, true);
/** Platform staff only (users.platform_admin). Needs no clinic and gives no clinic access. */
export const PlatformAdmin = () => applyDecorators(SetMetadata(USER_ONLY_KEY, true), SetMetadata(PLATFORM_KEY, true));

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly db: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const req = ctx.switchToHttp().getRequest<Request & { auth?: unknown }>();
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (!token) throw new UnauthorizedException('Sign in first');

    let payload: TokenPayload;
    try {
      payload = jwt.verify(token, env.jwtSecret) as TokenPayload;
    } catch {
      throw new UnauthorizedException('Session expired, sign in again');
    }
    if (!payload.sid) throw new UnauthorizedException('Session expired, sign in again');

    // The session decides the clinic; the membership decides the role. Both are checked on
    // every request, so signing out, removing staff or changing a role takes effect at once.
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
            include: { clinic: { select: { suspendedAt: true } } },
          })
        : null;
      const user = await tx.user.findUnique({ where: { id: session.userId }, select: { platformAdmin: true } });
      return { session, membership: membership?.active ? membership : null, platformAdmin: !!user?.platformAdmin };
    });
    if (!found) throw new UnauthorizedException('Session expired, sign in again');
    const { session, membership, platformAdmin } = found;

    if (this.reflector.getAllAndOverride<boolean>(PLATFORM_KEY, targets) && !platformAdmin) {
      throw new ForbiddenException('Platform admins only');
    }
    if (this.reflector.getAllAndOverride<boolean>(USER_ONLY_KEY, targets)) {
      req.auth = {
        userId: session.userId, sessionId: session.id,
        clinicId: membership?.clinicId, role: membership?.role, ip: req.ip,
      } satisfies UserOnlyContext;
      return true;
    }
    if (!session.clinicId) throw new ForbiddenException('Pick a clinic first');
    if (!membership) throw new UnauthorizedException('You no longer have access to this clinic');
    if (membership.clinic.suspendedAt) throw new ForbiddenException("This clinic's account is paused. Please contact support.");

    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, targets);
    if (roles && membership.role !== Role.OWNER && !roles.includes(membership.role)) {
      throw new ForbiddenException('Your role cannot do this');
    }
    req.auth = {
      userId: session.userId, clinicId: membership.clinicId, role: membership.role, sessionId: session.id, ip: req.ip,
    } satisfies AuthContext;
    return true;
  }
}

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest<{ auth: AuthContext }>().auth;
});
