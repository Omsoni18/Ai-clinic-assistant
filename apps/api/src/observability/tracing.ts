import { context, trace, SpanStatusCode } from '@opentelemetry/api';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';

/**
 * OpenTelemetry tracing: a span per request, per database transaction and per call to an outside
 * service, sent to any OTLP-compatible service. Off until OTEL_EXPORTER_OTLP_ENDPOINT is set
 * (with OTEL_EXPORTER_OTLP_HEADERS for its key); until then nothing is loaded and spans cost nothing.
 *
 * What leaves the server is an allow-list: the attributes below, and no events, error messages or
 * links. Addresses of outside calls hold phone numbers (MSG91), so only their host is kept.
 */
export const ALLOWED_ATTRIBUTES = new Set([
  'http.request.method', 'http.route', 'http.response.status_code', 'server.address', 'server.port',
  'error.type', 'app.request_id', 'app.db.scope',
]);

/** Wraps an exporter so that only allow-listed attributes reach it. */
export function privateExporter(inner: SpanExporter): SpanExporter {
  const strip = (s: ReadableSpan): ReadableSpan =>
    Object.create(s, {
      attributes: { value: Object.fromEntries(Object.entries(s.attributes).filter(([k]) => ALLOWED_ATTRIBUTES.has(k))), enumerable: true },
      events: { value: [], enumerable: true },
      links: { value: [], enumerable: true },
      status: { value: { code: s.status.code }, enumerable: true },
    }) as ReadableSpan;
  return {
    export: (spans, done) => inner.export(spans.map(strip), done),
    shutdown: () => inner.shutdown(),
    forceFlush: () => inner.forceFlush?.() ?? Promise.resolve(),
  };
}

let stop: (() => Promise<void>) | undefined;

/** Starts tracing when it is configured. Called once, before the app is built. */
export function startTracing(): boolean {
  if (stop || !(process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? '').trim()) return !!stop;
  // Loaded only when used, to keep memory low on small servers.
  const { TracerProvider, BatchSpanProcessor } = require('@opentelemetry/sdk-trace') as typeof import('@opentelemetry/sdk-trace');
  const { AsyncLocalStorageContextManager } = require('@opentelemetry/context-async-hooks') as typeof import('@opentelemetry/context-async-hooks');
  const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http') as typeof import('@opentelemetry/exporter-trace-otlp-http');
  const { resourceFromAttributes } = require('@opentelemetry/resources') as typeof import('@opentelemetry/resources');
  const { registerInstrumentations } = require('@opentelemetry/instrumentation') as typeof import('@opentelemetry/instrumentation');
  const { UndiciInstrumentation } = require('@opentelemetry/instrumentation-undici') as typeof import('@opentelemetry/instrumentation-undici');
  const provider = new TracerProvider({
    resource: resourceFromAttributes({
      'service.name': process.env.OTEL_SERVICE_NAME || 'clinic-api',
      'service.version': (process.env.RENDER_GIT_COMMIT ?? '').slice(0, 7) || 'dev',
    }),
    spanProcessors: [new BatchSpanProcessor({ exporter: privateExporter(new OTLPTraceExporter()) })],
  });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager());
  trace.setGlobalTracerProvider(provider);
  // No propagator is set, so trace headers are not sent to WhatsApp, Razorpay, Google and the rest.
  registerInstrumentations({ tracerProvider: provider, instrumentations: [new UndiciInstrumentation({ requireParentforSpans: true })] });
  stop = () => provider.shutdown();
  return true;
}

/** Sends what is still waiting. Called when the server stops. */
export async function stopTracing() {
  const s = stop;
  stop = undefined;
  await s?.().catch(() => undefined);
}

/** Runs fn inside a span. Errors mark the span as failed, by type only, and are passed on. */
export function inSpan<T>(name: string, attributes: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  return trace.getTracer('clinic-api').startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn();
    } catch (e) {
      span.setAttribute('error.type', (e as Error)?.name ?? 'Error');
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw e;
    } finally {
      span.end();
    }
  });
}
