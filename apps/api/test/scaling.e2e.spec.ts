import type { INestApplication } from '@nestjs/common';
import { createHmac, randomUUID } from 'crypto';
import { RazorpayClient, RazorpayUnknownError } from '../src/billing/razorpay.client';
import { PrismaService } from '../src/db/prisma.service';
import { JobsService, PermanentJobError } from '../src/jobs/jobs.service';
import { MessagingService } from '../src/whatsapp/messaging.service';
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
      expect((await rows('t.no'))[0]).toMatchObject({ status: 'failed', attempts: 1 });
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
      .mockResolvedValueOnce({ id: 'rfnd_x', status: 'processed' });
    const r = await http(app, token).post(`/billing/payments/${payment.id}/refund`).send({ amountPaise: 40000, reason: 'Cancelled' }).expect(201);
    expect(r.body.status).toBe('PENDING');
    // The money may already be on its way, so it cannot be refunded a second time meanwhile.
    await http(app, token).post(`/billing/payments/${payment.id}/refund`).send({ amountPaise: 40000, reason: 'Cancelled' }).expect(400);
    await dueNow('billing.refund');
    await jobs.drain();
    expect(call.mock.calls.map((x) => x[3].refund_id)).toEqual([r.body.id, r.body.id]);
    expect((await db.system((tx) => tx.refund.findUniqueOrThrow({ where: { id: r.body.id } }))).status).toBe('PROCESSED');
  });

  it('erasing a patient also removes waiting messages and kept answers', async () => {
    const p = c.patients[1];
    await db.tenant(c.clinic.id, (tx) => jobs.enqueue(tx, { clinicId: c.clinic.id, kind: 't.later', payload: {}, subject: p.mobile, delaySeconds: 600 }));
    await http(app, token).post(`/patients/${p.id}/erase`).send({ confirmName: p.name }).expect((r) => expect([200, 201]).toContain(r.status));
    expect(await rows('t.later')).toHaveLength(0);
    expect(await db.system((tx) => tx.idempotencyKey.count({ where: { response: { not: null } } }))).toBe(0);
  });
});
