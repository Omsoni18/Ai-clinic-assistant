import { loginUrl } from './routes';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? '/api';

export type Role = 'OWNER' | 'DOCTOR' | 'RECEPTIONIST' | 'NURSE' | 'ACCOUNTANT';

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) {
    super(message);
  }
}

/**
 * The session lives in an HttpOnly cookie the page cannot read (so an injected script cannot steal
 * it). Changes carry the CSRF token from the readable cs_csrf cookie. Older versions kept a token
 * in localStorage; it is removed on load.
 */
function csrf(): string | null {
  if (typeof document === 'undefined') return null;
  const m = document.cookie.match(/(?:^|;\s*)cs_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}
if (typeof window !== 'undefined') localStorage.removeItem('token');

/** Set by the step-up dialog: asks the person to confirm it is them, resolves true when they did. */
let stepUpHandler: (() => Promise<boolean>) | null = null;
export function onStepUp(fn: (() => Promise<boolean>) | null) {
  stepUpHandler = fn;
}

/**
 * Gives up on a request after a while, so a dead connection shows a message instead of loading
 * forever. Changes (uploads, dictation) wait longer than the API's own two-minute limit.
 */
const READ_TIMEOUT_MS = 60_000;
const WRITE_TIMEOUT_MS = 150_000;
export async function timedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const read = ['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase());
  // Browsers from before 2022 lack AbortSignal.timeout; they wait as they always did.
  const signal = init.signal ?? AbortSignal.timeout?.(read ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal });
  } catch (e) {
    if ((e as Error).name === 'TimeoutError') throw new ApiError(0, 'The server took too long to answer. Check your connection and try again.');
    throw e;
  }
}

/** Paths where a 401 is an answer to show, not a reason to leave the page. */
const NO_REDIRECT = ['/auth/otp', '/auth/me', '/auth/mfa', '/auth/step-up'];

/**
 * Actions that must happen once: bills, payments, refunds, bookings, new patients, packages. Each
 * is sent with an Idempotency-Key, so the server does it once however often it is sent.
 */
const ONCE = [
  /^\/billing\/invoices$/, /^\/billing\/invoices\/[^/]+\/(payments|payment-link)$/, /^\/billing\/payments\/[^/]+\/refund$/,
  /^\/appointments(\/walk-in)?$/, /^\/directory\/book$/, /^\/patients$/,
  /^\/patients\/[^/]+\/packages$/, /^\/patient-packages\/[^/]+\/sittings$/, /^\/admin\/clinics\/[^/]+\/payments$/,
];
/** Keys of actions whose outcome is not known yet, so pressing the button again reuses the key. */
const openKeys = new Map<string, string>();
const inFlight = new Map<string, Promise<unknown>>();
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export async function api<T = any>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  if ((init.method ?? 'GET').toUpperCase() !== 'POST' || !ONCE.some((r) => r.test(path))) return send<T>(path, init);
  const action = `${path} ${JSON.stringify(init.json ?? null)}`;
  // A double click: both wait for the one request.
  const running = inFlight.get(action);
  if (running) return running as Promise<T>;
  const done = sendOnce<T>(action, path, init).finally(() => inFlight.delete(action));
  inFlight.set(action, done);
  return done;
}

async function sendOnce<T>(action: string, path: string, init: RequestInit & { json?: unknown }): Promise<T> {
  const key = openKeys.get(action) ?? newKey();
  openKeys.set(action, key);
  const headers = new Headers(init.headers);
  headers.set('Idempotency-Key', key);
  const go = () => send<T>(path, { ...init, headers });
  try {
    // The connection dropped before an answer came: safe to ask once more with the same key.
    const r = await go().catch(async (e) => {
      if (e instanceof ApiError) throw e;
      await new Promise((ok) => setTimeout(ok, 1500));
      return go();
    });
    openKeys.delete(action);
    return r;
  } catch (e) {
    // A clear refusal ends this action. No answer, a server error, or word that it is being saved, was
    // saved or was cut off does not: a new key could then do it twice. Reloading the page starts afresh.
    if (e instanceof ApiError && e.status >= 400 && e.status < 500 && !errorCode(e)?.startsWith('IDEMPOTENCY_')) openKeys.delete(action);
    throw e;
  }
}

/** One page of a long list, and where the next one starts (null on the last page). */
export async function apiPage<T>(path: string, after?: string): Promise<{ rows: T[]; next: string | null }> {
  const { data, res } = await call<T[]>(after ? `${path}${path.includes('?') ? '&' : '?'}after=${after}` : path);
  return { rows: data, next: res.headers.get('X-Next-Cursor') };
}

const send = async <T>(path: string, init: RequestInit & { json?: unknown }) => (await call<T>(path, init)).data;

async function call<T>(path: string, init: RequestInit & { json?: unknown } = {}, retried = false): Promise<{ data: T; res: Response }> {
  const headers = new Headers(init.headers);
  const method = (init.method ?? 'GET').toUpperCase();
  const token = csrf();
  if (token && !['GET', 'HEAD'].includes(method)) headers.set('X-CSRF-Token', token);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(init.json);
  }
  const res = await timedFetch(`${API_URL}${path}`, { ...init, headers, body, credentials: 'same-origin' });
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('application/json') ? await res.json() : await res.blob();
  const code = (data as { code?: string })?.code;
  if (res.status === 401 && typeof window !== 'undefined' && !NO_REDIRECT.some((p) => path.startsWith(p)) && !/^\/(login|register)/.test(location.pathname)) {
    // The session ended (expired, signed out in another tab or revoked): sign in again and come back.
    const here = `${location.pathname}${location.search}`;
    window.location.href = loginUrl(here, code === 'MFA_REQUIRED' ? { mfa: '1' } : { expired: '1' });
  }
  // A sensitive action asks the person to confirm it is them, then tries once more.
  if (res.status === 403 && code === 'STEP_UP_REQUIRED' && stepUpHandler && !retried) {
    if (await stepUpHandler()) return call<T>(path, init, true);
  }
  if (!res.ok) {
    const d = data as { message?: string | string[]; issues?: { path: string; message: string }[] };
    const msg = d?.issues?.length
      ? d.issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ')
      : Array.isArray(d?.message) ? d.message.join('; ') : (d?.message ?? `Request failed (${res.status})`);
    throw new ApiError(res.status, msg, data);
  }
  return { data: data as T, res };
}

export const errorCode = (e: unknown) => ((e as ApiError)?.body as { code?: string } | undefined)?.code;

/** Opens an authenticated PDF in a new tab. */
export async function openPdf(path: string) {
  const blob = await api<Blob>(path);
  window.open(URL.createObjectURL(blob), '_blank');
}

export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;

const IST = 'Asia/Kolkata';
/** Dates follow the language picked in the header (digits stay 0-9). */
const LOCALE: Record<string, string> = { hi: 'hi-IN', gu: 'gu-IN' };
export const uiLocale = () => (typeof window !== 'undefined' && LOCALE[localStorage.getItem('lang') ?? '']) || 'en-IN';
export const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(new Date());
export const timeIST = (iso: string) =>
  new Intl.DateTimeFormat(uiLocale(), { timeZone: IST, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
export const dateLabel = (isoOrDate: string) =>
  new Intl.DateTimeFormat(uiLocale(), { timeZone: IST, weekday: 'short', day: 'numeric', month: 'short' }).format(
    new Date(isoOrDate.length === 10 ? `${isoOrDate}T12:00:00+05:30` : isoOrDate),
  );
export const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
