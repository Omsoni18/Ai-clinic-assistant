import type { INestApplication } from '@nestjs/common';
import { resetRateLimits } from '../src/common/rate-limit';
import { adminLogin, bootApp, http, login, loginTo, nextMonday, owner, resetDb, seedClinic, verifiedContact, withMondayInView } from './helpers';

/**
 * The patient/client dashboard: appointments at every provider, booking, rescheduling and
 * cancelling, WhatsApp with providers, notifications and profile. Security settings are not
 * part of this portal, but every protection still applies.
 */
describe('patient and client dashboard', () => {
  let app: INestApplication;
  let dental: Awaited<ReturnType<typeof seedClinic>>;
  let ca: Awaited<ReturnType<typeof seedClinic>>;
  let branchA: string;
  let branchB: string;
  let adminTok: string;
  const monday = nextMonday();
  const at = (t: string) => `${monday}T${t}:00+05:30`;
  const VISITOR = '9888810001';
  const OTHER = '9888810002';

  async function listAndVerify(c: Awaited<ReturnType<typeof seedClinic>>) {
    const tok = (await login(app, c.users.owner.mobile)).token;
    await http(app, tok).put('/directory/listing').send({ listed: true }).expect(200);
    await http(app, adminTok).post(`/directory/admin/listings/${c.clinic.id}/verify`).send({ note: 'Checked address and phone by call' }).expect(200);
  }

  beforeAll(async () => {
    await resetDb();
    dental = await seedClinic('Smile Dental', '97500');
    ca = await seedClinic('Mehta Tax Office', '97600');
    await owner.clinic.update({ where: { id: dental.clinic.id }, data: { whatsappNumber: '+919876511111' } });
    await owner.clinic.update({ where: { id: ca.clinic.id }, data: { specialty: 'ca', whatsappNumber: '+919876522222' } });
    await verifiedContact(dental.clinic.id, { phone: '+912651111111', whatsapp: '+919876511111' });
    await verifiedContact(ca.clinic.id, { whatsapp: '+919876522222' });
    // Two branches: Monday mornings 10–11 at A, 11–12 at B.
    const a = await owner.branch.create({ data: { clinicId: dental.clinic.id, name: 'Alkapuri', address: '1 RC Dutt Road' } });
    const b = await owner.branch.create({ data: { clinicId: dental.clinic.id, name: 'Manjalpur', address: '9 Lalbaug' } });
    branchA = a.id; branchB = b.id;
    await owner.doctorSchedule.deleteMany({ where: { doctorId: dental.doctor.id } });
    await owner.doctorSchedule.createMany({ data: [
      { clinicId: dental.clinic.id, doctorId: dental.doctor.id, weekday: 1, startTime: '10:00', endTime: '11:00', branchId: branchA },
      { clinicId: dental.clinic.id, doctorId: dental.doctor.id, weekday: 1, startTime: '11:00', endTime: '12:00', branchId: branchB },
    ] });
    ({ app } = await bootApp());
    adminTok = (await adminLogin(app, '9555500019')).token;
    await listAndVerify(dental);
    await listAndVerify(ca);
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });
  beforeEach(() => resetRateLimits());

  it('the public profile lists branches and which branch each open time is at', async () => {
    const p = (await withMondayInView(monday, async () => http(app).get(`/directory/providers/${dental.clinic.id}`).expect(200))).body;
    expect(p.branches.map((x: any) => x.name)).toEqual(['Alkapuri', 'Manjalpur']);
    const day = p.slots[dental.doctor.id].find((d: any) => d.date === monday);
    expect(day.slots.find((s: any) => s.time === '10:30').branchId).toBe(branchA);
    expect(day.slots.find((s: any) => s.time === '11:30').branchId).toBe(branchB);
    expect(p.whatsapp).toBe('919876511111');
  });

  it('a visitor signs in only to book, then lands in the patient portal with the appointment on it', async () => {
    const { token, body } = await login(app, VISITOR);
    expect(body.workspace).toBe('PATIENT'); // no records yet, not staff: straight to the dashboard
    await http(app, token).post('/directory/book').send({ clinicId: dental.clinic.id, doctorId: dental.doctor.id, startsAt: at('10:30'), branchId: branchB, name: 'Neha Visitor' }).expect(400); // 10:30 is at Alkapuri
    const r = await http(app, token).post('/directory/book').send({ clinicId: dental.clinic.id, doctorId: dental.doctor.id, startsAt: at('10:30'), branchId: branchA, name: 'Neha Visitor' }).expect(201);
    const list = (await http(app, token).get('/portal/appointments').expect(200)).body;
    expect(list.summary).toMatchObject({ upcoming: 1, pending: 1, confirmed: 0, completed: 0, cancelled: 0 });
    expect(list.appointments[0]).toMatchObject({
      id: r.body.appointmentId, patientName: 'Neha Visitor', time: '10:30', date: monday, status: 'BOOKED', bucket: 'pending',
      canCancel: true, canReschedule: true, branch: { id: branchA, name: 'Alkapuri' },
      provider: { name: 'Smile Dental', category: 'clinic', whatsapp: '919876511111' },
      doctor: { name: 'Dr. Test Doctor' },
    });
  });

  it('the same person cannot hold two appointments at the same time, even at another provider', async () => {
    const { token } = await login(app, VISITOR);
    const res = await http(app, token).post('/directory/book').send({ clinicId: ca.clinic.id, doctorId: ca.doctor.id, startsAt: at('10:30'), name: 'Neha Visitor' }).expect(409);
    expect(res.body.code).toBe('PATIENT_CLASH');
  });

  it('reschedules to a free time, refuses a taken one, and only for its owner', async () => {
    const { token } = await login(app, VISITOR);
    const appt = (await http(app, token).get('/portal/appointments').expect(200)).body.appointments[0];
    // Someone else holds 11:00.
    const other = (await login(app, OTHER)).token;
    await http(app, other).post('/directory/book').send({ clinicId: dental.clinic.id, doctorId: dental.doctor.id, startsAt: at('11:00'), name: 'Other Person' }).expect(201);
    const slots = (await http(app, token).get(`/portal/appointments/${appt.id}/slots`).expect(200)).body;
    const times = slots.days.find((d: any) => d.date === monday).slots.map((s: any) => s.time);
    expect(times).not.toContain('11:00');
    await http(app, token).post(`/portal/appointments/${appt.id}/reschedule`).send({ startsAt: at('11:00') }).expect(409);
    // Another person cannot see, move or cancel it.
    await http(app, other).get(`/portal/appointments/${appt.id}/slots`).expect(404);
    await http(app, other).post(`/portal/appointments/${appt.id}/reschedule`).send({ startsAt: at('11:30') }).expect(404);
    await http(app, other).post(`/portal/appointments/${appt.id}/cancel`).expect(404);
    const moved = (await http(app, token).post(`/portal/appointments/${appt.id}/reschedule`).send({ startsAt: at('11:30') }).expect(200)).body;
    const list = (await http(app, token).get('/portal/appointments').expect(200)).body.appointments;
    const now = list.find((a: any) => a.id === moved.id);
    expect(now).toMatchObject({ time: '11:30', bucket: 'pending', branch: { name: 'Manjalpur' } });
    expect(list.find((a: any) => a.id === appt.id)).toMatchObject({ status: 'CANCELLED', bucket: 'cancelled', canReschedule: false });
  });

  it('cancels, and notifications show what happened', async () => {
    const { token } = await login(app, VISITOR);
    const upcoming = (await http(app, token).get('/portal/appointments').expect(200)).body.appointments.find((a: any) => a.upcoming);
    await http(app, token).post(`/portal/appointments/${upcoming.id}/cancel`).expect(200);
    const after = (await http(app, token).get('/portal/appointments').expect(200)).body;
    expect(after.summary.upcoming).toBe(0);
    expect(after.summary.cancelled).toBe(2);
    const n = (await http(app, token).get('/portal/notifications').expect(200)).body;
    expect(n.map((x: any) => x.kind)).toEqual(expect.arrayContaining(['appointment_booked', 'appointment_cancelled']));
    expect(JSON.stringify(n)).not.toContain('Other Person');
  });

  it('WhatsApp: lists linked providers with their registered numbers and only this person’s recent messages', async () => {
    const { token } = await login(app, VISITOR);
    const user = await owner.user.findUniqueOrThrow({ where: { mobile: `91${VISITOR}` } });
    const conv = await owner.conversation.create({ data: { clinicId: dental.clinic.id, waId: `91${VISITOR}` } });
    await owner.message.createMany({ data: [
      { clinicId: dental.clinic.id, conversationId: conv.id, direction: 'IN', author: 'PATIENT', content: 'Message from the old owner of this number', createdAt: new Date(user.createdAt.getTime() - 86_400_000) },
      { clinicId: dental.clinic.id, conversationId: conv.id, direction: 'IN', author: 'PATIENT', content: 'Can I move my appointment?', createdAt: new Date(user.createdAt.getTime() + 1) },
      { clinicId: dental.clinic.id, conversationId: conv.id, direction: 'OUT', author: 'AI', content: 'Sure, which day suits you?', status: 'delivered', createdAt: new Date(user.createdAt.getTime() + 2) },
      // Held back because its patient left the number: never reached this phone, so not shown here either.
      { clinicId: dental.clinic.id, conversationId: conv.id, direction: 'OUT', author: 'SYSTEM', content: 'Held back', status: 'failed', createdAt: new Date(user.createdAt.getTime() + 3) },
    ] });
    const w = (await http(app, token).get('/portal/whatsapp').expect(200)).body;
    expect(w.conversations).toHaveLength(1);
    const c = w.conversations[0];
    expect(c.provider).toMatchObject({ name: 'Smile Dental', whatsapp: '919876511111' });
    expect(c.messages.map((m: any) => m.text)).toEqual(['Can I move my appointment?', 'Sure, which day suits you?']);
    expect(c.messages[1]).toMatchObject({ fromMe: false, status: 'delivered' });
    // Another number sees none of it.
    const other = (await login(app, OTHER)).token;
    const ow = (await http(app, other).get('/portal/whatsapp').expect(200)).body;
    expect(JSON.stringify(ow)).not.toContain('move my appointment');
  });

  it('profile: sets a name; a client of only non-medical providers gets the client portal', async () => {
    const { token } = await login(app, VISITOR);
    await http(app, token).put('/portal/profile').send({ name: 'N' }).expect(400);
    await http(app, token).put('/portal/profile').send({ name: 'Neha Shah' }).expect(200);
    const p = (await http(app, token).get('/portal/profile').expect(200)).body;
    expect(p).toMatchObject({ name: 'Neha Shah', audience: 'patient' });
    const client = (await login(app, '9888810003')).token;
    await http(app, client).post('/directory/book').send({ clinicId: ca.clinic.id, doctorId: ca.doctor.id, startsAt: at('10:00'), name: 'Ravi Client' }).expect(201);
    const cp = (await http(app, client).get('/portal/profile').expect(200)).body;
    expect(cp.audience).toBe('client');
    expect(cp.providers).toEqual([expect.objectContaining({ name: 'Mehta Tax Office', category: 'finance' })]);
  });

  it('security settings are closed to patient sessions, but stay for staff; protections still apply', async () => {
    const { token } = await login(app, VISITOR);
    await http(app, token).get('/security/overview').expect(403);
    const db = await owner.user.findUniqueOrThrow({ where: { mobile: `91${VISITOR}` } });
    await owner.session.updateMany({ where: { userId: db.id }, data: { stepUpAt: new Date() } });
    const r = await http(app, token).post('/auth/mfa/setup').expect(403);
    expect(r.body.code).toBe('NOT_IN_PATIENT_PORTAL');
    expect(JSON.stringify(r.body)).not.toMatch(/secret|otpauth/i);
    // Staff keep their Security Center.
    const staff = (await loginTo(app, dental.users.receptionist.mobile, 'CLINIC', dental.clinic.id)).token;
    await http(app, staff).get('/security/overview').expect(200);
    // Signed-out and expired sessions are still refused.
    await http(app).get('/portal/appointments').expect(401);
    await http(app, token).post('/auth/logout').expect(200);
    await http(app, token).get('/portal/appointments').expect(401);
  });

  it('staff without a patient record of their own are not offered the patient portal', async () => {
    const { body } = await login(app, dental.users.nurse.mobile);
    expect(body.workspaces.map((w: any) => w.kind)).toEqual(['CLINIC']);
  });
});
