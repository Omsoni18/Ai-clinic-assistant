import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { AdminService } from '../src/admin/admin.service';
import { PrismaService } from '../src/db/prisma.service';
import { StorageService } from '../src/storage/storage.service';
import { accessCodeFor, adminLogin, bootApp, careLink, http, login, loginTo, owner, resetDb, seedClinic, stepUp, TEST_ADMIN_PASSCODE, totpCode, useAdminPasscodeFor } from './helpers';

const HOUR = 3600_000;
const PDF = Buffer.from('%PDF-1.4\n% rx\n%%EOF');

const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
    return fn(tx);
  });

const withEnv = async (vars: Record<string, string>, fn: () => Promise<void>) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { await fn(); } finally {
    for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
};

describe('security: authentication, workspaces and authorization', () => {
  let app: INestApplication;
  let a: Awaited<ReturnType<typeof seedClinic>>;
  let b: Awaited<ReturnType<typeof seedClinic>>;
  /** A second doctor at clinic A who does not treat Amit. */
  const DOC2 = '9810000002';
  let doc2Id: string;
  let visitA: string; // Amit's visit with doctor 1 at A
  let rxA: string;    // its signed prescription
  let visitB: string; // a visit at clinic B
  let rxB: string;
  let apptA: string;  // Amit's upcoming appointment at A
  let apptSunita: string;

  beforeAll(async () => {
    await resetDb();
    a = await seedClinic('Secure A', '93000');
    b = await seedClinic('Secure B', '93100');
    ({ app } = await bootApp());
    await app.get(StorageService).put(`prescriptions/${a.clinic.id}/sec.pdf`, PDF);
    const ids = await asOwner(async (tx) => {
      const u = await tx.user.create({ data: { mobile: `91${DOC2}`, name: 'Dr Two' } });
      await tx.membership.create({ data: { userId: u.id, clinicId: a.clinic.id, role: 'DOCTOR' } });
      const d2 = await tx.doctor.create({ data: { clinicId: a.clinic.id, userId: u.id, name: 'Dr. Two', qualification: 'BDS', registrationNumber: 'G-2', registrationCouncil: 'GDC', specialty: 'Dentist', feePaise: 50000 } });
      const mkAppt = (clinicId: string, patientId: string, doctorId: string, at: Date, token: number, status = 'BOOKED') =>
        tx.appointment.create({ data: { clinicId, patientId, doctorId, date: new Date(at.toISOString().slice(0, 10)), startsAt: at, endsAt: new Date(at.getTime() + HOUR / 2), token, source: 'DESK', status: status as never } });
      const past = await mkAppt(a.clinic.id, a.patients[0].id, a.doctor.id, new Date(Date.now() - 72 * HOUR), 1, 'DONE');
      const v = await tx.visit.create({ data: { clinicId: a.clinic.id, appointmentId: past.id, patientId: a.patients[0].id, doctorId: a.doctor.id, diagnosis: 'Pulpitis' } });
      const rx = await tx.prescription.create({ data: { clinicId: a.clinic.id, visitId: v.id, patientId: a.patients[0].id, doctorId: a.doctor.id, status: 'SIGNED', signedAt: new Date(), diagnosis: 'Pulpitis', pdfPath: `prescriptions/${a.clinic.id}/sec.pdf` } });
      const future = await mkAppt(a.clinic.id, a.patients[0].id, a.doctor.id, new Date(Date.now() + 48 * HOUR), 1);
      const sunita = await mkAppt(a.clinic.id, a.patients[1].id, a.doctor.id, new Date(Date.now() + 49 * HOUR), 2);
      const vb = await tx.visit.create({ data: { clinicId: b.clinic.id, patientId: b.patients[0].id, doctorId: b.doctor.id } });
      const rxb = await tx.prescription.create({ data: { clinicId: b.clinic.id, visitId: vb.id, patientId: b.patients[0].id, doctorId: b.doctor.id, status: 'SIGNED', signedAt: new Date(), pdfPath: `prescriptions/${a.clinic.id}/sec.pdf` } });
      return { d2: d2.id, v: v.id, rx: rx.id, future: future.id, sunita: sunita.id, vb: vb.id, rxb: rxb.id };
    });
    doc2Id = ids.d2; visitA = ids.v; rxA = ids.rx; apptA = ids.future; apptSunita = ids.sunita; visitB = ids.vb; rxB = ids.rxb;
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  // ------------------------------------------------------------------ OTP

  describe('OTP', () => {
    it('stores codes only as keyed hashes and never writes them to the log', async () => {
      const writes: string[] = [];
      const orig = process.stdout.write.bind(process.stdout);
      (process.stdout as any).write = (chunk: any, ...rest: any[]) => { writes.push(String(chunk)); return orig(chunk, ...rest); };
      let code = '';
      try {
        code = (await http(app).post('/auth/otp/request').send({ mobile: '9811111111' }).expect(200)).body.devCode;
      } finally {
        (process.stdout as any).write = orig;
      }
      expect(code).toMatch(/^\d{6}$/);
      expect(writes.join('')).not.toContain(code);
      const row = await asOwner((tx) => tx.otpCode.findFirst({ where: { mobile: '919811111111' }, orderBy: { createdAt: 'desc' } }));
      expect(row!.codeHash).not.toContain(code);
      expect(row!.codeHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('does not reveal whether a number is registered', async () => {
      const known = await http(app).post('/auth/otp/request').send({ mobile: a.users.owner.mobile }).expect(200);
      const unknown = await http(app).post('/auth/otp/request').send({ mobile: '9822222222' }).expect(200);
      const shape = (b: any) => Object.keys(b).filter((k) => k !== 'devCode').sort();
      expect(shape(known.body)).toEqual(shape(unknown.body));
      const w1 = await http(app).post('/auth/otp/verify').send({ mobile: a.users.owner.mobile, code: '000001' }).expect(400);
      const w2 = await http(app).post('/auth/otp/verify').send({ mobile: '9822222222', code: '000001' }).expect(400);
      expect(w1.body.message).toBe(w2.body.message);
    });

    it('rejects an invalid code', async () => {
      const mobile = '9833333333';
      await http(app).post('/auth/otp/request').send({ mobile }).expect(200);
      const r = await http(app).post('/auth/otp/verify').send({ mobile, code: '123456' }).expect(400);
      expect(r.body.code).toBe('INVALID_OTP');
      await http(app).post('/auth/otp/verify').send({ mobile, code: '12ab56' }).expect(400);
    });

    it('rejects an expired code even when it is right', async () => {
      const mobile = '9844444444';
      const { devCode } = (await http(app).post('/auth/otp/request').send({ mobile }).expect(200)).body;
      await asOwner((tx) => tx.otpCode.updateMany({ where: { mobile: `91${mobile}` }, data: { expiresAt: new Date(Date.now() - 1000) } }));
      await http(app).post('/auth/otp/verify').send({ mobile, code: devCode }).expect(400);
    });

    it('a code signs in once only', async () => {
      const mobile = '9855555555';
      const { devCode } = (await http(app).post('/auth/otp/request').send({ mobile }).expect(200)).body;
      await http(app).post('/auth/otp/verify').send({ mobile, code: devCode, register: true }).expect(200);
      await http(app).post('/auth/otp/verify').send({ mobile, code: devCode }).expect(400);
    });

    it('caps tries per code even when guesses arrive in parallel', async () => {
      const mobile = '9866666666';
      const { devCode } = (await http(app).post('/auth/otp/request').send({ mobile }).expect(200)).body;
      const wrong = devCode === '999999' ? '999998' : '999999';
      await Promise.all(Array.from({ length: 12 }, () => http(app).post('/auth/otp/verify').send({ mobile, code: wrong })));
      const row = await asOwner((tx) => tx.otpCode.findFirst({ where: { mobile: `91${mobile}` }, orderBy: { createdAt: 'desc' } }));
      expect(row!.attempts).toBeLessThanOrEqual(5);
      // The right code no longer works: the code is burned (400) or the number is locked (429).
      const late = await http(app).post('/auth/otp/verify').send({ mobile, code: devCode });
      expect([400, 429]).toContain(late.status);
    });

    it('locks the number after repeated wrong codes (brute force), even for the right code', async () => {
      const mobile = '9877777777';
      await withEnv({ OTP_FAILURES_BEFORE_LOCK: '4' }, async () => {
        for (let i = 0; i < 4; i++) {
          await http(app).post('/auth/otp/request').send({ mobile }).expect(200);
          await http(app).post('/auth/otp/verify').send({ mobile, code: '000000' }).expect(400);
        }
        const req = await http(app).post('/auth/otp/request').send({ mobile }).expect(429);
        expect(req.body.code).toBe('LOCKED');
        const locked = await asOwner((tx) => tx.securityEvent.count({ where: { type: 'otp_locked', mobileHint: { endsWith: '7777' } } }));
        expect(locked).toBe(1);
      });
    });

    it('limits codes sent to one number', async () => {
      await withEnv({ OTP_CODES_PER_15_MIN: '2' }, async () => {
        await http(app).post('/auth/otp/request').send({ mobile: '9888888871' }).expect(200);
        await http(app).post('/auth/otp/request').send({ mobile: '9888888871' }).expect(200);
        await http(app).post('/auth/otp/request').send({ mobile: '9888888871' }).expect(429);
      });
    });

    it('enforces a resend cooldown and a per-network limit', async () => {
      await withEnv({ OTP_RESEND_SECONDS: '30' }, async () => {
        await http(app).post('/auth/otp/request').send({ mobile: '9888888881' }).expect(200);
        const r = await http(app).post('/auth/otp/request').send({ mobile: '9888888881' }).expect(429);
        expect(r.body.code).toBe('RESEND_COOLDOWN');
        expect(r.body.retryAfter).toBeGreaterThan(0);
      });
      await owner.$executeRawUnsafe(`DELETE FROM rate_limits WHERE key LIKE 'otp-req-ip:%'`);
      await withEnv({ OTP_IP_REQUESTS_PER_15_MIN: '3' }, async () => {
        for (let i = 0; i < 3; i++) await http(app).post('/auth/otp/request').send({ mobile: `988888889${i}` }).expect(200);
        await http(app).post('/auth/otp/request').send({ mobile: '9888888899' }).expect(429);
      });
      await owner.$executeRawUnsafe(`DELETE FROM rate_limits WHERE key LIKE 'otp-req-ip:%'`);
    });
  });

  // ------------------------------------------------------------------ Logins per portal

  describe('portal logins', () => {
    it('doctor: the doctor portal opens their clinic; the server decides the role', async () => {
      const { body } = await login(app, a.users.doctor.mobile, 'doctor');
      expect(body).toMatchObject({ workspace: 'CLINIC', clinicId: a.clinic.id, role: 'DOCTOR' });
      expect(body.workspaces).toEqual([expect.objectContaining({ kind: 'CLINIC', isDoctor: true, role: 'DOCTOR' })]);
      expect(body.token).toBeTruthy();
    });

    it('clinic: the owner opens the clinic workspace with Software, Finance and Health (with the clinic code)', async () => {
      // The Client portal is for businesses that are not hospitals or clinics: the clinic code is refused there, nothing opens.
      const asClient = await login(app, a.users.owner.mobile, 'client');
      expect(asClient.body.workspace).toBeNull();
      const r = await http(app, asClient.token).post('/auth/portal').send({ portal: 'client', accessCode: accessCodeFor(a.clinic.id) }).expect(403);
      expect(r.body.code).toBe('INVALID_ACCESS_CODE');
      const { token, body } = await login(app, a.users.owner.mobile, 'clinic');
      expect(body).toMatchObject({ workspace: 'CLINIC', role: 'OWNER' });
      const o = await http(app, token).get('/client').expect(200);
      expect(o.body.areas).toEqual({ software: true, finance: true, health: true });
      expect(o.body.clinician).toBe(false);
    });

    it('picking a portal grants nothing: the patient portal is refused to staff with no patient record', async () => {
      const { token, body } = await login(app, a.users.receptionist.mobile, 'patient');
      expect(body.workspace).toBeNull(); // no PATIENT workspace exists for this number
      expect(body.workspaces.map((w: any) => w.kind)).toEqual(['CLINIC']);
      await http(app, token).post('/auth/workspace').send({ kind: 'PATIENT' }).expect(403);
      await http(app, token).post('/auth/workspace').send({ kind: 'ADMIN' }).expect(403);
      await http(app, token).get('/portal').expect(403);
    });

    it('patient: opens only the patient portal', async () => {
      const { token, body } = await login(app, '9300011111', 'patient'); // Amit at clinic A
      expect(body.workspace).toBe('PATIENT');
      await http(app, token).get('/portal').expect(200);
      await http(app, token).get('/patients').expect(403);
      await http(app, token).get('/client').expect(403);
    });

    it('multi-role: an owner who is also a patient chooses; the choice is checked on the server', async () => {
      await asOwner((tx) => tx.patient.create({ data: { clinicId: b.clinic.id, name: 'Owner As Patient', mobile: `91${a.users.owner.mobile}` } }));
      const { token, body } = await login(app, a.users.owner.mobile);
      expect(body.workspace).toBeNull();
      expect(body.workspaces.map((w: any) => w.kind).sort()).toEqual(['CLINIC', 'PATIENT']);
      await http(app, token).get('/client').expect(403); // nothing open yet
      await http(app, token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: b.clinic.id, accessCode: b.accessCode }).expect(403); // not a member of B
      const p = await http(app, token).post('/auth/workspace').send({ kind: 'PATIENT' }).expect(200);
      await http(app, p.body.token).get('/portal').expect(200);
      await http(app, p.body.token).get('/client').expect(403);
      await http(app, token).get('/auth/me').expect(401); // the old session ended on switching
      // Moving to the clinic needs its access code, even for the owner who is already signed in.
      const noCode = await http(app, p.body.token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: a.clinic.id }).expect(403);
      expect(noCode.body.code).toBe('ACCESS_CODE_REQUIRED');
      const c = await http(app, p.body.token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: a.clinic.id, accessCode: a.accessCode }).expect(200);
      await http(app, c.body.token).get('/portal').expect(403);
      await http(app, c.body.token).get('/client').expect(200);
    });

    describe('platform admin', () => {
      let secret: string;
      it('opens only through the admin passcode, then the authenticator', async () => {
        const made = await new AdminService(app.get(PrismaService)).setAdmin('919899999991', true, 'SECURITY' as never);
        secret = made.enrolment!.secret;
        expect(made.enrolment!.recoveryCodes).toHaveLength(10);
        // An SMS code never opens admin, even for an admin, even when asked for.
        const sms = await login(app, '9899999991', 'admin');
        expect(sms.body.workspace).toBeNull();
        expect(sms.body.workspaces.map((w: any) => w.kind)).not.toContain('ADMIN');
        await http(app, sms.token).post('/auth/mfa/verify').send({ code: await totpCode(secret) }).expect(200);
        await http(app, sms.token).post('/auth/workspace').send({ kind: 'ADMIN' }).expect(403);
        // An old admin-workspace session not opened by the passcode is refused too.
        const user = await owner.user.findUniqueOrThrow({ where: { mobile: '919899999991' } });
        const sid = (await owner.session.findFirstOrThrow({ where: { userId: user.id, revokedAt: null }, orderBy: { createdAt: 'desc' } })).id;
        await owner.session.update({ where: { id: sid }, data: { workspace: 'ADMIN' } });
        const old = await http(app, sms.token).get('/admin/clinics').expect(403);
        expect(old.body.code).toBe('ADMIN_PASSCODE_ONLY');

        await useAdminPasscodeFor('9899999991');
        const r = await request(app.getHttpServer()).post('/auth/admin/passcode').send({ mobile: '9899999991', passcode: TEST_ADMIN_PASSCODE, tokenMode: 'bearer' }).expect(200);
        expect(r.body).toMatchObject({ workspace: 'ADMIN', mfaRequired: true });
        const token = r.body.token as string;
        const blocked = await http(app, token).get('/admin/clinics').expect(401);
        expect(blocked.body.code).toBe('MFA_REQUIRED');
        await http(app, token).get('/auth/sessions').expect(401); // everything waits for MFA
        await http(app, token).get('/auth/me').expect(200);
        await http(app, token).post('/auth/mfa/verify').send({ code: '000000' }).expect(400);
        const code = await totpCode(secret);
        await http(app, token).post('/auth/mfa/verify').send({ code }).expect(200);
        // First admin sign-in: the administrator access code is issued now, once, then admin opens.
        expect((await http(app, token).get('/admin/clinics').expect(403)).body.code).toBe('ADMIN_ACCESS_CODE_REQUIRED');
        expect((await http(app, token).get('/auth/me').expect(200)).body.adminAccessCodeSetupRequired).toBe(true);
        const issued = await http(app, token).post('/auth/admin/access-code/bootstrap').expect(200);
        expect(issued.body.code).toMatch(/^ADM-/);
        await http(app, token).post('/auth/admin/access-code/bootstrap').expect(403); // only once
        await http(app, token).get('/admin/clinics').expect(200);
        // Turning the passcode off (or pointing it at another number) closes admin at once.
        process.env.ADMIN_PASSCODE_MOBILE = '9899999000';
        await http(app, token).get('/admin/clinics').expect(403);
        await useAdminPasscodeFor('9899999991');
        // The same code cannot be replayed on another session.
        // From now on the passcode alone is not enough: the administrator access code is needed too.
        await request(app.getHttpServer()).post('/auth/admin/passcode').send({ mobile: '9899999991', passcode: TEST_ADMIN_PASSCODE, tokenMode: 'bearer' }).expect(401);
        const again = await request(app.getHttpServer()).post('/auth/admin/passcode').send({ mobile: '9899999991', passcode: TEST_ADMIN_PASSCODE, accessCode: issued.body.code, tokenMode: 'bearer' }).expect(200);
        await http(app, again.body.token).post('/auth/mfa/verify').send({ code }).expect(400);
      });

      it('admins see no patient data and cannot enter a clinic', async () => {
        const { token } = await adminLogin(app, '9899999991', 'SECURITY', secret);
        const r = await http(app, token).get('/admin/clinics').expect(200);
        expect(JSON.stringify(r.body)).not.toMatch(/Amit|Amoxicillin|Pulpitis/);
        await http(app, token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: a.clinic.id }).expect(403);
        await http(app, token).get(`/patients/${a.patients[0].id}`).expect(403);
        const ev = await http(app, token).get('/admin/security/events').expect(200);
        expect(JSON.stringify(ev.body)).not.toMatch(/Amit|Pulpitis/);
      });

      it('admin roles are restricted to their own area', async () => {
        const billing = (await adminLogin(app, '9899999992', 'BILLING')).token;
        await http(app, billing).get('/admin/security/events').expect(403);
        await http(app, billing).post(`/admin/clinics/${a.clinic.id}/suspend`).send({ reason: 'test it' }).expect(403);
        await http(app, billing).get(`/admin/clinics/${a.clinic.id}/subscription`).expect(200);
        const support = (await adminLogin(app, '9899999993', 'SUPPORT')).token;
        await http(app, support).post(`/admin/clinics/${a.clinic.id}/plan`).send({ plan: 'pro' }).expect(403);
        await http(app, support).post('/admin/security/revoke-sessions').send({ mobile: a.users.nurse.mobile, reason: 'x y z' }).expect(403);
      });

      it('support sees a clinic setup only while the owner allows it, and never patients', async () => {
        const support = (await adminLogin(app, '9899999994', 'SUPPORT')).token;
        await http(app, support).get(`/admin/clinics/${a.clinic.id}/support-view`).expect(403);
        const ownerTok = (await login(app, a.users.owner.mobile, 'clinic')).token;
        await http(app, ownerTok).post('/client/support-access').send({ hours: 2 }).expect(403); // needs step-up
        await stepUp(app, ownerTok);
        await http(app, ownerTok).post('/client/support-access').send({ hours: 2 }).expect(200);
        const v = await http(app, support).get(`/admin/clinics/${a.clinic.id}/support-view`).expect(200);
        expect(v.body.doctors.length).toBeGreaterThan(0);
        expect(JSON.stringify(v.body)).not.toMatch(/Amit|Sunita|razorpay_secret|Pulpitis/);
        await http(app, ownerTok).delete('/client/support-access').expect(200);
        await http(app, support).get(`/admin/clinics/${a.clinic.id}/support-view`).expect(403);
      });
    });
  });

  // ------------------------------------------------------------------ MFA and recovery

  describe('authenticator and account recovery', () => {
    it('a doctor turns on an authenticator; then every sign-in needs it; a recovery code works once', async () => {
      const first = await login(app, a.users.doctor.mobile, 'doctor');
      await http(app, first.token).post('/auth/mfa/setup').expect(403); // step-up first
      await stepUp(app, first.token);
      const setup = await http(app, first.token).post('/auth/mfa/setup').expect(200);
      expect(setup.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
      await http(app, first.token).post('/auth/mfa/enable').send({ code: '000000' }).expect(400);
      const en = await http(app, first.token).post('/auth/mfa/enable').send({ code: await totpCode(setup.body.secret) }).expect(200);
      expect(en.body.recoveryCodes).toHaveLength(10);
      const stored = await asOwner((tx) => tx.user.findUnique({ where: { id: a.users.doctor.id } }));
      expect(stored!.mfaSecretEnc).not.toContain(setup.body.secret); // encrypted at rest

      const next = await login(app, a.users.doctor.mobile, 'doctor');
      expect(next.body.mfaRequired).toBe(true);
      const blocked = await http(app, next.token).get('/patients').expect(401);
      expect(blocked.body.code).toBe('MFA_REQUIRED');
      // Lost phone: one recovery code signs in, once.
      const rec = await http(app, next.token).post('/auth/mfa/recover').send({ recoveryCode: en.body.recoveryCodes[0] }).expect(200);
      expect(rec.body.recoveryCodesLeft).toBe(9);
      // Then the clinic's access code opens the clinic, as for any clinic sign-in.
      const opened = await http(app, next.token).post('/auth/portal').send({ portal: 'clinic', accessCode: a.accessCode }).expect(200);
      next.token = opened.body.token;
      await http(app, next.token).get('/patients').expect(200);
      const third = await login(app, a.users.doctor.mobile, 'doctor');
      await http(app, third.token).post('/auth/mfa/recover').send({ recoveryCode: en.body.recoveryCodes[0] }).expect(400);
      await http(app, third.token).post('/auth/mfa/recover').send({ recoveryCode: 'aaaa-bbbb-cccc-dddd' }).expect(400);
      const ev = await asOwner((tx) => tx.securityEvent.count({ where: { userId: a.users.doctor.id, type: 'mfa_recovery_used' } }));
      expect(ev).toBe(1);

      // Turn it off again (step-up with the authenticator + a current code) for the tests below.
      await http(app, next.token).post('/auth/step-up/verify').send({ code: await totpCode(setup.body.secret) }).expect(200);
      await http(app, next.token).post('/auth/mfa/disable').send({ code: await totpCode(setup.body.secret) }).expect(200);
    });
  });

  // ------------------------------------------------------------------ Clinical authorization

  describe('clinical records', () => {
    it('a doctor sees full records of patients they treat', async () => {
      const { token } = await login(app, a.users.doctor.mobile, 'doctor');
      const p = await http(app, token).get(`/patients/${a.patients[0].id}`).expect(200);
      expect(p.body.allergies).toEqual(['Amoxicillin']);
      expect(p.body.clinicalAccess).toMatchObject({ level: 'full', basis: 'treating_doctor' });
      await http(app, token).get(`/visits/${visitA}`).expect(200);
      await http(app, token).get(`/prescriptions/${rxA}/pdf`).expect(200);
    });

    it('a doctor who does not treat the patient gets contact details only, until emergency access with a reason', async () => {
      const { token } = await login(app, DOC2, 'doctor');
      const p = await http(app, token).get(`/patients/${a.patients[0].id}`).expect(200);
      expect(p.body.allergies).toBeUndefined();
      expect(p.body.visits).toEqual([]);
      expect(p.body.clinicalAccess).toMatchObject({ level: 'contact', canRequestEmergency: true });
      await http(app, token).get(`/visits/${visitA}`).expect(403);
      await http(app, token).get(`/prescriptions/${rxA}/pdf`).expect(403);
      await http(app, token).get(`/patients/${a.patients[0].id}/files`).expect(403);
      await http(app, token).post('/visits').send({ appointmentId: apptA }).expect(403); // not their appointment

      await http(app, token).post(`/patients/${a.patients[0].id}/emergency-access`).send({ reason: 'short' }).expect(400);
      const g = await http(app, token).post(`/patients/${a.patients[0].id}/emergency-access`).send({ reason: 'Patient fainted in the waiting room, need allergies' }).expect(201);
      expect(g.body.granted).toBe(true);
      const after = await http(app, token).get(`/patients/${a.patients[0].id}`).expect(200);
      expect(after.body.allergies).toEqual(['Amoxicillin']);
      expect(after.body.clinicalAccess.basis).toBe('emergency_access');
      // The owner sees it as an alert, and it is in the audit log.
      const ownerTok = (await login(app, a.users.owner.mobile, 'clinic')).token;
      const sec = await http(app, ownerTok).get('/security/clinic').expect(200);
      expect(sec.body.emergencyAccess[0]).toMatchObject({ reason: expect.stringContaining('fainted'), user: { role: 'DOCTOR' } });
      // Grants expire.
      await owner.$executeRawUnsafe(`UPDATE access_grants SET expires_at = now() - interval '1 minute'`);
      await http(app, token).get(`/visits/${visitA}`).expect(403);
    });

    it('a clinic owner who is not a doctor never sees clinical data (client account)', async () => {
      const { token } = await login(app, a.users.owner.mobile, 'clinic');
      const p = await http(app, token).get(`/patients/${a.patients[0].id}`).expect(200);
      expect(p.body.allergies).toBeUndefined();
      expect(p.body.notes).toBeUndefined();
      expect(p.body.visits).toEqual([]);
      expect(p.body.clinicalAccess.basis).toBe('non_clinical_role');
      await http(app, token).get(`/visits/${visitA}`).expect(403);
      await http(app, token).get(`/prescriptions/${rxA}/pdf`).expect(403);
      await http(app, token).post('/visits').send({ appointmentId: apptA }).expect(403);
      await http(app, token).post(`/patients/${a.patients[0].id}/emergency-access`).send({ reason: 'I own the clinic so let me in' }).expect(403);
      // Editing cannot overwrite clinical fields either.
      await http(app, token).patch(`/patients/${a.patients[0].id}`).send({ allergies: [], notes: 'x' }).expect(200);
      const still = await asOwner((tx) => tx.patient.findUnique({ where: { id: a.patients[0].id } }));
      expect(still!.allergies).toEqual(['Amoxicillin']);
      // Health area is counts and directories only.
      const h = await http(app, token).get('/client/health').expect(200);
      expect(JSON.stringify(h.body)).not.toMatch(/Amit|Sunita|Pulpitis|Amoxicillin/);
      expect(h.body.myClinicalAccess).toBe('none');
    });

    it('no clinic can reach another clinic\'s records by id (cross-clinic IDOR)', async () => {
      const { token } = await login(app, a.users.doctor.mobile, 'doctor');
      await http(app, token).get(`/patients/${b.patients[0].id}`).expect(404);
      await http(app, token).get(`/visits/${visitB}`).expect(404);
      await http(app, token).get(`/prescriptions/${rxB}/pdf`).expect(404);
      await http(app, token).get(`/patients/${b.patients[0].id}/files`).expect(404);
      await http(app, token).post('/appointments').send({ patientId: b.patients[0].id, doctorId: a.doctor.id, startsAt: new Date(Date.now() + 96 * HOUR).toISOString() }).expect((r) => expect([400, 404]).toContain(r.status));
      await http(app, token).patch(`/appointments/${apptA}/status`).send({ status: 'CANCELLED' }).expect(200).then(() =>
        asOwner((tx) => tx.appointment.update({ where: { id: apptA }, data: { status: 'BOOKED' } })));
      const bTok = (await login(app, b.users.receptionist.mobile)).token;
      await http(app, bTok).patch(`/appointments/${apptA}/status`).send({ status: 'CANCELLED' }).expect(404);
      await http(app, bTok).post(`/appointments/${apptA}/reschedule`).send({ startsAt: new Date(Date.now() + 100 * HOUR).toISOString() }).expect(404);
    });
  });

  // ------------------------------------------------------------------ Patient portal authorization

  describe('patient portal', () => {
    it('links with consent and date of birth; another patient\'s ids lead nowhere', async () => {
      await asOwner((tx) => tx.patient.update({ where: { id: a.patients[0].id }, data: { dob: new Date('1990-05-04T00:00:00Z') } }));
      const { token } = await loginTo(app, '9300011111', 'PATIENT');
      // Knowing ids is not enough before linking.
      await http(app, token).get(`/portal/prescriptions/${rxA}/pdf`).expect(404);
      await http(app, token).post(`/portal/appointments/${apptA}/cancel`).expect(404);
      const links = await http(app, token).get('/portal/links').expect(200);
      expect(links.body.available).toEqual([expect.objectContaining({ clinicId: a.clinic.id, needsDob: true })]);
      await http(app, token).post(`/portal/links/${a.clinic.id}`).send({ consent: true }).expect(400);
      await http(app, token).post(`/portal/links/${a.clinic.id}`).send({ consent: true, dob: '1991-05-04' }).expect(400);
      await http(app, token).post(`/portal/links/${b.clinic.id}`).send({ consent: true }).expect(404); // no records there
      const ok = await http(app, token).post(`/portal/links/${a.clinic.id}`).send({ consent: true, dob: '1990-05-04' }).expect(200);
      expect(ok.body.method).toBe('otp+dob');
      const consent = await asOwner((tx) => tx.consent.count({ where: { patientId: a.patients[0].id, purpose: 'portal_access', withdrawnAt: null } }));
      expect(consent).toBe(1);

      await http(app, token).get(`/portal/prescriptions/${rxA}/pdf`).expect(200);
      // Sunita's appointment at the same clinic, and clinic B's prescription: 404, never 403.
      await http(app, token).post(`/portal/appointments/${apptSunita}/cancel`).expect(404);
      await http(app, token).get(`/portal/prescriptions/${rxB}/pdf`).expect(404);
      // Patients cannot reach any doctor's or clinic's records directly.
      await http(app, token).get(`/visits/${visitA}`).expect(403);
      await http(app, token).get(`/doctors`).expect(403);

      const log = await http(app, token).get('/portal/access-log').expect(200);
      expect(log.body.some((l: any) => l.by === 'DOCTOR')).toBe(true);
      expect(JSON.stringify(log.body)).not.toContain(a.users.doctor.id);
    });

    it('a link stops working when the clinic changes the patient\'s number (recycled number)', async () => {
      const { token } = await loginTo(app, '9300011111', 'PATIENT');
      await http(app, token).get(`/portal/prescriptions/${rxA}/pdf`).expect(200);
      await asOwner((tx) => tx.patient.update({ where: { id: a.patients[0].id }, data: { mobile: '919300099999' } }));
      await http(app, token).get(`/portal/prescriptions/${rxA}/pdf`).expect(404);
      const r = await http(app, token).get('/portal').expect(200);
      expect(JSON.stringify(r.body)).not.toContain('Amit');
      await asOwner((tx) => tx.patient.update({ where: { id: a.patients[0].id }, data: { mobile: '919300011111' } }));
    });
  });

  // ------------------------------------------------------------------ Finance

  describe('finance', () => {
    it('only the owner and accountant see finance; only the owner sees the platform subscription', async () => {
      for (const who of ['receptionist', 'nurse'] as const) {
        const t = (await login(app, a.users[who].mobile)).token;
        await http(app, t).get('/client/finance').expect(403);
        await http(app, t).get('/client/software').expect(403);
      }
      const docTok = (await login(app, a.users.doctor.mobile)).token;
      await http(app, docTok).get('/client/finance').expect(403);
      const acc = (await login(app, a.users.accountant.mobile)).token;
      const f = await http(app, acc).get('/client/finance').expect(200);
      expect(f.body.platformSubscription).toBeNull();
      await http(app, acc).get('/client/software').expect(403);
      await http(app, acc).get('/client/health').expect(403);
      await http(app, acc).get(`/patients/${a.patients[0].id}`).expect(403);
      await http(app, acc).get('/clinic/subscription').expect(403);
      const own = (await login(app, a.users.owner.mobile, 'clinic')).token;
      const fo = await http(app, own).get('/client/finance').expect(200);
      expect(fo.body.platformSubscription).toMatchObject({ plan: expect.any(String) });
    });

    it('refunds and cancelling bills need a fresh identity check', async () => {
      const acc = (await login(app, a.users.accountant.mobile)).token;
      const r = await http(app, acc).post('/billing/payments/00000000-0000-0000-0000-000000000000/refund').send({ amountPaise: 100, reason: 'test' }).expect(403);
      expect(r.body.code).toBe('STEP_UP_REQUIRED');
      const c = await http(app, acc).post('/billing/invoices/00000000-0000-0000-0000-000000000000/cancel').send({ reason: 'test' }).expect(403);
      expect(c.body.code).toBe('STEP_UP_REQUIRED');
      await stepUp(app, acc);
      await http(app, acc).post('/billing/payments/00000000-0000-0000-0000-000000000000/refund').send({ amountPaise: 100, reason: 'test' }).expect(404);
      // Step-up wears off.
      await owner.$executeRawUnsafe(`UPDATE sessions SET step_up_at = now() - interval '11 minutes' WHERE user_id = '${a.users.accountant.id}'`);
      await http(app, acc).post('/billing/payments/00000000-0000-0000-0000-000000000000/refund').send({ amountPaise: 100, reason: 'test' }).expect(403);
    });
  });

  // ------------------------------------------------------------------ Sessions and escalation

  describe('sessions and privilege escalation', () => {
    it('expired sessions stop working', async () => {
      const { token } = await login(app, a.users.nurse.mobile);
      await http(app, token).get('/patients').expect(200);
      await owner.$executeRawUnsafe(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = '${a.users.nurse.id}' AND revoked_at IS NULL`);
      await http(app, token).get('/patients').expect(401);
    });

    it('a security admin can sign someone out everywhere', async () => {
      const nurse = (await login(app, a.users.nurse.mobile)).token;
      const sec = (await adminLogin(app, '9899999995', 'SECURITY')).token;
      const r = await http(app, sec).post('/admin/security/revoke-sessions').send({ mobile: a.users.nurse.mobile, reason: 'Lost phone reported' }).expect(200);
      expect(r.body.signedOut).toBeGreaterThanOrEqual(1);
      await http(app, nurse).get('/patients').expect(401);
      const ev = await asOwner((tx) => tx.securityEvent.findFirst({ where: { userId: a.users.nurse.id, type: 'session_revoked' }, orderBy: { at: 'desc' } }));
      expect(ev?.meta).toMatchObject({ by: 'platform' });
    });

    it('forged, tampered or cross-user tokens are refused', async () => {
      const { token } = await login(app, a.users.receptionist.mobile);
      const { sid } = jwt.decode(token) as { sid: string };
      await http(app, jwt.sign({ sub: a.users.owner.id, sid }, 'test-secret')).get('/patients').expect(401); // someone else's user on my session
      await http(app, jwt.sign({ sub: a.users.receptionist.id, sid }, 'wrong-secret')).get('/patients').expect(401);
      const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: a.users.owner.id, sid })).toString('base64url')}.`;
      await http(app, none).get('/patients').expect(401);
    });

    it('staff cannot raise their own role or reach owner, admin or other-clinic powers', async () => {
      const rec = (await login(app, a.users.receptionist.mobile)).token;
      const staff = await asOwner((tx) => tx.membership.findFirst({ where: { userId: a.users.receptionist.id } }));
      await http(app, rec).patch(`/clinic/staff/${staff!.id}`).send({ role: 'OWNER' }).expect(403);
      await http(app, rec).post('/clinic/staff').send({ mobile: '9877700000', name: 'Friend', role: 'OWNER' }).expect(403);
      await http(app, rec).get('/clinic/audit').expect(403);
      await http(app, rec).post('/auth/switch').send({ clinicId: b.clinic.id }).expect(403);
      await http(app, rec).get('/admin/clinics').expect(403);
      await http(app, rec).post(`/client/health/doctors/${doc2Id}/verify-registration`).expect(403);
      const doc = (await login(app, a.users.doctor.mobile)).token;
      await http(app, doc).patch(`/doctors/${doc2Id}`).send({ registrationNumber: 'X' }).expect(403);
      await http(app, doc).get('/billing/reports/daily').expect(403);
      const after = await asOwner((tx) => tx.membership.findFirst({ where: { userId: a.users.receptionist.id } }));
      expect(after!.role).toBe('RECEPTIONIST');
    });
  });

  // ------------------------------------------------------------------ Browser sessions

  describe('browser cookies and CSRF', () => {
    it('the browser gets an HttpOnly session cookie, no token in the body, and changes need the CSRF token', async () => {
      const agent = request.agent(app.getHttpServer());
      const { devCode } = (await agent.post('/auth/otp/request').send({ mobile: a.users.nurse.mobile }).expect(200)).body;
      const v = await agent.post('/auth/otp/verify').send({ mobile: a.users.nurse.mobile, code: devCode }).expect(200);
      expect(v.body.token).toBeUndefined();
      const cookies = ([] as string[]).concat(v.headers['set-cookie'] ?? []);
      const session = cookies.find((c) => c.startsWith('cs_session='))!;
      expect(session).toMatch(/HttpOnly/i);
      expect(session).toMatch(/SameSite=Strict/i);
      const otpCsrf = decodeURIComponent(cookies.find((c) => c.startsWith('cs_csrf='))!.split(';')[0].split('=')[1]);
      expect(cookies.find((c) => c.startsWith('cs_csrf='))).not.toMatch(/HttpOnly/i);
      await agent.get('/patients').expect(403); // the clinic needs its access code first
      await agent.post('/auth/portal').send({ portal: 'clinic', accessCode: a.accessCode }).expect(403); // CSRF
      const opened = await agent.post('/auth/portal').set('x-csrf-token', otpCsrf).send({ portal: 'clinic', accessCode: a.accessCode }).expect(200);
      expect(opened.body.token).toBeUndefined();
      const csrf = decodeURIComponent(([] as string[]).concat(opened.headers['set-cookie']).find((c) => c.startsWith('cs_csrf='))!.split(';')[0].split('=')[1]);

      await agent.get('/patients').expect(200); // reads work with the cookie
      const no = await agent.patch(`/patients/${a.patients[1].id}`).send({ name: 'Sunita R' }).expect(403);
      expect(no.body.code).toBe('CSRF');
      await agent.patch(`/patients/${a.patients[1].id}`).set('x-csrf-token', 'forged').send({ name: 'Sunita R' }).expect(403);
      await agent.patch(`/patients/${a.patients[1].id}`).set('x-csrf-token', csrf).send({ name: 'Sunita Rao' }).expect(200);
      // Switching workspace with the cookie does not hand a bearer token to page scripts.
      const sw = await agent.post('/auth/switch').set('x-csrf-token', csrf).send({ clinicId: a.clinic.id }).expect(200);
      expect(sw.body.token).toBeUndefined();
      const newCsrf = decodeURIComponent(([] as string[]).concat(sw.headers['set-cookie']).find((c) => c.startsWith('cs_csrf='))!.split(';')[0].split('=')[1]);
      await agent.post('/auth/logout').set('x-csrf-token', newCsrf).expect(200);
      await agent.get('/patients').expect(401);
    });
  });

  // ------------------------------------------------------------------ Security Center

  describe('Security Center', () => {
    it('shows sign-ins, failed attempts, devices and alerts, and lets you end other sessions', async () => {
      const mobile = a.users.receptionist.mobile;
      await http(app).post('/auth/otp/request').send({ mobile }).expect(200);
      await http(app).post('/auth/otp/verify').send({ mobile, code: '000000' }).expect(400);
      const one = await login(app, mobile);
      const two = await login(app, mobile);
      const o = await http(app, two.token).get('/security/overview').expect(200);
      expect(o.body.account).toMatchObject({ mfaEnabled: false, mobile: expect.stringMatching(/^•+\d{4}$/) });
      expect(o.body.failedAttempts30d).toBeGreaterThanOrEqual(1);
      expect(o.body.lastLogin).not.toBeNull();
      expect(o.body.sessions.filter((s: any) => s.current)).toHaveLength(1);
      expect(o.body.activity.some((e: any) => e.type === 'login_failed')).toBe(true);
      await http(app, two.token).delete('/auth/sessions/others').expect(200);
      await http(app, one.token).get('/patients').expect(401);
    });

    it('flags a sign-in from a new device and network after earlier wrong codes', async () => {
      const mobile = a.users.nurse.mobile;
      await login(app, mobile);
      for (let i = 0; i < 3; i++) {
        await http(app).post('/auth/otp/request').send({ mobile }).expect(200);
        await http(app).post('/auth/otp/verify').send({ mobile, code: '000000' }).expect(400);
      }
      const { token } = await login(app, mobile);
      const o = await http(app, token).get('/security/overview').expect(200);
      const alert = o.body.alerts.find((x: any) => x.type === 'suspicious_login');
      expect(alert?.meta.reasons).toContain('failed_codes_first');
      await http(app, token).post(`/security/alerts/${alert.id}/ack`).expect(200);
      const after = await http(app, token).get('/security/overview').expect(200);
      expect(after.body.alerts.find((x: any) => x.id === alert.id)).toBeUndefined();
      // Someone else's alert cannot be dismissed.
      const other = (await login(app, a.users.receptionist.mobile)).token;
      await http(app, other).post(`/security/alerts/${alert.id}/ack`).expect(404);
    });

    it('security events and emergency grants cannot be deleted by the app', async () => {
      const db = app.get(PrismaService);
      await expect(db.system((tx) => tx.securityEvent.deleteMany({}))).rejects.toThrow();
      await expect(db.system((tx) => tx.accessGrant.deleteMany({}))).rejects.toThrow();
    });
  });
});
