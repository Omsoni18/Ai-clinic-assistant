import { z } from 'zod';

/**
 * Kinds of clinic the app supports. The web app keeps matching labels and defaults in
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
} as const;

export type ClinicSpecialty = keyof typeof CLINIC_SPECIALTIES;

export const specialtySchema = z.enum(Object.keys(CLINIC_SPECIALTIES) as [ClinicSpecialty, ...ClinicSpecialty[]]);

/** Plain English label, e.g. for the AI receptionist. Unknown values read as a plain clinic. */
export const specialtyLabel = (s: string) => CLINIC_SPECIALTIES[s as ClinicSpecialty] ?? CLINIC_SPECIALTIES.other;
