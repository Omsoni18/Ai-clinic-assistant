import { afterEach, describe, expect, it } from 'vitest';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { JsonLogger } from '../src/observability/json-logger';
import { LatencyStats, SLICE_MS } from '../src/observability/latency';
import { LatencyMonitor } from '../src/observability/latency-monitor';
import { requestContext } from '../src/observability/request-context';
import { scrub } from '../src/observability/scrub';
import { inSpan, privateExporter } from '../src/observability/tracing';

describe('scrub', () => {
  it.each([
    ['WhatsApp to 919876543210 failed', 'WhatsApp to [number] failed'],
    ['call +91 98765 43210 now', 'call [number] now'],
    ['mail amit.joshi@example.com bounced', 'mail [email] bounced'],
    ['Authorization: Bearer abc.def-123', 'Authorization: Bearer [hidden]'],
    ['GET /x?authkey=S3CRET&y=1', 'GET /x?authkey=[hidden]&y=1'],
    ['connect postgresql://clinic_app:pw@db:5432/x', 'connect postgresql://[hidden]@db:5432/x'],
    ['Key (name, city)=(Amit Joshi, Vadodara) already exists.', 'Key (name, city)=([hidden]) already exists.'],
    ['Failing row contains (1, Amit Joshi, 34).', 'Failing row contains ([hidden]).'],
  ])('%s', (from, to) => expect(scrub(from)).toBe(to));

  it('hides text quoted by a JSON error, as thrown by the running Node version', () => {
    for (const text of ['Amit Joshi has diabetes', 'Amit', '{"a":1, "b": Amit Joshi has diabetes and more text after it}']) {
      let msg = '';
      try { JSON.parse(text); } catch (e) { msg = (e as Error).message; }
      expect(msg).toContain('Amit');
      expect(scrub(msg)).not.toContain('Amit');
    }
  });

  it('keeps record ids and times, which are needed to find a problem', () => {
    const s = 'Prescription 3f2b8c1e-1234-4567-8901-123456789012 failed after 4500 ms';
    expect(scrub(s)).toBe(s);
  });
});

describe('JsonLogger', () => {
  const lines: string[] = [];
  const log = new JsonLogger((l) => lines.push(l));
  afterEach(() => { lines.length = 0; });

  it('writes one JSON object per line with the request id', () => {
    requestContext.run({ requestId: 'r-1' }, () => log.error('Send to 9876543210 failed\nsecond line', 'WhatsAppSender'));
    expect(lines).toHaveLength(1);
    expect(lines[0].trimEnd()).not.toContain('\n');
    expect(JSON.parse(lines[0])).toMatchObject({ level: 'error', context: 'WhatsAppSender', requestId: 'r-1', message: 'Send to [number] failed\nsecond line' });
  });

  it('keeps the stack of an error, cleaned as well', () => {
    const e = new Error('No row for amit@example.com');
    log.error(e.message, e.stack, 'ExceptionsHandler');
    const line = JSON.parse(lines[0]);
    expect(line.context).toBe('ExceptionsHandler');
    expect(line.stack).toContain('observability.spec');
    expect(lines[0]).not.toContain('amit@');
  });

  it('leaves out the line per route Nest prints at start-up', () => {
    log.log('Mapped {/patients, GET} route', 'RouterExplorer');
    expect(lines).toHaveLength(0);
  });
});

describe('LatencyStats', () => {
  const now = 1_800_000_000_000;

  it('reads p95 within 10% and ranks routes slowest first', () => {
    const s = new LatencyStats();
    for (let i = 1; i <= 100; i++) s.record('GET', '/patients/:id', 200, i * 10, now);
    s.record('GET', '/directory', 200, 5, now);
    const { overall, routes } = s.report(now - 3600_000, now);
    expect(overall.count).toBe(101);
    expect(routes[0].route).toBe('GET /patients/:id');
    expect(routes[0].p95).toBeGreaterThanOrEqual(950);
    expect(routes[0].p95).toBeLessThanOrEqual(1000);
    expect(Math.abs(routes[0].p50 - 500)).toBeLessThanOrEqual(50);
  });

  it('counts server errors, not refusals, and forgets after 24 hours', () => {
    const s = new LatencyStats();
    s.record('GET', '/a', 500, 10, now);
    s.record('GET', '/a', 403, 10, now);
    expect(s.report(now - 1000, now).overall).toMatchObject({ count: 2, errors: 1 });
    for (let i = 1; i <= 144; i++) s.record('GET', '/b', 200, 10, now + i * SLICE_MS);
    expect(s.report(0, now + 145 * SLICE_MS).routes.map((r) => r.route)).toEqual(['GET /b']);
  });

  it('warns only when enough requests were slow', () => {
    const slow = new LatencyStats();
    for (let i = 0; i < 25; i++) slow.record('GET', '/a', 200, 5000, now);
    const few = new LatencyStats();
    few.record('GET', '/a', 200, 5000, now);
    const m = new LatencyMonitor();
    expect(m.check(slow, now)).toBe('slow');
    expect(m.check(few, now)).toBe('ok');
    expect(m.check(new LatencyStats(), now)).toBe('quiet');
  });
});

describe('tracing', () => {
  it('sends only allow-listed attributes: no addresses, messages or events', async () => {
    const memory = new InMemorySpanExporter();
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: privateExporter(memory) })] });
    trace.setGlobalTracerProvider(provider);
    try {
      await expect(inSpan('db.transaction', { 'app.db.scope': 'tenant' }, async () => { throw new TypeError('Amit Joshi 9876543210'); })).rejects.toThrow();
      const span = provider.getTracer('t').startSpan('GET');
      span.setAttributes({ 'url.full': 'https://sms.example/otp?mobile=919876543210', 'server.address': 'sms.example' });
      span.recordException(new Error('for Amit Joshi'));
      span.setStatus({ code: 2, message: 'Amit Joshi' });
      span.end();
      await provider.forceFlush();
      const [db, call] = memory.getFinishedSpans();
      expect(db.attributes).toEqual({ 'app.db.scope': 'tenant', 'error.type': 'TypeError' });
      expect(call.attributes).toEqual({ 'server.address': 'sms.example' });
      expect(call.events).toEqual([]);
      expect(call.status).toEqual({ code: 2 });
      expect(call.name).toBe('GET');
      expect(call.spanContext().traceId).toMatch(/^[0-9a-f]{32}$/);
    } finally {
      trace.disable();
    }
  });
});
