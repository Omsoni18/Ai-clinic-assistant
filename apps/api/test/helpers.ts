import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppModule } from '../src/app.module';
import { GeminiService } from '../src/ai/gemini.service';
import { PrismaClient } from '../generated/prisma/client';
import { addDays, istDate, weekday } from '../src/common/time';

/** Scripted stand-in for the Gemini client: each call returns the next queued response. */
export class FakeGemini {
  queue: unknown[] = [];
  calls: { params: any }[] = [];
  model = 'test-model';
  generate = async (params: any): Promise<any> => {
    this.calls.push({ params: structuredClone(params) });
    const next = this.queue.shift();
    if (!next) throw new Error('FakeGemini: no queued response');
    return next;
  };
}

const answer = (parts: unknown[]) => ({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] });
export function toolUse(name: string, args: Record<string, unknown>, id = `fc_${Math.random().toString(36).slice(2)}`) {
  return answer([{ functionCall: { id, name, args } }]);
}
export function say(text: string) {
  return answer([{ text }]);
}

export const owner = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL! }),
});

export async function resetDb() {
  const tables = await owner.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await owner.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
}

export async function bootApp() {
  const gemini = new FakeGemini();
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(GeminiService)
    .useValue(gemini)
    .compile();
  const app = mod.createNestApplication({ rawBody: true });
  await app.init();
  return { app, gemini };
}

export async function login(app: INestApplication, mobile: string, portal?: string): Promise<{ token: string; body: any }> {
  const r1 = await request(app.getHttpServer()).post('/auth/otp/request').send({ mobile }).expect(200);
  const r2 = await request(app.getHttpServer()).post('/auth/otp/verify').send({ mobile, code: r1.body.devCode, tokenMode: 'bearer', portal }).expect(200);
  return { token: r2.body.token, body: r2.body };
}

/** Signs in and opens one workspace (PATIENT, ADMIN or CLINIC) on the new session. */
export async function loginTo(app: INestApplication, mobile: string, kind: 'PATIENT' | 'ADMIN' | 'CLINIC', clinicId?: string) {
  const first = await login(app, mobile);
  if (first.body.workspace === kind && (!clinicId || first.body.clinicId === clinicId)) return first;
  const r = await request(app.getHttpServer()).post('/auth/workspace')
    .set('Authorization', `Bearer ${first.token}`).send({ kind, clinicId }).expect(200);
  return { token: r.body.token as string, body: { ...first.body, ...r.body } };
}

/** Next date (not today) that falls on a Monday, in IST */
export function nextMonday(): string {
  let d = addDays(istDate(), 1);
  while (weekday(d) !== 1) d = addDays(d, 1);
  return d;
}

/**
 * Creates a clinic with owner, doctor (a user), receptionist, nurse and accountant,
 * Monday 10:00–12:00 timings, and two patients.
 */
export async function seedClinic(name = 'Test Dental', prefix = '90000') {
  return owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
    const clinic = await tx.clinic.create({ data: { name, city: 'Vadodara', address: '1 Test Road', phone: '+91 265 111 1111' } });
    const mk = async (suffix: string, role: 'OWNER' | 'DOCTOR' | 'RECEPTIONIST' | 'NURSE' | 'ACCOUNTANT') => {
      const mobile = `91${prefix}${suffix}`;
      const u = await tx.user.create({ data: { mobile, name: `${role} ${name}` } });
      await tx.membership.create({ data: { userId: u.id, clinicId: clinic.id, role } });
      return { ...u, mobile: mobile.slice(2) };
    };
    const users = {
      owner: await mk('00001', 'OWNER'),
      doctor: await mk('00002', 'DOCTOR'),
      receptionist: await mk('00003', 'RECEPTIONIST'),
      nurse: await mk('00004', 'NURSE'),
      accountant: await mk('00005', 'ACCOUNTANT'),
    };
    const doctor = await tx.doctor.create({
      data: {
        clinicId: clinic.id, userId: users.doctor.id, name: 'Dr. Test Doctor', qualification: 'BDS',
        registrationNumber: 'G-1', registrationCouncil: 'Gujarat State Dental Council', specialty: 'Dentist',
        feePaise: 50000, slotMinutes: 30,
      },
    });
    await tx.doctorSchedule.create({ data: { clinicId: clinic.id, doctorId: doctor.id, weekday: 1, startTime: '10:00', endTime: '12:00' } });
    const p1 = await tx.patient.create({ data: { clinicId: clinic.id, name: 'Amit Joshi', mobile: `91${prefix}11111`, ageYears: 34, gender: 'male', allergies: ['Amoxicillin'], chronicConditions: ['Diabetes'], notes: 'Anxious patient' } });
    const p2 = await tx.patient.create({ data: { clinicId: clinic.id, name: 'Sunita Rao', mobile: `91${prefix}22222`, ageYears: 52 } });
    if ((await tx.drug.count()) === 0) {
      await tx.drug.createMany({
        data: [
          { brand: 'Zerodol-P', generic: 'Aceclofenac + Paracetamol', strength: '100/325 mg', form: 'tablet' },
          { brand: 'Mox', generic: 'Amoxicillin', strength: '500 mg', form: 'capsule' },
          { brand: 'Hexidine', generic: 'Chlorhexidine', strength: '0.2%', form: 'mouthwash' },
        ],
      });
    }
    return { clinic, users, doctor, patients: [p1, p2] };
  });
}

