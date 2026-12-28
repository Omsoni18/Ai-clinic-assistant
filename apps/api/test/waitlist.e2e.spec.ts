import type { INestApplication } from '@nestjs/common';
import { JobsService } from '../src/jobs/jobs.service';
import { WaitlistService } from '../src/waitlist/waitlist.service';
import { istDateTime } from '../src/common/time';
import { bootApp, type FakeGemini, http, login, nextMonday, owner, resetDb, say, seedClinic, toolUse } from './helpers';

const MINUTE = 60_000;

describe('waitlist for full days', () => {
  let app: INestApplication;
  let gemini: FakeGemini;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let waitlist: WaitlistService;
  let rec: string;
  let nurse: string;
  let acct: string;
  const monday = nextMonday();
  const TIMES = ['10:00', '10:30', '11:00', '11:30'];
  // A third and fourth patient so the doctor's Monday (4 slots) can be filled by others.
  let filler: { id: string; mobile: string }[] = [];

  const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
      return fn(tx);
    });
  const sim = (from: string, body: Record<string, unknown>) => http(app, rec).post('/whatsapp/simulator').send({ from: from.slice(2), ...body }).expect(201);
  const outbox = async (mobile: string) => {
    const t = await http(app, rec).get(`/whatsapp/simulator?from=${mobile.slice(2)}`).expect(200);
    return t.body.messages.filter((m: { direction: string }) => m.direction === 'OUT');
  };
  const last = async (mobile: string) => (await outbox(mobile)).at(-1);
  const book = (patientId: string, time: string) =>
    http(app, rec).post('/appointments').send({ patientId, doctorId: c.doctor.id, startsAt: istDateTime(monday, time).toISOString() }).expect(201);
  const fillDay = async () => {
    const ids: string[] = [];
    for (let i = 0; i < TIMES.length; i++) ids.push((await book(filler[i].id, TIMES[i])).body.id);
    return ids;
  };
  const join = (patientId: string, extra: Record<string, unknown> = {}) =>
    http(app, rec).post('/waitlist').send({ patientId, doctorId: c.doctor.id, date: monday, ...extra });
  const cancel = (id: string) => http(app, rec).patch(`/appointments/${id}/status`).send({ status: 'CANCELLED' }).expect(200);

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Wait Dental', '95000');
    ({ app, gemini } = await bootApp());
    waitlist = app.get(WaitlistService);
    rec = (await login(app, c.users.receptionist.mobile)).token;
    nurse = (await login(app, c.users.nurse.mobile)).token;
    acct = (await login(app, c.users.accountant.mobile)).token;
    filler = await asOwner(async (tx) => {
      const out = [];
      for (let i = 0; i < 4; i++) {
        out.push(await tx.patient.create({ data: { clinicId: c.clinic.id, name: `Filler ${i}`, mobile: `9195000900${i}`, language: 'en' } }));
      }
      return out;
    });
  });
  beforeEach(async () => {
    // Messages from the last test may still be sending; clearing the tables under them can deadlock.
    await app.get(JobsService).drain();
    await asOwner(async (tx) => {
      await tx.waitlistOffer.deleteMany({});
      await tx.waitlistEntry.deleteMany({});
      await tx.reminder.deleteMany({});
      await tx.message.deleteMany({});
      await tx.conversation.deleteMany({});
      await tx.appointment.deleteMany({});
    });
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('lets the desk add and list waiting patients, and refuses duplicates and past days', async () => {
    const r = await join(c.patients[0].id, { note: 'Prefers morning' }).expect(201);
    expect(r.body).toMatchObject({ status: 'WAITING', source: 'DESK', note: 'Prefers morning' });
    await join(c.patients[0].id).expect(409);
    await http(app, rec).post('/waitlist').send({ patientId: c.patients[1].id, doctorId: c.doctor.id, date: '2020-01-06' }).expect(400);

    const list = await http(app, nurse).get(`/waitlist?date=${monday}`).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ patient: { name: 'Amit Joshi' }, doctor: { name: 'Dr. Test Doctor' }, status: 'WAITING', openOffer: null });
    // Nurses can see the list but not change it; accountants have no access.
    await http(app, nurse).post('/waitlist').send({ patientId: c.patients[1].id, doctorId: c.doctor.id, date: monday }).expect(403);
    await http(app, acct).get(`/waitlist?date=${monday}`).expect(403);

    await http(app, rec).post(`/waitlist/${r.body.id}/remove`).expect(201);
    const after = await http(app, rec).get(`/waitlist?date=${monday}`).expect(200);
    expect(after.body[0]).toMatchObject({ status: 'CLOSED', closedReason: 'Removed by staff' });
  });

  it('offers a cancelled slot to the first patient in line only, with Book it / Not this time / Leave buttons', async () => {
    const ids = await fillDay();
    await join(c.patients[0].id).expect(201);
    await join(c.patients[1].id).expect(201);
    expect(await waitlist.runOnce()).toEqual({ offered: 0, failed: 0 }); // the day is full

    await cancel(ids[1]); // 10:30 frees up
    expect(await waitlist.runOnce()).toEqual({ offered: 1, failed: 0 });
    expect(await waitlist.runOnce()).toEqual({ offered: 0, failed: 0 }); // not offered twice

    const msg = await last(c.patients[0].mobile);
    expect(msg.kind).toBe('template');
    expect(msg.payload.name).toBe('waitlist_offer');
    const ids3 = msg.payload.choices.map((b: { id: string }) => b.id);
    expect(ids3).toHaveLength(3);
    expect(ids3[0]).toMatch(/^wl:take:/);
    expect(ids3[1]).toMatch(/^wl:skip:/);
    expect(ids3[2]).toMatch(/^wl:leave:/);
    expect(await outbox(c.patients[1].mobile)).toHaveLength(0);

    const list = await http(app, rec).get(`/waitlist?date=${monday}`).expect(200);
    expect(list.body[0].openOffer).toMatchObject({ status: 'OPEN', startsAt: istDateTime(monday, '10:30').toISOString() });
    expect(list.body[1].openOffer).toBeNull();
  });

  it('books the slot when the patient taps Book it, and takes them off the waitlist', async () => {
    const ids = await fillDay();
    await join(c.patients[0].id).expect(201);
    await cancel(ids[2]); // 11:00
    await waitlist.runOnce();
    const offerId = (await last(c.patients[0].mobile)).payload.choices[0].id.split(':')[2];

    // A stranger's tap does nothing.
    await sim('919500099999', { choice: { id: `wl:take:${offerId}`, title: 'Book it' } });
    await sim(c.patients[0].mobile, { choice: { id: `wl:take:${offerId}`, title: 'बुक करें' } });
    expect((await last(c.patients[0].mobile)).content).toMatch(/टोकन \d+/);

    const queue = await http(app, rec).get(`/appointments/queue?date=${monday}`).expect(200);
    const mine = queue.body.find((a: { patient: { id: string } }) => a.patient.id === c.patients[0].id);
    expect(mine).toMatchObject({ status: 'BOOKED', source: 'WHATSAPP', startsAt: istDateTime(monday, '11:00').toISOString() });
    const list = await http(app, rec).get(`/waitlist?date=${monday}`).expect(200);
    expect(list.body[0]).toMatchObject({ status: 'BOOKED', appointment: { id: mine.id } });

    // Tapping again is harmless.
    await sim(c.patients[0].mobile, { choice: { id: `wl:take:${offerId}`, title: 'बुक करें' } });
    expect((await last(c.patients[0].mobile)).content).toMatch(/खुला नहीं/);
  });

  it('does not book from a number the clinic has just moved the patient off', async () => {
    const ids = await fillDay();
    await join(c.patients[0].id).expect(201);
    await cancel(ids[2]);
    await waitlist.runOnce();
    const old = c.patients[0].mobile;
    const offerId = (await last(old)).payload.choices[0].id.split(':')[2];
    const db = (waitlist as any).db;
    const real = db.tenant.bind(db);
    let calls = 0;
    // The correction lands after the tap was checked and before the change is saved.
    const spy = vi.spyOn(db, 'tenant').mockImplementation((async (...a: unknown[]) => {
      if (++calls === 2) await asOwner((tx) => tx.patient.update({ where: { id: c.patients[0].id }, data: { mobile: '919500077777' } }));
      return real(...a);
    }) as any);
    try {
      for (const action of ['take', 'skip', 'leave'] as const) {
        calls = 0;
        await asOwner((tx) => tx.patient.update({ where: { id: c.patients[0].id }, data: { mobile: old } }));
        expect(await waitlist.handleTap(c.clinic.id, old, action, offerId)).toBeNull();
      }
    } finally {
      spy.mockRestore();
      await asOwner((tx) => tx.patient.update({ where: { id: c.patients[0].id }, data: { mobile: old } }));
    }
    expect(await asOwner((tx) => tx.appointment.count({ where: { patientId: c.patients[0].id, status: 'BOOKED' } }))).toBe(0);
    // Nothing changed for the patient either.
    const offer = await asOwner((tx) => tx.waitlistOffer.findUniqueOrThrow({ where: { id: offerId }, include: { entry: true } }));
    expect([offer.status, offer.entry.status]).toEqual(['OPEN', 'WAITING']);
  });

  it('passes the slot to the next patient when the first says no or does not answer in time', async () => {
    const ids = await fillDay();
    await join(c.patients[0].id).expect(201);
    await join(c.patients[1].id).expect(201);
    await join(filler[0].id).expect(409); // already booked that day
    await cancel(ids[3]); // 11:30
    const now = new Date();
    await waitlist.runOnce(now);
    const first = (await last(c.patients[0].mobile)).payload.choices[1].id; // Not this time
    await sim(c.patients[0].mobile, { choice: { id: first, title: 'यह समय नहीं' } });
    expect(await waitlist.runOnce(now)).toEqual({ offered: 1, failed: 0 });
    expect((await last(c.patients[1].mobile)).payload.name).toBe('waitlist_offer');

    // Patient 2 says nothing for 30 minutes: the offer expires and nobody else is waiting.
    expect(await waitlist.runOnce(new Date(now.getTime() + 31 * MINUTE))).toEqual({ offered: 0, failed: 0 });
    const list = await http(app, rec).get(`/waitlist?date=${monday}`).expect(200);
    expect(list.body.every((e: { openOffer: unknown }) => e.openOffer === null)).toBe(true);
    expect(list.body.map((e: { offersMade: number }) => e.offersMade)).toEqual([1, 1]);
  });

  it('tells the patient when someone at the desk took the slot first, and keeps them waiting', async () => {
    const ids = await fillDay();
    await join(c.patients[0].id).expect(201);
    await cancel(ids[0]); // 10:00
    await waitlist.runOnce();
    const take = (await last(c.patients[0].mobile)).payload.choices[0].id;
    await book(c.patients[1].id, '10:00'); // the desk books it for a walk-up patient meanwhile
    await sim(c.patients[0].mobile, { choice: { id: take, title: 'Book it' } });
    expect((await last(c.patients[0].mobile)).content).toMatch(/वेटलिस्ट पर हैं/);
    const list = await http(app, rec).get(`/waitlist?date=${monday}`).expect(200);
    expect(list.body[0]).toMatchObject({ status: 'WAITING', openOffer: null });
  });

  it('lets the patient leave the waitlist from the offer', async () => {
    const ids = await fillDay();
    await join(c.patients[0].id).expect(201);
    await cancel(ids[0]);
    await waitlist.runOnce();
    const leave = (await last(c.patients[0].mobile)).payload.choices[2].id;
    await sim(c.patients[0].mobile, { choice: { id: leave, title: 'Leave waitlist' } });
    const list = await http(app, rec).get(`/waitlist?date=${monday}`).expect(200);
    expect(list.body[0]).toMatchObject({ status: 'CLOSED', closedReason: 'Patient left on WhatsApp' });
  });

  it('closes the entry when the patient gets booked another way, and closes past days', async () => {
    await fillDay();
    await join(c.patients[0].id).expect(201);
    await http(app, rec).patch(`/appointments/${(await http(app, rec).get(`/appointments/queue?date=${monday}`)).body[0].id}/status`).send({ status: 'CANCELLED' }).expect(200);
    await book(c.patients[0].id, '10:00'); // the desk books them directly
    const list = await http(app, rec).get(`/waitlist?date=${monday}`).expect(200);
    expect(list.body[0].status).toBe('BOOKED');

    await join(c.patients[1].id).expect(201);
    await waitlist.runOnce(new Date(istDateTime(monday, '23:00').getTime() + 24 * 60 * MINUTE)); // two days later
    const later = await http(app, rec).get(`/waitlist?date=${monday}`).expect(200);
    expect(later.body.find((e: { patient: { id: string } }) => e.patient.id === c.patients[1].id)).toMatchObject({ status: 'CLOSED', closedReason: 'Day passed' });
  });

  it('lets the WhatsApp assistant add a patient only when the day is full', async () => {
    await book(filler[0].id, '10:00');
    gemini.queue.push(
      toolUse('join_waitlist', { patient_id: c.patients[0].id, doctor_id: c.doctor.id, date: monday }),
      say('That day still has times.'),
    );
    await sim(c.patients[0].mobile, { text: 'Monday waitlist please' });
    const firstResult = gemini.calls.at(-1)!.params.contents.at(-1).parts[0].functionResponse.response.output;
    expect(firstResult).toMatchObject({ added: false });

    await book(filler[1].id, '10:30');
    await book(filler[2].id, '11:00');
    await book(filler[3].id, '11:30');
    gemini.queue.push(
      toolUse('join_waitlist', { patient_id: c.patients[0].id, doctor_id: c.doctor.id, date: monday }),
      say('You are on the waitlist.'),
    );
    await sim(c.patients[0].mobile, { text: 'Monday waitlist please' });
    const result = gemini.calls.at(-1)!.params.contents.at(-1).parts[0].functionResponse.response.output;
    expect(result).toMatchObject({ added: true });
    const list = await http(app, rec).get(`/waitlist?date=${monday}`).expect(200);
    expect(list.body[0]).toMatchObject({ source: 'WHATSAPP', status: 'WAITING' });
    // The next message's context tells the assistant about it.
    gemini.queue.push(say('ok'));
    await sim(c.patients[0].mobile, { text: 'status?' });
    expect(gemini.calls.at(-1)!.params.config.systemInstruction.parts[1].text).toMatch(/On the waitlist \(not booked\): Amit Joshi/);
  });
});
