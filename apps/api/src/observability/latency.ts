/**
 * How long the API takes to answer, kept in memory for the last 24 hours in 10-minute slices.
 *
 * Each slice counts answers per route in logarithmic time buckets, so memory stays small however
 * busy the app is; a percentile read from them is at most 10% above the true value. Only the
 * route pattern is kept (`/patients/:id`), never the address, which can hold ids or search words.
 */
export const SLICE_MS = 10 * 60_000;
const SLICES = 144;
const GROWTH = 1.1;
const BUCKETS = 128;

export interface Summary { count: number; errors: number; p50: number; p95: number; p99: number }
interface Hist { counts: Uint32Array; total: number; errors: number; max: number }
type Slice = { start: number; routes: Map<string, Hist> };

const newHist = (): Hist => ({ counts: new Uint32Array(BUCKETS), total: 0, errors: 0, max: 0 });
const bucketOf = (ms: number) => Math.min(BUCKETS - 1, Math.max(0, Math.ceil(Math.log(Math.max(ms, 1)) / Math.log(GROWTH))));

function percentile(h: Hist, p: number): number {
  if (!h.total) return 0;
  const rank = Math.ceil(h.total * p);
  let seen = 0;
  for (let i = 0; i < BUCKETS; i++) {
    seen += h.counts[i];
    if (seen >= rank) return Math.round(Math.min(GROWTH ** i, h.max));
  }
  return Math.round(h.max);
}

const summary = (h: Hist): Summary => ({ count: h.total, errors: h.errors, p50: percentile(h, 0.5), p95: percentile(h, 0.95), p99: percentile(h, 0.99) });

function add(into: Hist, h: Hist) {
  for (let i = 0; i < BUCKETS; i++) into.counts[i] += h.counts[i];
  into.total += h.total;
  into.errors += h.errors;
  into.max = Math.max(into.max, h.max);
}

export class LatencyStats {
  private slices: Slice[] = [];

  /** `status` 500 and above counts as an error. */
  record(method: string, route: string, status: number, ms: number, now = Date.now()) {
    const start = Math.floor(now / SLICE_MS) * SLICE_MS;
    let slice = this.slices[this.slices.length - 1];
    if (!slice || slice.start !== start) {
      slice = { start, routes: new Map() };
      this.slices.push(slice);
      if (this.slices.length > SLICES) this.slices.shift();
    }
    const key = `${method} ${route}`;
    let h = slice.routes.get(key);
    if (!h) slice.routes.set(key, (h = newHist()));
    h.counts[bucketOf(ms)]++;
    h.total++;
    h.max = Math.max(h.max, ms);
    if (status >= 500) h.errors++;
  }

  /** Everything between two times (by slice), all routes together and each on its own, slowest first. */
  report(from: number, to = Date.now()): { overall: Summary; routes: (Summary & { route: string })[] } {
    const all = newHist();
    const byRoute = new Map<string, Hist>();
    for (const s of this.slices) {
      if (s.start + SLICE_MS <= from || s.start > to) continue;
      for (const [route, h] of s.routes) {
        add(all, h);
        let r = byRoute.get(route);
        if (!r) byRoute.set(route, (r = newHist()));
        add(r, h);
      }
    }
    const routes = [...byRoute].map(([route, h]) => ({ route, ...summary(h) })).sort((a, b) => b.p95 - a.p95);
    return { overall: summary(all), routes };
  }
}

export const latency = new LatencyStats();
