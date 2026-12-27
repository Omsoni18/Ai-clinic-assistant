import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { events, jsonLogs } from './json-logger';
import { latency } from './latency';
import { requestContext } from './request-context';

/** The pattern a request matched, such as /patients/:id. Unknown addresses are lumped together. */
const routeOf = (req: Request): string => {
  const p = (req.route as { path?: unknown } | undefined)?.path;
  return typeof p === 'string' ? p : 'unmatched';
};

/** An answer that never comes is ended with a 503 after this long, so the caller is not left hanging. */
const answerTimeoutMs = () => {
  const n = Number(process.env.REQUEST_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 120_000;
};

/**
 * Runs first on every request: gives it an id (also sent back as X-Request-Id), times it, logs
 * one line when it is done and opens a trace span. The address, query, body, user and IP are left
 * out on purpose, because they can identify a patient.
 */
export function observeRequests(req: Request, res: Response, next: NextFunction) {
  const requestId = randomUUID();
  res.setHeader('X-Request-Id', requestId);
  // The uptime check calls this every few minutes; it would only hide the real figures.
  const isHealth = req.path === '/health';
  const started = process.hrtime.bigint();
  const span = isHealth ? undefined : trace.getTracer('clinic-api').startSpan('request', { kind: SpanKind.SERVER });

  const timer = setTimeout(() => {
    if (res.headersSent) return;
    res.status(503).json({ statusCode: 503, message: 'This took too long. Please try again.' });
  }, answerTimeoutMs());
  timer.unref();

  let done = false;
  const finish = (closedEarly: boolean) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const route = routeOf(req);
    // 499: the browser went away before the answer (its own timeout, or the page was closed).
    const status = closedEarly ? 499 : res.statusCode;
    if (span) {
      span.updateName(`${req.method} ${route}`);
      span.setAttributes({ 'http.request.method': req.method, 'http.route': route, 'http.response.status_code': status, 'app.request_id': requestId });
      if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    }
    if (!isHealth) latency.record(req.method, route, status, ms);
    if (jsonLogs() && (!isHealth || status >= 500)) {
      requestContext.run({ requestId }, () =>
        events.event(status >= 500 ? 'error' : 'info', 'Request', 'request', { method: req.method, route, status, ms: Math.round(ms) }));
    }
  };
  res.on('finish', () => finish(false));
  res.on('close', () => finish(!res.writableFinished));

  const ctx = span ? trace.setSpan(context.active(), span) : context.active();
  context.with(ctx, () => requestContext.run({ requestId }, next));
}
