import {
  CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, Injectable,
  SetMetadata, UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import jwt from 'jsonwebtoken';
import type { Request } from 'express';
import { Role } from '../../generated/prisma/enums';
import { env } from '../config/env';

export interface AuthContext {
  userId: string;
  clinicId: string;
  role: Role;
  ip?: string;
}

/** Token for a signed-in user who has not picked (or created) a clinic yet. */
export interface UserOnlyContext {
  userId: string;
  clinicId?: string;
  role?: Role;
}

interface TokenPayload { sub: string; clinicId?: string; role?: Role }

export function signToken(userId: string, clinicId?: string, role?: Role): string {
  const payload: TokenPayload = { sub: userId, clinicId, role };
  return jwt.sign(payload, env.jwtSecret, { expiresIn: '12h' });
}

const ROLES_KEY = 'roles';
const PUBLIC_KEY = 'public';
const USER_ONLY_KEY = 'userOnly';

/** Restrict an endpoint to these roles. Owners always pass. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Endpoint needs a signed-in user but not a clinic (e.g. creating the first clinic). */
export const UserOnly = () => SetMetadata(USER_ONLY_KEY, true);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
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

    if (this.reflector.getAllAndOverride<boolean>(USER_ONLY_KEY, targets)) {
      req.auth = { userId: payload.sub, clinicId: payload.clinicId, role: payload.role } satisfies UserOnlyContext;
      return true;
    }
    if (!payload.clinicId || !payload.role) throw new ForbiddenException('Pick a clinic first');

    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, targets);
    if (roles && payload.role !== Role.OWNER && !roles.includes(payload.role)) {
      throw new ForbiddenException('Your role cannot do this');
    }
    req.auth = { userId: payload.sub, clinicId: payload.clinicId, role: payload.role, ip: req.ip } satisfies AuthContext;
    return true;
  }
}

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest<{ auth: AuthContext }>().auth;
});
