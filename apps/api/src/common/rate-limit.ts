import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Small fixed-window limiter for public endpoints (directory search, website assistant,
 * booking). Kept in memory per API instance: enough to stop scraping and spam from one
 * address; the login limits that must hold across instances live in the database.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();
let lastSweep = 0;

export function rateLimit(key: string, limit: number, windowMs: number, now = Date.now()): void {
  if (now - lastSweep > 60_000) {
    for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
    lastSweep = now;
  }
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  b.count++;
  if (b.count > limit) {
    throw new HttpException({ message: 'Too many requests. Please wait a minute and try again.', retryAfterSeconds: Math.ceil((b.resetAt - now) / 1000) }, HttpStatus.TOO_MANY_REQUESTS);
  }
}

/** For tests. */
export function resetRateLimits() {
  buckets.clear();
}
