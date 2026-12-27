import { HttpException, HttpStatus, Logger } from '@nestjs/common';

/**
 * Small fixed-window limiter for the API-wide ceiling and public endpoints (directory search,
 * website assistant, booking): enough to stop scraping and spam from one address.
 *
 * Counters live in this server's memory by default. With several servers, plug in a shared store
 * (setCounterStore) so a limit means the same however many are running. Sign-in and other costly
 * actions are counted in Postgres instead (security/rate-limit.service.ts).
 */
export interface CounterStore {
  /** Adds one to the counter; returns the count in the current window and when that window ends. */
  hit(key: string, windowMs: number): Promise<{ count: number; resetInMs: number }>;
}

const buckets = new Map<string, { count: number; resetAt: number }>();
let lastSweep = 0;

const memory: CounterStore = {
  async hit(key, windowMs) {
    const now = Date.now();
    if (now - lastSweep > 60_000) {
      for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
      lastSweep = now;
    }
    let b = buckets.get(key);
    if (!b || b.resetAt <= now) buckets.set(key, (b = { count: 0, resetAt: now + windowMs }));
    b.count++;
    return { count: b.count, resetInMs: b.resetAt - now };
  },
};

let store: CounterStore = memory;
let lastWarning = 0;

/** Use a store shared by all servers; null goes back to this server's memory. */
export function setCounterStore(shared: CounterStore | null) {
  store = shared ?? memory;
}

export async function rateLimit(key: string, limit: number, windowMs: number): Promise<void> {
  let r: { count: number; resetInMs: number };
  try {
    r = await store.hit(key, windowMs);
  } catch (e) {
    // The shared store is down: keep serving, and keep limiting, with this server's own count.
    if (Date.now() - lastWarning > 60_000) {
      lastWarning = Date.now();
      new Logger('RateLimit').warn(`Shared counters unavailable, using memory: ${(e as Error).message}`);
    }
    r = await memory.hit(key, windowMs);
  }
  if (r.count > limit) {
    throw new HttpException(
      { message: 'Too many requests. Please wait a minute and try again.', retryAfterSeconds: Math.max(1, Math.ceil(r.resetInMs / 1000)) },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

/** For tests. */
export function resetRateLimits() {
  buckets.clear();
}

/** The one Redis command this needs, so any client works (the app's is src/cache/redis.ts). */
export interface RedisLike { eval(script: string, keys: number, ...args: (string | number)[]): Promise<unknown> }

/** Counters in Redis, shared by all servers. Count and expiry are set in one step. */
export function redisCounterStore(client: RedisLike): CounterStore {
  const script = `local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {n, redis.call('PTTL', KEYS[1])}`;
  return {
    async hit(key, windowMs) {
      const [count, ttl] = (await client.eval(script, 1, `rl:${key}`, windowMs)) as [number, number];
      return { count: Number(count), resetInMs: Math.max(0, Number(ttl)) };
    },
  };
}
