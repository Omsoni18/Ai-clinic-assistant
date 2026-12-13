/**
 * Demo data for local development: one dental clinic in Vadodara with staff, timings and a
 * small sample drug list. The drug list is a placeholder; production needs a licensed Indian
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
];

async function main() {
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;

    if ((await tx.drug.count()) === 0) {
      await tx.drug.createMany({ data: DRUGS.map(([brand, generic, strength, form]) => ({ brand, generic, strength, form })) });
    }

    if (await tx.clinic.findFirst({ where: { name: 'Smile Dental Care' } })) {
      console.log('Demo clinic already seeded');
      return;
    }

    const clinic = await tx.clinic.create({
      data: {
        name: 'Smile Dental Care',
        address: '12 Alkapuri Arcade, R C Dutt Road, Alkapuri',
        city: 'Vadodara',
        phone: '+91 265 000 0000',
        mapUrl: 'https://maps.google.com/?q=Alkapuri+Vadodara',
        whatsappNumber: '919000000099',
        faq: 'Parking is available in the building basement.\nWe accept UPI, cards and cash.\nRoot canal treatment usually needs 2–3 sittings.',
      },
    });
    const user = (mobile: string, name: string) => tx.user.upsert({ where: { mobile }, create: { mobile, name }, update: {} });
    const owner = await user('919000000001', 'Dr. Priya Shah');
    const doc = await user('919000000002', 'Dr. Rahul Mehta');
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

    const doctorData = {
      clinicId: clinic.id,
      qualification: 'BDS, MDS (Endodontics)',
      registrationCouncil: 'Gujarat State Dental Council',
      specialty: 'Dentist',
      feePaise: 50000,
      slotMinutes: 15,
    };
    const priya = await tx.doctor.create({ data: { ...doctorData, userId: owner.id, name: 'Dr. Priya Shah', registrationNumber: 'A-12345' } });
    const rahul = await tx.doctor.create({
      data: { ...doctorData, userId: doc.id, name: 'Dr. Rahul Mehta', qualification: 'BDS', registrationNumber: 'A-23456', feePaise: 40000 },
    });
    for (const d of [priya, rahul]) {
      for (let weekday = 1; weekday <= 6; weekday++) {
        await tx.doctorSchedule.createMany({
          data: [
            { clinicId: clinic.id, doctorId: d.id, weekday, startTime: '10:00', endTime: '13:30' },
            { clinicId: clinic.id, doctorId: d.id, weekday, startTime: '17:00', endTime: '20:30' },
          ],
        });
      }
    }
    await tx.patient.createMany({
      data: [
        { clinicId: clinic.id, name: 'Amit Joshi', mobile: '919811111111', ageYears: 34, gender: 'male', language: 'gu' },
        { clinicId: clinic.id, name: 'Sunita Rao', mobile: '919822222222', ageYears: 52, gender: 'female', allergies: ['Penicillin'], chronicConditions: ['Diabetes'] },
      ],
    });
    console.log(`Seeded clinic ${clinic.id}`);
  });
}

main().finally(() => db.$disconnect());
