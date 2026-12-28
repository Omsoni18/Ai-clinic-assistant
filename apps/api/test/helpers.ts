import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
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

export async function bootApp(configure?: (app: NestExpressApplication) => void) {
  const gemini = new FakeGemini();
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(GeminiService)
    .useValue(gemini)
    .compile();
  const app = mod.createNestApplication<NestExpressApplication>({ rawBody: true });
  configure?.(app);
  await app.init();
  return { app, gemini };
}

/** Only the OTP step (registering first when the number has no account): the session opens no hospital or clinic (those need their access code). */
export async function otpLogin(app: INestApplication, mobile: string, portal?: string): Promise<{ token: string; body: any }> {
  const register = (await owner.user.count({ where: { mobile: `91${mobile}` } })) === 0;
  const r1 = await request(app.getHttpServer()).post('/auth/otp/request').send({ mobile, register }).expect(200);
  const r2 = await request(app.getHttpServer()).post('/auth/otp/verify').send({ mobile, code: r1.body.devCode, tokenMode: 'bearer', portal, register }).expect(200);
  return { token: r2.body.token, body: r2.body };
}

/**
 * Signs in the way staff do: OTP, then, for someone whose only workspace is one hospital, clinic
 * or client business, that organisation's access code (from accessCodeFor), typed into the portal
 * asked for. Other cases stop after the OTP.
 */
export async function login(app: INestApplication, mobile: string, portal?: string): Promise<{ token: string; body: any }> {
  const first = await otpLogin(app, mobile, portal);
  const wantsCode = portal === 'clinic' || portal === 'hospital' || portal === 'client' || portal === 'doctor';
  if ((portal && !wantsCode) || first.body.workspace || first.body.mfaRequired) return first;
  const coded = (first.body.workspaces as any[]).filter((w) => w.kind === 'CLINIC' && w.needsCode);
  if ((!wantsCode && first.body.workspaces.length !== 1) || coded.length !== 1 || !ORG_CODES.has(coded[0].clinicId)) return first;
  const r = await request(app.getHttpServer()).post('/auth/portal').set('Authorization', `Bearer ${first.token}`)
    .send({ portal: portal && portal !== 'doctor' ? portal : coded[0].portal, accessCode: await currentOrgCode(coded[0].clinicId) });
  if (r.status !== 200) return first; // e.g. a paused clinic: the test checks what happens next
  return { token: r.body.token as string, body: { ...first.body, ...r.body } };
}

/** Signs in and opens one workspace (PATIENT, ADMIN or CLINIC) on the new session. */
export async function loginTo(app: INestApplication, mobile: string, kind: 'PATIENT' | 'ADMIN' | 'CLINIC', clinicId?: string) {
  const first = await login(app, mobile);
  if (first.body.workspace === kind && (!clinicId || first.body.clinicId === clinicId)) return first;
  const r = await request(app.getHttpServer()).post('/auth/workspace')
    .set('Authorization', `Bearer ${first.token}`).send({ kind, clinicId, accessCode: clinicId ? await currentOrgCode(clinicId) : undefined }).expect(200);
  return { token: r.body.token as string, body: { ...first.body, ...r.body } };
}

/** Each test organisation's staff sign-in code, as its owner would have it written down. */
export const ORG_CODES = new Map<string, string>();
export const accessCodeFor = (clinicId: string) => ORG_CODES.get(clinicId)!;

/**
 * The organisation's code as its owner holds it now. A test that turned a clinic into a client
 * business (or a hospital) needs a code of the new type, as the owner would be given on that change.
 */
export async function currentOrgCode(clinicId: string) {
  const plain = ORG_CODES.get(clinicId);
  if (!plain) return undefined;
  const { orgPortal, codeTypeFor, PREFIX } = await import('../src/access-codes/codes');
  const org = await owner.clinic.findUniqueOrThrow({ where: { id: clinicId } });
  if (plain.startsWith(PREFIX[codeTypeFor(orgPortal(org))])) return plain;
  return (await issueOrgCode(clinicId)).plain;
}

/** Gives an organisation a sign-in code directly in the database (as admin would), and remembers it. */
export async function issueOrgCode(clinicId: string, opts: { days?: number } = {}) {
  const { newCode, normalize, hashCode, orgPortal, codeTypeFor } = await import('../src/access-codes/codes');
  return owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
    const org = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId } });
    const type = codeTypeFor(orgPortal(org));
    const plain = newCode(type);
    const n = normalize(plain, type)!;
    await tx.accessCode.updateMany({ where: { clinicId, kind: 'LOGIN', revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'rotated' } });
    const row = await tx.accessCode.create({
      data: { type, kind: 'LOGIN', codeHash: hashCode(n), hint: n.slice(-4), clinicId, expiresAt: new Date(Date.now() + (opts.days ?? 365) * 86_400_000) },
    });
    ORG_CODES.set(clinicId, plain);
    return { plain, row };
  });
}

/** Next date (not today) that falls on a Monday, in IST */
export function nextMonday(): string {
  let d = addDays(istDate(), 1);
  while (weekday(d) !== 1) d = addDays(d, 1);
  return d;
}

/**
 * Runs `fn` on a day when `monday` (from `nextMonday()`) is within the 7 days a public profile shows.
 * When the tests run on a Monday it is a full week away, so the clock is moved one day on for the call.
 */
export async function withMondayInView<T>(monday: string, fn: () => Promise<T>): Promise<T> {
  if (monday < addDays(istDate(), 7)) return fn();
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 24 * 3600_000 });
  try { return await fn(); } finally { vi.useRealTimers(); }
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
  }).then(async (seed) => {
    await issueOrgCode(seed.clinic.id);
    return { ...seed, accessCode: ORG_CODES.get(seed.clinic.id)! };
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
  testPasscodeHash ??= await hashPasscode(TEST_ADMIN_PASSCODE);
  process.env.ADMIN_PASSCODE_HASH = testPasscodeHash;
  process.env.ADMIN_PASSCODE_MOBILE = mobile;
}
/** Each test admin's own administrator access code (issued as the deployment bootstrap would). */
export const ADMIN_CODES = new Map<string, string>();
export async function adminCodeFor(app: INestApplication, mobile: string) {
  const { AccessCodesService } = await import('../src/access-codes/access-codes.service');
  const { PrismaService } = await import('../src/db/prisma.service');
  const user = await app.get(PrismaService).system((tx) => tx.user.findUnique({ where: { mobile: `91${mobile}` } }));
  if (!user) return undefined;
  const svc = app.get(AccessCodesService);
  if (!ADMIN_CODES.has(user.id) || (await svc.adminBootstrapAllowed(user.id))) {
    ADMIN_CODES.set(user.id, (await svc.issueAdminCode({ userId: user.id }, user.id)).code);
  }
  return ADMIN_CODES.get(user.id);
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
  const accessCode = await adminCodeFor(app, mobile);
  const r = await request(app.getHttpServer()).post('/auth/admin/passcode').send({ mobile, passcode: TEST_ADMIN_PASSCODE, accessCode, tokenMode: 'bearer' }).expect(200);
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
