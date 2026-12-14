import { z } from 'zod';

/**
 * Kinds of business the app supports: clinics first, then other health, finance and software
 * businesses that use the same booking, WhatsApp, reminder and billing tools. Stored in the
 * clinic's `specialty` column. The web app keeps matching labels, defaults and wording in
 * apps/web/src/lib/specialties.ts; keep the two lists in step.
 */
export const CLINIC_SPECIALTIES = {
  general: 'General physician clinic',
  multispeciality: 'Multispeciality clinic',
  dental: 'Dental clinic',
  paediatrics: 'Child specialist (paediatrics) clinic',
  dermatology: 'Skin (dermatology) clinic',
  gynaecology: "Women's health (gynaecology) clinic",
  ent: 'ENT clinic',
  eye: 'Eye clinic',
  orthopaedics: 'Bones and joints (orthopaedics) clinic',
  physiotherapy: 'Physiotherapy clinic',
  ayush: 'Ayurveda or homeopathy clinic',
  other: 'Clinic',
  // Not clinics: no prescriptions or medical records.
  gym: 'Gym or fitness studio',
  wellness: 'Wellness centre, spa or yoga studio',
  lab: 'Diagnostic lab',
  nutrition: 'Diet and nutrition practice',
  ca: 'Chartered accountant (CA) or tax office',
  advisor: 'Financial or insurance advisor',
  software: 'Software or IT company',
  business: 'Business',
} as const;

export type ClinicSpecialty = keyof typeof CLINIC_SPECIALTIES;

export const specialtySchema = z.enum(Object.keys(CLINIC_SPECIALTIES) as [ClinicSpecialty, ...ClinicSpecialty[]]);

/** Plain English label, e.g. for the AI receptionist. Unknown values read as a plain clinic. */
export const specialtyLabel = (s: string) => CLINIC_SPECIALTIES[s as ClinicSpecialty] ?? CLINIC_SPECIALTIES.other;

const NOT_CLINICS = new Set<string>(['gym', 'wellness', 'lab', 'nutrition', 'ca', 'advisor', 'software', 'business']);

/** True for medical clinics, which get prescriptions, vitals and doctor registration details. */
export const isClinic = (s: string | null | undefined) => !NOT_CLINICS.has(s ?? '');

/** What a non-clinic calls the people it serves and the people who serve them (for the AI receptionist). */
const WORDS: Record<string, { client: string; staff: string; medical: boolean }> = {
  gym: { client: 'member', staff: 'trainer', medical: false },
  wellness: { client: 'client', staff: 'therapist', medical: false },
  lab: { client: 'patient', staff: 'technician', medical: true },
  nutrition: { client: 'client', staff: 'dietitian', medical: false },
  ca: { client: 'client', staff: 'consultant', medical: false },
  advisor: { client: 'client', staff: 'advisor', medical: false },
  software: { client: 'client', staff: 'team member', medical: false },
  business: { client: 'customer', staff: 'consultant', medical: false },
};

/**
 * Extra instructions for the AI receptionist when the business is not a clinic. The main rules
 * talk about clinics, patients and doctors; this tells the model how to map them.
 */
export function businessNote(s: string | null | undefined): string | null {
  if (isClinic(s)) return null;
  const w = WORDS[s as string] ?? WORDS.business;
  return [
    `This business is a ${specialtyLabel(s as string).toLowerCase()}, not a medical clinic.`,
    `Where these rules say clinic, read business; patient means ${w.client}; doctor means the ${w.staff} the ${w.client} is booked with.`,
    `Call people "${w.client}" and staff "${w.staff}" in your replies, never patient or doctor. There are no prescriptions here.`,
    w.medical
      ? 'Do not interpret test results or give medical advice.'
      : 'Do not give professional advice (financial, tax, legal, medical or technical); offer to book time with the right person instead.',
  ].join(' ');
}
