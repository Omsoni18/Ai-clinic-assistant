/**
 * Rules shared by everything that stores or shows a provider's contact details.
 * Numbers are stored in international (E.164) form: + then country code and number, no spaces.
 */

export const PURPOSES = [
  'main', 'secondary', 'reception', 'appointments', 'whatsapp_appointments', 'enquiry',
  'emergency', 'department', 'office', 'billing', 'professional',
] as const;
export type Purpose = (typeof PURPOSES)[number];

export const PURPOSE_LABEL: Record<Purpose, string> = {
  main: 'Main number',
  secondary: 'Secondary number',
  reception: 'Main reception',
  appointments: 'Appointment booking',
  whatsapp_appointments: 'WhatsApp appointments',
  enquiry: 'Enquiries',
  emergency: 'Emergency',
  department: 'Department',
  office: 'Main office',
  billing: 'Billing and accounts',
  professional: 'Professional contact',
};

export const CHANNELS = ['phone', 'whatsapp'] as const;
export type Channel = (typeof CHANNELS)[number];

export const PREFERRED = ['call', 'whatsapp', 'email'] as const;

/** Country calling codes accepted without a + (the user typed 00 or the number starts with it). */
const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * Normalises a typed number to E.164. A bare 10-digit number, or one with the 0 trunk prefix,
 * is read as Indian (+91). Other countries need their + country code (or 00).
 * Returns null when the number cannot be a valid international number.
 */
export function normalisePhone(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/[^\d+\s().\-/]/.test(s)) return null;
  const digits = s.replace(/\D/g, '');
  let out: string;
  if (s.startsWith('+')) out = `+${digits}`;
  else if (digits.startsWith('00')) out = `+${digits.slice(2)}`;
  else if (digits.length === 10) out = `+91${digits}`;
  else if (digits.length === 11 && digits.startsWith('0')) out = `+91${digits.slice(1)}`;
  else if (digits.length === 12 && digits.startsWith('91')) out = `+${digits}`;
  else return null;
  if (!E164.test(out)) return null;
  // India: exactly 10 digits after +91, not starting with 0.
  if (out.startsWith('+91') && !/^\+91[1-9]\d{9}$/.test(out)) return null;
  return out;
}

/** Indian mobile numbers can receive SMS codes; landlines cannot. */
export const isIndianMobile = (e164: string) => /^\+91[6-9]\d{9}$/.test(e164);

/** "+91 98765 43210" for Indian numbers, "+<digits>" grouped loosely for the rest. */
export function displayPhone(e164: string | null): string | null {
  if (!e164) return null;
  const m = /^\+91(\d{5})(\d{5})$/.exec(e164);
  if (m) return `+91 ${m[1]} ${m[2]}`;
  return e164;
}

/** tel: link, e.g. tel:+919876543210 */
export const telHref = (e164: string) => `tel:${e164}`;

/** Digits for https://wa.me/<digits>: country code and number, no + and no formatting. */
export const waDigits = (e164: string) => e164.replace(/\D/g, '');

/** Official click-to-chat link. The visitor edits and sends the message themselves. */
export const waHref = (e164: string, text: string) => `https://wa.me/${waDigits(e164)}?text=${encodeURIComponent(text)}`;
