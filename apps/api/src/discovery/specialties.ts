/**
 * Healthcare specialties people search for, with the words they use for them (English, Hindi,
 * Gujarati). Used to match a search or a chat message to doctors' and clinics' specialties.
 * Matching is by these words only: nothing here describes a condition or a treatment.
 */
export const SEARCH_SPECIALTIES: Record<string, { label: string; words: string[] }> = {
  dental: { label: 'Dentist', words: ['dentist', 'dental', 'teeth', 'tooth', 'orthodontist', 'bds', 'mds', 'दांत', 'दाँत', 'दंत', 'દાંત', 'ડેન્ટિસ્ટ'] },
  general: { label: 'General physician', words: ['general physician', 'physician', 'general practitioner', 'gp', 'family doctor', 'mbbs', 'general medicine', 'जनरल फिजिशियन', 'ફિઝિશિયન'] },
  cardiology: { label: 'Cardiologist', words: ['cardiologist', 'cardiology', 'heart specialist', 'heart doctor', 'हृदय रोग', 'दिल के डॉक्टर', 'હૃદય', 'કાર્ડિયોલોજિસ્ટ'] },
  dermatology: { label: 'Dermatologist', words: ['dermatologist', 'dermatology', 'skin specialist', 'skin doctor', 'skin clinic', 'त्वचा', 'स्किन', 'ત્વચા', 'સ્કિન'] },
  paediatrics: { label: 'Paediatrician', words: ['paediatrician', 'pediatrician', 'paediatrics', 'pediatrics', 'child specialist', 'children doctor', "children's doctor", 'बच्चों के डॉक्टर', 'बाल रोग', 'બાળરોગ', 'બાળકોના ડૉક્ટર'] },
  gynaecology: { label: 'Gynaecologist', words: ['gynaecologist', 'gynecologist', 'gynaecology', 'gynecology', 'obstetrician', 'obgyn', 'women doctor', "women's health", 'स्त्री रोग', 'સ્ત્રીરોગ'] },
  ent: { label: 'ENT specialist', words: ['ent', 'ear nose throat', 'otolaryngologist', 'नाक कान गला', 'કાન નાક ગળા'] },
  eye: { label: 'Eye specialist', words: ['eye specialist', 'eye doctor', 'eye clinic', 'ophthalmologist', 'ophthalmology', 'optometrist', 'आँख', 'आंख', 'નેત્ર', 'આંખ'] },
  orthopaedics: { label: 'Orthopaedic', words: ['orthopaedic', 'orthopedic', 'orthopaedics', 'orthopedics', 'bone doctor', 'bone specialist', 'joint specialist', 'हड्डी', 'હાડકાં'] },
  physiotherapy: { label: 'Physiotherapist', words: ['physiotherapist', 'physiotherapy', 'physio', 'फिजियो', 'ફિઝિયો'] },
  psychiatry: { label: 'Psychiatrist', words: ['psychiatrist', 'psychiatry', 'mental health', 'psychologist', 'counsellor', 'मनोचिकित्सक', 'મનોચિકિત્સક'] },
  neurology: { label: 'Neurologist', words: ['neurologist', 'neurology', 'nerve specialist', 'न्यूरोलॉजिस्ट', 'ન્યુરોલોજિસ્ટ'] },
  gastroenterology: { label: 'Gastroenterologist', words: ['gastroenterologist', 'gastroenterology', 'gastro', 'stomach specialist', 'पेट के डॉक्टर'] },
  urology: { label: 'Urologist', words: ['urologist', 'urology'] },
  nephrology: { label: 'Nephrologist', words: ['nephrologist', 'nephrology', 'kidney specialist'] },
  pulmonology: { label: 'Pulmonologist', words: ['pulmonologist', 'pulmonology', 'chest physician', 'lung specialist'] },
  endocrinology: { label: 'Endocrinologist', words: ['endocrinologist', 'endocrinology', 'diabetologist', 'thyroid specialist', 'diabetes specialist'] },
  oncology: { label: 'Oncologist', words: ['oncologist', 'oncology', 'cancer specialist'] },
  ayush: { label: 'Ayurveda / Homeopathy', words: ['ayurveda', 'ayurvedic', 'homeopathy', 'homoeopathy', 'homeopath', 'bams', 'bhms', 'ayush', 'आयुर्वेद', 'होम्योपैथी', 'આયુર્વેદ', 'હોમિયોપેથી'] },
  lab: { label: 'Diagnostic lab', words: ['diagnostic', 'pathology', 'lab', 'laboratory', 'blood test centre', 'blood test center', 'scan centre', 'x-ray centre', 'लैब', 'લેબ'] },
};

/** Clinic kinds (clinics.specialty) that belong to each search specialty. */
const CLINIC_KIND: Record<string, string> = {
  dental: 'dental', general: 'general', paediatrics: 'paediatrics', dermatology: 'dermatology', gynaecology: 'gynaecology',
  ent: 'ent', eye: 'eye', orthopaedics: 'orthopaedics', physiotherapy: 'physiotherapy', ayush: 'ayush', lab: 'lab',
};

/** Clinic kinds that are healthcare (their staff are doctors with registration details). */
export const HEALTHCARE_KINDS = new Set([
  'general', 'multispeciality', 'dental', 'paediatrics', 'dermatology', 'gynaecology', 'ent', 'eye', 'orthopaedics',
  'physiotherapy', 'ayush', 'other', 'lab',
]);

/** Public directory sections. */
export const CATEGORIES = ['doctor', 'clinic', 'hospital', 'company', 'finance'] as const;
export type Category = (typeof CATEGORIES)[number];

const FINANCE_KINDS = new Set(['ca', 'advisor']);

/** Which directory section an organisation appears in. Doctors come from healthcare organisations. */
export function categoryOf(kind: string, facilityType: string): Exclude<Category, 'doctor'> {
  if (FINANCE_KINDS.has(kind)) return 'finance';
  if (!HEALTHCARE_KINDS.has(kind)) return 'company';
  return facilityType === 'hospital' ? 'hospital' : 'clinic';
}

export const FACILITY_TYPES = ['clinic', 'hospital', 'diagnostic_centre', 'healthcare_company'] as const;
export type FacilityType = (typeof FACILITY_TYPES)[number];
export const FACILITY_LABEL: Record<FacilityType, string> = {
  clinic: 'Clinic',
  hospital: 'Hospital',
  diagnostic_centre: 'Diagnostic centre',
  healthcare_company: 'Healthcare company',
};

function hasWord(text: string, word: string): boolean {
  if (/^[a-z' -]+$/.test(word)) return new RegExp(`(?:^|[^a-z])${word.replace(/[-]/g, '[- ]?')}(?:s|es)?(?:$|[^a-z])`).test(text);
  return text.includes(word);
}

/** Specialty keys mentioned in a search or message. */
export function specialtiesIn(text: string): string[] {
  const t = ` ${text.toLowerCase()} `;
  return Object.entries(SEARCH_SPECIALTIES).filter(([, s]) => s.words.some((w) => hasWord(t, w))).map(([k]) => k);
}

/** Does a doctor's specialty (free text) or a clinic's kind belong to this search specialty? */
export function doctorMatches(key: string, doctorSpecialty: string): boolean {
  const s = SEARCH_SPECIALTIES[key];
  if (!s) return false;
  const t = ` ${doctorSpecialty.toLowerCase()} `;
  return s.words.some((w) => hasWord(t, w)) || hasWord(t, s.label.toLowerCase());
}

export function clinicKindMatches(key: string, clinicKind: string): boolean {
  return CLINIC_KIND[key] === clinicKind;
}
