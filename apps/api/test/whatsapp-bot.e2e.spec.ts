import type { INestApplication } from '@nestjs/common';
import { createHmac } from 'crypto';
import { PrismaService } from '../src/db/prisma.service';
import { MessagingService } from '../src/whatsapp/messaging.service';
import { bootApp, FakeGemini, http, login, nextMonday, owner, resetDb, say, seedClinic, toolUse } from './helpers';

describe('WhatsApp AI receptionist', () => {
  let app: INestApplication;
  let gemini: FakeGemini;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let token: string;
  const monday = nextMonday();
  const sim = (from: string, body: Record<string, unknown>) => http(app, token).post('/whatsapp/simulator').send({ from, ...body }).expect(201);

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic();
    ({ app, gemini } = await bootApp());
    token = (await login(app, c.users.receptionist.mobile)).token;
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });
  beforeEach(() => {
    gemini.queue = [];
    gemini.calls = [];
  });

  it('answers emergency words instantly, without the AI, and alerts the clinic', async () => {
    const res = await sim('9811100001', { text: 'Papa ko seene mein dard ho raha hai' });
    expect(gemini.calls).toHaveLength(0);
    expect(res.body.mode).toBe('HUMAN');
    expect(res.body.alert).toMatch(/^EMERGENCY/);
    expect(res.body.messages.at(-1).content).toContain('108');
  });

  it('hands over to staff when the patient asks for a person', async () => {
    const res = await sim('9811100002', { text: 'Please call me, I want to talk to staff' });
    expect(res.body.mode).toBe('HUMAN');
    expect(gemini.calls).toHaveLength(0);
  });

  it('hands a flood of messages to staff, even if the note to the patient fails, and keeps an emergency alert', async () => {
    const messaging = app.get(MessagingService);
    const flood = async (from: string, duringReply: (id: string) => Promise<unknown>) => {
      gemini.queue.push(say('Namaste!'));
      const { id } = (await sim(from, { text: 'Hello' })).body;
      await owner.rateLimit.update({ where: { key: `bot-ai:${id}` }, data: { count: 40 } });
      gemini.calls = [];
      const spy = vi.spyOn(messaging, 'sendText').mockImplementation(async () => { await duringReply(id); throw new Error('WhatsApp is down'); });
      try { return (await sim(from, { text: 'Hello again' })).body; } finally { spy.mockRestore(); }
    };
    const plain = await flood('9811100021', async () => undefined);
    expect(gemini.calls).toHaveLength(0);
    expect(plain).toMatchObject({ mode: 'HUMAN', alert: 'Very many messages in a short time' });
    // An emergency from the same number, handled while the routine message was still in progress.
    const urgent = await flood('9811100022', (id) => app.get(PrismaService).tenant(c.clinic.id, (tx) =>
      tx.conversation.update({ where: { id }, data: { mode: 'HUMAN', alert: 'EMERGENCY: "chest pain"' } })));
    expect(urgent).toMatchObject({ mode: 'HUMAN', alert: 'EMERGENCY: "chest pain"' });
  });

  it('books a new patient end to end through tools', async () => {
    const from = '9811100003';
    // Turn 1: patient asks; bot checks slots and offers them as buttons
    gemini.queue.push(
      toolUse('get_slots', { doctor_id: c.doctor.id, date: monday }),
      toolUse('offer_choices', {
        text: 'Dr. Test Doctor ke free slots:',
        choices: [{ id: `slot:${monday}T10:00:00+05:30`, title: '10:00 AM', description: null }],
      }),
      say(''),
    );
    let res = await sim(from, { text: 'Somvar ko doctor se milna hai' });
    const offered = res.body.messages.at(-1);
    expect(offered.kind).toBe('interactive');
    expect(offered.payload.choices[0].title).toBe('10:00 AM');
    // The AI saw the doctor list and clinic details in its context
    const firstCall = gemini.calls[0].params;
    expect(firstCall.config.systemInstruction.parts[1].text).toContain(c.doctor.id);
    expect(firstCall.config.systemInstruction.parts[1].text).toContain('No patient is registered on this number yet');

    // Turn 2: taps the slot; bot registers and books
    gemini.queue.push(
      toolUse('register_patient', { name: 'Ravi Kumar', age_years: 40, gender: 'male' }),
    );
    // patient_id comes from the tool result; resolve it lazily
    const realCreate = gemini.generate;
    gemini.generate = async (params: any) => {
      const last = params.contents.at(-1);
      const result = last.parts.find((p: any) => p.functionResponse)?.functionResponse.response.output;
      if (result?.patient_id && gemini.queue.length === 0) {
        const { patient_id } = result;
        gemini.queue.push(
          toolUse('book_appointment', { patient_id, doctor_id: c.doctor.id, starts_at: `${monday}T10:00:00+05:30` }),
          say('Booked! Token 1 with Dr. Test Doctor, 10:00 AM.'),
        );
      }
      return realCreate(params);
    };
    const turn2 = gemini.calls.length;
    res = await sim(from, { choice: { id: `slot:${monday}T10:00:00+05:30`, title: '10:00 AM' } });
    gemini.generate = realCreate;
    expect(res.body.messages.at(-1).content).toContain('Token 1');

    const rec = await http(app, token).get(`/appointments/queue?date=${monday}`).expect(200);
    expect(rec.body).toHaveLength(1);
    expect(rec.body[0]).toMatchObject({ source: 'WHATSAPP', token: 1, patient: { name: 'Ravi Kumar', mobile: '919811100003' } });
    // History sent to the model shows the tapped button
    const sentHistory = JSON.stringify(gemini.calls[turn2].params.contents);
    expect(sentHistory).toContain('Tapped \\"10:00 AM\\"');
  });

  it('will not book or cancel for a patient on another number', async () => {
    gemini.queue.push(
      toolUse('book_appointment', { patient_id: c.patients[0].id, doctor_id: c.doctor.id, starts_at: `${monday}T10:30:00+05:30` }),
      say('Sorry, I could not do that.'),
    );
    await sim('9811100004', { text: 'Book for Amit Joshi' });
    const toolResult = gemini.calls[1].params.contents.at(-1).parts[0].functionResponse.response;
    expect(toolResult.output).toBeUndefined();
    expect(toolResult.error).toMatch(/not registered on this WhatsApp number/);
  });

  it('hands over after two failed attempts', async () => {
    const from = '9811100005';
    gemini.queue.push(toolUse('cannot_help', { reason: 'unclear' }), say('Sorry, could you say that another way?'));
    let res = await sim(from, { text: 'asdf qwer' });
    expect(res.body.mode).toBe('BOT');
    gemini.queue.push(toolUse('cannot_help', { reason: 'unclear again' }), say('Staff will reply.'));
    res = await sim(from, { text: 'zxcv' });
    expect(res.body.mode).toBe('HUMAN');
    expect(res.body.alert).toMatch(/could not help twice/);

    // In staff mode, the AI stays quiet
    gemini.calls = [];
    await sim(from, { text: 'hello?' });
    expect(gemini.calls).toHaveLength(0);
  });

  it('falls back to staff if the AI errors', async () => {
    const res = await sim('9811100006', { text: 'Timings?' }); // no queued response → error
    expect(res.body.mode).toBe('HUMAN');
    expect(res.body.alert).toMatch(/error/);
  });

  it('tells the AI how a non-clinic business talks to its customers', async () => {
    await owner.clinic.update({ where: { id: c.clinic.id }, data: { specialty: 'gym' } });
    gemini.queue.push(say('Namaste! How can I help?'));
    await sim('9811100009', { text: 'Hi, what are your timings?' });
    const context = gemini.calls[0].params.config.systemInstruction.parts[1].text as string;
    expect(context).toContain('Gym or fitness studio');
    expect(context).toContain('patient means member');
    await owner.clinic.update({ where: { id: c.clinic.id }, data: { specialty: 'general' } });
  });

  it('staff can reply and hand the chat back to the AI', async () => {
    const list = await http(app, token).get('/whatsapp/conversations?alerts=true').expect(200);
    const conv = list.body[0];
    await http(app, token).post(`/whatsapp/conversations/${conv.id}/reply`).send({ text: 'Hi, this is Komal from the clinic' }).expect(201);
    const after = await http(app, token).post(`/whatsapp/conversations/${conv.id}/release`).expect(201);
    expect(after.body.mode).toBe('BOT');
    expect(after.body.alert).toBeNull();
  });

  it('refuses webhooks when no app secret is configured', async () => {
    process.env.WHATSAPP_APP_SECRET = '';
    await http(app).post('/whatsapp/webhook').set('content-type', 'application/json').send('{"entry":[]}').expect(403);
  });

  it('routes a signed Cloud API webhook to the right clinic', async () => {
    process.env.WHATSAPP_APP_SECRET = 'app-secret';
    await owner.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
      await tx.clinic.update({ where: { id: c.clinic.id }, data: { whatsappPhoneNumberId: 'PNID1' } });
    });
    const body = {
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: 'PNID1' },
        contacts: [{ wa_id: '919811100007', profile: { name: 'Meena' } }],
        messages: [{ id: 'wamid.1', from: '919811100007', type: 'text', text: { body: 'saans nahi aa rahi' } }],
      } }] }],
    };
    const raw = JSON.stringify(body);
    const sig = `sha256=${createHmac('sha256', 'app-secret').update(raw).digest('hex')}`;
    await http(app).post('/whatsapp/webhook').set('content-type', 'application/json').set('x-hub-signature-256', 'sha256=bad').send(raw).expect(403);
    await http(app).post('/whatsapp/webhook').set('content-type', 'application/json').set('x-hub-signature-256', sig).send(raw).expect(200);
    await http(app).post('/whatsapp/webhook').set('content-type', 'application/json').set('x-hub-signature-256', sig).send(raw).expect(200); // retry is ignored
    await new Promise((r) => setTimeout(r, 300));
    const thread = await http(app, token).get('/whatsapp/simulator?from=9811100007').expect(200);
    expect(thread.body.alert).toMatch(/^EMERGENCY/);
    expect(thread.body.messages.filter((m: { direction: string }) => m.direction === 'IN')).toHaveLength(1);
    process.env.WHATSAPP_APP_SECRET = '';
  });
});
