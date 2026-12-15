import type { INestApplication } from '@nestjs/common';
import { createHmac } from 'crypto';
import request from 'supertest';
import { vi } from 'vitest';
import { RazorpayClient } from '../src/billing/razorpay.client';
import { financialYear } from '../src/billing/billing.service';
import { istDate } from '../src/common/time';
import { bootApp, FakeGemini, http, login, owner, resetDb, say, seedClinic, toolUse, stepUp } from './helpers';

const WEBHOOK_SECRET = 'whsec_test_123456';

describe('billing and payments', () => {
  let app: INestApplication;
  let gemini: FakeGemini;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let rzp: RazorpayClient;
  const t: Record<'owner' | 'doctor' | 'receptionist' | 'nurse' | 'accountant', string> = {} as never;
  let linkNo = 0;

  /** Reads as the database owner with RLS bypassed (test checks only). */
  const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
      return fn(tx);
    });

  const newInvoice = (items: { description: string; qty: number; unitPaise: number; gstRate?: number }[] = [{ description: 'Consultation', qty: 1, unitPaise: 50000 }], token = t.receptionist, patientId = c.patients[0].id) =>
    http(app, token).post('/billing/invoices').send({ patientId, items });

  const webhook = (body: unknown, opts: { secret?: string; eventId?: string } = {}) => {
    const raw = JSON.stringify(body);
    const sig = createHmac('sha256', opts.secret ?? WEBHOOK_SECRET).update(raw).digest('hex');
    return request(app.getHttpServer())
      .post(`/payments/razorpay/webhook/${c.clinic.id}`)
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', sig)
      .set('X-Razorpay-Event-Id', opts.eventId ?? `evt_${Math.random().toString(36).slice(2)}`)
      .send(raw);
  };
  const linkPaid = (linkId: string, amount: number, payId = `pay_${linkId}`) => ({
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: linkId, status: 'paid', amount, amount_paid: amount } },
      payment: { entity: { id: payId, amount, status: 'captured', method: 'upi' } },
    },
  });
  const outbox = async (mobile: string) => {
    const r = await http(app, t.receptionist).get(`/whatsapp/simulator?from=${mobile.slice(2)}`).expect(200);
    return r.body.messages.filter((m: { direction: string }) => m.direction === 'OUT');
  };

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Bill Dental', '95000');
    ({ app, gemini } = await bootApp());
    rzp = app.get(RazorpayClient);
    vi.spyOn(rzp, 'createLink').mockImplementation(async () => {
      linkNo += 1;
      return { id: `plink_${linkNo}`, shortUrl: `https://rzp.io/rzp/test${linkNo}`, status: 'created' };
    });
    vi.spyOn(rzp, 'cancelLink').mockResolvedValue();
    vi.spyOn(rzp, 'refund').mockResolvedValue({ id: 'rfnd_1', status: 'pending' });
    for (const role of ['owner', 'doctor', 'receptionist', 'nurse', 'accountant'] as const) {
      t[role] = (await login(app, c.users[role].mobile)).token;
    }
    // Refunds, cancelling bills and gateway keys need a fresh identity check.
    await stepUp(app, t.owner);
    await stepUp(app, t.accountant);
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('numbers invoices per financial year, totals them, and keeps nurses out', async () => {
    const r = await newInvoice([
      { description: 'Consultation', qty: 1, unitPaise: 50000 },
      { description: 'Scaling', qty: 2, unitPaise: 75050 },
    ]).expect(201);
    expect(r.body.number).toBe(`INV/${financialYear(istDate())}/0001`);
    expect(r.body).toMatchObject({ subtotalPaise: 200100, gstPaise: 0, totalPaise: 200100, paidPaise: 0, status: 'ISSUED' });
    const r2 = await newInvoice(undefined, t.accountant).expect(201);
    expect(r2.body.number).toMatch(/\/0002$/);

    await newInvoice(undefined, t.nurse).expect(403);
    await http(app, t.nurse).get('/billing/invoices').expect(403);
    await newInvoice([{ description: 'x', qty: 0, unitPaise: 1 }]).expect(400);
  });

  it('refuses GST without a GSTIN and splits it once the clinic has one', async () => {
    const item = [{ description: 'Electric toothbrush', qty: 1, unitPaise: 100000, gstRate: 18 }];
    const r = await newInvoice(item).expect(400);
    expect(r.body.message).toMatch(/GSTIN/);
    await http(app, t.owner).patch('/clinic').send({ gstin: '24AAAAA0000A1Z5' }).expect(200);
    const ok = await newInvoice(item).expect(201);
    expect(ok.body).toMatchObject({ subtotalPaise: 100000, gstPaise: 18000, totalPaise: 118000 });
    await newInvoice([{ ...item[0], gstRate: 12 }]).expect(400); // not a current slab
  });

  it('lets the accountant find patients without seeing clinical details', async () => {
    const r = await http(app, t.accountant).get('/billing/patients?q=amit').expect(200);
    expect(r.body).toEqual([{ id: c.patients[0].id, name: 'Amit Joshi', mobile: c.patients[0].mobile }]);
    await http(app, t.accountant).get(`/patients/${c.patients[0].id}`).expect(403);
  });

  it('records cash and card payments, and never more than is due', async () => {
    const inv = (await newInvoice([{ description: 'Filling', qty: 1, unitPaise: 150000 }]).expect(201)).body;
    await http(app, t.receptionist).post(`/billing/invoices/${inv.id}/payments`).send({ method: 'CASH', amountPaise: 50000 }).expect(201);
    let got = (await http(app, t.receptionist).get(`/billing/invoices/${inv.id}`).expect(200)).body;
    expect(got).toMatchObject({ paidPaise: 50000, duePaise: 100000, status: 'PARTIALLY_PAID' });

    const over = await http(app, t.receptionist).post(`/billing/invoices/${inv.id}/payments`).send({ method: 'CARD', amountPaise: 100001 }).expect(400);
    expect(over.body.message).toMatch(/₹1,000 is due/);
    // A payment link must come from the gateway, so staff cannot record one by hand.
    await http(app, t.receptionist).post(`/billing/invoices/${inv.id}/payments`).send({ method: 'UPI_LINK', amountPaise: 1000 }).expect(400);

    await http(app, t.receptionist).post(`/billing/invoices/${inv.id}/payments`).send({ method: 'CARD', amountPaise: 100000, reference: 'slip 4411' }).expect(201);
    got = (await http(app, t.receptionist).get(`/billing/invoices/${inv.id}`).expect(200)).body;
    expect(got).toMatchObject({ paidPaise: 150000, duePaise: 0, status: 'PAID' });
    expect(got.payments.map((p: { method: string; status: string }) => `${p.method}:${p.status}`)).toEqual(['CASH:SUCCEEDED', 'CARD:SUCCEEDED']);

    const audit = await asOwner((tx) => tx.auditLog.findMany({ where: { entity: 'invoice', entityId: inv.id } }));
    expect(audit.map((a) => a.action).sort()).toEqual(['create', 'payment', 'payment']);
  });

  it('says clearly when online payments are not set up', async () => {
    const inv = (await newInvoice().expect(201)).body;
    const r = await http(app, t.receptionist).post(`/billing/invoices/${inv.id}/payment-link`).send({}).expect(503);
    expect(r.body.message).toMatch(/Online payments are not set up/);
    expect(rzp.createLink).not.toHaveBeenCalled();
  });

  it('stores gateway secrets encrypted and only the owner can change them', async () => {
    const body = { keyId: 'rzp_test_AbC123', keySecret: 'secret_key_value_1', webhookSecret: WEBHOOK_SECRET };
    await http(app, t.accountant).put('/billing/settings').send(body).expect(403);
    await http(app, t.owner).put('/billing/settings').send({ keyId: 'rzp_test_AbC123' }).expect(400); // new key needs its secret
    await http(app, t.owner).put('/billing/settings').send(body).expect(200);

    const row = await asOwner((tx) => tx.clinic.findUniqueOrThrow({ where: { id: c.clinic.id } }));
    expect(row.razorpaySecretEnc).toMatch(/^v1\./);
    expect(row.razorpaySecretEnc).not.toContain('secret_key_value_1');
    expect(row.razorpayWebhookSecretEnc).not.toContain(WEBHOOK_SECRET);

    const s = (await http(app, t.owner).get('/billing/settings').expect(200)).body;
    expect(s).toMatchObject({ keyId: 'rzp_test_AbC123', hasKeySecret: true, hasWebhookSecret: true, ready: true });
    expect(s.webhookUrl).toBe(`https://api.example.test/payments/razorpay/webhook/${c.clinic.id}`);
    expect(JSON.stringify(s)).not.toContain('secret_key_value_1');

    const clinic = (await http(app, t.accountant).get('/clinic').expect(200)).body;
    expect(clinic.razorpaySecretEnc).toBeUndefined();
    expect(clinic.razorpayWebhookSecretEnc).toBeUndefined();
    const audit = await asOwner((tx) => tx.auditLog.findFirst({ where: { entity: 'payment_settings' } }));
    expect(JSON.stringify(audit?.meta)).not.toContain('secret_key_value_1');
  });

  it('keeps a link payment pending until a signed webhook confirms it, once', async () => {
    const inv = (await newInvoice([{ description: 'Root canal', qty: 1, unitPaise: 450000 }]).expect(201)).body;
    const link = (await http(app, t.receptionist).post(`/billing/invoices/${inv.id}/payment-link`).send({}).expect(201)).body;
    expect(link).toMatchObject({ status: 'PENDING', amountPaise: 450000, sent: true });
    expect(link.url).toMatch(/^https:\/\/rzp\.io\//);
    const pend = (await http(app, t.receptionist).get(`/billing/invoices/${inv.id}`).expect(200)).body;
    expect(pend.payments[0].qr).toMatch(/^data:image\/png;base64,/);
    const call = vi.mocked(rzp.createLink).mock.calls.at(-1)!;
    expect(call[0]).toEqual({ keyId: 'rzp_test_AbC123', keySecret: 'secret_key_value_1' });
    expect(call[1]).toMatchObject({ amountPaise: 450000, customer: { name: 'Amit Joshi', contact: c.patients[0].mobile } });

    // Asking again reuses the same link instead of creating a second one.
    const again = (await http(app, t.receptionist).post(`/billing/invoices/${inv.id}/payment-link`).send({ send: false }).expect(201)).body;
    expect(again.paymentId).toBe(link.paymentId);

    let got = (await http(app, t.receptionist).get(`/billing/invoices/${inv.id}`).expect(200)).body;
    expect(got).toMatchObject({ paidPaise: 0, status: 'ISSUED' });
    const out = await outbox(c.patients[0].mobile);
    expect(out.at(-1).content).toContain(link.url);
    // Sent as the approved payment_link template, so it also reaches patients outside the 24-hour window.
    expect(out.at(-1)).toMatchObject({ kind: 'template', author: 'SYSTEM' });
    expect(out.at(-1).payload).toMatchObject({ name: 'payment_link', language: 'hi', params: ['Amit', c.clinic.name, inv.number, '₹4,500', link.url, '7'] });

    const linkId = `plink_${linkNo}`;
    await webhook(linkPaid(linkId, 450000), { secret: 'wrong-secret' }).expect(403);
    await request(app.getHttpServer()).post(`/payments/razorpay/webhook/${c.clinic.id}`).send(linkPaid(linkId, 450000)).expect(403);
    got = (await http(app, t.receptionist).get(`/billing/invoices/${inv.id}`).expect(200)).body;
    expect(got.status).toBe('ISSUED');

    await webhook(linkPaid(linkId, 450000), { eventId: 'evt_paid_1' }).expect(200);
    await webhook(linkPaid(linkId, 450000), { eventId: 'evt_paid_1' }).expect(200); // Razorpay retry
    got = (await http(app, t.receptionist).get(`/billing/invoices/${inv.id}`).expect(200)).body;
    expect(got).toMatchObject({ paidPaise: 450000, status: 'PAID' });
    expect(got.payments).toHaveLength(1);
    expect(got.payments[0]).toMatchObject({ status: 'SUCCEEDED', gatewayPaymentId: `pay_${linkId}` });

    await new Promise((r) => setTimeout(r, 200)); // receipt is sent after the webhook answers
    const after = await outbox(c.patients[0].mobile);
    expect(after.at(-1)).toMatchObject({ kind: 'template', author: 'SYSTEM' });
    expect(after.at(-1).payload).toMatchObject({ name: 'payment_receipt', language: 'hi', params: ['Amit', c.clinic.name, '₹4,500', inv.number] });
    expect(after.at(-1).content).toBe(`नमस्ते Amit, ${c.clinic.name} को बिल ${inv.number} के लिए ₹4,500 मिल गए हैं। धन्यवाद।`);
  });

  it('refunds: staff record cash refunds, gateway refunds wait for Razorpay', async () => {
    const inv = (await newInvoice([{ description: 'Crown', qty: 1, unitPaise: 300000 }]).expect(201)).body;
    const cash = (await http(app, t.receptionist).post(`/billing/invoices/${inv.id}/payments`).send({ method: 'CASH', amountPaise: 100000 }).expect(201)).body;
    await http(app, t.receptionist).post(`/billing/payments/${cash.id}/refund`).send({ amountPaise: 1000, reason: 'Overcharged' }).expect(403);
    await http(app, t.accountant).post(`/billing/payments/${cash.id}/refund`).send({ amountPaise: 100001, reason: 'Too much' }).expect(400);
    const r1 = (await http(app, t.accountant).post(`/billing/payments/${cash.id}/refund`).send({ amountPaise: 20000, reason: 'Discount after review' }).expect(201)).body;
    expect(r1.status).toBe('PROCESSED');

    await http(app, t.receptionist).post(`/billing/invoices/${inv.id}/payment-link`).send({ send: false }).expect(201);
    const linkId = `plink_${linkNo}`;
    await webhook(linkPaid(linkId, 200000, 'pay_crown')).expect(200);
    let got = (await http(app, t.accountant).get(`/billing/invoices/${inv.id}`).expect(200)).body;
    expect(got).toMatchObject({ receivedPaise: 300000, paidPaise: 280000, status: 'PAID', duePaise: 0, refundedPaise: 20000 });
    const online = got.payments.find((p: { method: string }) => p.method === 'UPI_LINK');

    const r2 = (await http(app, t.accountant).post(`/billing/payments/${online.id}/refund`).send({ amountPaise: 50000, reason: 'Crown not fitted' }).expect(201)).body;
    expect(r2).toMatchObject({ status: 'PENDING', gatewayRefundId: 'rfnd_1' });
    expect(rzp.refund).toHaveBeenCalledWith(expect.anything(), 'pay_crown', 50000, { refund_id: r2.id });
    got = (await http(app, t.accountant).get(`/billing/invoices/${inv.id}`).expect(200)).body;
    expect(got.paidPaise).toBe(280000); // not yet

    await webhook({ event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_crown', amount: 50000, status: 'processed' } } } }).expect(200);
    got = (await http(app, t.accountant).get(`/billing/invoices/${inv.id}`).expect(200)).body;
    // A refund is a payout; it does not ask the patient to pay again.
    expect(got).toMatchObject({ receivedPaise: 300000, paidPaise: 230000, status: 'PAID', duePaise: 0, refundedPaise: 70000 });
  });

  it('cancels only unpaid invoices and withdraws their links', async () => {
    const paid = (await newInvoice().expect(201)).body;
    await http(app, t.receptionist).post(`/billing/invoices/${paid.id}/payments`).send({ method: 'UPI', amountPaise: 10000 }).expect(201);
    await http(app, t.accountant).post(`/billing/invoices/${paid.id}/cancel`).send({ reason: 'Wrong patient' }).expect(400);
    await http(app, t.receptionist).post(`/billing/invoices/${paid.id}/cancel`).send({ reason: 'Wrong patient' }).expect(403);

    const unpaid = (await newInvoice().expect(201)).body;
    await http(app, t.receptionist).post(`/billing/invoices/${unpaid.id}/payment-link`).send({ send: false }).expect(201);
    await http(app, t.accountant).post(`/billing/invoices/${unpaid.id}/cancel`).send({ reason: 'Duplicate bill' }).expect(200);
    const got = (await http(app, t.accountant).get(`/billing/invoices/${unpaid.id}`).expect(200)).body;
    expect(got.status).toBe('CANCELLED');
    expect(got.payments[0].status).toBe('CANCELLED');
    expect(rzp.cancelLink).toHaveBeenCalledWith(expect.anything(), `plink_${linkNo}`);
    await http(app, t.receptionist).post(`/billing/invoices/${unpaid.id}/payments`).send({ method: 'CASH', amountPaise: 100 }).expect(400);
  });

  it('still records money paid on a link that staff had withdrawn', async () => {
    const inv = (await newInvoice([{ description: 'X-ray', qty: 1, unitPaise: 30000 }]).expect(201)).body;
    const link = (await http(app, t.receptionist).post(`/billing/invoices/${inv.id}/payment-link`).send({ send: false }).expect(201)).body;
    const linkId = `plink_${linkNo}`;
    await http(app, t.receptionist).post(`/billing/payments/${link.paymentId}/cancel-link`).expect(200);
    await http(app, t.receptionist).post(`/billing/invoices/${inv.id}/payments`).send({ method: 'CASH', amountPaise: 30000 }).expect(201);
    await webhook(linkPaid(linkId, 30000, 'pay_late')).expect(200);
    const got = (await http(app, t.accountant).get(`/billing/invoices/${inv.id}`).expect(200)).body;
    expect(got).toMatchObject({ paidPaise: 60000, totalPaise: 30000, status: 'PAID' }); // overpaid: shown to staff to refund
    const audit = await asOwner((tx) => tx.auditLog.findFirst({ where: { entityId: inv.id, action: 'payment_confirmed' } }));
    expect(audit?.meta).toMatchObject({ wasWithdrawn: true, amountPaise: 30000 });
  });

  it('gives the accountant a daily cash-up by payment method', async () => {
    await http(app, t.receptionist).get('/billing/reports/daily').expect(403);
    const r = (await http(app, t.accountant).get('/billing/reports/daily').expect(200)).body;
    const m = Object.fromEntries(r.methods.map((x: { method: string }) => [x.method, x]));
    expect(m.CASH).toMatchObject({ receivedPaise: 50000 + 100000 + 30000, refundedPaise: 20000 });
    expect(m.CARD.receivedPaise).toBe(100000);
    expect(m.UPI.receivedPaise).toBe(10000);
    expect(m.UPI_LINK).toMatchObject({ receivedPaise: 450000 + 200000 + 30000, refundedPaise: 50000 });
    expect(r.netPaise).toBe(r.receivedPaise - r.refundedPaise);
    expect(r.refundedPaise).toBe(70000);
    expect(r.outstandingPaise).toBeGreaterThan(0);
  });

  it('WhatsApp assistant shares the bill with a payment link', async () => {
    const inv = (await newInvoice([{ description: 'Cleaning', qty: 1, unitPaise: 80000 }], t.receptionist, c.patients[1].id).expect(201)).body;
    gemini.calls = [];
    gemini.queue.push(toolUse('get_bill', {}), say('Here is your link.'));
    await http(app, t.receptionist).post('/whatsapp/simulator').send({ from: c.patients[1].mobile.slice(2), text: 'mera bill kitna hai?' }).expect(201);
    const result = gemini.calls[1].params.contents.at(-1).parts[0].functionResponse.response;
    const parsed = result.output;
    expect(parsed).toMatchObject({ pay_link_for: inv.number, amount: '₹800' });
    expect(parsed.link).toMatch(/^https:\/\/rzp\.io\//);
    const got = (await http(app, t.receptionist).get(`/billing/invoices/${inv.id}`).expect(200)).body;
    expect(got).toMatchObject({ status: 'ISSUED', paidPaise: 0 });
  });
});
