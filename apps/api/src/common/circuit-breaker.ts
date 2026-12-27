import { Logger, ServiceUnavailableException } from '@nestjs/common';

/** The outside service has been failing, so this call was not made at all. */
export class CircuitOpenError extends ServiceUnavailableException {
  constructor(readonly service: string) {
    super(`${service} is not responding right now. Please try again in a minute.`);
  }
}

const FAILURES = 5;
const WINDOW_MS = 60_000;
const OPEN_MS = 30_000;

/**
 * Stops calling an outside service that keeps failing. After 5 failures in a row within a minute
 * calls fail at once for 30 seconds, instead of each one tying up a request until it times out.
 * Then one trial call goes through: if it works the service is used again, if not it waits again.
 *
 * Each server keeps its own state: it is a guess about the service, and every server finds out
 * for itself within a few calls.
 */
export class CircuitBreaker {
  private readonly log = new Logger('CircuitBreaker');
  private failures = 0;
  private firstFailureAt = 0;
  private openUntil = 0;
  private trial = false;

  constructor(readonly service: string, private readonly now: () => number = Date.now) {}

  get open() {
    return this.openUntil > 0 && (this.trial || this.now() < this.openUntil);
  }

  /**
   * Runs the call. `isFailure` says whether a result or error means the service itself is in
   * trouble; a refusal of this one request (wrong number, bad key) is not.
   */
  async run<T>(call: () => Promise<T>, isFailure: (r: { value?: T; error?: unknown }) => boolean = (r) => r.error !== undefined): Promise<T> {
    if (this.open) throw new CircuitOpenError(this.service);
    const trial = this.openUntil > 0;
    if (trial) this.trial = true;
    try {
      const value = await call();
      this.record(isFailure({ value }));
      return value;
    } catch (error) {
      this.record(isFailure({ error }));
      throw error;
    } finally {
      if (trial) this.trial = false;
    }
  }

  /** For fetch: no answer, or a 5xx answer, is a failure. */
  fetch(call: () => Promise<Response>): Promise<Response> {
    return this.run(call, (r) => r.error !== undefined || (r.value?.status ?? 0) >= 500);
  }

  private record(failed: boolean) {
    const now = this.now();
    if (!failed) {
      if (this.openUntil) this.log.log(`${this.service} is answering again`);
      this.failures = 0;
      this.openUntil = 0;
      return;
    }
    if (!this.failures || now - this.firstFailureAt > WINDOW_MS) {
      this.failures = 0;
      this.firstFailureAt = now;
    }
    this.failures++;
    if (this.openUntil || this.failures >= FAILURES) {
      this.openUntil = now + OPEN_MS;
      this.log.error(`${this.service} keeps failing; not calling it for ${OPEN_MS / 1000} seconds`);
    }
  }
}

const breakers = new Map<string, CircuitBreaker>();

/** The one breaker for a service in this server. */
export function circuit(service: string): CircuitBreaker {
  let b = breakers.get(service);
  if (!b) breakers.set(service, (b = new CircuitBreaker(service)));
  return b;
}

/** For tests. */
export function resetCircuits() {
  breakers.clear();
}
