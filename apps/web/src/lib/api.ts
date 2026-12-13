export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? '/api';

export type Role = 'OWNER' | 'DOCTOR' | 'RECEPTIONIST' | 'NURSE' | 'ACCOUNTANT';

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) {
    super(message);
  }
}

export function getToken(): string | null {
  return typeof window === 'undefined' ? null : localStorage.getItem('token');
}

export function setToken(token: string | null) {
  if (token) localStorage.setItem('token', token);
  else localStorage.removeItem('token');
}

export async function api<T = any>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(init.json);
  }
  const res = await fetch(`${API_URL}${path}`, { ...init, headers, body });
  if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/auth/otp')) {
    setToken(null);
    window.location.href = '/login';
  }
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('application/json') ? await res.json() : await res.blob();
  if (!res.ok) {
    const d = data as { message?: string | string[]; issues?: { path: string; message: string }[] };
    const msg = d?.issues?.length
      ? d.issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ')
      : Array.isArray(d?.message) ? d.message.join('; ') : (d?.message ?? `Request failed (${res.status})`);
    throw new ApiError(res.status, msg, data);
  }
  return data as T;
}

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
