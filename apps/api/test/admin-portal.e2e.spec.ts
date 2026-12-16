import type { INestApplication } from '@nestjs/common';
import { StorageService } from '../src/storage/storage.service';
import { WhatsAppSender } from '../src/whatsapp/whatsapp.sender';
import { MessagingService } from '../src/whatsapp/messaging.service';
import { AdminService } from '../src/admin/admin.service';
import { PrismaService } from '../src/db/prisma.service';
import { bootApp, http, login, owner, resetDb, seedClinic, adminLogin, loginTo } from './helpers';

const HOUR = 3600_000;
const PDF = Buffer.from('%PDF-1.4\n% rx\n%%EOF');

const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
    return fn(tx);
  });

describe('platform admin and patient access', () => {
  let app: INestApplication;
  let a: Awaited<ReturnType<typeof seedClinic>>;
  let b: Awaited<ReturnType<typeof seedClinic>>;
  const ADMIN = '9555500001';
  let adminTok: string;

  beforeAll(async () => {
    await resetDb();
    a = await seedClinic('Alpha Dental', '96000');
    b = await seedClinic('Beta Dental', '96100');
    ({ app } = await bootApp());
    adminTok = (await adminLogin(app, ADMIN)).token;
  });
  afterAll(async () => app.close());

  describe('platform admin', () => {
    it('only platform admins can use admin endpoints, and clinic owners are not admins', async () => {
      const ownerTok = (await login(app, a.users.owner.mobile)).token;
      await http(app, ownerTok).get('/admin/clinics').expect(403);
      const plain = (await login(app, '9555500099')).token;
      await http(app, plain).get('/admin/clinics').expect(403);
      await http(app).get('/admin/clinics').expect(401);
    });

    it('lists clinics with counts and the owner, but no patient data', async () => {
      const r = await http(app, adminTok).get('/admin/clinics').expect(200);
      expect(r.body.map((c: any) => c.name).sort()).toEqual(['Alpha Dental', 'Beta Dental']);
      const alpha = r.body.find((c: any) => c.name === 'Alpha Dental');
      expect(alpha).toMatchObject({ staff: 5, patients: 2, suspendedAt: null, owner: { mobile: '919600000001' } });
      const text = JSON.stringify(r.body);
      expect(text).not.toContain('Amit Joshi');
      expect(text).not.toContain('Amoxicillin');
      const q = await http(app, adminTok).get('/admin/clinics?q=beta').expect(200);
      expect(q.body.map((c: any) => c.name)).toEqual(['Beta Dental']);
    });

    it('a platform admin cannot read clinic data by switching into a clinic', async () => {
      await http(app, adminTok).post('/auth/switch').send({ clinicId: a.clinic.id }).expect(403);
      await http(app, adminTok).get('/patients').expect(403);
    });

    it('pausing a clinic blocks its staff and its WhatsApp, resuming restores both, all audited', async () => {
      const sent: string[] = [];
      const sender = app.get(WhatsAppSender);
      const orig = sender.send.bind(sender);
      sender.send = async (pid: any, to: string, msg: any) => { sent.push(to); return orig(pid, to, msg); };

      const recTok = (await login(app, a.users.receptionist.mobile)).token;
      await http(app, recTok).get('/patients').expect(200);

      await http(app, adminTok).post(`/admin/clinics/${a.clinic.id}/suspend`).send({ reason: '' }).expect(400);
      await http(app, adminTok).post(`/admin/clinics/${a.clinic.id}/suspend`).send({ reason: 'Unpaid for 2 months' }).expect(200);
      const blocked = await http(app, recTok).get('/patients').expect(403);
      expect(blocked.body.message).toMatch(/paused/);
      // Signing in again does not drop straight into the paused clinic.
      const again = await login(app, a.users.owner.mobile);
      expect(again.body.clinicId).toBeNull();
      expect(again.body.clinics[0]).toMatchObject({ suspended: true });
      await http(app, again.token).post('/auth/switch').send({ clinicId: a.clinic.id }).expect(403);
      // Not with its access code either.
      expect((await http(app, again.token).post('/auth/portal').send({ portal: 'clinic', accessCode: a.accessCode }).expect(403)).body.message).toMatch(/paused/);
      // The other clinic is unaffected.
      const bTok = (await login(app, b.users.receptionist.mobile)).token;
      await http(app, bTok).get('/patients').expect(200);

      // No outgoing WhatsApp from the paused clinic.
      await expect(app.get(MessagingService).sendText(a.clinic.id, a.patients[0].mobile, 'hi')).rejects.toThrow(/paused/);
      expect(sent).toEqual([]);

      await http(app, adminTok).post(`/admin/clinics/${a.clinic.id}/reactivate`).expect(200);
      await http(app, recTok).get('/patients').expect(200);

      const log = await http(app, adminTok).get('/admin/log').expect(200);
      expect(log.body.slice(0, 2).map((l: any) => l.action)).toEqual(['reactivate', 'suspend']);
      expect(log.body[1]).toMatchObject({ clinic: { name: 'Alpha Dental' }, meta: { reason: 'Unpaid for 2 months' } });
      const clinicLog = await asOwner((tx) => tx.auditLog.findMany({ where: { clinicId: a.clinic.id, entity: 'clinic' }, orderBy: { at: 'asc' } }));
      expect(clinicLog.map((l) => l.action)).toEqual(['suspend', 'reactivate']);
      sender.send = orig;
    });

    it('the app role cannot change or delete the platform audit log', async () => {
      const db = app.get(PrismaService);
      await expect(db.system((tx) => tx.platformAuditLog.deleteMany({}))).rejects.toThrow();
      await expect(db.system((tx) => tx.platformAuditLog.updateMany({ data: { action: 'x' } }))).rejects.toThrow();
    });
  });

  describe('patient access', () => {
    // Amit's number is registered at both clinics, plus a child on the same number at Alpha.
    const MOBILE = '9600011111';
    let rxA: string;
    let rxOther: string;
    let apptFuture: string;
    let apptOther: string;

    beforeAll(async () => {
      const storage = app.get(StorageService);
      await storage.put(`prescriptions/${a.clinic.id}/portal.pdf`, PDF);
      const ids = await asOwner(async (tx) => {
        const child = await tx.patient.create({ data: { clinicId: a.clinic.id, name: 'Riya Joshi', mobile: `91${MOBILE}`, ageYears: 8 } });
        const atB = await tx.patient.create({ data: { clinicId: b.clinic.id, name: 'Amit J', mobile: `91${MOBILE}` } });
        await tx.patient.create({ data: { clinicId: a.clinic.id, name: 'Erased Person', mobile: `91${MOBILE}`, erasedAt: new Date() } });
        const mk = (clinicId: string, patientId: string, doctorId: string, at: Date, token: number) =>
          tx.appointment.create({ data: { clinicId, patientId, doctorId, date: new Date(at.toISOString().slice(0, 10)), startsAt: at, endsAt: new Date(at.getTime() + HOUR / 2), token, source: 'DESK', status: 'BOOKED' } });
        const future = await mk(a.clinic.id, a.patients[0].id, a.doctor.id, new Date(Date.now() + 48 * HOUR), 1);
        await mk(b.clinic.id, atB.id, b.doctor.id, new Date(Date.now() + 72 * HOUR), 1);
        const other = await mk(a.clinic.id, a.patients[1].id, a.doctor.id, new Date(Date.now() + 50 * HOUR), 2);
        const visit = await tx.visit.create({ data: { clinicId: a.clinic.id, patientId: child.id, doctorId: a.doctor.id } });
        const rx = await tx.prescription.create({ data: { clinicId: a.clinic.id, visitId: visit.id, patientId: child.id, doctorId: a.doctor.id, status: 'SIGNED', signedAt: new Date(), diagnosis: 'Caries', pdfPath: `prescriptions/${a.clinic.id}/portal.pdf` } });
        const v2 = await tx.visit.create({ data: { clinicId: a.clinic.id, patientId: a.patients[1].id, doctorId: a.doctor.id } });
        const rx2 = await tx.prescription.create({ data: { clinicId: a.clinic.id, visitId: v2.id, patientId: a.patients[1].id, doctorId: a.doctor.id, status: 'SIGNED', signedAt: new Date(), pdfPath: `prescriptions/${a.clinic.id}/portal.pdf` } });
        await tx.invoice.create({ data: { clinicId: a.clinic.id, patientId: a.patients[0].id, number: 'INV/1', items: [], subtotalPaise: 50000, gstPaise: 0, totalPaise: 50000 } });
        return { rx: rx.id, rx2: rx2.id, future: future.id, other: other.id };
      });
      rxA = ids.rx; rxOther = ids.rx2; apptFuture = ids.future; apptOther = ids.other;
    });

    it('shows the family\'s records at every clinic, and nothing else', async () => {
      const { token, body } = await login(app, MOBILE, 'patient');
      expect(body.clinicId).toBeNull();
      expect(body.workspace).toBe('PATIENT');
      // Nothing shows until each clinic is linked with consent; before that, no names either.
      const before = await http(app, token).get('/portal').expect(200);
      expect(before.body.clinics).toEqual([]);
      const links = await http(app, token).get('/portal/links').expect(200);
      expect(links.body.available.map((c: any) => c.name).sort()).toEqual(['Alpha Dental', 'Beta Dental']);
      expect(JSON.stringify(links.body)).not.toContain('Joshi');
      for (const c of links.body.available) {
        await http(app, token).post(`/portal/links/${c.clinicId}`).send({}).expect(400); // consent is required
        await http(app, token).post(`/portal/links/${c.clinicId}`).send({ consent: true }).expect(200);
      }
      const r = await http(app, token).get('/portal').expect(200);
      const names = r.body.clinics.map((c: any) => c.clinic.name).sort();
      expect(names).toEqual(['Alpha Dental', 'Beta Dental']);
      const alpha = r.body.clinics.find((c: any) => c.clinic.name === 'Alpha Dental');
      expect(alpha.patients.map((p: any) => p.name).sort()).toEqual(['Amit Joshi', 'Riya Joshi']);
      expect(alpha.upcoming.map((u: any) => u.id)).toEqual([apptFuture]);
      expect(alpha.prescriptions).toMatchObject([{ id: rxA, patientName: 'Riya Joshi', diagnosis: 'Caries', hasPdf: true }]);
      expect(alpha.bills).toMatchObject([{ number: 'INV/1', totalPaise: 50000, patientName: 'Amit Joshi' }]);
      const text = JSON.stringify(r.body);
      for (const s of ['Sunita', 'Erased Person', 'Anxious', 'Amoxicillin']) expect(text).not.toContain(s);
      const audits = await asOwner((tx) => tx.auditLog.count({ where: { clinicId: a.clinic.id, entity: 'patient', action: 'read', meta: { path: ['via'], equals: 'portal' } } }));
      expect(audits).toBe(2);
    });

    it('a number with no records gets an empty patient portal (to book), and sees no one else’s records', async () => {
      const { token, body } = await login(app, '9555500077', 'patient');
      expect(body.workspaces).toEqual([{ kind: 'PATIENT', clinics: 0 }]);
      expect(body.workspace).toBe('PATIENT');
      const r = await http(app, token).get('/portal').expect(200);
      expect(r.body.clinics).toEqual([]);
      expect((await http(app, token).get('/portal/links').expect(200)).body.available).toEqual([]);
      expect((await http(app, token).get('/portal/appointments').expect(200)).body.appointments).toEqual([]);
    });

    it('downloads only its own prescription PDFs', async () => {
      const { token } = await login(app, MOBILE, 'patient');
      const r = await http(app, token).get(`/portal/prescriptions/${rxA}/pdf`).buffer(true).parse((res, cb) => {
        const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c)));
      }).expect(200);
      expect(Buffer.compare(r.body, PDF)).toBe(0);
      expect(r.headers['cache-control']).toContain('no-store');
      await http(app, token).get(`/portal/prescriptions/${rxOther}/pdf`).expect(404);
    });

    it('cancels its own upcoming appointment, not someone else\'s, and frees the slot', async () => {
      const { token } = await login(app, MOBILE, 'patient');
      await http(app, token).post(`/portal/appointments/${apptOther}/cancel`).expect(404);
      const r = await http(app, token).post(`/portal/appointments/${apptFuture}/cancel`).expect(200);
      expect(r.body.status).toBe('CANCELLED');
      await http(app, token).post(`/portal/appointments/${apptFuture}/cancel`).expect(400);
      const log = await asOwner((tx) => tx.auditLog.findFirst({ where: { entity: 'appointment', entityId: apptFuture, action: 'cancel' } }));
      expect(log?.meta).toMatchObject({ via: 'portal' });
      const other = await asOwner((tx) => tx.appointment.findUnique({ where: { id: apptOther } }));
      expect(other?.status).toBe('BOOKED');
    });

    it('patients cannot reach staff endpoints', async () => {
      const { token } = await login(app, MOBILE, 'patient');
      await http(app, token).get('/patients').expect(403);
      await http(app, token).get('/admin/clinics').expect(403);
    });
  });
});
