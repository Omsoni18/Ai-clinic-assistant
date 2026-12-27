import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { env } from '../config/env';
import { PrismaService } from '../db/prisma.service';

/**
 * Fixed-window counters kept in Postgres, so limits hold across restarts and API instances.
 * Keys are never raw phone numbers or codes: callers pass hashed or namespaced keys.
 */
@Injectable()
export class RateLimitService {
  constructor(private readonly db: PrismaService) {}

  /** Adds one to the counter and returns the new count in the current window. */
  async hit(key: string, windowMs: number): Promise<number> {
    const rows = await this.db.system((tx) => tx.$queryRaw<{ count: number }[]>`
      INSERT INTO rate_limits (key, window_start, count) VALUES (${key}, now(), 1)
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN rate_limits.window_start < now() - make_interval(secs => ${windowMs / 1000}) THEN 1 ELSE rate_limits.count + 1 END,
        window_start = CASE WHEN rate_limits.window_start < now() - make_interval(secs => ${windowMs / 1000}) THEN now() ELSE rate_limits.window_start END
      RETURNING count`);
    // Now and then, drop counters whose window is long over, so the table stays small. The sign-in
    // lock can be set longer than two days, and its counters must outlive it.
    if (Math.random() < 0.005) {
      await this.db.system((tx) => tx.$executeRaw`DELETE FROM rate_limits WHERE window_start < now() - make_interval(mins => ${Math.max(2 * 1440, 2 * env.otpLockMinutes)}::int)`).catch(() => undefined);
    }
    return Number(rows[0].count);
  }

  /** Current count in the window, without adding to it. */
  async peek(key: string, windowMs: number): Promise<number> {
    const rows = await this.db.system((tx) => tx.$queryRaw<{ count: number }[]>`
      SELECT count FROM rate_limits WHERE key = ${key} AND window_start >= now() - make_interval(secs => ${windowMs / 1000})`);
    return rows.length ? Number(rows[0].count) : 0;
  }

  async reset(key: string) {
    await this.db.system((tx) => tx.$executeRaw`DELETE FROM rate_limits WHERE key = ${key}`);
  }

  /** Throws 429 once more than `limit` hits land in the window. */
  async enforce(key: string, limit: number, windowMs: number, message = 'Too many attempts. Please wait and try again.') {
    const n = await this.hit(key, windowMs);
    if (n > limit) throw new HttpException({ message, code: 'RATE_LIMITED' }, HttpStatus.TOO_MANY_REQUESTS);
    return n;
  }
}
