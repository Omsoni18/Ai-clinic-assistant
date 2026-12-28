import type { INestApplication } from '@nestjs/common';
import { AppointmentsService } from '../src/appointments/appointments.service';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PrismaService } from '../src/db/prisma.service';
import { contactOnly } from '../src/portal/contact-only';
import { Client } from 'pg';
import { BotService } from '../src/whatsapp/bot.service';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { AuthService } from '../src/auth/auth.service';
import { BillingService } from '../src/billing/billing.service';
import { RazorpayClient } from '../src/billing/razorpay.client';
import { resetRateLimits } from '../src/common/rate-limit';
import { accessCodeFor, adminLogin, bootApp, type FakeGemini, http, login, nextMonday, owner, resetDb, say, seedClinic, toolUse, verifiedContact } from './helpers';

/** Anyone can register with only an email, with no approval, and book; the email opens nobody else's records. */
describe('register and log in with only an email', () => {
  let app: INestApplication;
  let gemini: FakeGemini;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let adminTok: string;
  const monday = nextMonday();
  const at = (t: string) => `${monday}T${t}:00+05:30`;
  const EMAIL = 'asha@example.com';
  const AMIT = '9340011111'; // the patient seedClinic writes down

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Open Clinic', '93400');
    await verifiedContact(c.clinic.id, { phone: '+912651111111' });
    await owner.doctorSchedule.create({ data: { clinicId: c.clinic.id, doctorId: c.doctor.id, weekday: 1, startTime: '14:00', endTime: '23:00' } });
    ({ app, gemini } = await bootApp());
    adminTok = (await adminLogin(app, '9555500021')).token;
    const tok = (await login(app, c.users.owner.mobile)).token;
    await http(app, tok).put('/directory/listing').send({ listed: true }).expect(200);
    await http(app, adminTok).post(`/directory/admin/listings/${c.clinic.id}/verify`).send({ note: 'Checked address and phone by call' }).expect(200);
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });
  beforeEach(async () => { resetRateLimits(); await owner.otpCode.deleteMany({}); });

  const ask = async (email: string, register?: boolean) => (await http(app).post('/auth/otp/request').send({ email, register }).expect(200)).body;
  const verify = (email: string, code: string, extra: object = {}) => http(app).post('/auth/otp/verify').send({ email, code, tokenMode: 'bearer', portal: 'patient', ...extra });
  const signIn = async (email: string, register = true) => (await verify(email, (await ask(email, register)).devCode, { register }).expect(200)).body;
  const book = (token: string, extra: object) => http(app, token).post('/directory/book').send({ clinicId: c.clinic.id, doctorId: c.doctor.id, ...extra });

  it('needs a phone number or an email', async () => {
    await http(app).post('/auth/otp/request').send({ register: true }).expect(400);
    await http(app).post('/auth/otp/request').send({ email: 'not an email', register: true }).expect(400);
    await http(app).post('/auth/otp/verify').send({ code: '123456' }).expect(400);
    expect((await http(app).get('/auth/options').expect(200)).body.email).toBe(true);
  });

  it('log in never makes an account, and asking for a code does not tell who is registered', async () => {
    const r = await ask(EMAIL);
    expect(r).toMatchObject({ sent: true, channel: 'email', sentTo: 'a•••@example.com' });
    expect((await verify(EMAIL, '000000').expect(400)).body.code).toBe('INVALID_OTP');
    expect((await verify(EMAIL, r.devCode).expect(403)).body.code).toBe('NOT_REGISTERED');
    expect(await owner.user.count({ where: { email: EMAIL } })).toBe(0);
    // The same code then registers them, once.
    const made = await verify(EMAIL, r.devCode, { register: true }).expect(200);
    expect(made.body).toMatchObject({ registered: true, workspace: 'PATIENT', user: { mobile: null } });
    await verify(EMAIL, r.devCode, { register: true }).expect(400);
  });

  it('opens the same account next time, whatever the letter case', async () => {
    const back = await signIn(' Asha@Example.com ', false);
    expect(back).toMatchObject({ registered: false, workspace: 'PATIENT' });
    await owner.otpCode.deleteMany({});
    expect((await signIn(EMAIL)).registered).toBe(false);
    expect(await owner.user.findMany({ where: { email: EMAIL } })).toHaveLength(1);
    const me = (await http(app, back.token).get('/auth/me').expect(200)).body;
    expect(me).toMatchObject({ user: { mobile: null, email: EMAIL }, codeChannel: 'email' });
  });

  it('sends the code to that email even where codes go by SMS', async () => {
    const auth = app.get(AuthService);
    const saved = { sender: auth.sender, emailSender: auth.emailSender, dev: process.env.OTP_DEV_MODE };
    const sms: string[] = [];
    const mail: { to: string; code: string }[] = [];
    try {
      process.env.OTP_DEV_MODE = 'false';
      auth.sender = { configured: true, send: async (to: string) => { sms.push(to); } } as unknown as typeof auth.sender;
      auth.emailSender = { configured: true, send: async (to: string, code: string) => { mail.push({ to, code }); } };
      const r = await ask('sms.era@example.com', true);
      expect(r.devCode).toBeUndefined();
      expect(sms).toEqual([]);
      expect(mail).toHaveLength(1);
      expect(mail[0].to).toBe('sms.era@example.com');
      await verify('sms.era@example.com', mail[0].code, { register: true }).expect(200);
    } finally {
      auth.sender = saved.sender; auth.emailSender = saved.emailSender; process.env.OTP_DEV_MODE = saved.dev;
    }
  });

  it('becomes a customer by booking, with no approval, and manages the appointment', async () => {
    const { token } = await signIn(EMAIL);
    expect((await book(token, { startsAt: at('10:00'), name: 'Asha Patel' }).expect(400)).body.code).toBe('MOBILE_NEEDED');
    const r = await book(token, { startsAt: at('10:00'), name: 'Asha Patel', mobile: '9340022222' }).expect(201);
    // The organisation has the person on its list, on the number given.
    expect(await owner.patient.findUniqueOrThrow({ where: { id: r.body.patientId } })).toMatchObject({ name: 'Asha Patel', mobile: '919340022222' });
    const list = (await http(app, token).get('/portal/appointments').expect(200)).body;
    expect(list.appointments).toHaveLength(1);
    expect((await http(app, token).get('/portal/profile').expect(200)).body).toMatchObject({ mobile: null, contactMobile: '919340022222', email: EMAIL });
    expect((await http(app, token).get('/portal').expect(200)).body.clinics).toHaveLength(1);
    // Booking again finds the same record; the same time is refused.
    expect((await book(token, { startsAt: at('10:00'), name: 'Asha Patel', mobile: '9340022222' }).expect(409)).body.code).toBe('PATIENT_CLASH');
    const moved = await http(app, token).post(`/portal/appointments/${r.body.appointmentId}/reschedule`).send({ startsAt: at('11:00') }).expect(200);
    await http(app, token).post(`/portal/appointments/${moved.body.id}/cancel`).expect(200);
  });

  it('typing someone else’s number shows nothing of theirs', async () => {
    const { token } = await signIn('curious@example.com');
    const amit = await owner.patient.findFirstOrThrow({ where: { mobile: `91${AMIT}` } });
    await book(token, { startsAt: at('10:30'), patientId: amit.id, mobile: AMIT }).expect(403);
    // No list of the people on that number, and no booking on Amit's record.
    const none = await book(token, { startsAt: at('10:30'), mobile: AMIT }).expect(400);
    expect(JSON.stringify(none.body)).not.toContain(amit.name);
    const conv = await owner.conversation.create({ data: { clinicId: c.clinic.id, waId: `91${AMIT}` } });
    const r = await book(token, { startsAt: at('10:30'), name: amit.name, mobile: AMIT }).expect(201);
    expect(r.body.patientId).not.toBe(amit.id);
    await owner.message.create({ data: { clinicId: c.clinic.id, conversationId: conv.id, direction: 'IN', author: 'PATIENT', content: 'My private question', createdAt: new Date(Date.now() + 1000) } });
    expect(JSON.stringify((await http(app, token).get('/portal/whatsapp').expect(200)).body)).not.toContain('private question');
    expect((await http(app, token).get('/portal/links').expect(200)).body.available).toEqual([]);
    expect((await http(app, token).post(`/portal/links/${c.clinic.id}`).send({ consent: true }).expect(403)).body.code).toBe('MOBILE_NEEDED');
    // Nor does an account with a number it never proved.
    const u = await owner.user.create({ data: { mobile: `91${AMIT}`, email: 'claims.amit@example.com' } });
    const claimed = (await signIn('claims.amit@example.com')).token;
    await book(claimed, { startsAt: at('11:30'), patientId: amit.id }).expect(403);
    const r2 = await book(claimed, { startsAt: at('11:30'), name: 'Someone Else' }).expect(201);
    expect(r2.body.patientId).not.toBe(amit.id);
    expect(JSON.stringify((await http(app, claimed).get('/portal/whatsapp').expect(200)).body)).not.toContain('private question');
    await owner.user.update({ where: { id: u.id }, data: { mobile: '919340099999' } });
  });

  it('gives no way into an organisation, and cannot set one up without a number', async () => {
    const { token } = await signIn(EMAIL);
    await http(app, token).get('/patients').expect(403);
    expect((await http(app, token).post('/auth/clinics').send({ clinicName: 'No Phone', ownerName: 'Asha', portal: 'clinic' }).expect(403)).body.code).toBe('MOBILE_NEEDED');
    expect((await http(app, token).post('/auth/portal').send({ portal: 'clinic', accessCode: 'CLN-AAAA-BBBB-CCCC-DDDD' }).expect(403)).body.code).toBe('MOBILE_NEEDED');
  });

  it('the same person cannot be double-booked by giving another contact number', async () => {
    const { token } = await signIn('two.numbers@example.com');
    const first = await book(token, { startsAt: at('14:00'), name: 'Mira Shah', mobile: '9340033331' }).expect(201);
    expect((await book(token, { startsAt: at('14:00'), name: 'mira shah', mobile: '9340033332' }).expect(409)).body.code).toBe('PATIENT_CLASH');
    // Nor by picking the saved record on the other number, by its id or as the only one there.
    const other = await book(token, { startsAt: at('17:00'), name: 'Mira Shah', mobile: '9340033332' }).expect(201);
    expect((await book(token, { startsAt: at('14:00'), patientId: other.body.patientId, mobile: '9340033332' }).expect(409)).body.code).toBe('PATIENT_CLASH');
    expect((await book(token, { startsAt: at('14:00'), mobile: '9340033332' }).expect(409)).body.code).toBe('PATIENT_CLASH');
    // The number offered next time is the one of the last booking, not of the newest record.
    await book(token, { startsAt: at('14:30'), name: 'Mira Shah', mobile: '9340033332' }).expect(201);
    const again = await book(token, { startsAt: at('15:00'), name: 'Mira Shah', mobile: '9340033331' }).expect(201);
    expect(again.body.patientId).toBe(first.body.patientId);
    expect((await http(app, token).get('/portal/profile').expect(200)).body.contactMobile).toBe('919340033331');
  });

  it('unlinking is not the end: their own bookings can be shown again, and only those', async () => {
    const { token } = await signIn('unlinker@example.com');
    const r = await book(token, { startsAt: at('15:30'), name: 'Nita Rao', mobile: AMIT }).expect(201);
    const mine = async () => (await http(app, token).get('/portal/appointments').expect(200)).body.appointments.map((a: { id: string }) => a.id);
    const unlink = () => http(app, token).delete(`/portal/links/${c.clinic.id}`).expect(200);
    await unlink();
    expect(await mine()).toEqual([]);
    expect((await http(app, token).get('/portal/links').expect(200)).body.available).toEqual([expect.objectContaining({ clinicId: c.clinic.id, name: 'Open Clinic', records: 1, needsDob: false })]);
    expect((await http(app, token).post(`/portal/links/${c.clinic.id}`).send({ consent: true })).body).toEqual({ linked: 1, method: 'booking' });
    expect(await mine()).toEqual([r.body.appointmentId]); // Amit, on the same number, stays closed
    expect(await owner.consent.count({ where: { patientId: r.body.patientId, purpose: 'portal_access', withdrawnAt: null } })).toBe(1);
    // Booking again also brings it back, on the same record.
    await unlink();
    const next = await book(token, { startsAt: at('16:00'), name: 'Nita Rao', mobile: AMIT }).expect(201);
    expect(next.body.patientId).toBe(r.body.patientId);
    expect(await mine()).toHaveLength(2);
    // The number is only a contact: when the clinic corrects it, their bookings stay with them.
    await owner.patient.update({ where: { id: r.body.patientId }, data: { mobile: '919340044444' } });
    expect(await mine()).toHaveLength(2);
    const later = await book(token, { startsAt: at('17:30'), name: 'Nita Rao', mobile: '9340044444' }).expect(201);
    expect(later.body.patientId).toBe(r.body.patientId);
    await unlink();
    await http(app, token).post(`/portal/links/${c.clinic.id}`).send({ consent: true }).expect(200);
    expect(await mine()).toHaveLength(3);
  });

  it('whoever holds a number that was only typed as a contact gets no prescriptions, bills or portal access from it', async () => {
    const TYPED = '9340066666';
    const { token } = await signIn('typed.contact@example.com');
    const r = await book(token, { startsAt: at('10:00'), name: 'Leela Iyer', mobile: TYPED }).expect(201);
    expect(r.body.mobile).toBe(`91${TYPED}`);
    // WhatsApp, from the phone with that number.
    const desk = (await login(app, c.users.receptionist.mobile)).token;
    gemini.queue.push(toolUse('send_latest_prescription', { patient_id: r.body.patientId }), say('Please log in to see it.'));
    gemini.calls = [];
    await http(app, desk).post('/whatsapp/simulator').send({ from: TYPED, text: 'Send me my prescription' }).expect(201);
    expect(JSON.stringify(gemini.calls)).toContain('prescriptions are not sent here');
    // Nor when the doctor signs, or staff send it or the bill themselves.
    const before = await owner.message.count({ where: { conversation: { waId: `91${TYPED}` }, direction: 'OUT' } });
    const doctor = (await login(app, c.users.doctor.mobile)).token;
    const visit = await owner.visit.create({ data: { clinicId: c.clinic.id, appointmentId: r.body.appointmentId, patientId: r.body.patientId, doctorId: c.doctor.id } });
    const rx = await owner.prescription.create({ data: { clinicId: c.clinic.id, visitId: visit.id, patientId: r.body.patientId, doctorId: c.doctor.id, advice: 'Rest' } });
    expect((await http(app, doctor).post(`/prescriptions/${rx.id}/sign`).expect(201)).body.onWhatsapp).toBe(false);
    expect((await http(app, desk).post(`/prescriptions/${rx.id}/resend`).expect(400)).body.code).toBe('NUMBER_NOT_PROVEN');
    const spies: { mockRestore: () => void }[] = [
      vi.spyOn(app.get(BillingService) as any, 'creds').mockResolvedValue({}),
      vi.spyOn(app.get(RazorpayClient), 'createLink').mockResolvedValue({ id: 'plink_typed', shortUrl: 'https://rzp.io/x', status: 'created' } as never),
    ];
    try {
      const inv = (await http(app, desk).post('/billing/invoices').send({ patientId: r.body.patientId, items: [{ description: 'Consultation', qty: 1, unitPaise: 50000 }] }).expect(201)).body;
      expect((await http(app, desk).post(`/billing/invoices/${inv.id}/payment-link`).send({ send: true })).body).toMatchObject({ sent: false, numberTyped: true });
      // The assistant gives no link either when the clinic moves the patient off this number while it is being made.
      const other = '919340077777';
      const setMobile = (mobile: string) => owner.patient.update({ where: { id: r.body.patientId }, data: { mobile } });
      const bill = () => (app.get(BotService) as any).runTool({ clinicId: c.clinic.id, waId: other }, '', 'get_bill', {}, { patients: new Set() });
      await setMobile(other);
      expect((await bill()).unpaid).toHaveLength(1);
      // Nor does its reply go out when that happens while it is writing.
      const said = () => owner.message.findMany({ where: { conversation: { waId: other }, direction: 'OUT' }, select: { content: true } });
      gemini.queue.push(toolUse('get_bill', {}), say('Your bill is Rs 500, pay at https://rzp.io/x'));
      const real = gemini.generate.bind(gemini);
      let round = 0;
      const writing = vi.spyOn(gemini, 'generate').mockImplementation((async (...a: Parameters<typeof real>) => {
        const out = await real(...a);
        if (++round === 2) await setMobile(`91${TYPED}`);
        return out;
      }) as never);
      await http(app, desk).post('/whatsapp/simulator').send({ from: other.slice(2), text: 'What is my bill?' }).expect(201);
      writing.mockRestore();
      expect(round).toBe(2);
      expect(JSON.stringify(await said())).not.toContain('rzp.io');
      expect(await said()).toHaveLength(1);
      await setMobile(other);
      // Nor when it happens right after the assistant was told who is on the number.
      await owner.conversation.updateMany({ where: { waId: other }, data: { mode: 'BOT' } });
      const bot = app.get(BotService) as any;
      const told = bot.context.bind(bot);
      const telling = vi.spyOn(bot, 'context').mockImplementation(async (...a: unknown[]) => {
        const out = await told(...a);
        await setMobile(`91${TYPED}`);
        return out;
      });
      // A message held back earlier because the number changed is not in what the assistant is told.
      const chat = await owner.conversation.findFirstOrThrow({ where: { waId: other } });
      await owner.message.create({ data: { clinicId: c.clinic.id, conversationId: chat.id, direction: 'OUT', author: 'SYSTEM', content: 'HELD-BACK reminder', status: 'failed' } });
      gemini.calls = [];
      gemini.queue.push(say('Leela Iyer has token 1'));
      await http(app, desk).post('/whatsapp/simulator').send({ from: other.slice(2), text: 'When is my visit?' }).expect(201);
      expect(telling).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(gemini.calls)).toContain('When is my visit?');
      expect(JSON.stringify(gemini.calls)).not.toContain('HELD-BACK');
      telling.mockRestore();
      expect(JSON.stringify(await said())).not.toContain('Leela');
      await setMobile(other);
      spies.push(vi.spyOn(app.get(BillingService), 'paymentLink').mockImplementation(async () => { await setMobile(`91${TYPED}`); return { url: 'https://rzp.io/x', amountPaise: 50000 } as never; }));
      expect(await bill()).toEqual({ unpaid: [] });
    } finally { spies.forEach((s) => s.mockRestore()); }
    expect(await owner.message.count({ where: { conversation: { waId: `91${TYPED}` }, direction: 'OUT' } })).toBe(before);
    // Nor if the account that typed it is gone.
    const link = await owner.patientLink.findFirstOrThrow({ where: { patientId: r.body.patientId, method: 'booking' } });
    const only = () => app.get(PrismaService).system(async (tx) => (await contactOnly(tx, [{ id: r.body.patientId, mobile: `91${TYPED}` }])).size);
    await owner.patientLink.update({ where: { id: link.id }, data: { userId: randomUUID() } });
    expect(await only()).toBe(1);
    // Nor for an account with this number until an SMS code proves it, or with another proven number.
    const typist = await owner.user.create({ data: { mobile: `91${TYPED}` } });
    await owner.patientLink.update({ where: { id: link.id }, data: { userId: typist.id } });
    expect(await only()).toBe(1);
    await owner.user.update({ where: { id: typist.id }, data: { mobileVerifiedAt: new Date() } });
    expect(await only()).toBe(0);
    await owner.user.update({ where: { id: typist.id }, data: { mobile: '919340055511' } });
    expect(await only()).toBe(1);
    await owner.patientLink.update({ where: { id: link.id }, data: { userId: link.userId } });
    await owner.user.delete({ where: { id: typist.id } });
    // Clearing all logins would forget that the number was only typed, so the script refuses, even
    // when the account has proved it since: that proof would be deleted with the account.
    const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    try {
      await expect(db.query(readFileSync('prisma/maintenance/2-clear-logins.sql', 'utf8'))).rejects.toThrow(/not proved at the time/);
    } finally { await db.end(); }
    // The portal, with the number proved by SMS.
    const holder = (await login(app, TYPED, 'patient')).token;
    expect((await owner.user.findUniqueOrThrow({ where: { mobile: `91${TYPED}` } })).mobileVerifiedAt).not.toBeNull();
    expect((await http(app, holder).get('/portal/links').expect(200)).body.available).toEqual([]);
    await http(app, holder).post(`/portal/links/${c.clinic.id}`).send({ consent: true }).expect(404);
    expect(JSON.stringify((await book(holder, { startsAt: at('17:30') })).body)).not.toContain('Leela');
    await book(holder, { startsAt: at('17:30'), patientId: r.body.patientId }).expect(403);
    // A date of birth the clinic wrote down opens it, only when it matches.
    await owner.patient.update({ where: { id: r.body.patientId }, data: { dob: new Date('1990-05-04') } });
    await http(app, holder).post(`/portal/links/${c.clinic.id}`).send({ consent: true, dob: '1991-01-01' }).expect(400);
    expect((await http(app, holder).post(`/portal/links/${c.clinic.id}`).send({ consent: true, dob: '1990-05-04' }).expect(200)).body.linked).toBe(1);
    // Linked now, so it can be booked on, and it counts for double booking.
    const again = await book(holder, { startsAt: at('18:00'), name: 'Leela Iyer' });
    expect([again.status, again.body.patientId]).toEqual([201, r.body.patientId]);
    expect((await book(holder, { startsAt: at('18:00'), name: 'Leela Iyer' }).expect(409)).body.code).toBe('PATIENT_CLASH');
    // One of them unlinking withdraws only their own consent, including one replaced by linking twice.
    await http(app, holder).post(`/portal/links/${c.clinic.id}`).send({ consent: true, dob: '1990-05-04' }).expect(200);
    await http(app, holder).delete(`/portal/links/${c.clinic.id}`).expect(200);
    const links = await owner.patientLink.findMany({ where: { patientId: r.body.patientId } });
    const open = await owner.consent.findMany({ where: { patientId: r.body.patientId, purpose: 'portal_access', withdrawnAt: null } });
    expect(open.map((x) => x.id)).toEqual(links.filter((l) => !l.revokedAt).map((l) => l.consentId));
    expect(open).toHaveLength(1);
  });

  it('a code asked for before an email moves to another account cannot open that account', async () => {
    const code = (await ask('moving@example.com', true)).devCode;
    await http(app, adminTok).post('/admin/users/email').send({ mobile: '9340077777', email: 'moving@example.com', reason: 'Asked by phone' }).expect(200);
    expect((await verify('moving@example.com', code, { register: true }).expect(400)).body.code).toBe('INVALID_OTP');
    expect(await owner.session.count({ where: { user: { email: 'moving@example.com' } } })).toBe(0);
  });

  it('nor when the email moves after the code was accepted, just before the sign-in', async () => {
    const code = (await ask('racing@example.com', true)).devCode;
    const auth = app.get(AuthService);
    const real = auth['signInUser'].bind(auth);
    const spy = vi.spyOn(auth as any, 'signInUser').mockImplementation((async (...a: Parameters<typeof real>) => {
      await owner.user.create({ data: { mobile: '919340088888', email: 'racing@example.com' } });
      return real(...a);
    }) as any);
    try { expect((await verify('racing@example.com', code, { register: true }).expect(400)).body.code).toBe('INVALID_OTP'); } finally { spy.mockRestore(); }
  });

  it('an email added for someone can be confirmed by them at the same address', async () => {
    const m = '9340099992';
    const { token } = await login(app, m, 'patient');
    await owner.user.update({ where: { mobile: `91${m}` }, data: { email: 'given@example.com', emailVerifiedAt: null } });
    await http(app, token).post('/auth/step-up/verify').send({ code: (await http(app, token).post('/auth/step-up/request').expect(200)).body.devCode }).expect(200);
    const { devCode } = (await http(app, token).post('/auth/email/request').send({ email: 'given@example.com' }).expect(200)).body;
    await http(app, token).post('/auth/email/verify').send({ code: devCode }).expect(200);
    expect((await owner.user.findUniqueOrThrow({ where: { mobile: `91${m}` } })).emailVerifiedAt).not.toBeNull();
    expect((await http(app, token).post('/auth/email/request').send({ email: 'given@example.com' }).expect(400)).body.code).toBe('SAME_EMAIL');
  });

  it('a booking that lands between another one’s checks and its save is seen by it', async () => {
    const svc = app.get(DiscoveryService) as any;
    // Runs `first` just after the other booking has read who it may book for.
    const meanwhile = (first: () => Promise<unknown>) => {
      const real = svc.db.tenant.bind(svc.db);
      const spy = vi.spyOn(svc.db, 'tenant').mockImplementation((async (...a: unknown[]) => { spy.mockRestore(); await first(); return real(...a); }) as any);
      return spy;
    };
    const { token } = await signIn('two.tabs@example.com');
    const days = { a: at('20:00'), b: at('20:30'), c: at('21:00'), d: at('21:30') };
    let one: any;
    meanwhile(async () => { one = await book(token, { startsAt: days.a, name: 'Same Person', mobile: '9340022221' }); });
    const two = await book(token, { startsAt: days.b, name: 'Same Person', mobile: '9340022221' });
    expect([one.status, two.status]).toEqual([201, 201]);
    expect(two.body.patientId).toBe(one.body.patientId);
    // The holder of a number never gets someone who only typed it, even one added this moment.
    const holder = (await login(app, '9340022233', 'patient')).token;
    meanwhile(async () => { one = await book(token, { startsAt: days.c, name: 'Private Name', mobile: '9340022233' }); });
    const guess = await book(holder, { startsAt: days.d });
    expect([one.status, guess.status]).toEqual([201, 400]);
    expect(JSON.stringify(guess.body)).not.toContain('Private');
    // Nor their appointment time.
    const other = (await login(app, '9340022244', 'patient')).token;
    meanwhile(async () => { one = await book(token, { startsAt: at('21:30'), name: 'Private Name', mobile: '9340022244' }); });
    const probe = await book(other, { startsAt: at('21:30') });
    expect([one.status, probe.status]).toEqual([201, 400]);
    expect(probe.body.code).not.toBe('PATIENT_CLASH');
    // One person cannot be booked at two organisations for the same time, even by two requests at once.
    const c2 = await seedClinic('Second Open Clinic', '93401');
    await verifiedContact(c2.clinic.id, { phone: '+912652222222' });
    const tok2 = (await login(app, c2.users.owner.mobile)).token;
    await http(app, tok2).put('/directory/listing').send({ listed: true }).expect(200);
    await http(app, adminTok).post(`/directory/admin/listings/${c2.clinic.id}/verify`).send({ note: 'Checked address and phone by call' }).expect(200);
    await owner.doctorSchedule.create({ data: { clinicId: c2.clinic.id, doctorId: c2.doctor.id, weekday: 1, startTime: '14:00', endTime: '23:00' } });
    const when = { startsAt: at('22:00'), name: 'Third Person' };
    meanwhile(async () => { one = await book(other, { ...when, clinicId: c2.clinic.id, doctorId: c2.doctor.id }); });
    const twice = await book(other, when);
    expect([one.status, twice.status, twice.body.code]).toEqual([201, 409, 'PATIENT_CLASH']);
    const when2 = { startsAt: at('22:30'), name: 'Third Person' };
    const both = await Promise.all([book(other, when2), book(other, { ...when2, clinicId: c2.clinic.id, doctorId: c2.doctor.id })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('a code to confirm it is you, or to change your email, works only for the account that asked', async () => {
    const first = (await signIn('handed.over@example.com')).token;
    const askStepUp = async () => (await http(app, first).post('/auth/step-up/request').expect(200)).body.devCode;
    await http(app, first).post('/auth/step-up/verify').send({ code: await askStepUp() }).expect(200);
    await owner.otpCode.deleteMany({}); // no waiting for the next code
    const stepUp = await askStepUp();
    const change = (await http(app, first).post('/auth/email/request').send({ email: 'somewhere.else@example.com' }).expect(200)).body.devCode;
    // The address moves to someone else, who signs in with it.
    await owner.user.update({ where: { email: 'handed.over@example.com' }, data: { email: 'gave.it.up@example.com' } });
    await owner.user.create({ data: { email: 'handed.over@example.com' } });
    const second = (await signIn('handed.over@example.com', false)).token;
    expect((await http(app, second).post('/auth/step-up/verify').send({ code: stepUp }).expect(400)).body.code).toBe('INVALID_OTP');
    expect((await http(app, second).post('/auth/email/verify').send({ code: change }).expect(400)).body.code).toBe('INVALID_OTP');
  });

  it('a STOP that arrives while a booking on that number is being saved still counts', async () => {
    const { token } = await signIn('stop.race@example.com');
    const desk = (await login(app, c.users.receptionist.mobile)).token;
    const appts = app.get(AppointmentsService);
    const real = appts.book.bind(appts);
    let stop: Promise<unknown> | undefined;
    const spy = vi.spyOn(appts, 'book').mockImplementation((async (...a: Parameters<typeof real>) => {
      stop = http(app, desk).post('/whatsapp/simulator').send({ from: '9340055558', text: 'STOP' }).then((r) => r);
      await new Promise((ok) => setTimeout(ok, 700));
      return real(...a);
    }) as any);
    try {
      const r = await book(token, { startsAt: at('19:30'), name: 'Just In Time', mobile: '9340055558' }).expect(201);
      await stop;
      expect((await owner.patient.findUniqueOrThrow({ where: { id: r.body.patientId } })).remindersOptOut).toBe(true);
    } finally { spy.mockRestore(); }
  });

  it('opening their booking with a date of birth proves no number, and keeps it on their list', async () => {
    // An account whose own number was never proved by SMS.
    const mobile = '919340012121';
    const { token } = await signIn('unproved.number@example.com');
    const user = await owner.user.update({ where: { email: 'unproved.number@example.com' }, data: { mobile } });
    const { patientId } = (await book(token, { startsAt: at('11:00'), name: 'Dina Shah' }).expect(201)).body;
    const only = () => app.get(PrismaService).system(async (tx) => (await contactOnly(tx, [{ id: patientId, mobile }])).size);
    expect(await only()).toBe(1);
    // Listed as linked although the clinic has no date of birth yet.
    expect((await http(app, token).get('/portal/links').expect(200)).body.linked).toMatchObject([{ patients: [{ id: patientId }] }]);
    await owner.patient.update({ where: { id: patientId }, data: { dob: new Date('1990-05-06') } });
    await http(app, token).post(`/portal/links/${c.clinic.id}`).send({ consent: true, dob: '1990-05-06' }).expect(200);
    expect(await only()).toBe(1);
    // Once the clinic moves the record to another number, a new booking does not tell of its appointments.
    await owner.patient.update({ where: { id: patientId }, data: { mobile: '919340012122' } });
    expect((await book(token, { startsAt: at('11:00'), name: 'Dina Shah' })).body.code).not.toBe('PATIENT_CLASH');
    await owner.patient.update({ where: { id: patientId }, data: { mobile } });
    await owner.user.update({ where: { id: user.id }, data: { mobileVerifiedAt: new Date() } });
    expect(await only()).toBe(0);
  });

  it('an email an owner added for a staff member opens nothing where codes go by SMS', async () => {
    await owner.user.create({ data: { mobile: '919340099991', email: 'added.by.owner@example.com' } });
    const auth = app.get(AuthService);
    const saved = auth.sender;
    try {
      auth.sender = { configured: true, send: async () => {} } as unknown as typeof auth.sender;
      const code = (await ask('added.by.owner@example.com')).devCode;
      expect((await verify('added.by.owner@example.com', code).expect(403)).body.code).toBe('MOBILE_LOGIN_NEEDED');
    } finally { auth.sender = saved; }
  });

  it('a number that replied STOP gets no reminders from a new booking on it', async () => {
    const stopped = await owner.patient.create({ data: { clinicId: c.clinic.id, name: 'Quiet Person', mobile: '919340055555', remindersOptOut: true } });
    const { token } = await signIn('typed.stop@example.com');
    const r = await book(token, { startsAt: at('16:30'), name: 'New Person', mobile: '9340055555' }).expect(201);
    expect(r.body.patientId).not.toBe(stopped.id);
    const silent = async (id: string) => (await owner.patient.findUniqueOrThrow({ where: { id } })).remindersOptOut;
    expect(await silent(r.body.patientId)).toBe(true);
    // Also when nobody was registered on the number yet; START afterwards undoes it.
    const desk = (await login(app, c.users.receptionist.mobile)).token;
    const say = (from: string, text: string) => http(app, desk).post('/whatsapp/simulator').send({ from, text }).expect(201);
    await say('9340055556', 'STOP');
    await say('9340055557', 'STOP');
    await say('9340055557', 'START');
    const first = await book(token, { startsAt: at('18:30'), name: 'First Here', mobile: '9340055556' });
    const second = await book(token, { startsAt: at('19:00'), name: 'Second Here', mobile: '9340055557' });
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(await silent(first.body.patientId)).toBe(true);
    expect(await silent(second.body.patientId)).toBe(false);
    // And when the desk corrects a patient's number to one that replied STOP.
    await http(app, desk).patch(`/patients/${second.body.patientId}`).send({ mobile: '9340055556' }).expect(200);
    expect(await silent(second.body.patientId)).toBe(true);
  });

  it('a number that replied STOP stays silent for a patient the assistant or the desk adds', async () => {
    const desk = (await login(app, c.users.receptionist.mobile)).token;
    const say_ = (from: string, text: string) => http(app, desk).post('/whatsapp/simulator').send({ from, text }).expect(201);
    const on = (mobile: string) => owner.patient.findFirstOrThrow({ where: { mobile } });
    await say_('9340055561', 'STOP');
    gemini.queue.push(toolUse('register_patient', { name: 'Told The Assistant', age_years: 30, gender: null }), say('Registered.'));
    await say_('9340055561', 'Please register me');
    expect((await on('919340055561')).remindersOptOut).toBe(true);
    await say_('9340055562', 'STOP');
    await http(app, desk).post('/patients').send({ name: 'At The Desk', mobile: '9340055562' }).expect(201);
    expect((await on('919340055562')).remindersOptOut).toBe(true);
    await http(app, desk).post('/patients').send({ name: 'Never Asked', mobile: '9340055563' }).expect(201);
    expect((await on('919340055563')).remindersOptOut).toBe(false);
  });

  it('a START from the old number does not undo the STOP of the number a patient is moved to', async () => {
    const desk = (await login(app, c.users.receptionist.mobile)).token;
    const p = await owner.patient.create({ data: { clinicId: c.clinic.id, name: 'On The Move', mobile: '919340055571' } });
    const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    try {
      // The desk's move, not yet saved when the START arrives.
      await db.query('BEGIN');
      await db.query(`UPDATE patients SET mobile = '919340055572', reminders_opt_out = true WHERE id = $1`, [p.id]);
      const start = http(app, desk).post('/whatsapp/simulator').send({ from: '9340055571', text: 'START' }).then((r) => r);
      await new Promise((ok) => setTimeout(ok, 700));
      await db.query('COMMIT');
      expect((await start).status).toBe(201);
      expect(await owner.patient.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ mobile: '919340055572', remindersOptOut: true });
    } finally { await db.end(); }
  });

  it('an email code does not open an organisation where staff sign in by SMS', async () => {
    const staff = c.users.owner;
    await owner.user.update({ where: { id: staff.id }, data: { email: 'owner@example.com' } });
    const auth = app.get(AuthService);
    const saved = auth.sender;
    const { token } = await signIn('owner@example.com', false);
    const open = () => http(app, token).post('/auth/portal').send({ portal: 'clinic', accessCode: accessCodeFor(c.clinic.id) });
    // Opened while there was no SMS: once there is, this session cannot renew itself.
    const early = (await signIn('owner@example.com', false)).token;
    const inside = (await http(app, early).post('/auth/portal').send({ portal: 'clinic', accessCode: accessCodeFor(c.clinic.id) }).expect(200)).body.token;
    const reopen = (t: string) => http(app, t).post('/auth/switch').send({ clinicId: c.clinic.id });
    const pick = () => http(app, token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: c.clinic.id, accessCode: accessCodeFor(c.clinic.id) });
    // The same for a login with the number itself whose code went by email.
    const mail = auth.emailSender;
    let mailed: string;
    try {
      auth.emailSender = { configured: true, send: async () => {} } as unknown as typeof auth.emailSender;
      const code = (await http(app).post('/auth/otp/request').send({ mobile: staff.mobile }).expect(200)).body.devCode;
      mailed = (await http(app).post('/auth/otp/verify').send({ mobile: staff.mobile, code, tokenMode: 'bearer', portal: 'clinic' }).expect(200)).body.token;
    } finally { auth.emailSender = mail; }
    try {
      auth.sender = { configured: true, send: async () => {} } as unknown as typeof auth.sender;
      expect((await http(app, mailed).post('/auth/portal').send({ portal: 'clinic', accessCode: accessCodeFor(c.clinic.id) }).expect(403)).body.code).toBe('MOBILE_LOGIN_NEEDED');
      expect((await open().expect(403)).body.code).toBe('MOBILE_LOGIN_NEEDED');
      expect((await pick().expect(403)).body.code).toBe('MOBILE_LOGIN_NEEDED');
      expect((await http(app, token).post('/auth/clinics').send({ clinicName: 'By Email', ownerName: 'Asha', portal: 'clinic' }).expect(403)).body.code).toBe('MOBILE_LOGIN_NEEDED');
      expect((await reopen(inside).expect(403)).body.code).toBe('MOBILE_LOGIN_NEEDED');
      // The number itself still opens it.
      const byPhone = (await http(app).post('/auth/otp/request').send({ mobile: staff.mobile }).expect(200)).body.devCode;
      const s = (await http(app).post('/auth/otp/verify').send({ mobile: staff.mobile, code: byPhone, tokenMode: 'bearer', portal: 'clinic' }).expect(200)).body;
      // A session from before the way its code went was noted has to log in again.
      const mine = await owner.session.findFirstOrThrow({ where: { userId: staff.id }, orderBy: { createdAt: 'desc' } });
      for (const via of ['otp', null]) {
        await owner.session.update({ where: { id: mine.id }, data: { via } });
        expect((await http(app, s.token).post('/auth/portal').send({ portal: 'clinic', accessCode: accessCodeFor(c.clinic.id) }).expect(403)).body.code).toBe('MOBILE_LOGIN_NEEDED');
      }
      await owner.session.update({ where: { id: mine.id }, data: { via: 'sms' } });
      const opened = (await http(app, s.token).post('/auth/portal').send({ portal: 'clinic', accessCode: accessCodeFor(c.clinic.id) }).expect(200)).body.token;
      await reopen(opened).expect(200);
    } finally { auth.sender = saved; }
  });

  it('support can sign an email-only account out everywhere', async () => {
    const { token } = await signIn(EMAIL);
    const r = await http(app, adminTok).post('/admin/security/revoke-sessions').send({ email: EMAIL, reason: 'Lost laptop' });
    expect(r.status).toBeLessThan(300);
    expect(r.body.signedOut).toBeGreaterThan(0);
    await http(app, token).get('/auth/me').expect(401);
  });
});
