/**
 * Demo data for local development and the public demo: one multispeciality clinic in Vadodara
 * (general physician, dentist, child specialist and skin doctor) with staff, timings, treatment
 * packages and a small sample drug list. The drug list is a placeholder; production needs a licensed Indian
 * brand and generic drug database.
 *
 * Sign in with any of these mobiles (OTP is shown in dev mode):
 *   9000000001 owner · 9000000002 doctor · 9000000003 receptionist · 9000000004 nurse · 9000000005 accountant
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { loadEnv } from '../src/config/load-env';

loadEnv();
const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

const DRUGS: [brand: string, generic: string, strength: string | null, form: string][] = [
  ['Mox', 'Amoxicillin', '500 mg', 'capsule'],
  ['Augmentin', 'Amoxicillin + Clavulanic acid', '625 mg', 'tablet'],
  ['Clavam', 'Amoxicillin + Clavulanic acid', '625 mg', 'tablet'],
  ['Azithral', 'Azithromycin', '500 mg', 'tablet'],
  ['Dalacin C', 'Clindamycin', '300 mg', 'capsule'],
  ['Metrogyl', 'Metronidazole', '400 mg', 'tablet'],
  ['Zerodol', 'Aceclofenac', '100 mg', 'tablet'],
  ['Zerodol-P', 'Aceclofenac + Paracetamol', '100/325 mg', 'tablet'],
  ['Ketorol DT', 'Ketorolac', '10 mg', 'tablet'],
  ['Brufen', 'Ibuprofen', '400 mg', 'tablet'],
  ['Combiflam', 'Ibuprofen + Paracetamol', '400/325 mg', 'tablet'],
  ['Dolo', 'Paracetamol', '650 mg', 'tablet'],
  ['Crocin', 'Paracetamol', '500 mg', 'tablet'],
  ['Calpol', 'Paracetamol', '250 mg/5 ml', 'syrup'],
  ['Chymoral Forte', 'Trypsin + Chymotrypsin', null, 'tablet'],
  ['Pan', 'Pantoprazole', '40 mg', 'tablet'],
  ['Pan-D', 'Pantoprazole + Domperidone', '40/30 mg', 'capsule'],
  ['Omez', 'Omeprazole', '20 mg', 'capsule'],
  ['Ondem', 'Ondansetron', '4 mg', 'tablet'],
  ['Hexidine', 'Chlorhexidine', '0.2%', 'mouthwash'],
  ['Rexidin', 'Chlorhexidine', '0.2%', 'mouthwash'],
  ['Mucopain', 'Benzocaine', '20%', 'gel'],
  ['Metrohex', 'Metronidazole + Chlorhexidine', null, 'gel'],
  ['Montair LC', 'Montelukast + Levocetirizine', '10/5 mg', 'tablet'],
  ['Allegra', 'Fexofenadine', '120 mg', 'tablet'],
  ['Cetzine', 'Cetirizine', '10 mg', 'tablet'],
  ['Becosules', 'Vitamin B complex + Vitamin C', null, 'capsule'],
  ['Shelcal', 'Calcium + Vitamin D3', '500 mg', 'tablet'],
  ['Glycomet', 'Metformin', '500 mg', 'tablet'],
  ['Telma', 'Telmisartan', '40 mg', 'tablet'],
  ['Amlong', 'Amlodipine', '5 mg', 'tablet'],
  ['Thyronorm', 'Levothyroxine', '50 mcg', 'tablet'],
  ['Ecosprin', 'Aspirin', '75 mg', 'tablet'],
  ['Atorva', 'Atorvastatin', '10 mg', 'tablet'],
  ['Electral', 'Oral rehydration salts', null, 'powder'],
  ['Azee', 'Azithromycin', '200 mg/5 ml', 'syrup'],
  ['Ibugesic Plus', 'Ibuprofen + Paracetamol', '100/162.5 mg/5 ml', 'syrup'],
  ['Levocet', 'Levocetirizine', '5 mg', 'tablet'],
  ['Sinarest', 'Paracetamol + Phenylephrine + Chlorpheniramine', null, 'tablet'],
  ['Candid', 'Clotrimazole', '1%', 'cream'],
  ['Betnovate-N', 'Betamethasone + Neomycin', null, 'cream'],
  ['Permite', 'Permethrin', '5%', 'cream'],
  ['Ciplox', 'Ciprofloxacin', '0.3%', 'eye drops'],
  ['Vigamox', 'Moxifloxacin', '0.5%', 'eye drops'],
  ['Otogesic', 'Benzocaine + Phenazone', null, 'ear drops'],
  ['Volini', 'Diclofenac', null, 'gel'],
  ['Folvite', 'Folic acid', '5 mg', 'tablet'],
  ['Duphaston', 'Dydrogesterone', '10 mg', 'tablet'],
];

const CLINIC = {
  name: 'Sanjivani Multispeciality Clinic',
  specialty: 'multispeciality',
  faq: [
    'Parking is available in the building basement.',
    'We accept UPI, cards and cash.',
    'Doctors here: general physician, dentist, child specialist and skin doctor.',
    'Child vaccinations are given on weekday mornings; bring the vaccination card.',
    'Root canal treatment usually needs 2–3 sittings.',
  ].join('\n'),
};
/** Earlier demo builds seeded a dental-only clinic under this name; it is turned into the clinic above. */
const OLD_NAME = 'Smile Dental Care';
const DEMO_WHATSAPP = '919000000099';

