import { Logger } from '@nestjs/common';
import Redis from 'ioredis';

const log = new Logger('Redis');
let client: Redis | null | undefined;
let lastLogged = 0;

/**
 * The one Redis connection of this server, or null when REDIS_URL is not set. Redis only ever
 * holds copies and counters, so losing it must never break a request: commands fail at once while
 * it is unreachable (no queue, short timeout) and every caller has to carry on without it.
 */
export function redis(): Redis | null {
  if (client !== undefined) return client;
  const url = (process.env.REDIS_URL ?? '').trim();
  if (!url) return (client = null);
  client = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    connectTimeout: 3000,
    commandTimeout: 500,
    retryStrategy: (times) => Math.min(times * 500, 15_000),
  });
  client.on('ready', () => log.log('Connected'));
  client.on('error', (e) => {
    if (Date.now() - lastLogged < 60_000) return; // it retries every few seconds: one line a minute is enough
    lastLogged = Date.now();
    log.warn(`Not reachable, working without it: ${e.message}`);
  });
  return client;
}

export function closeRedis() {
  client?.disconnect();
  client = undefined;
}
