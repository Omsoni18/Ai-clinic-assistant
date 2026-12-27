import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { appLogger, events } from './json-logger';
import { latency, SLICE_MS, type LatencyStats } from './latency';

/** p95 above this is worth a warning. */
export const p95TargetMs = () => {
  const n = Number(process.env.P95_TARGET_MS);
  return Number.isFinite(n) && n > 0 ? n : 1500;
};
/** Fewer answers than this in ten minutes say nothing about speed. */
const ENOUGH = 20;

/**
 * Every ten minutes writes one log line with the p95 answer time of the last ten, as a warning
 * when it is over the target, with the slowest route. The admin page shows the same figures.
 */
@Injectable()
export class LatencyMonitor implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;

  onModuleInit() {
    this.timer = setInterval(() => this.check(), SLICE_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  check(stats: LatencyStats = latency, now = Date.now()): 'quiet' | 'ok' | 'slow' {
    const { overall, routes } = stats.report(now - SLICE_MS, now);
    if (!overall.count) return 'quiet';
    const slow = overall.count >= ENOUGH && overall.p95 > p95TargetMs();
    const fields = { count: overall.count, errors: overall.errors, p50: overall.p50, p95: overall.p95, p99: overall.p99, targetMs: p95TargetMs(), slowestRoute: routes[0].route, slowestP95: routes[0].p95 };
    if (slow) events.event('warn', 'Latency', 'p95 above target', fields);
    else appLogger().log(`p95 ${overall.p95} ms over ${overall.count} requests, ${overall.errors} errors`, 'Latency');
    return slow ? 'slow' : 'ok';
  }

  /** Figures for the platform admin's Reliability tab. */
  report(hours: number, now = Date.now()) {
    const { overall, routes } = latency.report(now - hours * 3600_000, now);
    return { hours, targetMs: p95TargetMs(), since: new Date(now - process.uptime() * 1000).toISOString(), overall, routes: routes.slice(0, 10) };
  }
}
