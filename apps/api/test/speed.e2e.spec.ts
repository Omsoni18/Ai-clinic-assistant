import type { INestApplication } from '@nestjs/common';
import { readdir } from 'fs/promises';
import { join } from 'path';
import sharp from 'sharp';
import { AppointmentsService, nextDates } from '../src/appointments/appointments.service';
import { CacheService } from '../src/cache/cache.service';
import { dbDate, istDate } from '../src/common/time';
import { PrismaService } from '../src/db/prisma.service';
import { JobsService } from '../src/jobs/jobs.service';
import { StorageService } from '../src/storage/storage.service';
import { listingHash } from '../src/discovery/discovery.service';
import { bootApp, careLink, http, login, nextMonday, owner, resetDb, seedClinic } from './helpers';

type Tx = Parameters<Parameters<typeof owner.$transaction>[0]>[0];
const asOwner = <T>(fn: (tx: Tx) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
    return fn(tx);
  });

describe('speed: batched reads, paging, cache and image previews', () => {
  let app: INestApplication;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let other: Awaited<ReturnType<typeof seedClinic>>;
  let db: PrismaService;
  const tok: Record<string, string> = {};
  const monday = nextMonday();

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Alpha Dental', '95000');
    other = await seedClinic('Beta Dental', '95100');
    ({ app } = await bootApp());
    db = app.get(PrismaService);
    for (const r of ['doctor', 'receptionist', 'accountant'] as const) tok[r] = (await login(app, c.users[r].mobile)).token;
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  const list = (id: string) => asOwner(async (tx) => {
    const row = await tx.clinic.update({ where: { id }, data: { directoryListed: true } });
    await tx.clinic.update({ where: { id }, data: { directoryVerifiedAt: new Date(), directoryVerifiedHash: listingHash(row) } });
  });

  it('finds the same free times for many doctors at once as for one doctor and day at a time', async () => {
    const appts = app.get(AppointmentsService);
    await asOwner(async (tx) => {
      // A booked time, a clinic holiday at one clinic and a doctor's day off at the other.
      await tx.appointment.create({ data: { clinicId: c.clinic.id, patientId: c.patients[0].id, doctorId: c.doctor.id, date: dbDate(monday), startsAt: new Date(`${monday}T10:30:00+05:30`), endsAt: new Date(`${monday}T11:00:00+05:30`), token: 1, source: 'DESK' } });
      await tx.doctorSchedule.createMany({ data: [2, 3, 4].flatMap((weekday) => [c, other].map((x) => ({ clinicId: x.clinic.id, doctorId: x.doctor.id, weekday, startTime: '09:00', endTime: '10:00' }))) });
      const dates = nextDates(14);
      await tx.holiday.create({ data: { clinicId: c.clinic.id, date: dbDate(dates[8]) } });
      await tx.holiday.create({ data: { clinicId: other.clinic.id, doctorId: other.doctor.id, date: dbDate(dates[9]) } });
    });
    const now = new Date();
    const dates = nextDates(14, now);
    const many = await db.system((tx) => appts.freeSlots(tx, [c.doctor, other.doctor], dates, now));
    for (const x of [c, other]) {
      const single: { date: string; slots: unknown[] }[] = [];
      for (const date of dates) {
        const slots = (await db.tenant(x.clinic.id, (tx) => appts.slots(tx, x.clinic.id, x.doctor.id, date, now))).filter((s) => s.available);
        if (slots.length) single.push({ date, slots });
      }
      expect(single.length).toBeGreaterThan(0);
      expect(many.get(x.doctor.id)).toEqual(single);
    }
    expect(many.get(c.doctor.id)!.find((d) => d.date === monday)!.slots.map((s) => s.time)).not.toContain('10:30');
  });

  it('searches the directory with the same number of queries for one clinic as for two', async () => {
    const { Client } = await import('pg');
    const original = Client.prototype.query;
    let queries = 0;
    (Client.prototype as any).query = function (...a: unknown[]) { queries++; return (original as any).apply(this, a); };
    try {
      const count = async () => {
        await app.get(CacheService).forget(...[c, other].map((x) => `availability:${x.clinic.id}:${istDate()}`));
        queries = 0;
        const r = await http(app).get('/directory/search?q=dental').expect(200);
        return { found: r.body.total, queries };
      };
      await list(c.clinic.id);
      const one = await count();
      await list(other.clinic.id);
      const two = await count();
      expect([one.found, two.found]).toEqual([1, 2]);
      expect(two.queries).toBe(one.queries);
    } finally {
      (Client.prototype as any).query = original;
    }
  });

  it('keeps next free times for a moment, but hides a paused clinic at once', async () => {
    const search = async () => (await http(app).get('/directory/search?q=beta').expect(200)).body;
    expect((await search()).results[0].bookable).toBe(true);
    expect((await app.get(CacheService).getMany([`availability:${other.clinic.id}:${istDate()}`]))[0]).not.toBeNull();
    await asOwner((tx) => tx.clinic.update({ where: { id: other.clinic.id }, data: { suspendedAt: new Date() } }));
    expect((await search()).total).toBe(0);
    await asOwner((tx) => tx.clinic.update({ where: { id: other.clinic.id }, data: { suspendedAt: null } }));
  });

  it('pages through patients who share a name without missing or repeating one', async () => {
    await asOwner((tx) => tx.patient.createMany({ data: Array.from({ length: 25 }, (_, i) => ({ clinicId: c.clinic.id, name: 'Paged Person', mobile: `9198000000${String(i).padStart(2, '0')}` })) }));
    const seen: string[] = [];
    let after = '';
    for (let page = 0; page < 5; page++) {
      const r = await http(app, tok.receptionist).get(`/patients?q=paged&limit=10${after}`).expect(200);
      seen.push(...r.body.map((p: { id: string }) => p.id));
      const next = r.headers['x-next-cursor'];
      if (!next) break;
      after = `&after=${next}`;
    }
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
    await http(app, tok.receptionist).get('/patients?limit=100000').expect(400);
  });

  it('never pages into another clinic with a borrowed cursor', async () => {
    const r = await http(app, tok.receptionist).get(`/patients?after=${other.patients[0].id}`).expect(200);
    expect(r.body.every((p: { id: string }) => !other.patients.some((o) => o.id === p.id))).toBe(true);
  });

  it('lists every unpaid bill, however many paid ones are newer', async () => {
    const inv = (n: number, status: 'ISSUED' | 'PAID', daysAgo: number) => ({
      clinicId: c.clinic.id, patientId: c.patients[0].id, number: `T/${n}`, items: [], subtotalPaise: 100, gstPaise: 0, totalPaise: 100, status, createdAt: new Date(Date.now() - daysAgo * 86_400_000),
    });
    await asOwner((tx) => tx.invoice.createMany({ data: [inv(0, 'ISSUED', 400), ...Array.from({ length: 210 }, (_, i) => inv(i + 1, 'PAID', 1))] as never }));
    const r = await http(app, tok.accountant).get('/billing/invoices?unpaid=true').expect(200);
    expect(r.body.map((x: { number: string }) => x.number)).toEqual(['T/0']);
    const first = await http(app, tok.accountant).get('/billing/invoices').expect(200);
    expect(first.body).toHaveLength(50);
    expect(first.headers['x-next-cursor']).toBe(first.body[49].id);

    // The bill a page ended on is paid before the next page is read: the one after it still shows.
    await asOwner((tx) => tx.invoice.createMany({ data: [inv(301, 'ISSUED', 2), inv(302, 'ISSUED', 3), inv(303, 'ISSUED', 4)] as never }));
    const numbers = (r: { body: { number: string }[] }) => r.body.map((x) => x.number);
    const page = await http(app, tok.accountant).get('/billing/invoices?unpaid=true&limit=1').expect(200);
    expect(numbers(page)).toEqual(['T/301']);
    await asOwner((tx) => tx.invoice.updateMany({ where: { id: page.body[0].id }, data: { status: 'PAID' } }));
    const then = await http(app, tok.accountant).get(`/billing/invoices?unpaid=true&limit=1&after=${page.headers['x-next-cursor']}`).expect(200);
    expect(numbers(then)).toEqual(['T/302']);
    const last = await http(app, tok.accountant).get(`/billing/invoices?unpaid=true&limit=2&after=${then.headers['x-next-cursor']}`).expect(200);
    expect(numbers(last)).toEqual(['T/303', 'T/0']);
    expect(last.headers['x-next-cursor']).toBeUndefined();
  });

  it('shows the latest messages of a long chat, not the first ones', async () => {
    const conv = await asOwner(async (tx) => {
      const conv = await tx.conversation.create({ data: { clinicId: c.clinic.id, waId: '919555500000' } });
      await tx.message.createMany({ data: Array.from({ length: 210 }, (_, i) => ({ clinicId: c.clinic.id, conversationId: conv.id, direction: 'IN', author: 'PATIENT', kind: 'text', content: `m${i}`, createdAt: new Date(Date.now() - (210 - i) * 1000) })) as never });
      return conv;
    });
    const r = await http(app, tok.receptionist).get(`/whatsapp/conversations/${conv.id}`).expect(200);
    expect(r.body.messages[0].content).toBe('m10');
    expect(r.body.messages.at(-1).content).toBe('m209');
  });

  it('gives small WebP previews of a photo, leaves the original alone, and erases both', async () => {
    const patient = c.patients[1];
    await careLink(c, patient.id);
    const noise = Buffer.from(Array.from({ length: 1000 * 750 * 3 }, (_, i) => (i * 7919) % 251));
    const photo = await sharp(noise, { raw: { width: 1000, height: 750, channels: 3 } }).withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer();
    const up = await http(app, tok.doctor).post(`/patients/${patient.id}/files`).attach('file', photo, 'p.jpg').field('kind', 'PHOTO').field('title', 'Photo').expect(201);
    const get = (path: string, who = 'doctor') => http(app, tok[who]).get(path).buffer(true).parse((res, cb) => {
      const parts: Buffer[] = [];
      res.on('data', (d: Buffer) => parts.push(d));
      res.on('end', () => cb(null, Buffer.concat(parts)));
    });

    const thumb = await get(`/files/${up.body.id}/preview?size=thumb`).expect(200);
    expect(thumb.headers['content-type']).toBe('image/webp');
    expect(thumb.headers['cache-control']).toBe('private, no-store');
    const meta = await sharp(thumb.body as Buffer).metadata();
    expect([meta.format, meta.width, meta.height, meta.exif]).toEqual(['webp', 120, 160, undefined]); // turned upright, no camera data
    const view = await get(`/files/${up.body.id}/preview`).expect(200);
    expect((view.body as Buffer).length).toBeLessThan(photo.length);
    expect(Buffer.compare((await get(`/files/${up.body.id}`).expect(200)).body as Buffer, photo)).toBe(0);
    await get(`/files/${up.body.id}/preview`, 'receptionist').expect(403);

    const dir = join(process.env.STORAGE_DIR!, 'files', c.clinic.id, patient.id);
    expect(await readdir(dir)).toHaveLength(3);
    const { PrivacyService } = await import('../src/privacy/privacy.service');
    await app.get(PrivacyService).erase({ clinicId: c.clinic.id, userId: c.users.owner.id, role: 'OWNER', sessionId: 'x' } as never, patient.id, patient.name);
    expect(await readdir(dir)).toHaveLength(0);
  });

  it('shows a photo even when its preview cannot be saved, and keeps no copy made while it is erased', async () => {
    const patient = c.patients[0];
    await careLink(c, patient.id, 31);
    const photo = await sharp({ create: { width: 300, height: 200, channels: 3, background: 'red' } }).jpeg().toBuffer();
    const up = await http(app, tok.doctor).post(`/patients/${patient.id}/files`).attach('file', photo, 'p.jpg').field('kind', 'PHOTO').field('title', 'Photo').expect(201);
    const storage = app.get(StorageService);
    const put = vi.spyOn(storage, 'put').mockRejectedValueOnce(new Error('disk full'));
    const r = await http(app, tok.doctor).get(`/files/${up.body.id}/preview`).expect(200);
    expect(r.headers['content-type']).toBe('image/webp');

    // Erasing starts while the copy is being written: it waits, then removes the copy as well.
    const real = StorageService.prototype.put;
    let writing!: () => void;
    const started = new Promise<void>((ok) => { writing = ok; });
    put.mockImplementationOnce(async (key, data) => { writing(); await new Promise((ok) => setTimeout(ok, 500)); return real.call(storage, key, data); });
    const viewing = http(app, tok.doctor).get(`/files/${up.body.id}/preview`).then((x) => x);
    await started;
    const { PrivacyService } = await import('../src/privacy/privacy.service');
    const enqueue = vi.spyOn(app.get(JobsService), 'enqueue');
    const erased = await app.get(PrivacyService).erase({ clinicId: c.clinic.id, userId: c.users.owner.id, role: 'OWNER', sessionId: 'x' } as never, patient.id, patient.name);
    expect((await viewing).status).toBe(200);
    expect(erased.filesDeleted).toBe(1);
    expect(await readdir(join(process.env.STORAGE_DIR!, 'files', c.clinic.id, patient.id))).toHaveLength(0);
    expect((enqueue.mock.calls[0][1].payload as { keys: string[] }).keys).toHaveLength(3); // the copies are named, whoever does the deleting
    enqueue.mockRestore();
    put.mockRestore();
  });

  it('keeps one clinic\'s holidays away from another clinic\'s doctor', async () => {
    await http(app, tok.receptionist).post('/holidays').send({ date: nextMonday(), doctorId: other.doctor.id }).expect(404);
    const dates = nextDates(14);
    const free = () => asOwner((tx) => app.get(AppointmentsService).freeSlots(tx as never, [c.doctor, other.doctor], dates));
    const before = (await free()).get(other.doctor.id);
    expect(before!.length).toBeGreaterThan(0);
    // A row saved before that check existed.
    await asOwner((tx) => tx.holiday.createMany({ data: dates.map((d) => ({ clinicId: c.clinic.id, doctorId: other.doctor.id, date: dbDate(d) })) }));
    expect((await free()).get(other.doctor.id)).toEqual(before);
  });
});
