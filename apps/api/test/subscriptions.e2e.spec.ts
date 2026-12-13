import type { INestApplication } from '@nestjs/common';
import { AdminService } from '../src/admin/admin.service';
import { PrismaService } from '../src/db/prisma.service';
import { bootApp, http, login, owner, resetDb, seedClinic } from './helpers';

const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
    return fn(tx);
  });

const doctor = (n: number) => ({
  name: `Dr. Extra ${n}`, qualification: 'BDS', registrationNumber: `X-${n}`, registrationCouncil: 'GSDC', specialty: 'Dentist', feePaise: 30000,
});

describe('plans and subscriptions', () => {
  let app: INestApplication;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let other: Awaited<ReturnType<typeof seedClinic>>;
  const tok: Record<string, string> = {};
  let admin: string;

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Plan Dental', '95000');
    other = await seedClinic('Other Dental', '95100');
    ({ app } = await bootApp());
    for (const r of ['owner', 'receptionist', 'accountant'] as const) tok[r] = (await login(app, c.users[r].mobile)).token;
    await new AdminService(app.get(PrismaService)).setAdmin('919555511111', true);
    admin = (await login(app, '9555511111')).token;
    process.env.PLATFORM_LEGAL_NAME = 'Clinic Assistant Pvt Ltd';
    process.env.PLATFORM_GSTIN = '24AAAAA0000A1Z5';
    process.env.PLATFORM_ADDRESS = 'Vadodara, Gujarat';
  });
  afterAll(async () => app.close());

  it('a new clinic starts a 14-day trial on the Clinic plan', async () => {
    const { token } = await login(app, '9555522222');
    const r = await http(app, token).post('/auth/clinics').send({ clinicName: 'Fresh Dental', ownerName: 'Dr Fresh' }).expect(201);
    expect(r.body.clinic.plan).toBe('clinic');
    const days = (new Date(r.body.clinic.trialEndsAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    const me = await http(app, r.body.token).get('/auth/me').expect(200);
    expect(me.body.subscription).toMatchObject({ plan: 'Clinic', status: 'TRIAL', daysLeft: 14 });
  });

  it('only the owner sees the plan page', async () => {
    await http(app, tok.receptionist).get('/clinic/subscription').expect(403);
    await http(app, tok.accountant).get('/clinic/subscription').expect(403);
    const r = await http(app, tok.owner).get('/clinic/subscription').expect(200);
    expect(r.body).toMatchObject({ plan: { code: 'starter', doctors: 1 }, usage: { doctors: 1 }, status: 'EXPIRED', nextPayment: { totalPaise: 589_764 } });
    expect(r.body.catalogue.map((p: any) => p.code)).toEqual(['starter', 'clinic', 'pro']);
  });

  it('the plan limits doctors and branches, counting only active doctors', async () => {
    const blocked = await http(app, tok.owner).post('/doctors').send({ ...doctor(1), mobile: '9555533333' }).expect(403);
    expect(blocked.body.message).toMatch(/Starter plan allows 1 doctor/);
    // No staff account was created for the refused doctor.
    expect(await asOwner((tx) => tx.user.findUnique({ where: { mobile: '919555533333' } }))).toBeNull();
    await http(app, tok.owner).post('/clinic/branches').send({ name: 'Main' }).expect(201);
    await http(app, tok.owner).post('/clinic/branches').send({ name: 'Second' }).expect(403);

    await http(app, admin).post(`/admin/clinics/${c.clinic.id}/plan`).send({ plan: 'clinic' }).expect(200);
    const d2 = await http(app, tok.owner).post('/doctors').send(doctor(2)).expect(201);
    await http(app, tok.owner).post('/doctors').send(doctor(3)).expect(201);
    await http(app, tok.owner).post('/doctors').send(doctor(4)).expect(403);
    // Turning one off frees a place; turning it back on is checked again.
    await http(app, tok.owner).patch(`/doctors/${d2.body.id}`).send({ active: false }).expect(200);
    const d4 = await http(app, tok.owner).post('/doctors').send(doctor(4)).expect(201);
    await http(app, tok.owner).patch(`/doctors/${d2.body.id}`).send({ active: true }).expect(403);
    await http(app, tok.owner).patch(`/doctors/${d4.body.id}`).send({ feePaise: 40000 }).expect(200);
    // Admin cannot move the clinic down to a plan it does not fit.
    const down = await http(app, admin).post(`/admin/clinics/${c.clinic.id}/plan`).send({ plan: 'starter' }).expect(400);
    expect(down.body.message).toMatch(/3 active doctors/);
  });

  it('only platform admin can change plans or record payments', async () => {
    await http(app, tok.owner).post(`/admin/clinics/${c.clinic.id}/plan`).send({ plan: 'pro' }).expect(403);
    await http(app, tok.owner).post(`/admin/clinics/${c.clinic.id}/payments`).send({ method: 'upi' }).expect(403);
  });

  it('recording payments extends the paid period, numbers invoices in sequence, and is audited', async () => {
    const p1 = await http(app, admin).post(`/admin/clinics/${c.clinic.id}/payments`).send({ method: 'upi', reference: 'UTR123' }).expect(201);
    expect(p1.body).toMatchObject({ plan: 'clinic', cycle: 'MONTHLY', basePaise: 399_900, setupFeePaise: 299_900, gstPaise: 125_964, totalPaise: 825_764 });
    expect(p1.body.number).toMatch(/^SUB\/\d{4}-\d{2}\/0001$/);
    await http(app, admin).post(`/admin/clinics/${c.clinic.id}/plan`).send({ cycle: 'YEARLY' }).expect(200);
    const p2 = await http(app, admin).post(`/admin/clinics/${c.clinic.id}/payments`).send({ method: 'bank_transfer' }).expect(201);
    expect(p2.body).toMatchObject({ cycle: 'YEARLY', basePaise: 3_999_000, setupFeePaise: 0 });
    expect(p2.body.number).toMatch(/0002$/);
    // The yearly period starts the day after the monthly one ends.
    const dayAfter = new Date(Date.parse(`${p1.body.periodEnd}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect(p2.body.periodStart).toBe(dayAfter);
    await http(app, admin).post(`/admin/clinics/${other.clinic.id}/payments`).send({ method: 'cash' }).expect(201)
      .then((r) => expect(r.body.number).toMatch(/0003$/));

    const view = await http(app, tok.owner).get('/clinic/subscription').expect(200);
    expect(view.body).toMatchObject({ status: 'ACTIVE', paidUntil: p2.body.periodEnd, cycle: 'YEARLY' });
    expect(view.body.payments.map((p: any) => p.number)).toEqual([p2.body.number, p1.body.number]);
    const adminList = await http(app, admin).get('/admin/clinics').expect(200);
    expect(adminList.body.find((x: any) => x.id === c.clinic.id)).toMatchObject({ planName: 'Clinic', paidUntil: p2.body.periodEnd, subscription: { status: 'ACTIVE' } });
    const log = await http(app, admin).get('/admin/log').expect(200);
    expect(log.body.map((l: any) => l.action)).toContain('subscription_payment');
    expect(log.body.map((l: any) => l.action)).toContain('set_plan');
  });

  it('the invoice shows seller and buyer and splits GST by state; other clinics cannot see it', async () => {
    const view = await http(app, tok.owner).get('/clinic/subscription').expect(200);
    const id = view.body.payments[1].id;
    const inv = await http(app, tok.owner).get(`/clinic/subscription/payments/${id}`).expect(200);
    expect(inv.body).toMatchObject({ sellerReady: true, seller: { gstin: '24AAAAA0000A1Z5' }, buyer: { name: 'Plan Dental' }, tax: { cgstPaise: 62_982, sgstPaise: 62_982 }, sacCode: '998314' });
    await http(app, tok.owner).patch('/clinic').send({ gstin: '27BBBBB1111B1Z5' }).expect(200);
    const inter = await http(app, tok.owner).get(`/clinic/subscription/payments/${id}`).expect(200);
    expect(inter.body.tax).toEqual({ igstPaise: 125_964 });
    const otherOwner = (await login(app, other.users.owner.mobile)).token;
    await http(app, otherOwner).get(`/clinic/subscription/payments/${id}`).expect(404);
  });

  it('payments cannot be edited or deleted by the app role', async () => {
    const db = app.get(PrismaService);
    await expect(db.system((tx) => tx.subscriptionPayment.updateMany({ data: { totalPaise: 1 } }))).rejects.toThrow();
    await expect(db.system((tx) => tx.subscriptionPayment.deleteMany({}))).rejects.toThrow();
  });
});
