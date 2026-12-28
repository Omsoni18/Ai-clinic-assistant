import type { INestApplication } from '@nestjs/common';
import { MessagingService } from '../src/whatsapp/messaging.service';
import { JobsService } from '../src/jobs/jobs.service';
import { RemindersService } from '../src/reminders/reminders.service';
import { addDays, dbDate, istDate, istDateTime } from '../src/common/time';
import { toCloudPayload } from '../src/whatsapp/whatsapp.sender';
import { bootApp, http, login, owner, resetDb, seedClinic } from './helpers';

const HOUR = 3600_000;

describe('reminders and follow-ups', () => {
  let app: INestApplication;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let reminders: RemindersService;
  let rec: string;
  let tokenNo = 0;

  /** Runs a callback as the database owner with RLS bypassed (test setup only). */
  const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
      return fn(tx);
    });

  const appointment = (startsAt: Date, createdAt: Date, patientId = c.patients[0].id, source: 'DESK' | 'WALK_IN' | 'WHATSAPP' = 'DESK') =>
    asOwner((tx) => tx.appointment.create({
      data: {
        clinicId: c.clinic.id, patientId, doctorId: c.doctor.id, date: dbDate(istDate(startsAt)),
        startsAt, endsAt: new Date(startsAt.getTime() + 30 * 60_000), token: ++tokenNo + 100, source, createdAt,
      },
    }));

  const signedRx = (followUpDate: string, signedAt: Date, patientId = c.patients[1].id) =>
    asOwner(async (tx) => {
      const visit = await tx.visit.create({ data: { clinicId: c.clinic.id, patientId, doctorId: c.doctor.id } });
      return tx.prescription.create({
        data: { clinicId: c.clinic.id, visitId: visit.id, patientId, doctorId: c.doctor.id, status: 'SIGNED', signedAt, followUpDate: dbDate(followUpDate) },
      });
    });

  const outbox = async (mobile: string) => {
    const t = await http(app, rec).get(`/whatsapp/simulator?from=${mobile.slice(2)}`).expect(200);
    return t.body.messages.filter((m: { direction: string }) => m.direction === 'OUT');
  };
  const sim = (from: string, body: Record<string, unknown>) => http(app, rec).post('/whatsapp/simulator').send({ from: from.slice(2), ...body }).expect(201);

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Remind Dental', '94000');
    ({ app } = await bootApp());
    reminders = app.get(RemindersService);
    rec = (await login(app, c.users.receptionist.mobile)).token;
  });
  beforeEach(async () => {
    // Messages from the last test may still be sending; clearing the tables under them can deadlock.
    await app.get(JobsService).drain();
    await asOwner(async (tx) => {
      await tx.reminder.deleteMany({});
      await tx.message.deleteMany({});
      await tx.conversation.deleteMany({});
      await tx.prescription.deleteMany({});
      await tx.visit.deleteMany({});
      await tx.appointment.deleteMany({});
      await tx.patient.updateMany({ data: { remindersOptOut: false } });
      await tx.clinic.update({ where: { id: c.clinic.id }, data: { reminderSettings: undefined } });
    });
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('sends the 24-hour reminder once, with confirm / change / cancel buttons', async () => {
    const now = new Date();
    const appt = await appointment(new Date(now.getTime() + 20 * HOUR), new Date(now.getTime() - 3 * 24 * HOUR));
    expect(await reminders.runOnce(now)).toEqual({ sent: 1, failed: 0 });
    expect(await reminders.runOnce(now)).toEqual({ sent: 0, failed: 0 });

    const out = await outbox(c.patients[0].mobile);
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe('template');
    expect(out[0].content).toMatch(/^नमस्ते Amit/); // patient language defaults to Hindi
    expect(out[0].payload.choices.map((b: { id: string }) => b.id)).toEqual([
      `rem:confirm:${appt.id}`, `rem:resched:${appt.id}`, `rem:cancel:${appt.id}`,
    ]);
    const list = await http(app, rec).get('/reminders').expect(200);
    expect(list.body[0]).toMatchObject({ kind: 'APPOINTMENT_24H', status: 'SENT', patient: { name: 'Amit Joshi' } });
  });

  it('skips the 24-hour reminder for late bookings but sends the 2-hour one', async () => {
    const now = new Date();
    const startsAt = new Date(now.getTime() + 20 * HOUR);
    await appointment(startsAt, new Date(now.getTime() - HOUR)); // booked 21h ahead
    expect((await reminders.runOnce(now)).sent).toBe(0);
    expect((await reminders.runOnce(new Date(startsAt.getTime() - 1.5 * HOUR))).sent).toBe(1);
    const list = await http(app, rec).get('/reminders').expect(200);
    expect(list.body.map((r: { kind: string }) => r.kind)).toEqual(['APPOINTMENT_2H']);
  });

  it('never reminds walk-ins, opted-out patients, or when the clinic turned reminders off', async () => {
    const now = new Date();
    const old = new Date(now.getTime() - 3 * 24 * HOUR);
    await appointment(new Date(now.getTime() + 20 * HOUR), old, c.patients[0].id, 'WALK_IN');
    await asOwner((tx) => tx.patient.update({ where: { id: c.patients[1].id }, data: { remindersOptOut: true } }));
    await appointment(new Date(now.getTime() + 21 * HOUR), old, c.patients[1].id);
    expect((await reminders.runOnce(now)).sent).toBe(0);

    const ownerToken = (await login(app, c.users.owner.mobile)).token;
    await http(app, ownerToken).patch('/clinic').send({ reminderSettings: { appointment24h: false } }).expect(200);
    const clinic = await http(app, ownerToken).get('/clinic').expect(200);
    expect(clinic.body.reminderSettings).toEqual({ appointment24h: false, appointment2h: true, followUp: true, followUpMissed: true });
    await appointment(new Date(now.getTime() + 22 * HOUR), old, c.patients[0].id);
    expect((await reminders.runOnce(now)).sent).toBe(0);
  });

  it('a waiting reminder is not sent once the clinic turns that kind off', async () => {
    const now = new Date();
    const appt = await appointment(new Date(now.getTime() + 20 * HOUR), new Date(now.getTime() - 3 * 24 * HOUR));
    await asOwner((tx) => tx.clinic.update({ where: { id: c.clinic.id }, data: { reminderSettings: {} } }));
    const messaging = app.get(MessagingService);
    const why = () => asOwner(async (tx) => {
      const r = await tx.reminder.findFirstOrThrow({ where: { appointmentId: appt.id } });
      return messaging['outdated'](tx as never, { messageId: '', waId: c.patients[0].mobile, msg: { kind: 'text', text: '' }, patientId: r.patientId, reminderId: r.id });
    });
    expect((await reminders.runOnce(now)).sent).toBe(1);
    expect(await why()).toBeNull();
    await asOwner((tx) => tx.clinic.update({ where: { id: c.clinic.id }, data: { reminderSettings: { appointment24h: false } } }));
    expect(await why()).toBe('the clinic turned these reminders off');
    await asOwner((tx) => tx.clinic.update({ where: { id: c.clinic.id }, data: { reminderSettings: {} } }));
  });

  it('confirms or cancels with one tap, only from the patient’s own number', async () => {
    const now = new Date();
    const a1 = await appointment(new Date(now.getTime() + 20 * HOUR), now);
    const a2 = await appointment(new Date(now.getTime() + 26 * HOUR), now);

    await sim('919400099999', { choice: { id: `rem:confirm:${a1.id}`, title: 'Confirm' } }); // stranger
    let a = await asOwner((tx) => tx.appointment.findUniqueOrThrow({ where: { id: a1.id } }));
    expect(a.confirmedAt).toBeNull();

    // Nor from the old number when the clinic's correction is being saved at that moment.
    const old = c.patients[0].mobile;
    let tap!: Promise<unknown>;
    await asOwner(async (tx) => {
      await tx.patient.update({ where: { id: c.patients[0].id }, data: { mobile: '919400088888' } });
      tap = sim(old, { choice: { id: `rem:cancel:${a1.id}`, title: 'रद्द करें' } }).then((r: unknown) => r);
      // Commits only once the tap is waiting for this patient's row.
      for (let i = 0; ; i++) {
        const [{ n }] = await tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_locks WHERE NOT granted AND pid <> pg_backend_pid()`;
        if (n > 0n) break;
        if (i > 100) throw new Error('The tap never waited for the correction');
        await new Promise((r) => setTimeout(r, 20));
      }
    });
    await tap;
    await asOwner((tx) => tx.patient.update({ where: { id: c.patients[0].id }, data: { mobile: old } }));
    expect((await asOwner((tx) => tx.appointment.findUniqueOrThrow({ where: { id: a1.id } }))).status).toBe('BOOKED');

    await sim(c.patients[0].mobile, { choice: { id: `rem:confirm:${a1.id}`, title: 'पक्का करें' } });
    a = await asOwner((tx) => tx.appointment.findUniqueOrThrow({ where: { id: a1.id } }));
    expect(a.confirmedAt).not.toBeNull();

    await sim(c.patients[0].mobile, { choice: { id: `rem:cancel:${a2.id}`, title: 'रद्द करें' } });
    a = await asOwner((tx) => tx.appointment.findUniqueOrThrow({ where: { id: a2.id } }));
    expect(a.status).toBe('CANCELLED');

    const out = await outbox(c.patients[0].mobile);
    expect(out.map((m: { content: string }) => m.content).join('\n')).toMatch(/पक्का है[\s\S]*रद्द कर दिया/);
  });

  it('STOP turns reminders off (with a consent record) and START turns them on', async () => {
    await sim(c.patients[0].mobile, { text: 'STOP' });
    let p = await asOwner((tx) => tx.patient.findUniqueOrThrow({ where: { id: c.patients[0].id } }));
    expect(p.remindersOptOut).toBe(true);

    const now = new Date();
    await appointment(new Date(now.getTime() + 20 * HOUR), new Date(now.getTime() - 3 * 24 * HOUR));
    expect((await reminders.runOnce(now)).sent).toBe(0);

    await sim(c.patients[0].mobile, { text: 'start' });
    p = await asOwner((tx) => tx.patient.findUniqueOrThrow({ where: { id: c.patients[0].id } }));
    expect(p.remindersOptOut).toBe(false);
    const doc = (await login(app, c.users.doctor.mobile)).token;
    const view = await http(app, doc).get(`/patients/${c.patients[0].id}`).expect(200);
    expect(view.body.consents[0]).toMatchObject({ purpose: 'whatsapp_reminders', withdrawnAt: null });
  });

  it('reminds two days before a follow-up date, unless a visit is already booked', async () => {
    const today = istDate();
    const at11 = istDateTime(today, '11:00');
    const rx = await signedRx(addDays(today, 2), new Date(at11.getTime() - 10 * 24 * HOUR));
    expect((await reminders.runOnce(istDateTime(today, '08:00'))).sent).toBe(0); // too early in the day
    expect((await reminders.runOnce(at11)).sent).toBe(1);
    const out = await outbox(c.patients[1].mobile);
    expect(out[0].payload.choices).toEqual([{ id: `rem:book:${rx.id}`, title: expect.any(String) }]);

    await signedRx(addDays(today, 2), new Date(at11.getTime() - 10 * 24 * HOUR), c.patients[0].id);
    await appointment(istDateTime(addDays(today, 2), '10:00'), new Date(at11.getTime() - HOUR), c.patients[0].id);
    expect((await reminders.runOnce(at11)).sent).toBe(0);
  });

  it('sends one missed follow-up reminder when nothing was booked', async () => {
    const today = istDate();
    const at11 = istDateTime(today, '11:00');
    await signedRx(addDays(today, -2), new Date(at11.getTime() - 20 * 24 * HOUR));
    expect((await reminders.runOnce(at11)).sent).toBe(1);
    expect((await reminders.runOnce(at11)).sent).toBe(0);
    const list = await http(app, rec).get('/reminders').expect(200);
    expect(list.body[0].kind).toBe('FOLLOW_UP_MISSED');
  });

  it('builds a Cloud API template message with quick-reply payloads', () => {
    const body = toCloudPayload({
      kind: 'template', name: 'appointment_reminder', language: 'hi', params: ['Amit', 'Dr. X'], text: '…',
      choices: [{ id: 'rem:confirm:1', title: 'Confirm' }, { id: 'rem:cancel:1', title: 'Cancel' }],
    });
    expect(body).toEqual({
      type: 'template',
      template: {
        name: 'appointment_reminder',
        language: { code: 'hi' },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: 'Amit' }, { type: 'text', text: 'Dr. X' }] },
          { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'rem:confirm:1' }] },
          { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: 'rem:cancel:1' }] },
        ],
      },
    });
  });

  it('keeps allergies when only the name is edited, and records preference changes as consent', async () => {
    const doc = (await login(app, c.users.doctor.mobile)).token;
    await http(app, doc).patch(`/patients/${c.patients[0].id}`).send({ name: 'Amit R Joshi' }).expect(200);
    const p = await asOwner((tx) => tx.patient.findUniqueOrThrow({ where: { id: c.patients[0].id } }));
    expect(p.allergies).toEqual(['Amoxicillin']);
    expect(p.chronicConditions).toEqual(['Diabetes']);

    await http(app, rec).patch(`/patients/${c.patients[0].id}/preferences`).send({ promoOptIn: true }).expect(200);
    await http(app, rec).patch(`/patients/${c.patients[0].id}/preferences`).send({ promoOptIn: false }).expect(200);
    const consents = await asOwner((tx) => tx.consent.findMany({ where: { patientId: c.patients[0].id, purpose: 'promotions' } }));
    expect(consents).toHaveLength(1);
    expect(consents[0].withdrawnAt).not.toBeNull();
  });
});
