import type { INestApplication } from '@nestjs/common';
import { bootApp, http, login, owner, resetDb, seedClinic } from './helpers';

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
    const { body } = await login(app, a.users.receptionist.mobile);
    expect(body.clinicId).toBe(a.clinic.id);
    expect(body.role).toBe('RECEPTIONIST');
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

  it('shows allergies to the doctor and writes every read to the audit log', async () => {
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
});
