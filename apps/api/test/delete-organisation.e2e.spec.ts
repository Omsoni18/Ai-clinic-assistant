import type { INestApplication } from '@nestjs/common';
import { adminLogin, bootApp, http, login, otpLogin, owner, resetDb, seedClinic } from './helpers';

const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
    return fn(tx);
  });

describe('platform admin deletes and restores an organisation', () => {
  let app: INestApplication;
  let a: Awaited<ReturnType<typeof seedClinic>>;
  let b: Awaited<ReturnType<typeof seedClinic>>;
  let adminTok: string;

  beforeAll(async () => {
    await resetDb();
    a = await seedClinic('Alpha Dental', '96200');
    b = await seedClinic('Beta Dental', '96300');
    ({ app } = await bootApp());
    adminTok = (await adminLogin(app, '9555500011')).token;
    // Some records in the append-only tables too, so the delete has to cover them.
    await asOwner(async (tx) => {
      const visit = await tx.visit.create({ data: { clinicId: a.clinic.id, patientId: a.patients[0].id, doctorId: a.doctor.id } });
      await tx.prescription.create({ data: { clinicId: a.clinic.id, visitId: visit.id, patientId: a.patients[0].id, doctorId: a.doctor.id, verifyToken: 'tok-del-1' } });
      await tx.auditLog.create({ data: { clinicId: a.clinic.id, action: 'read', entity: 'patient', entityId: a.patients[0].id } });
    });
  });
  afterAll(async () => app.close());

  it('needs the organisation paused, its exact name and a reason', async () => {
    await http(app, adminTok).post(`/admin/clinics/${a.clinic.id}/delete`).send({ confirmName: 'Alpha Dental', reason: 'Test account' }).expect(400);
    await http(app, adminTok).post(`/admin/clinics/${a.clinic.id}/suspend`).send({ reason: 'Closing test account' }).expect(200);
    const wrong = await http(app, adminTok).post(`/admin/clinics/${a.clinic.id}/delete`).send({ confirmName: 'Alpha', reason: 'Test account' }).expect(400);
    expect(wrong.body.message).toMatch(/does not match/);
    await http(app, adminTok).post(`/admin/clinics/${a.clinic.id}/delete`).send({ confirmName: 'Alpha Dental', reason: '' }).expect(400);
  });

  it('the app role can list deletions but never read their contents', async () => {
    const { PrismaService } = await import('../src/db/prisma.service');
    const db = app.get(PrismaService);
    await expect(db.system((tx) => tx.$queryRaw`SELECT snapshot FROM deleted_organisations`)).rejects.toThrow(/permission denied/);
  });

  it('clinic staff cannot delete organisations', async () => {
    const ownerTok = (await login(app, b.users.owner.mobile)).token;
    await http(app, ownerTok).post(`/admin/clinics/${a.clinic.id}/delete`).send({ confirmName: 'Alpha Dental', reason: 'Test account' }).expect(403);
  });

  let deletionId: string;
  it('removes the organisation and everything in it, and leaves the others alone', async () => {
    const r = await http(app, adminTok).post(`/admin/clinics/${a.clinic.id}/delete`).send({ confirmName: 'Alpha Dental', reason: 'Test account' }).expect(200);
    deletionId = r.body.deletionId;
    expect(r.body.counts).toMatchObject({ clinics: 1, patients: 2, memberships: 5, prescriptions: 1, audit_logs: expect.any(Number) });

    const list = await http(app, adminTok).get('/admin/clinics').expect(200);
    expect(list.body.map((c: any) => c.name)).toEqual(['Beta Dental']);
    const left = await asOwner(async (tx) => ({
      patients: await tx.patient.count({ where: { clinicId: a.clinic.id } }),
      codes: await tx.accessCode.count({ where: { clinicId: a.clinic.id } }),
      audit: await tx.auditLog.count({ where: { clinicId: a.clinic.id } }),
      beta: await tx.patient.count({ where: { clinicId: b.clinic.id } }),
      users: await tx.user.count({ where: { mobile: `91${a.users.owner.mobile}` } }),
    }));
    expect(left).toEqual({ patients: 0, codes: 0, audit: 0, beta: 2, users: 1 });

    // Its staff can no longer get into it.
    const ownerA = await otpLogin(app, a.users.owner.mobile);
    expect(ownerA.body.clinics ?? []).toEqual([]);

    const deleted = await http(app, adminTok).get('/admin/deleted-organisations').expect(200);
    expect(deleted.body[0]).toMatchObject({ id: deletionId, name: 'Alpha Dental', reason: 'Test account', restoredAt: null });
    expect(JSON.stringify(deleted.body)).not.toContain('Amit Joshi');
    const log = await http(app, adminTok).get('/admin/log').expect(200);
    expect(log.body.map((l: any) => l.action)).toContain('delete_organisation');
  });

  it('restores it exactly as it was, still paused, once', async () => {
    await http(app, adminTok).post(`/admin/deleted-organisations/${deletionId}/restore`).expect(200);
    const back = await asOwner(async (tx) => ({
      clinic: await tx.clinic.findUnique({ where: { id: a.clinic.id }, select: { name: true, suspendedAt: true } }),
      patients: await tx.patient.count({ where: { clinicId: a.clinic.id } }),
      prescriptions: await tx.prescription.count({ where: { clinicId: a.clinic.id } }),
      members: await tx.membership.count({ where: { clinicId: a.clinic.id } }),
    }));
    expect(back).toMatchObject({ clinic: { name: 'Alpha Dental' }, patients: 2, prescriptions: 1, members: 5 });
    expect(back.clinic?.suspendedAt).not.toBeNull();
    // Its old access code does not come back to life.
    const codes = await asOwner((tx) => tx.accessCode.findMany({ where: { clinicId: a.clinic.id }, select: { revokedAt: true } }));
    expect(codes.length).toBeGreaterThan(0);
    expect(codes.every((c) => c.revokedAt)).toBe(true);
    await http(app, adminTok).post(`/admin/deleted-organisations/${deletionId}/restore`).expect(409);
  });
});