const DOCTORS = [
  { key: 'priya', name: 'Dr. Priya Shah', qualification: 'MBBS, MD (Medicine)', specialty: 'General Physician', registrationNumber: 'G-12345', registrationCouncil: 'Gujarat Medical Council', feePaise: 50000 },
  { key: 'rahul', name: 'Dr. Rahul Mehta', qualification: 'BDS', specialty: 'Dentist', registrationNumber: 'A-23456', registrationCouncil: 'Gujarat State Dental Council', feePaise: 40000 },
  { key: null, name: 'Dr. Anjali Trivedi', qualification: 'MBBS, DCH', specialty: 'Paediatrician', registrationNumber: 'G-34567', registrationCouncil: 'Gujarat Medical Council', feePaise: 60000 },
  { key: null, name: 'Dr. Karan Bhatt', qualification: 'MBBS, MD (Dermatology)', specialty: 'Dermatologist', registrationNumber: 'G-45678', registrationCouncil: 'Gujarat Medical Council', feePaise: 70000 },
] as const;

const PACKAGES = [
  { name: 'Root canal, molar', sittings: 3, pricePaise: 600000, gstRate: 0 },
  { name: 'Physiotherapy, 10 sessions', sittings: 10, pricePaise: 500000, gstRate: 0 },
  { name: 'Laser hair removal, 6 sessions', sittings: 6, pricePaise: 1200000, gstRate: 18 },
];

async function main() {
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;

    // Add any sample drug that is missing, so older demo databases get the newer ones too.
    const have = new Set((await tx.drug.findMany({ select: { brand: true } })).map((d) => d.brand));
    const missing = DRUGS.filter(([brand]) => !have.has(brand));
    if (missing.length) {
      await tx.drug.createMany({ data: missing.map(([brand, generic, strength, form]) => ({ brand, generic, strength, form })) });
    }

    const existing = await tx.clinic.findFirst({ where: { OR: [{ name: CLINIC.name }, { name: OLD_NAME, whatsappNumber: DEMO_WHATSAPP }] } });
    if (existing?.name === CLINIC.name) {
      console.log('Demo clinic already seeded');
      return;
    }

    const user = (mobile: string, name: string) => tx.user.upsert({ where: { mobile }, create: { mobile, name }, update: {} });
    const owner = await user('919000000001', 'Dr. Priya Shah');
    const doc = await user('919000000002', 'Dr. Rahul Mehta');
    const userOf = { priya: owner.id, rahul: doc.id } as const;

    let clinic;
    if (existing) {
      // Upgrade the old dental-only demo in place, keeping its patients, visits and bills.
      clinic = await tx.clinic.update({ where: { id: existing.id }, data: CLINIC });
    } else {
      clinic = await tx.clinic.create({
        data: {
          ...CLINIC,
          address: '12 Alkapuri Arcade, R C Dutt Road, Alkapuri',
          city: 'Vadodara',
          phone: '+91 265 000 0000',
          mapUrl: 'https://maps.google.com/?q=Alkapuri+Vadodara',
          whatsappNumber: DEMO_WHATSAPP,
        },
      });
      const rec = await user('919000000003', 'Komal Patel');
      const nurse = await user('919000000004', 'Neha Desai');
      const accountant = await user('919000000005', 'Jignesh Shah');
      await tx.membership.createMany({
        data: [
          { clinicId: clinic.id, userId: owner.id, role: 'OWNER' },
          { clinicId: clinic.id, userId: doc.id, role: 'DOCTOR' },
          { clinicId: clinic.id, userId: rec.id, role: 'RECEPTIONIST' },
          { clinicId: clinic.id, userId: nurse.id, role: 'NURSE' },
          { clinicId: clinic.id, userId: accountant.id, role: 'ACCOUNTANT' },
        ],
      });
      await tx.patient.createMany({
        data: [
          { clinicId: clinic.id, name: 'Amit Joshi', mobile: '919811111111', ageYears: 34, gender: 'male', language: 'gu' },
          { clinicId: clinic.id, name: 'Sunita Rao', mobile: '919822222222', ageYears: 52, gender: 'female', allergies: ['Penicillin'], chronicConditions: ['Diabetes'] },
          { clinicId: clinic.id, name: 'Aarav Patel', mobile: '919833333333', ageYears: 6, gender: 'male', language: 'gu' },
        ],
      });
    }

    for (const { key, ...d } of DOCTORS) {
      const userId = key ? userOf[key] : null;
      const found = await tx.doctor.findFirst({ where: { clinicId: clinic.id, OR: [{ name: d.name }, ...(userId ? [{ userId }] : [])] } });
      if (found) {
        await tx.doctor.update({ where: { id: found.id }, data: d });
        continue;
      }
      const row = await tx.doctor.create({ data: { ...d, clinicId: clinic.id, userId, slotMinutes: 15 } });
      for (let weekday = 1; weekday <= 6; weekday++) {
        await tx.doctorSchedule.createMany({
          data: [
            { clinicId: clinic.id, doctorId: row.id, weekday, startTime: '10:00', endTime: '13:30' },
            { clinicId: clinic.id, doctorId: row.id, weekday, startTime: '17:00', endTime: '20:30' },
          ],
        });
      }
    }

    const pkgNames = new Set((await tx.treatmentPackage.findMany({ where: { clinicId: clinic.id }, select: { name: true } })).map((p) => p.name));
    const newPkgs = PACKAGES.filter((p) => !pkgNames.has(p.name));
    if (newPkgs.length) await tx.treatmentPackage.createMany({ data: newPkgs.map((p) => ({ ...p, clinicId: clinic.id })) });

    console.log(`${existing ? 'Updated' : 'Seeded'} demo clinic ${clinic.id}`);
  });
}

main().finally(() => db.$disconnect());
