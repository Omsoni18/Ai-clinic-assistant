import { ConsoleLogger, type LoggerService, type LogLevel } from '@nestjs/common';
import { trace } from '@opentelemetry/api';
import { currentRequestId } from './request-context';
import { scrub } from './scrub';

/** Nest prints a line per route at start-up; they only bury the useful ones. */
const QUIET = new Set(['RouterExplorer', 'RoutesResolver', 'InstanceLoader']);
/** Log lines are cut here, so one failure cannot flood the log. */
const MAX_TEXT = 4000;

export type LogFields = Record<string, string | number | boolean | null | undefined>;

/**
 * One JSON object per line: time, level, context, message, and the request id when there is one.
 * Hosting log viewers can then filter by level, route or request. All text goes through scrub().
 */
export class JsonLogger implements LoggerService {
  constructor(private readonly write: (line: string) => void = (l) => void process.stdout.write(l)) {}

  log(message: unknown, ...rest: unknown[]) { this.print('info', message, rest); }
  warn(message: unknown, ...rest: unknown[]) { this.print('warn', message, rest); }
  error(message: unknown, ...rest: unknown[]) { this.print('error', message, rest); }
  fatal(message: unknown, ...rest: unknown[]) { this.print('fatal', message, rest); }
  debug(message: unknown, ...rest: unknown[]) { if (process.env.LOG_DEBUG === 'true') this.print('debug', message, rest); }
  verbose(message: unknown, ...rest: unknown[]) { if (process.env.LOG_DEBUG === 'true') this.print('verbose', message, rest); }
  setLogLevels(_levels: LogLevel[]) { /* LOG_DEBUG decides */ }

  /** A named event with plain fields. Callers pass ids, counts and outcomes, never record contents. */
  event(level: 'info' | 'warn' | 'error', context: string, message: string, fields: LogFields) {
    this.emit(level, context, message, fields);
  }

  private print(level: string, message: unknown, rest: unknown[]) {
    // Nest passes the context last, and for errors the stack before it.
    const strings = rest.filter((r): r is string => typeof r === 'string');
    const context = strings.length ? strings[strings.length - 1] : undefined;
    if (level === 'info' && context && QUIET.has(context)) return;
    const stack = message instanceof Error ? message.stack : strings.slice(0, -1).find((s) => /\n\s+at /.test(s));
    const text = message instanceof Error ? message.message : typeof message === 'string' ? message : JSON.stringify(message);
    this.emit(level, context, text ?? '', stack ? { stack } : {});
  }

  private emit(level: string, context: string | undefined, message: string, fields: LogFields) {
    const line: Record<string, unknown> = { time: new Date().toISOString(), level, context, message: clean(message) };
    const requestId = currentRequestId();
    if (requestId) line.requestId = requestId;
    const span = trace.getActiveSpan()?.spanContext();
    if (span) line.traceId = span.traceId;
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) line[k] = typeof v === 'string' ? clean(v) : v;
    this.write(`${JSON.stringify(line)}\n`);
  }
}

const clean = (s: string) => {
  const t = scrub(s);
  return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT)}…` : t;
};

/** JSON in production, Nest's coloured lines in development. LOG_FORMAT=json or text overrides. */
export const jsonLogs = () => (process.env.LOG_FORMAT ? process.env.LOG_FORMAT === 'json' : process.env.NODE_ENV === 'production');
export const events = new JsonLogger();
export const appLogger = (): LoggerService => (jsonLogs() ? events : new ConsoleLogger());
