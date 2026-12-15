import type { INestApplication } from '@nestjs/common';
import { bootApp, http, login, owner, resetDb, seedClinic, careLink } from './helpers';

describe('auth, roles and clinic isolation', () => {
  let app: INestApplication;
  let a: Awaited<ReturnType<typeof seedClinic>>;
  let b: Awaited<ReturnType<typeof seedClinic>>;

  beforeAll(async () => {
    await resetDb();
    a = await seedClinic('Clinic A', '90000');
    b = await seedClinic('Clinic B', '91000');
    ({ app } = await bootApp());
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('signs in a staff member with an OTP straight into their clinic', async () => {
    const { body, token } = await login(app, a.users.receptionist.mobile);
    expect(body.clinicId).toBe(a.clinic.id);
    expect(body.role).toBe('RECEPTIONIST');
    const me = await http(app, token).get('/auth/me').expect(200);
    expect(me.body).toMatchObject({ clinicId: a.clinic.id, role: 'RECEPTIONIST' });
  });

  it('rejects a wrong OTP and locks after too many tries', async () => {
    const mobile = '9123456780';
    await http(app).post('/auth/otp/request').send({ mobile }).expect(200);
    for (let i = 0; i < 5; i++) {
      await http(app).post('/auth/otp/verify').send({ mobile, code: '000000' }).expect(400);
    }
    const res = await http(app).post('/auth/otp/verify').send({ mobile, code: '000000' }).expect(400);
    expect(res.body.message).toMatch(/expired/i);
  });

  it('lets a new user create a clinic and become its owner', async () => {
    const { token, body } = await login(app, '9123456781');
    expect(body.clinics).toEqual([]);
    await http(app, token).get('/patients').expect(403); // no clinic yet
    const res = await http(app, token).post('/auth/clinics').send({ clinicName: 'New Smile', ownerName: 'Dr. New' }).expect(201);
    expect(res.body.role).toBe('OWNER');
    const clinic = await http(app, res.body.token).get('/clinic').expect(200);
    expect(clinic.body.name).toBe('New Smile');
    expect(clinic.body.specialty).toBe('general');
  });

  it('lets a clinic of any kind sign up and change its kind later', async () => {
    const { token } = await login(app, '9123456799');
    await http(app, token).post('/auth/clinics').send({ clinicName: 'Bad Kind', ownerName: 'Dr. X', specialty: 'astrology' }).expect(400);
    const res = await http(app, token).post('/auth/clinics').send({ clinicName: 'Little Steps', ownerName: 'Dr. Kid', specialty: 'paediatrics' }).expect(201);
    expect(res.body.clinic.specialty).toBe('paediatrics');
    const owner = http(app, res.body.token);
    await owner.patch('/clinic').send({ specialty: 'dermatology' }).expect(200);
    expect((await http(app, res.body.token).get('/clinic').expect(200)).body.specialty).toBe('dermatology');
    await http(app, res.body.token).patch('/clinic').send({ specialty: 'astrology' }).expect(400);
  });

  it('lets a non-clinic business sign up and add staff without medical registration', async () => {
    const { token } = await login(app, '9123456798');
    const res = await http(app, token).post('/auth/clinics').send({ clinicName: 'Shah & Co', ownerName: 'Ketan Shah', specialty: 'ca' }).expect(201);
    expect(res.body.clinic.specialty).toBe('ca');
    const me = await http(app, res.body.token).get('/auth/me').expect(200);
    expect(me.body.clinics[0].specialty).toBe('ca');
    const owner = http(app, res.body.token);
    const doc = await owner.post('/doctors').send({ name: 'Ketan Shah', feePaise: 100000, slotMinutes: 30 }).expect(201);
    expect(doc.body.registrationNumber).toBe('');
    await http(app, res.body.token).patch(`/doctors/${doc.body.id}`).send({ specialty: 'Tax consultant' }).expect(200);
    // A clinic still has to give the doctor's registration details.
    await http(app, res.body.token).patch('/clinic').send({ specialty: 'dental' }).expect(200);
    await http(app, res.body.token).post('/doctors').send({ name: 'Dr. No Reg', feePaise: 100000, slotMinutes: 15 }).expect(400);
  });

  it('never shows one clinic’s patient to another clinic', async () => {
    const { token } = await login(app, b.users.receptionist.mobile);
    await http(app, token).get(`/patients/${a.patients[0].id}`).expect(404);
    const list = await http(app, token).get('/patients?q=a').expect(200);
    expect(list.body.map((p: { id: string }) => p.id)).not.toContain(a.patients[0].id);
  });

  it('enforces isolation in the database itself, not only in the code', async () => {
    const { PrismaService } = await import('../src/db/prisma.service');
    const db = app.get(PrismaService);
    const seen = await db.tenant(b.clinic.id, (tx) => tx.patient.findMany()); // note: no clinicId filter
    expect(seen.every((p) => p.clinicId === b.clinic.id)).toBe(true);
    await expect(
      db.tenant(b.clinic.id, (tx) => tx.patient.create({ data: { clinicId: a.clinic.id, name: 'Sneaky', mobile: '919999999999' } })),
    ).rejects.toThrow();
  });

  it('hides clinical data from the front desk', async () => {
    const { token } = await login(app, a.users.receptionist.mobile);
    const res = await http(app, token).get(`/patients/${a.patients[0].id}`).expect(200);
    expect(res.body.name).toBe('Amit Joshi');
    expect(res.body.allergies).toBeUndefined();
    expect(res.body.notes).toBeUndefined();
    expect(res.body.visits).toEqual([]);
  });

  it('shows allergies to the treating doctor and writes every read to the audit log', async () => {
    await careLink(a, a.patients[0].id);
    const { token } = await login(app, a.users.doctor.mobile);
    const res = await http(app, token).get(`/patients/${a.patients[0].id}`).expect(200);
    expect(res.body.allergies).toEqual(['Amoxicillin']);
    const ownerLogin = await login(app, a.users.owner.mobile);
    const audit = await http(app, ownerLogin.token).get(`/clinic/audit?entityId=${a.patients[0].id}`).expect(200);
    expect(audit.body.some((l: { action: string; userId: string }) => l.action === 'read' && l.userId === a.users.doctor.id)).toBe(true);
  });

  it('keeps the accountant away from patient records', async () => {
    const { token } = await login(app, a.users.accountant.mobile);
    await http(app, token).get('/patients').expect(403);
  });

  it('lets only the owner add staff', async () => {
    const rec = await login(app, a.users.receptionist.mobile);
    await http(app, rec.token).post('/clinic/staff').send({ mobile: '9123456782', name: 'X Y', role: 'NURSE' }).expect(403);
    const own = await login(app, a.users.owner.mobile);
    await http(app, own.token).post('/clinic/staff').send({ mobile: '9123456782', name: 'X Y', role: 'NURSE' }).expect(201);
    const nurse = await login(app, '9123456782');
    expect(nurse.body.role).toBe('NURSE');
  });

  describe('sessions', () => {
    it('signs out this device: the token stops working at once', async () => {
      const { token } = await login(app, a.users.nurse.mobile);
      await http(app, token).get('/patients').expect(200);
      await http(app, token).post('/auth/logout').expect(200);
      await http(app, token).get('/patients').expect(401);
    });

    it('lists your devices and signs out the others', async () => {
      const one = (await login(app, a.users.doctor.mobile)).token;
      const two = (await login(app, a.users.doctor.mobile)).token;
      const list = await http(app, two).get('/auth/sessions').expect(200);
      expect(list.body.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
      expect(list.body.length).toBeGreaterThanOrEqual(2);
      await http(app, two).delete('/auth/sessions/others').expect(200);
      await http(app, one).get('/patients').expect(401);
      await http(app, two).get('/patients').expect(200);
    });

    it('applies a role change and staff removal immediately, not at token expiry', async () => {
      const ownerToken = (await login(app, a.users.owner.mobile)).token;
      const rec = (await login(app, a.users.receptionist.mobile)).token;
      const staff = await http(app, ownerToken).get('/clinic/staff').expect(200);
      const m = staff.body.find((s: { userId?: string; user?: { mobile: string } }) =>
        s.userId === a.users.receptionist.id || s.user?.mobile === `91${a.users.receptionist.mobile}`);

      await http(app, rec).post(`/visits`).send({ appointmentId: '00000000-0000-0000-0000-000000000000' }).expect(403);
      await http(app, ownerToken).patch(`/clinic/staff/${m.id}`).send({ role: 'NURSE' }).expect(200);
      // Same token, new role: nurse endpoints now pass the role check (404: no such appointment).
      await http(app, rec).post(`/visits`).send({ appointmentId: '00000000-0000-0000-0000-000000000000' }).expect(404);

      await http(app, ownerToken).patch(`/clinic/staff/${m.id}`).send({ active: false }).expect(200);
      await http(app, rec).get('/patients').expect(401);
      await http(app, ownerToken).patch(`/clinic/staff/${m.id}`).send({ active: true, role: 'RECEPTIONIST' }).expect(200);
    });

    it('lets the owner sign a staff member out everywhere', async () => {
      const ownerToken = (await login(app, a.users.owner.mobile)).token;
      const nurse = (await login(app, a.users.nurse.mobile)).token;
      const staff = await http(app, ownerToken).get('/clinic/staff').expect(200);
      const m = staff.body.find((s: { userId?: string }) => s.userId === a.users.nurse.id);
      const res = await http(app, ownerToken).post(`/clinic/staff/${m.id}/sign-out`).expect(200);
      expect(res.body.signedOut).toBeGreaterThanOrEqual(1);
      await http(app, nurse).get('/patients').expect(401);
      // Only the owner can do this.
      const doc = (await login(app, a.users.doctor.mobile)).token;
      await http(app, doc).post(`/clinic/staff/${m.id}/sign-out`).expect(403);
    });

    it('ends idle sessions', async () => {
      const { token } = await login(app, a.users.nurse.mobile);
      await owner.$executeRawUnsafe(`UPDATE sessions SET last_seen_at = now() - interval '5 hours' WHERE revoked_at IS NULL AND user_id = '${a.users.nurse.id}'`);
      await http(app, token).get('/patients').expect(401);
    });
  });
});