export const http = (app: INestApplication, token?: string) => {
  const agent = request(app.getHttpServer());
  const wrap = (m: 'get' | 'post' | 'patch' | 'put' | 'delete') => (url: string) => {
    const r = agent[m](url);
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };
  return { get: wrap('get'), post: wrap('post'), patch: wrap('patch'), put: wrap('put'), delete: wrap('delete') };
};

/** Re-confirms identity on a session (SMS code in dev mode) so sensitive actions are allowed for a few minutes. */
export async function stepUp(app: INestApplication, token: string) {
  const r = await request(app.getHttpServer()).post('/auth/step-up/request').set('Authorization', `Bearer ${token}`).expect(200);
  await request(app.getHttpServer()).post('/auth/step-up/verify').set('Authorization', `Bearer ${token}`).send({ code: r.body.devCode }).expect(200);
}

/**
 * Makes the seeded doctor a treating doctor of a patient (a past, finished appointment), so
 * the care-relationship rule lets them see that patient's clinical record.
 */
export async function careLink(seed: { clinic: { id: string }; doctor: { id: string } }, patientId: string, daysAgo = 30) {
  return owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
    const day = new Date(Date.now() - daysAgo * 86_400_000);
    const date = new Date(`${day.toISOString().slice(0, 10)}T00:00:00Z`);
    const last = await tx.appointment.findFirst({ where: { doctorId: seed.doctor.id, date }, orderBy: { token: 'desc' } });
    return tx.appointment.create({
      data: {
        clinicId: seed.clinic.id, patientId, doctorId: seed.doctor.id, date,
        startsAt: new Date(date.getTime() + 5 * 3600_000), endsAt: new Date(date.getTime() + 5.5 * 3600_000),
        token: (last?.token ?? 0) + 1, source: 'DESK', status: 'DONE',
      },
    });
  });
}

const usedSteps = new Set<string>();
/** A fresh authenticator code for this secret (each code is accepted only once). */
export async function totpCode(secret: string) {
  const { totpAt, totpCounter } = await import('../src/common/totp');
  for (;;) {
    const c = totpCounter();
    for (const step of [c, c - 1, c + 1]) {
      if (!usedSteps.has(`${secret}:${step}`)) {
        usedSteps.add(`${secret}:${step}`);
        return totpAt(secret, step);
      }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/**
 * Makes a platform admin with an authenticator and signs in the only way admin opens: the admin
 * passcode (set for this number for the test), then the authenticator code.
 */
export const TEST_ADMIN_PASSCODE = 'test admin passcode';
let testPasscodeHash: string | null = null;
export async function useAdminPasscodeFor(mobile: string) {
  const { hashPasscode } = await import('../src/auth/admin-passcode');
  testPasscodeHash ??= hashPasscode(TEST_ADMIN_PASSCODE);
  process.env.ADMIN_PASSCODE_HASH = testPasscodeHash;
  process.env.ADMIN_PASSCODE_MOBILE = mobile;
}
export async function adminLogin(app: INestApplication, mobile: string, role: 'SUPER' | 'SECURITY' | 'BILLING' | 'SUPPORT' = 'SUPER', existingSecret?: string) {
  const { AdminService } = await import('../src/admin/admin.service');
  const { PrismaService } = await import('../src/db/prisma.service');
  let secret = existingSecret;
  if (!secret) {
    const { enrolment } = await new AdminService(app.get(PrismaService)).setAdmin(`91${mobile}`, true, role as never);
    secret = enrolment?.secret ?? (await new AdminService(app.get(PrismaService)).resetMfa(`91${mobile}`)).secret;
  }
  await useAdminPasscodeFor(mobile);
  const r = await request(app.getHttpServer()).post('/auth/admin/passcode').send({ mobile, passcode: TEST_ADMIN_PASSCODE, tokenMode: 'bearer' }).expect(200);
  const token = r.body.token as string;
  await request(app.getHttpServer()).post('/auth/mfa/verify').set('Authorization', `Bearer ${token}`).send({ code: await totpCode(secret) }).expect(200);
  return { token, body: r.body, secret };
}

/**
 * Gives an organisation (or one of its branches or doctors) a contact whose numbers were
 * verified by OTP, the way the contact settings page leaves it. Public pages show only these.
 */
export async function verifiedContact(clinicId: string, c: { phone?: string; whatsapp?: string; purpose?: string; branchId?: string; doctorId?: string; isPrimary?: boolean; label?: string }) {
  return owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
    const at = new Date();
    return tx.contactPoint.create({
      data: {
        clinicId, branchId: c.branchId ?? null, doctorId: c.doctorId ?? null,
        purpose: c.purpose ?? (c.doctorId ? 'professional' : 'main'), label: c.label ?? null,
        phone: c.phone ?? null, phoneVerifiedAt: c.phone ? at : null,
        whatsapp: c.whatsapp ?? null, whatsappVerifiedAt: c.whatsapp ? at : null,
        isPrimary: c.isPrimary ?? true,
      },
    });
  });
}
