import type { INestApplication } from '@nestjs/common';
import { split } from '../src/billing/billing.service';
import { istDate } from '../src/common/time';
import { bootApp, http, login, nextMonday, owner, resetDb, seedClinic, stepUp } from './helpers';

describe('treatment packages and the GST report', () => {
  let app: INestApplication;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let other: Awaited<ReturnType<typeof seedClinic>>;
  const t: Record<'owner' | 'doctor' | 'receptionist' | 'nurse' | 'accountant' | 'otherOwner', string> = {} as never;
  let rct: { id: string };
  let kit: { id: string };

  const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
      return fn(tx);
    });
  const appointment = async (patientId: string, time: string) =>
    (await http(app, t.receptionist).post('/appointments').send({ patientId, doctorId: c.doctor.id, startsAt: `${nextMonday()}T${time}:00+05:30` }).expect(201)).body as { id: string };

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Pack Dental', '96000');
    other = await seedClinic('Other Dental', '97000');
    ({ app } = await bootApp());
    for (const role of ['owner', 'doctor', 'receptionist', 'nurse', 'accountant'] as const) {
      t[role] = (await login(app, c.users[role].mobile)).token;
    }
    t.otherOwner = (await login(app, other.users.owner.mobile)).token;
    await stepUp(app, t.accountant); // cancelling a bill needs a fresh identity check
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('lets only the owner build the catalogue, and needs a GSTIN to charge GST', async () => {
    const body = { name: 'Root canal (3 sittings)', sittings: 3, pricePaise: 600000 };
    await http(app, t.receptionist).post('/packages').send(body).expect(403);
    await http(app, t.doctor).post('/packages').send(body).expect(403);
    rct = (await http(app, t.owner).post('/packages').send(body).expect(201)).body;
    await http(app, t.owner).post('/packages').send({ ...body, sittings: 1 }).expect(400);

    const kitBody = { name: 'Aligner kit', sittings: 4, pricePaise: 1000000, gstRate: 18 };
    const r = await http(app, t.owner).post('/packages').send(kitBody).expect(400);
    expect(r.body.message).toMatch(/GSTIN/);
    await http(app, t.owner).patch('/clinic').send({ gstin: '24AAAAA0000A1Z5' }).expect(200);
    kit = (await http(app, t.owner).post('/packages').send(kitBody).expect(201)).body;

    const list = await http(app, t.nurse).get('/packages').expect(200);
    expect(list.body.map((p: { name: string }) => p.name).sort()).toEqual(['Aligner kit', 'Root canal (3 sittings)']);
    // Another clinic sees none of them.
    expect((await http(app, t.otherOwner).get('/packages?all=true').expect(200)).body).toEqual([]);
    await http(app, t.otherOwner).patch(`/packages/${rct.id}`).send({ pricePaise: 1 }).expect(404);
  });

  it('sells a package with its bill in one step, and keeps nurses from selling', async () => {
    await http(app, t.nurse).post(`/patients/${c.patients[0].id}/packages`).send({ packageId: rct.id }).expect(403);
    const r = await http(app, t.receptionist).post(`/patients/${c.patients[0].id}/packages`).send({ packageId: rct.id }).expect(201);
    expect(r.body).toMatchObject({ status: 'ACTIVE', sittingsTotal: 3, sittingsUsed: 0, invoice: { totalPaise: 600000 } });
    const inv = await http(app, t.accountant).get(`/billing/invoices/${r.body.invoice.id}`).expect(200);
    expect(inv.body.items[0].description).toBe('Root canal (3 sittings) (package, 3 sittings)');

    // A patient from another clinic cannot be enrolled, and no bill is left behind.
    const before = await asOwner((tx) => tx.invoice.count({ where: { clinicId: c.clinic.id } }));
    await http(app, t.receptionist).post(`/patients/${other.patients[0].id}/packages`).send({ packageId: rct.id }).expect((res) => expect([400, 404]).toContain(res.status));
    expect(await asOwner((tx) => tx.invoice.count({ where: { clinicId: c.clinic.id } }))).toBe(before);
    // Nor can another clinic sell this clinic's package.
    await http(app, t.otherOwner).post(`/patients/${other.patients[0].id}/packages`).send({ packageId: rct.id }).expect(404);
  });

  it('counts sittings up to the number sold, once per visit, then completes', async () => {
    const [pp] = (await http(app, t.nurse).get(`/patients/${c.patients[0].id}/packages`).expect(200)).body;
    const a1 = await appointment(c.patients[0].id, '10:00');
    const a2 = await appointment(c.patients[1].id, '10:30');
    await http(app, t.accountant).post(`/patient-packages/${pp.id}/sittings`).send({}).expect(403);
    await http(app, t.nurse).post(`/patient-packages/${pp.id}/sittings`).send({ appointmentId: a1.id, note: 'Access opening' }).expect(201);
    const dup = await http(app, t.nurse).post(`/patient-packages/${pp.id}/sittings`).send({ appointmentId: a1.id }).expect(400);
    expect(dup.body.message).toMatch(/already counted/);
    await http(app, t.doctor).post(`/patient-packages/${pp.id}/sittings`).send({ appointmentId: a2.id }).expect(400);
    await http(app, t.doctor).post(`/patient-packages/${pp.id}/sittings`).send({}).expect(201);
    const last = await http(app, t.doctor).post(`/patient-packages/${pp.id}/sittings`).send({ note: 'Obturation' }).expect(201);
    expect(last.body).toMatchObject({ status: 'COMPLETED', sittingsUsed: 3 });
    await http(app, t.doctor).post(`/patient-packages/${pp.id}/sittings`).send({}).expect(400);
    await http(app, t.otherOwner).post(`/patient-packages/${pp.id}/sittings`).send({}).expect(404);

    const [after] = (await http(app, t.receptionist).get(`/patients/${c.patients[0].id}/packages`).expect(200)).body;
    expect(after.sittingsDone).toHaveLength(3);
    const audits = await asOwner((tx) => tx.auditLog.count({ where: { clinicId: c.clinic.id, entity: 'patient_package', entityId: pp.id } }));
    expect(audits).toBe(4); // enrol + 3 sittings
  });

  it('lets only the accountant cancel an active package', async () => {
    const pp = (await http(app, t.doctor).post(`/patients/${c.patients[1].id}/packages`).send({ packageId: kit.id }).expect(201)).body;
    expect(pp.invoice.totalPaise).toBe(1180000);
    await http(app, t.receptionist).post(`/patient-packages/${pp.id}/cancel`).send({ reason: 'Changed mind' }).expect(403);
    const r = await http(app, t.accountant).post(`/patient-packages/${pp.id}/cancel`).send({ reason: 'Changed mind' }).expect(200);
    expect(r.body).toMatchObject({ status: 'CANCELLED', cancelledReason: 'Changed mind' });
    await http(app, t.nurse).post(`/patient-packages/${pp.id}/sittings`).send({}).expect(400);
    await http(app, t.accountant).post(`/patient-packages/${pp.id}/cancel`).send({ reason: 'again' }).expect(400);
  });

  it('closes the package when its bill is cancelled, and shows it on the bill', async () => {
    const pp = (await http(app, t.receptionist).post(`/patients/${c.patients[1].id}/packages`).send({ packageId: rct.id }).expect(201)).body;
    const inv = await http(app, t.accountant).get(`/billing/invoices/${pp.invoice.id}`).expect(200);
    expect(inv.body.patientPackage).toMatchObject({ id: pp.id, status: 'ACTIVE', sittingsTotal: 3 });
    await http(app, t.accountant).post(`/billing/invoices/${pp.invoice.id}/cancel`).send({ reason: 'Entered twice' }).expect(200);
    const [after] = (await http(app, t.receptionist).get(`/patients/${c.patients[1].id}/packages`).expect(200)).body;
    expect(after).toMatchObject({ id: pp.id, status: 'CANCELLED', cancelledReason: 'Bill cancelled: Entered twice' });
  });

  it('summarises GST by rate with CGST and SGST, leaving cancelled bills out', async () => {
    const today = istDate();
    const bill = (items: object[]) => http(app, t.receptionist).post('/billing/invoices').send({ patientId: c.patients[0].id, items }).expect(201);
    await bill([{ description: 'Mouthwash', qty: 3, unitPaise: 10001, gstRate: 5 }, { description: 'Consultation', qty: 1, unitPaise: 50000 }]);
    const gone = await bill([{ description: 'Brush', qty: 1, unitPaise: 50000, gstRate: 18 }]);
    await http(app, t.accountant).post(`/billing/invoices/${gone.body.id}/cancel`).send({ reason: 'Wrong patient' }).expect(200);

    await http(app, t.receptionist).get(`/billing/reports/gst?from=${today}&to=${today}`).expect(403);
    await http(app, t.accountant).get(`/billing/reports/gst?from=${today}&to=2020-01-01`).expect(400);
    const r = await http(app, t.accountant).get(`/billing/reports/gst?from=${today}&to=${today}`).expect(200);
    expect(r.body.clinic.gstin).toBe('24AAAAA0000A1Z5');
    // Bills today: RCT 6000 (0%), kit 10000 (18%), mouthwash 300.03 (5%) + consult 500 (0%), brush (cancelled).
    expect(r.body.byRate).toEqual([
      { rate: 0, taxablePaise: 650000, gstPaise: 0, cgstPaise: 0, sgstPaise: 0 },
      { rate: 5, taxablePaise: 30003, gstPaise: 1500, cgstPaise: 750, sgstPaise: 750 },
      { rate: 18, taxablePaise: 1000000, gstPaise: 180000, cgstPaise: 90000, sgstPaise: 90000 },
    ]);
    expect(r.body.totals).toMatchObject({ invoices: 3, cancelled: 2, gstPaise: 181500, totalPaise: 1861503 });
    expect(r.body.invoices.find((i: { id: string }) => i.id === gone.body.id).cancelled).toBe(true);

    const csv = await http(app, t.owner).get(`/billing/reports/gst?from=${today}&to=${today}&format=csv`).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['content-disposition']).toContain(`gst-${today}-to-${today}.csv`);
    expect(csv.text).toContain('Cancelled (not counted)');
    expect(csv.text).toContain('Total,16800.03,907.50,907.50,1815.00');
    // Another clinic's report is empty.
    const o = await http(app, t.otherOwner).get(`/billing/reports/gst?from=${today}&to=${today}`).expect(200);
    expect(o.body.invoices).toEqual([]);
  });

  it('splits odd paise so CGST and SGST add up', () => {
    expect(split(1501)).toEqual({ cgstPaise: 751, sgstPaise: 750 });
    expect(split(0)).toEqual({ cgstPaise: 0, sgstPaise: 0 });
  });
});
