import { tk } from './i18n';
import { waLink } from './directory';

/** What the patient/client portal reads from /portal/*. */

export type Bucket = 'pending' | 'confirmed' | 'completed' | 'cancelled';
export type ProviderCategory = 'clinic' | 'hospital' | 'company' | 'finance';

export interface PortalProvider {
  id: string;
  name: string;
  category: ProviderCategory;
  healthcare: boolean;
  address: string | null;
  city: string | null;
  phone: string | null;
  /** Registered WhatsApp number of the provider, digits only. Never typed by the patient. */
  whatsapp: string | null;
  mapUrl: string | null;
  directionsUrl: string | null;
}

export interface PortalAppointment {
  id: string;
  reference: string;
  patientName: string;
  provider: PortalProvider;
  doctor: { name: string; specialty: string; qualification: string };
  branch: { id: string; name: string; address: string | null } | null;
  date: string;
  time: string;
  startsAt: string;
  endsAt: string;
  token: number;
  status: 'BOOKED' | 'CHECKED_IN' | 'IN_CONSULTATION' | 'DONE' | 'NO_SHOW' | 'CANCELLED';
  bucket: Bucket;
  upcoming: boolean;
  canCancel: boolean;
  canReschedule: boolean;
}

export interface AppointmentsResponse {
  summary: { upcoming: number; pending: number; confirmed: number; completed: number; cancelled: number };
  appointments: PortalAppointment[];
}

export interface PortalProfile {
  /** Null for someone who registered with only an email. */
  mobile: string | null;
  mobileVerified: boolean;
  email: string | null;
  /** The number providers reach this person on: their own, or the one given with their last booking. */
  contactMobile: string | null;
  name: string | null;
  memberSince: string;
  people: { name: string; provider: string }[];
  providers: { id: string; name: string; category: ProviderCategory }[];
  audience: 'patient' | 'client';
}

export interface PortalNotification { id: string; at: string; kind: string; clinic: string; patientName: string; startsAt?: string }

export interface WhatsAppThread {
  provider: PortalProvider;
  /** The provider answers WhatsApp through this platform's WhatsApp Business integration. */
  integrated: boolean;
  messages: { id: string; at: string; fromMe: boolean; author: string; kind: string; text: string; status: string }[];
}

export const BUCKET_LABEL: Record<Bucket, string> = {
  pending: tk('Pending'),
  confirmed: tk('Confirmed'),
  completed: tk('Completed'),
  cancelled: tk('Cancelled'),
};

export const BUCKET_STYLE: Record<Bucket, string> = {
  pending: 'border border-ink/60 text-ink',
  confirmed: 'bg-pop text-ink',
  completed: 'bg-lime text-ink',
  cancelled: 'bg-slate-100 text-slate-500 line-through',
};

export const CATEGORY_LABEL: Record<ProviderCategory, string> = {
  clinic: tk('Clinic'),
  hospital: tk('Hospital'),
  company: tk('Company'),
  finance: tk('Finance office'),
};

export const NOTIFICATION_TEXT: Record<string, string> = {
  appointment_booked: tk('Appointment booked'),
  appointment_cancelled: tk('Appointment cancelled'),
  reminder_appointment_24h: tk('Reminder sent: appointment tomorrow'),
  reminder_appointment_2h: tk('Reminder sent: appointment in 2 hours'),
  reminder_follow_up: tk('Follow-up reminder sent'),
  reminder_follow_up_missed: tk('Missed follow-up reminder sent'),
  prescription_ready: tk('Prescription ready'),
};

/** Official WhatsApp click-to-chat. The person sees and edits the message in WhatsApp before sending: nothing is sent for them. */
export { telLink as telHref } from './directory';
/** Official click-to-chat link (digits only, message encoded), or null when there is no number. */
export const waHref = (digits: string | null | undefined, text: string) => waLink(digits, text);

/** The platform's own support WhatsApp number, set by the operator. Empty means no general support button is shown. */
export const SUPPORT_WHATSAPP = (process.env.NEXT_PUBLIC_SUPPORT_WHATSAPP ?? '').replace(/\D/g, '') || null;

/** Kept here for older imports; the rule lives in routes.ts. */
export { safeNext } from './routes';

export const dateLong = (date: string) =>
  new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
export const time12 = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
