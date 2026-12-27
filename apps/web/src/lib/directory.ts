import { API_URL, timedFetch } from './api';

/** Public directory: no sign-in, no token, no cookies. Only verified listing fields come back. */

export type Category = 'doctor' | 'clinic' | 'hospital' | 'company' | 'finance';

/**
 * One published contact of a provider, a branch or a doctor. phone and whatsapp are present
 * only when the provider verified them by OTP; the API never returns an unverified number.
 */
export interface PublicContact {
  id: string;
  purpose: string;
  label: string;
  contactPerson: string | null;
  department: string | null;
  /** E.164, e.g. +919876543210 */
  phone: string | null;
  /** E.164, e.g. +919876543210 */
  whatsapp: string | null;
  email: string | null;
  workingHours: string | null;
  preferredMethod: string | null;
  isPrimary: boolean;
}

/** How to reach a doctor: their own verified professional number, or the clinic's. */
export interface DoctorContact {
  source: 'doctor' | 'clinic';
  phone: string | null;
  whatsapp: string | null;
  contacts: PublicContact[];
  consultationPrefs: string | null;
}

export interface DoctorCard {
  id: string;
  role: string;
  name: string;
  qualification: string;
  specialty: string;
  registration: { council: string; number: string; status: 'provided_by_clinic' } | null;
  feeRupees: number;
  nextAvailable: { date: string; time: string; freeSlots: number } | null;
  contact?: DoctorContact | null;
}

export interface ProviderCard {
  id: string;
  name: string;
  category: Exclude<Category, 'doctor'>;
  description: string | null;
  services: string[];
  email: string | null;
  /** The provider's own verified WhatsApp, digits only. Never a platform number. */
  whatsapp: string | null;
  /** The provider's own published contacts. */
  contacts?: PublicContact[];
  facilityType: string;
  facilityLabel: string;
  kind: string;
  address: string | null;
  area: string | null;
  city: string | null;
  pincode: string | null;
  phone: string | null;
  openingHours: string | null;
  website: string | null;
  location: { lat: number; lng: number } | null;
  distanceKm: number | null;
  mapUrl: string | null;
  directionsUrl: string | null;
  verifiedAt: string;
  specialties: string[];
  doctors: DoctorCard[];
  bookable: boolean;
}

export type DoctorResult = DoctorCard & {
  provider: Pick<ProviderCard, 'id' | 'name' | 'category' | 'city' | 'area' | 'address' | 'phone' | 'whatsapp' | 'directionsUrl' | 'distanceKm'>;
};

export interface SearchResponse {
  results: ProviderCard[];
  doctors: DoctorResult[];
  total: number;
  page: number;
  pageSize: number;
  note: string | null;
}

export interface ProviderPage extends ProviderCard {
  slots: Record<string, { date: string; slots: { startsAt: string; time: string; branchId?: string | null }[] }[]>;
  /** Branches the provider's people work at or that publish their own contacts. A branch lists only its own contacts. */
  branches?: { id: string; name: string; address: string | null; contacts?: PublicContact[] }[];
  hours: Record<string, { weekday: number; start: string; end: string }[]>;
}

export interface Featured {
  doctors: DoctorResult[];
  clinics: ProviderCard[];
  hospitals: ProviderCard[];
  companies: ProviderCard[];
  finance: ProviderCard[];
  counts: Record<string, number>;
  cities: string[];
}

export async function pub<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await timedFetch(`${API_URL}${path}`, { ...init, credentials: 'omit', headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { message?: string }).message ?? `Request failed (${res.status})`);
  return data as T;
}

export const CATEGORY_INFO: Record<Category | 'nearby', { title: string; plural: string; href: string; blurb: string; cta: string }> = {
  doctor: { title: 'Find Doctors', plural: 'doctors', href: '/doctors', blurb: 'Discover qualified doctors across different medical specialties.', cta: 'Explore Doctors' },
  hospital: { title: 'Hospitals', plural: 'hospitals', href: '/hospitals', blurb: 'Find hospitals, medical facilities and healthcare organizations.', cta: 'Explore Hospitals' },
  clinic: { title: 'Clinics', plural: 'clinics', href: '/clinics', blurb: 'Find nearby clinics and specialty healthcare services.', cta: 'Explore Clinics' },
  company: { title: 'Companies', plural: 'companies', href: '/companies', blurb: 'Discover registered software, technology and professional service companies.', cta: 'Explore Companies' },
  finance: { title: 'Finance Offices', plural: 'finance offices', href: '/finance', blurb: 'Find accounting firms, chartered accountants and financial service providers.', cta: 'Explore Finance Offices' },
  nearby: { title: 'Nearby Services', plural: 'providers near you', href: '/nearby', blurb: 'Discover verified healthcare and professional services around your selected location.', cta: 'Explore Nearby' },
};

