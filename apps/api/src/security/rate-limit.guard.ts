import { type CanActivate, type ExecutionContext, HttpException, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { RateLimitService } from './rate-limit.service';

interface Limit { name: string; limit: number; windowMs: number }
const KEY = 'rateLimit';
export const MINUTE = 60_000;

/**
 * A tighter limit for one costly action (AI calls, uploads, messages, exports), on top of the
 * API-wide ceiling. Counted per signed-in person, or per address on public endpoints. The counter
 * is in Postgres, so it holds across restarts and however many servers are running.
 */
export const RateLimit = (name: string, limit: number, windowMs: number) => SetMetadata(KEY, { name, limit, windowMs } satisfies Limit);

/** Runs after AuthGuard, so a refused request never uses up anyone's allowance. */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly limits: RateLimitService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.get<Limit | undefined>(KEY, ctx.getHandler());
    if (!rule) return true;
    const req = ctx.switchToHttp().getRequest<Request & { auth?: { userId: string } }>();
    const who = req.auth ? `u:${req.auth.userId}` : `ip:${req.ip ?? 'unknown'}`;
    try {
      await this.limits.enforce(`act:${rule.name}:${who}`, rule.limit, rule.windowMs, 'You have done this many times in a short while. Please wait a few minutes and try again.');
    } catch (e) {
      if (e instanceof HttpException && e.getStatus() === 429) {
        ctx.switchToHttp().getResponse<Response>().setHeader('Retry-After', String(Math.ceil(rule.windowMs / 1000)));
      }
      throw e;
    }
    return true;
  }
}
