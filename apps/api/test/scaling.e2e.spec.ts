import type { INestApplication } from '@nestjs/common';
import { createHmac, randomUUID } from 'crypto';
import { RazorpayAccessError, RazorpayClient, RazorpayUnknownError } from '../src/billing/razorpay.client';
import { PrismaService } from '../src/db/prisma.service';
import { JobRemovedError, JobsService, PermanentJobError } from '../src/jobs/jobs.service';
import { StorageService } from '../src/storage/storage.service';
import { MessagingService } from '../src/whatsapp/messaging.service';
import { BotService } from '../src/whatsapp/bot.service';
import { WhatsAppSender } from '../src/whatsapp/whatsapp.sender';
import { bootApp, http, login, resetDb, seedClinic, stepUp, type FakeGemini } from './helpers';

/** Two API servers on one database, as when the app is scaled out. */
describe('Running on several servers', () => {
  let app: INestApplication;
  let app2: INestApplication;
  let gemini: FakeGemini;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let token: string;
  let db: PrismaService;
  let jobs: JobsService;
  let jobs2: JobsService;

  const enqueue = (job: { kind: string; payload?: unknown; dedupeKey?: string; maxAttempts?: number }) =>
    db.tenant(c.clinic.id, (tx) => jobs.enqueue(tx, { clinicId: c.clinic.id, payload: {}, ...job }));
  const rows = (kind: string) => db.system((tx) => tx.job.findMany({ where: { kind } }));
  const dueNow = (kind: string) => db.system((tx) => tx.job.updateMany({ where: { kind }, data: { runAt: new Date(0) } }));

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic();
    ({ app, gemini } = await bootApp());
    ({ app: app2 } = await bootApp());
    db = app.get(PrismaService);
    jobs = app.get(JobsService);
    jobs2 = app2.get(JobsService);
    token = (await login(app, c.users.owner.mobile)).token;
  });
  afterAll(async () => { await app.close(); await app2.close(); });
  afterEach(() => vi.restoreAllMocks());

  describe('Job queue', () => {
    it('gives each job to exactly one server', async () => {
      const done: string[] = [];
      for (const [name, j] of [['a', jobs], ['b', jobs2]] as const) {
        j.register<{ n: number }>('t.once', async ({ payload }) => {
          done.push(`${name}${payload.n}`);
          await new Promise((r) => setTimeout(r, 15));
        });
      }
      for (let n = 0; n < 30; n++) await enqueue({ kind: 't.once', payload: { n } });
      await Promise.all([jobs.drain(), jobs2.drain()]);
      expect(done.map((d) => Number(d.slice(1))).sort((x, y) => x - y)).toEqual([...Array(30).keys()]);
      expect(new Set(done.map((d) => d[0]))).toEqual(new Set(['a', 'b']));
      expect(await rows('t.once')).toHaveLength(0);
    });

    it('is saved with the change it belongs to, once per key, and encrypted', async () => {
      await expect(db.tenant(c.clinic.id, async (tx) => {
        await jobs.enqueue(tx, { clinicId: c.clinic.id, kind: 't.saved', payload: {} });
        throw new Error('rolled back');
      })).rejects.toThrow('rolled back');
      expect(await rows('t.saved')).toHaveLength(0);
      await enqueue({ kind: 't.saved', payload: { text: 'private words' }, dedupeKey: 'k1' });
      await enqueue({ kind: 't.saved', payload: { text: 'private words' }, dedupeKey: 'k1' });
      const saved = await rows('t.saved');
      expect(saved).toHaveLength(1);
      expect(saved[0].payload).not.toContain('private');
    });

    it('tries again after a failure, then gives up and says so', async () => {
      const gaveUp = vi.fn(async () => undefined);
      const tries: number[] = [];
      jobs.register('t.fail', async ({ attempt }) => { tries.push(attempt); throw new Error('down'); }, gaveUp);
      await enqueue({ kind: 't.fail', maxAttempts: 2 });
      await jobs.drain();
      expect((await rows('t.fail'))[0]).toMatchObject({ status: 'queued', attempts: 1, lastError: 'down' });
      expect((await rows('t.fail'))[0].runAt.getTime()).toBeGreaterThan(Date.now());
      await dueNow('t.fail');
      await jobs.drain();
      expect(tries).toEqual([1, 2]);
      expect((await rows('t.fail'))[0].status).toBe('failed');
      expect(gaveUp).toHaveBeenCalledTimes(1);

      jobs.register('t.no', async () => { throw new PermanentJobError('not on WhatsApp'); });
      await enqueue({ kind: 't.no' });
      await jobs.drain();
      expect((await rows('t.no'))[0].status).toBe('failed');
    });

    it('notes that it gave up even when that fails at first, without running the job again', async () => {
      let runs = 0;
      const gaveUp = vi.fn().mockRejectedValueOnce(new Error('database down')).mockResolvedValue(undefined);
      jobs.register('t.note', async () => { runs++; throw new PermanentJobError('refused'); }, gaveUp);
      await enqueue({ kind: 't.note' });
      await jobs.drain();
      expect((await rows('t.note'))[0].status).toBe('queued');
      await dueNow('t.note');
      await jobs.drain();
      expect(runs).toBe(1);
      expect(gaveUp).toHaveBeenCalledTimes(2);
      expect(gaveUp.mock.calls[1][1].message).toBe('refused');
      expect((await rows('t.note'))[0]).toMatchObject({ status: 'failed', lastError: 'refused' });
    });

    it('takes over a job whose server died', async () => {
      const seen: number[] = [];
      jobs2.register('t.dead', async ({ attempt }) => { seen.push(attempt); });
      await enqueue({ kind: 't.dead' });
      await db.system((tx) => tx.job.updateMany({ where: { kind: 't.dead' }, data: { status: 'running', attempts: 1, lockedBy: 'gone', lockedUntil: new Date(Date.now() + 60_000) } }));
      await jobs2.drain();
      expect(seen).toEqual([]); // still held
      await db.system((tx) => tx.job.updateMany({ where: { kind: 't.dead' }, data: { lockedUntil: new Date(0) } }));
      await jobs2.drain();
      expect(seen).toEqual([2]);
      expect(await rows('t.dead')).toHaveLength(0);
    });
  });

  describe('WhatsApp messages', () => {
    const waId = '919822200001';
    const conversation = (id: string) => db.tenant(c.clinic.id, (tx) =>
      tx.conversation.findUnique({ where: { clinicId_waId: { clinicId: c.clinic.id, waId: id } }, include: { messages: { orderBy: { createdAt: 'asc' } } } }));

    it('sends a queued message when WhatsApp is back', async () => {
      const send = vi.spyOn(app.get(WhatsAppSender), 'send').mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce('wamid.out');
      await db.tenant(c.clinic.id, (tx) => app.get(MessagingService).queue(tx, c.clinic.id, waId, { kind: 'text', text: 'Your prescription' }));
      await jobs.drain();
      expect((await conversation(waId))!.messages[0].status).toBe('queued');
      await dueNow('whatsapp.send');
      await jobs.drain();
      expect((await conversation(waId))!.messages).toMatchObject([{ status: 'sent', waMessageId: 'wamid.out' }]);
      expect(send).toHaveBeenCalledTimes(2);
    });

    it('keeps an incoming message through a restart and never runs the assistant on it twice', async () => {
      process.env.WHATSAPP_APP_SECRET = 'app-secret';
      await db.system((tx) => tx.clinic.update({ where: { id: c.clinic.id }, data: { whatsappPhoneNumberId: 'PN2' } }));
      const from = '919822200002';
      const raw = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: 'PN2' }, messages: [{ id: 'wamid.in', from, type: 'text', text: { body: 'Timings?' } }] } }] }] });
      const sig = `sha256=${createHmac('sha256', 'app-secret').update(raw).digest('hex')}`;
      // The server that took the message is stopping, so the job only waits in the queue.
      const kick = vi.spyOn(jobs, 'kick').mockImplementation(() => undefined);
      await http(app).post('/whatsapp/webhook').set('content-type', 'application/json').set('x-hub-signature-256', sig).send(raw).expect(200);
      process.env.WHATSAPP_APP_SECRET = '';
      expect(await rows('whatsapp.inbound')).toHaveLength(1);
      kick.mockRestore();
      // Another server started on it and was cut off after saving the message.
      const conv = await db.tenant(c.clinic.id, (tx) => app.get(MessagingService).conversation(tx, c.clinic.id, from));
      await db.tenant(c.clinic.id, (tx) => tx.message.create({ data: { clinicId: c.clinic.id, conversationId: conv.id, direction: 'IN', author: 'PATIENT', content: 'Timings?', waMessageId: 'wamid.in' } }));
      await db.system((tx) => tx.job.updateMany({ where: { kind: 'whatsapp.inbound' }, data: { status: 'running', attempts: 1, lockedBy: 'gone', lockedUntil: new Date(0) } }));
      gemini.calls = [];
      await jobs.drain();
      expect(gemini.calls).toHaveLength(0);
      expect((await conversation(from))!.alert).toMatch(/interrupted/);
      expect(await rows('whatsapp.inbound')).toHaveLength(0);
    });
  });

  describe('Messages that waited', () => {
    beforeAll(() => stepUp(app, token));
    const inClinic = <T>(fn: (tx: Parameters<Parameters<PrismaService['tenant']>[1]>[0]) => Promise<T>) => db.tenant(c.clinic.id, fn);
    const newPatient = (mobile: string, name = 'Waiting Patient') => inClinic((tx) => tx.patient.create({ data: { clinicId: c.clinic.id, name, mobile } }));
    const statusOf = async (mobile: string) => (await inClinic((tx) => tx.conversation.findUniqueOrThrow({
      where: { clinicId_waId: { clinicId: c.clinic.id, waId: mobile } }, include: { messages: true },
    }))).messages.map((m) => m.status);

    it('a reminder is not sent once it no longer applies', async () => {
      const send = vi.spyOn(app.get(WhatsAppSender), 'send').mockResolvedValue('wamid.r');
      const changes: [string, (ids: { patient: string; appt: string }) => Promise<unknown>, boolean][] = [
        ['919822200011', async () => undefined, true],
        ['919822200012', ({ patient }) => inClinic((tx) => tx.patient.update({ where: { id: patient }, data: { remindersOptOut: true } })), false],
        ['919822200013', ({ appt }) => inClinic((tx) => tx.appointment.update({ where: { id: appt }, data: { status: 'CANCELLED' } })), false],
        ['919822200014', ({ patient }) => inClinic((tx) => tx.patient.update({ where: { id: patient }, data: { mobile: '919822200019' } })), false],
      ];
      for (const [i, [mobile, change, goes]] of changes.entries()) {
        send.mockClear();
        const p = await newPatient(mobile);
        const startsAt = new Date(Date.now() + (24 + i) * 3600_000);
        const { appt, reminder } = await inClinic(async (tx) => {
          const appt = await tx.appointment.create({
            data: { clinicId: c.clinic.id, patientId: p.id, doctorId: c.doctor.id, date: startsAt, startsAt, endsAt: new Date(startsAt.getTime() + 900_000), token: 90 + i, source: 'DESK' },
          });
          const reminder = await tx.reminder.create({ data: { clinicId: c.clinic.id, patientId: p.id, kind: 'APPOINTMENT_24H', appointmentId: appt.id } });
          await app.get(MessagingService).queue(tx, c.clinic.id, mobile, { kind: 'text', text: 'Reminder' }, { patientId: p.id, reminderId: reminder.id });
          return { appt, reminder };
        });
        await change({ patient: p.id, appt: appt.id });
        await jobs.drain();
        expect(send).toHaveBeenCalledTimes(goes ? 1 : 0);
        expect(await statusOf(mobile)).toEqual([goes ? 'sent' : 'failed']);
        expect((await inClinic((tx) => tx.reminder.findUniqueOrThrow({ where: { id: reminder.id } }))).status).toBe(goes ? 'SENT' : 'FAILED');
      }
    });

    it('a START tried again does not undo a later STOP', async () => {
      const mobile = '919822200021';
      const p = await newPatient(mobile);
      const bot = app.get(BotService);
      const say = (waMessageId: string, text: string, again = false) => bot.handle({ clinicId: c.clinic.id, waId: mobile, waMessageId, text }, again);
      const send = vi.spyOn(app.get(WhatsAppSender), 'send').mockImplementation(async () => randomUUID()).mockRejectedValueOnce(new Error('down'));
      await expect(say('w.start', 'START')).rejects.toThrow();
      await say('w.start', 'START', true); // only the reply is repeated
      expect(send).toHaveBeenCalledTimes(2);
      const consents = () => inClinic((tx) => tx.consent.count({ where: { patientId: p.id } }));
      expect(await consents()).toBe(1);
      await say('w.stop', 'STOP');
      await say('w.start', 'START', true);
      expect((await inClinic((tx) => tx.patient.findUniqueOrThrow({ where: { id: p.id } }))).remindersOptOut).toBe(true);
      expect(await consents()).toBe(1);

      // Cut off before the choice was saved, and overtaken by a later one.
      await inClinic((tx) => tx.message.update({ where: { waMessageId: 'w.start' }, data: { payload: {} } }));
      await say('w.start', 'START', true);
      expect((await inClinic((tx) => tx.patient.findUniqueOrThrow({ where: { id: p.id } }))).remindersOptOut).toBe(true);
    });

    it('erasing a patient on a shared number stops only their messages', async () => {
      const mobile = '919822200031';
      const gone = await newPatient(mobile, 'Gone Patient');
      const stays = await newPatient(mobile, 'Family Member');
      await inClinic(async (tx) => {
        for (const p of [gone, stays]) await app.get(MessagingService).queue(tx, c.clinic.id, mobile, { kind: 'text', text: p.name }, { patientId: p.id });
      });
      await http(app, token).post(`/patients/${gone.id}/erase`).send({ confirmName: 'Gone Patient' }).expect(200);
      const send = vi.spyOn(app.get(WhatsAppSender), 'send').mockResolvedValue('wamid.f');
      await jobs.drain();
      expect(send.mock.calls.map((x) => (x[2] as { text: string }).text)).toEqual(['Family Member']);
      expect((await statusOf(mobile)).sort()).toEqual(['failed', 'sent']);
    });

    it('a job already running cannot bring an erased chat back', async () => {
      const mobile = '919822200041';
      const p = await newPatient(mobile, 'Erased Midway');
      let error: Error | undefined;
      jobs.register('t.chat', async () => {
        await http(app, token).post(`/patients/${p.id}/erase`).send({ confirmName: 'Erased Midway' }).expect(200);
        await app.get(MessagingService).sendText(c.clinic.id, mobile, 'Hello').catch((e) => { error = e; throw e; });
      });
      await inClinic((tx) => jobs.enqueue(tx, { clinicId: c.clinic.id, kind: 't.chat', payload: {}, subject: mobile }));
      await jobs.drain();
      expect(error).toBeInstanceOf(JobRemovedError);
      expect(await conversations(mobile)).toBe(0);
      expect(await rows('t.chat')).toHaveLength(0);
    });
    const conversations = (waId: string) => inClinic((tx) => tx.conversation.count({ where: { waId } }));

    it('files of an erased patient are deleted once storage is back', async () => {
      const p = await newPatient('919822200051', 'Has Files');
      const storage = app.get(StorageService);
      await storage.put('files/t/erase-me.png', Buffer.from('x-ray'));
      await inClinic((tx) => tx.patientFile.create({
        data: { clinicId: c.clinic.id, patientId: p.id, title: 'X-ray', kind: 'XRAY', mimeType: 'image/png', sizeBytes: 5, sha256: 'x', storageKey: 'files/t/erase-me.png', uploadedById: c.users.owner.id },
      }));
      vi.spyOn(storage, 'delete').mockRejectedValueOnce(new Error('bucket down'));
      const r = await http(app, token).post(`/patients/${p.id}/erase`).send({ confirmName: 'Has Files' }).expect(200);
      expect(r.body.filesDeleted).toBe(0);
      expect((await storage.get('files/t/erase-me.png')).toString()).toBe('x-ray');
      await dueNow('privacy.delete-files');
      await jobs.drain();
      await expect(storage.get('files/t/erase-me.png')).rejects.toThrow(/ENOENT/);
      expect(await rows('privacy.delete-files')).toHaveLength(0);
    });
  });

  describe('Idempotency keys', () => {
    const bill = () => ({ patientId: c.patients[0].id, items: [{ description: 'Consultation', qty: 1, unitPaise: 50000, gstRate: 0 }] });
    const post = (a: INestApplication, url: string, key: string, body: object) => http(a, token).post(url).set('Idempotency-Key', key).send(body);
    const count = () => db.system((tx) => tx.invoice.count());

    it('makes one bill however often the request is sent, on any server', async () => {
      const key = randomUUID();
      const before = await count();
      const first = await post(app, '/billing/invoices', key, bill()).expect(201);
      const again = await post(app2, '/billing/invoices', key, bill()).expect(201);
      expect(again.body).toEqual(first.body);
      expect(again.headers['idempotency-replayed']).toBe('true');
      expect(await count()).toBe(before + 1);
      const stored = await db.system((tx) => tx.idempotencyKey.findFirstOrThrow({ where: { key } }));
      expect(stored.response).not.toContain(first.body.number);
      await post(app, '/billing/invoices', key, { ...bill(), notes: 'other' }).expect(422);
      await post(app, '/billing/invoices', 'short', bill()).expect(400);
      // A new key, or none, is a new bill.
      await post(app, '/billing/invoices', randomUUID(), bill()).expect(201);
      await http(app, token).post('/billing/invoices').send(bill()).expect(201);
      expect(await count()).toBe(before + 3);
    });

    it('two at the same moment on two servers: one is made', async () => {
      const key = randomUUID();
      const before = await count();
      const r = await Promise.all([post(app, '/billing/invoices', key, bill()), post(app2, '/billing/invoices', key, bill())]);
      expect(r.map((x) => x.status)).toContain(201);
      expect(r.every((x) => x.status === 201 || x.body.code === 'IDEMPOTENCY_RUNNING')).toBe(true);
      expect(await count()).toBe(before + 1);
    });

    it('does not run without holding the key, and keeps the status of the answer', async () => {
      const key = randomUUID();
      const before = await count();
      // The key is held by another request, which fails and releases it just as this one looks.
      const real = db.system.bind(db);
      let missed = false;
      vi.spyOn(db, 'system').mockImplementation((async (fn: never) => {
        if (missed || !String(fn).includes('idempotencyKey.createMany')) return real(fn);
        missed = true;
        return [false, null];
      }) as never);
      const first = await post(app, '/billing/invoices', key, bill());
      vi.restoreAllMocks();
      expect(first.status).toBe(201);
      expect(missed).toBe(true);
      expect(await count()).toBe(before + 1);
      expect((await db.system((tx) => tx.idempotencyKey.findFirstOrThrow({ where: { key } })))).toMatchObject({ status: 'done', httpStatus: 201, patientId: c.patients[0].id });
    });

    it('lets a refused request be corrected and sent again, and will not guess after a crash', async () => {
      const key = randomUUID();
      const inv = (await post(app, '/billing/invoices', randomUUID(), bill()).expect(201)).body;
      const pay = `/billing/invoices/${inv.id}/payments`;
      await post(app, pay, key, { method: 'CASH', amountPaise: 99999999 }).expect(400);
      await post(app, pay, key, { method: 'CASH', amountPaise: 20000 }).expect(201);
      const cut = randomUUID();
      await post(app, pay, cut, { method: 'CASH', amountPaise: 10000 }).expect(201);
      await db.system((tx) => tx.idempotencyKey.updateMany({ where: { key: cut }, data: { status: 'running', response: null, createdAt: new Date(0) } }));
      const r = await post(app, pay, cut, { method: 'CASH', amountPaise: 10000 }).expect(409);
      expect(r.body.code).toBe('IDEMPOTENCY_UNKNOWN');
      expect((await http(app, token).get(`/billing/invoices/${inv.id}`).expect(200)).body.receivedPaise).toBe(30000);
    });
  });

  it('a refund with no clear answer stays pending and is asked again with the same key', async () => {
    await stepUp(app, token);
    await http(app, token).put('/billing/settings').send({ keyId: 'rzp_test_AbC123', keySecret: 'secret_key_value_1', webhookSecret: 'whsec_test_12345' }).expect(200);
    const inv = (await http(app, token).post('/billing/invoices').send({ patientId: c.patients[0].id, items: [{ description: 'Crown', qty: 1, unitPaise: 40000, gstRate: 0 }] }).expect(201)).body;
    const payment = await db.tenant(c.clinic.id, (tx) => tx.payment.create({
      data: { clinicId: c.clinic.id, invoiceId: inv.id, method: 'UPI_LINK', amountPaise: 40000, status: 'SUCCEEDED', gatewayPaymentId: 'pay_x', confirmedAt: new Date() },
    }));
    const call = vi.spyOn(app.get(RazorpayClient), 'refund')
      .mockRejectedValueOnce(new RazorpayUnknownError('Could not reach Razorpay: timeout'))
      .mockRejectedValueOnce(new RazorpayAccessError('Razorpay refused: wrong keys'))
      .mockResolvedValueOnce({ id: 'rfnd_x', status: 'processed' });
    const find = vi.spyOn(app.get(RazorpayClient), 'findRefund').mockResolvedValue(null);
    const r = await http(app, token).post(`/billing/payments/${payment.id}/refund`).send({ amountPaise: 40000, reason: 'Cancelled' }).expect(201);
    expect(r.body.status).toBe('PENDING');
    // The money may already be on its way, so it cannot be refunded a second time meanwhile.
    await http(app, token).post(`/billing/payments/${payment.id}/refund`).send({ amountPaise: 40000, reason: 'Cancelled' }).expect(400);
    const status = async () => (await db.system((tx) => tx.refund.findUniqueOrThrow({ where: { id: r.body.id } }))).status;
    // Being turned away later says nothing about the first try.
    await dueNow('billing.refund');
    await jobs.drain();
    expect(await status()).toBe('PENDING');
    find.mockRejectedValueOnce(new RazorpayAccessError('Razorpay refused: wrong keys'));
    await http(app, token).post(`/billing/refunds/${r.body.id}/check`).expect(502);
    expect(await status()).toBe('PENDING');
    await dueNow('billing.refund');
    await jobs.drain();
    expect(call.mock.calls.map((x) => x[3].refund_id)).toEqual([r.body.id, r.body.id, r.body.id]);
    expect((await db.system((tx) => tx.refund.findUniqueOrThrow({ where: { id: r.body.id } }))).status).toBe('PROCESSED');
  });

  it('finds a refund that went through although no answer came', async () => {
    const inv = (await http(app, token).post('/billing/invoices').send({ patientId: c.patients[0].id, items: [{ description: 'Scan', qty: 1, unitPaise: 30000, gstRate: 0 }] }).expect(201)).body;
    const payment = await db.tenant(c.clinic.id, (tx) => tx.payment.create({
      data: { clinicId: c.clinic.id, invoiceId: inv.id, method: 'UPI_LINK', amountPaise: 30000, status: 'SUCCEEDED', gatewayPaymentId: 'pay_y', confirmedAt: new Date() },
    }));
    const call = vi.spyOn(app.get(RazorpayClient), 'refund').mockRejectedValueOnce(new RazorpayUnknownError('timeout'));
    vi.spyOn(app.get(RazorpayClient), 'findRefund').mockResolvedValue({ id: 'rfnd_y', status: 'processed' });
    const r = await http(app, token).post(`/billing/payments/${payment.id}/refund`).send({ amountPaise: 30000, reason: 'Cancelled' }).expect(201);
    const checked = await http(app, token).post(`/billing/refunds/${r.body.id}/check`).expect(200);
    expect(checked.body).toMatchObject({ status: 'PROCESSED', gatewayRefundId: 'rfnd_y' });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('erasing a patient also removes waiting messages and kept answers, and only theirs', async () => {
    const p = c.patients[1];
    const book = (patientId: string) => http(app, token).post('/billing/invoices').set('Idempotency-Key', randomUUID())
      .send({ patientId, items: [{ description: 'Visit', qty: 1, unitPaise: 10000, gstRate: 0 }] }).expect(201);
    await book(p.id);
    await book(c.patients[0].id);
    const kept = (patientId: string) => db.system((tx) => tx.idempotencyKey.count({ where: { patientId, response: { not: null } } }));
    expect(await kept(p.id)).toBe(1);
    const others = await kept(c.patients[0].id);
    await db.tenant(c.clinic.id, (tx) => jobs.enqueue(tx, { clinicId: c.clinic.id, kind: 't.later', payload: {}, subject: p.mobile, delaySeconds: 600 }));
    await http(app, token).post(`/patients/${p.id}/erase`).send({ confirmName: p.name }).expect((r) => expect([200, 201]).toContain(r.status));
    expect(await rows('t.later')).toHaveLength(0);
    expect(await kept(p.id)).toBe(0);
    expect(others).toBeGreaterThan(0);
    expect(await kept(c.patients[0].id)).toBe(others);
  });
});
