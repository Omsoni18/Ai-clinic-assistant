import { tk } from '@/lib/i18n';

/**
 * Kinds of clinic, with the defaults that suit each one. Keep the codes in step with
 * apps/api/src/clinics/specialties.ts. Labels and examples are English keys for t().
 */
export interface Specialty {
  code: string;
  label: string;
  /** Pre-filled when the owner adds a doctor; stored and printed in English */
  doctor: string;
  council: string;
  /** Example shown in the treatment package name box */
  packageExample: string;
}

const MEDICAL = 'Gujarat Medical Council';

export const SPECIALTIES: Specialty[] = [
  { code: 'general', label: tk('General physician'), doctor: 'General Physician', council: MEDICAL, packageExample: tk('Wound dressing, 5 visits') },
  { code: 'multispeciality', label: tk('Multispeciality'), doctor: 'General Physician', council: MEDICAL, packageExample: tk('Physiotherapy, 10 sessions') },
  { code: 'dental', label: tk('Dental'), doctor: 'Dentist', council: 'Gujarat State Dental Council', packageExample: tk('Root canal, molar') },
  { code: 'paediatrics', label: tk('Child specialist (paediatrics)'), doctor: 'Paediatrician', council: MEDICAL, packageExample: tk('Nebulisation, 5 sessions') },
  { code: 'dermatology', label: tk('Skin (dermatology)'), doctor: 'Dermatologist', council: MEDICAL, packageExample: tk('Laser hair removal, 6 sessions') },
  { code: 'gynaecology', label: tk('Women’s health (gynaecology)'), doctor: 'Gynaecologist', council: MEDICAL, packageExample: tk('Pregnancy care, 9 visits') },
  { code: 'ent', label: tk('Ear, nose and throat (ENT)'), doctor: 'ENT Specialist', council: MEDICAL, packageExample: tk('Vertigo therapy, 6 sessions') },
  { code: 'eye', label: tk('Eye'), doctor: 'Ophthalmologist', council: MEDICAL, packageExample: tk('Vision therapy, 8 sessions') },
  { code: 'orthopaedics', label: tk('Bones and joints (orthopaedics)'), doctor: 'Orthopaedic Surgeon', council: MEDICAL, packageExample: tk('Knee physiotherapy, 10 sessions') },
  { code: 'physiotherapy', label: tk('Physiotherapy'), doctor: 'Physiotherapist', council: 'Gujarat State Council for Physiotherapy', packageExample: tk('Back pain therapy, 10 sessions') },
  { code: 'ayush', label: tk('Ayurveda or homeopathy'), doctor: 'Ayurveda Physician', council: 'Gujarat Board of Ayurvedic and Unani Systems of Medicine', packageExample: tk('Panchakarma, 7 sittings') },
  { code: 'other', label: tk('Other'), doctor: '', council: '', packageExample: tk('Treatment course, 5 sittings') },
];

export const specialtyOf = (code?: string | null) => SPECIALTIES.find((s) => s.code === code) ?? SPECIALTIES[0];
