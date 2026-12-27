import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { closeRedis, redis } from './redis';

const PREFIX = 'clinic:cache:';
/** Entries kept in this server's own memory when there is no Redis. */
const MAX_LOCAL = 2000;

/**
 * Short-lived copies of answers that are slow to work out and the same for everyone. Kept in
 * Redis when REDIS_URL is set (shared by every server), otherwise in this server's memory.
 *
 * Only public or shared data belongs here (when a doctor is next free, the drug list). Patient
 * records, sessions and permissions are always read from the database.
 */
@Injectable()
export class CacheService implements OnModuleDestroy {
  private readonly local = new Map<string, { json: string; until: number }>();

  /** The copies that exist, in the order asked. Null for one that is missing, expired or unreadable. */
  async getMany<T>(keys: string[]): Promise<(T | null)[]> {
    if (!keys.length) return [];
    const r = redis();
    if (r) {
      const found = await r.mget(keys.map((k) => PREFIX + k)).catch(() => null);
      return keys.map((_, i) => parse<T>(found?.[i]));
    }
    const now = Date.now();
    return keys.map((k) => {
      const hit = this.local.get(k);
      return hit && hit.until > now ? parse<T>(hit.json) : null;
    });
  }

  async setMany(entries: [key: string, value: unknown][], seconds: number): Promise<void> {
    if (!entries.length) return;
    const r = redis();
    if (r) {
      const p = r.pipeline();
      for (const [k, v] of entries) p.set(PREFIX + k, JSON.stringify(v), 'EX', seconds);
      await p.exec().catch(() => undefined);
      return;
    }
    const until = Date.now() + seconds * 1000;
    for (const [k, v] of entries) {
      this.local.delete(k); // re-added at the end, so the oldest entries are the first to go
      this.local.set(k, { json: JSON.stringify(v), until });
    }
    for (const k of this.local.keys()) {
      if (this.local.size <= MAX_LOCAL) break;
      this.local.delete(k);
    }
  }

  async remember<T>(key: string, seconds: number, load: () => Promise<T>): Promise<T> {
    const [hit] = await this.getMany<T>([key]);
    if (hit !== null) return hit;
    const value = await load();
    await this.setMany([[key, value]], seconds);
    return value;
  }

  async forget(...keys: string[]): Promise<void> {
    for (const k of keys) this.local.delete(k);
    if (keys.length) await redis()?.del(keys.map((k) => PREFIX + k)).catch(() => undefined);
  }

  onModuleDestroy() {
    closeRedis();
  }
}

function parse<T>(json: string | null | undefined): T | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}
