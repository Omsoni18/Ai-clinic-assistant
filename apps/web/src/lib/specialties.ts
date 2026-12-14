import { tk } from '@/lib/i18n/keys';

/**
 * Kinds of business, with the defaults that suit each one. Clinics come first; the rest are
 * health, finance and software businesses that use the same booking, WhatsApp, reminder and
 * billing tools but have no prescriptions or medical records. Keep the codes in step with
 * apps/api/src/clinics/specialties.ts. Labels and examples are English keys for t().
 */
export type Industry = 'clinic' | 'health' | 'finance' | 'software' | 'other';

/** What this business calls the people it serves (client) and the people who serve them (staff). */
export interface Terms {
  client: { en: string; hi: string; gu: string; guPlural: string };
  staff: { en: string; hi: string; gu: string };
}

export interface Specialty {
  code: string;
  label: string;
  industry: Industry;
  /** Pre-filled when the owner adds a doctor or staff member; stored and printed in English */
  doctor: string;
  council: string;
  /** Example shown in the package name box */
  packageExample: string;
  /** Wording for businesses that are not clinics */
  terms?: Terms;
}

const MEDICAL = 'Gujarat Medical Council';

const CLIENT = { en: 'client', hi: 'ग्राहक', gu: 'ગ્રાહક', guPlural: 'ગ્રાહકો' };
const MEMBER = { en: 'member', hi: 'सदस्य', gu: 'સભ્ય', guPlural: 'સભ્યો' };
const CUSTOMER = { en: 'customer', hi: 'ग्राहक', gu: 'ગ્રાહક', guPlural: 'ગ્રાહકો' };
const PATIENT = { en: 'patient', hi: 'मरीज़', gu: 'દર્દી', guPlural: 'દર્દીઓ' };
const CONSULTANT = { en: 'consultant', hi: 'सलाहकार', gu: 'સલાહકાર' };

export const SPECIALTIES: Specialty[] = [
  { code: 'general', label: tk('General physician'), industry: 'clinic', doctor: 'General Physician', council: MEDICAL, packageExample: tk('Wound dressing, 5 visits') },
  { code: 'multispeciality', label: tk('Multispeciality'), industry: 'clinic', doctor: 'General Physician', council: MEDICAL, packageExample: tk('Physiotherapy, 10 sessions') },
  { code: 'dental', label: tk('Dental'), industry: 'clinic', doctor: 'Dentist', council: 'Gujarat State Dental Council', packageExample: tk('Root canal, molar') },
  { code: 'paediatrics', label: tk('Child specialist (paediatrics)'), industry: 'clinic', doctor: 'Paediatrician', council: MEDICAL, packageExample: tk('Nebulisation, 5 sessions') },
  { code: 'dermatology', label: tk('Skin (dermatology)'), industry: 'clinic', doctor: 'Dermatologist', council: MEDICAL, packageExample: tk('Laser hair removal, 6 sessions') },
  { code: 'gynaecology', label: tk('Women’s health (gynaecology)'), industry: 'clinic', doctor: 'Gynaecologist', council: MEDICAL, packageExample: tk('Pregnancy care, 9 visits') },
  { code: 'ent', label: tk('Ear, nose and throat (ENT)'), industry: 'clinic', doctor: 'ENT Specialist', council: MEDICAL, packageExample: tk('Vertigo therapy, 6 sessions') },
  { code: 'eye', label: tk('Eye'), industry: 'clinic', doctor: 'Ophthalmologist', council: MEDICAL, packageExample: tk('Vision therapy, 8 sessions') },
  { code: 'orthopaedics', label: tk('Bones and joints (orthopaedics)'), industry: 'clinic', doctor: 'Orthopaedic Surgeon', council: MEDICAL, packageExample: tk('Knee physiotherapy, 10 sessions') },
  { code: 'physiotherapy', label: tk('Physiotherapy'), industry: 'clinic', doctor: 'Physiotherapist', council: 'Gujarat State Council for Physiotherapy', packageExample: tk('Back pain therapy, 10 sessions') },
  { code: 'ayush', label: tk('Ayurveda or homeopathy'), industry: 'clinic', doctor: 'Ayurveda Physician', council: 'Gujarat Board of Ayurvedic and Unani Systems of Medicine', packageExample: tk('Panchakarma, 7 sittings') },
  { code: 'other', label: tk('Other clinic'), industry: 'clinic', doctor: '', council: '', packageExample: tk('Treatment course, 5 sittings') },

  { code: 'gym', label: tk('Gym or fitness studio'), industry: 'health', doctor: 'Fitness Trainer', council: '', packageExample: tk('Personal training, 12 sessions'),
    terms: { client: MEMBER, staff: { en: 'trainer', hi: 'ट्रेनर', gu: 'ટ્રેનર' } } },
  { code: 'wellness', label: tk('Wellness centre, spa or yoga'), industry: 'health', doctor: 'Therapist', council: '', packageExample: tk('Yoga classes, 8 sessions'),
    terms: { client: CLIENT, staff: { en: 'therapist', hi: 'थेरेपिस्ट', gu: 'થેરાપિસ્ટ' } } },
  { code: 'lab', label: tk('Diagnostic lab'), industry: 'health', doctor: 'Lab Technician', council: '', packageExample: tk('Full body check-up, 2 visits'),
    terms: { client: PATIENT, staff: { en: 'technician', hi: 'टेक्नीशियन', gu: 'ટેક્નિશિયન' } } },
  { code: 'nutrition', label: tk('Diet and nutrition'), industry: 'health', doctor: 'Dietitian', council: '', packageExample: tk('Weight loss plan, 6 sessions'),
    terms: { client: CLIENT, staff: { en: 'dietitian', hi: 'डाइटीशियन', gu: 'ડાયટિશિયન' } } },
  { code: 'ca', label: tk('CA or tax office'), industry: 'finance', doctor: 'Chartered Accountant', council: '', packageExample: tk('Yearly ITR and GST filing, 4 meetings'),
    terms: { client: CLIENT, staff: CONSULTANT } },
  { code: 'advisor', label: tk('Financial or insurance advisor'), industry: 'finance', doctor: 'Financial Advisor', council: '', packageExample: tk('Financial plan, 3 meetings'),
    terms: { client: CLIENT, staff: { en: 'advisor', hi: 'सलाहकार', gu: 'સલાહકાર' } } },
  { code: 'software', label: tk('Software or IT company'), industry: 'software', doctor: 'Consultant', council: '', packageExample: tk('Website setup, 4 calls'),
    terms: { client: CLIENT, staff: { en: 'team member', hi: 'टीम सदस्य', gu: 'ટીમ સભ્ય' } } },
  { code: 'business', label: tk('Other business'), industry: 'other', doctor: '', council: '', packageExample: tk('Service package, 5 sessions'),
    terms: { client: CUSTOMER, staff: CONSULTANT } },
];

/** Groups for the type picker, in this order. */
export const INDUSTRIES: { code: Industry; label: string }[] = [
  { code: 'clinic', label: tk('Clinics') },
  { code: 'health', label: tk('Health and fitness') },
  { code: 'finance', label: tk('Finance') },
  { code: 'software', label: tk('Software and IT') },
  { code: 'other', label: tk('Other') },
];

export const specialtyOf = (code?: string | null) => SPECIALTIES.find((s) => s.code === code) ?? SPECIALTIES[0];

/** Medical clinics get prescriptions, vitals, health history and doctor registration details. */
export const isClinic = (code?: string | null) => specialtyOf(code).industry === 'clinic';
