import type { INestApplication } from '@nestjs/common';
import { bootApp, http, login, nextMonday, owner, resetDb, seedClinic } from './helpers';

describe('appointments and queue', () => {
  let app: INestApplication;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let token: string;
  const monday = nextMonday();

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic();
    ({ app } = await bootApp());
    token = (await login(app, c.users.receptionist.mobile)).token;
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('lists slots from the doctor’s timings', async () => {
    const res = await http(app, token).get(`/appointments/slots?doctorId=${c.doctor.id}&date=${monday}`).expect(200);
    expect(res.body.map((s: { time: string }) => s.time)).toEqual(['10:00', '10:30', '11:00', '11:30']);
    expect(res.body.every((s: { available: boolean }) => s.available)).toBe(true);
  });

  it('books with increasing tokens and refuses a double booking', async () => {
    const book = (patientId: string, time: string) =>
      http(app, token).post('/appointments').send({ patientId, doctorId: c.doctor.id, startsAt: `${monday}T${time}:00+05:30` });
    const first = await book(c.patients[0].id, '10:30').expect(201);
    const second = await book(c.patients[1].id, '10:00').expect(201);
    expect(first.body.token).toBe(1);
    expect(second.body.token).toBe(2);
    await book(c.patients[1].id, '10:30').expect(409);
    await book(c.patients[1].id, '12:00').expect(400); // outside timings
    const slots = await http(app, token).get(`/appointments/slots?doctorId=${c.doctor.id}&date=${monday}`).expect(200);
    expect(slots.body.find((s: { time: string }) => s.time === '10:30').available).toBe(false);
  });

  it('reschedules, freeing the old slot', async () => {
    const queue = await http(app, token).get(`/appointments/queue?date=${monday}`).expect(200);
    const appt = queue.body.find((a: { token: number }) => a.token === 1);
    const moved = await http(app, token).post(`/appointments/${appt.id}/reschedule`).send({ startsAt: `${monday}T11:30:00+05:30` }).expect(201);
    expect(moved.body.token).toBe(3);
    const slots = await http(app, token).get(`/appointments/slots?doctorId=${c.doctor.id}&date=${monday}`).expect(200);
    expect(slots.body.find((s: { time: string }) => s.time === '10:30').available).toBe(true);
  });

  it('only allows sensible status changes', async () => {
    const queue = await http(app, token).get(`/appointments/queue?date=${monday}`).expect(200);
    const live = queue.body.find((a: { status: string }) => a.status === 'BOOKED');
    await http(app, token).patch(`/appointments/${live.id}/status`).send({ status: 'CHECKED_IN' }).expect(200);
    await http(app, token).patch(`/appointments/${live.id}/status`).send({ status: 'CANCELLED' }).expect(400);
  });

  it('gives no slots on a holiday', async () => {
    await http(app, token).post('/holidays').send({ date: monday, reason: 'Diwali' }).expect(201);
    const res = await http(app, token).get(`/appointments/slots?doctorId=${c.doctor.id}&date=${monday}`).expect(200);
    expect(res.body).toEqual([]);
  });

  it('adds walk-ins to today’s queue, checked in', async () => {
    const res = await http(app, token).post('/appointments/walk-in').send({ patientId: c.patients[1].id, doctorId: c.doctor.id }).expect(201);
    expect(res.body.status).toBe('CHECKED_IN');
    expect(res.body.source).toBe('WALK_IN');
    expect(res.body.token).toBe(1);
  });
});