export const ENQUIRY = 'Hello, I found your profile on AI Clinic Assistant. I would like to enquire about your services.';

/** First message for WhatsApp, worded for the provider the visitor picked. The visitor can edit it. */
export function enquiryFor(to: { name: string; kind?: 'doctor' | 'hospital' | 'clinic' | 'company' | 'finance'; branch?: string | null }): string {
  const who = to.branch ? `${to.name} (${to.branch})` : to.name;
  if (to.kind === 'doctor') return `Hello ${to.name}, I found your profile on AI Clinic Assistant. I would like to enquire about a consultation.`;
  if (to.kind === 'clinic' || to.kind === 'hospital') return `Hello ${who}, I found your profile on AI Clinic Assistant. I would like to enquire about an appointment.`;
  return `Hello ${who}, I found your profile on AI Clinic Assistant. I would like to enquire about your services.`;
}

/** tel: link, e.g. tel:+919876543210. Null when there is no number, so no empty button is drawn. */
export const telLink = (phone: string | null | undefined) => {
  const d = phone?.replace(/[^\d+]/g, '') ?? '';
  if (!/\d{6,}/.test(d)) return null;
  return `tel:${d.startsWith('+') ? d : `+${d}`}`;
};

/**
 * Official click-to-chat: https://wa.me/<country code and number>, digits only (no +, no spaces),
 * with the message encoded. The visitor sees and can edit the message; nothing is sent for them.
 */
export const waLink = (number: string | null | undefined, text = ENQUIRY) => {
  const d = number?.replace(/\D/g, '') ?? '';
  return d.length >= 8 ? `https://wa.me/${d}?text=${encodeURIComponent(text)}` : null;
};

/** "+91 98765 43210" for Indian numbers. */
export function phoneNice(n: string | null | undefined): string {
  if (!n) return '';
  const d = n.replace(/\D/g, '');
  const m = /^91(\d{5})(\d{5})$/.exec(d);
  return m ? `+91 ${m[1]} ${m[2]}` : `+${d}`;
}

export const profileHref = (p: Pick<ProviderCard, 'id'>) => `/listing/${p.id}`;

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const RECENT = 'recent-searches';
export function recentSearches(): string[] {
  if (typeof window === 'undefined') return [];
  try { return JSON.parse(localStorage.getItem(RECENT) ?? '[]'); } catch { return []; }
}
export function rememberSearch(q: string) {
  if (!q.trim() || typeof window === 'undefined') return;
  const list = [q.trim(), ...recentSearches().filter((x) => x !== q.trim())].slice(0, 6);
  localStorage.setItem(RECENT, JSON.stringify(list));
}

export function dateNice(date: string) {
  return new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}
export function time12(hhmm: string) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "Mon–Sat 10:00 AM–1:30 PM, 5:00 PM–8:30 PM" style summary: days that share the same sessions are grouped. */
export function hoursSummary(hours: { weekday: number; start: string; end: string }[]): string {
  const byDay = new Map<number, string>();
  for (let d = 0; d < 7; d++) {
    const s = hours.filter((h) => h.weekday === d).sort((a, b) => a.start.localeCompare(b.start));
    if (s.length) byDay.set(d, s.map((h) => `${time12(h.start)}–${time12(h.end)}`).join(', '));
  }
  const groups: { from: number; to: number; text: string }[] = [];
  for (const d of [1, 2, 3, 4, 5, 6, 0]) {
    const text = byDay.get(d);
    if (!text) continue;
    const last = groups[groups.length - 1];
    const prev = last ? (last.to === 0 ? -1 : last.to === 6 ? 0 : last.to + 1) : null;
    if (last && last.text === text && prev === d) last.to = d;
    else groups.push({ from: d, to: d, text });
  }
  return groups.map((g) => `${WEEKDAYS[g.from]}${g.to !== g.from ? `–${WEEKDAYS[g.to]}` : ''} ${g.text}`).join('; ');
}

/** Address line without repeating the area when the street address already names it. */
export function addressLine(p: { address: string | null; area: string | null; city: string | null; pincode: string | null }): string {
  const area = p.area && p.address?.toLowerCase().includes(p.area.toLowerCase()) ? null : p.area;
  return [p.address, area, p.city, p.pincode].filter(Boolean).join(', ');
}
