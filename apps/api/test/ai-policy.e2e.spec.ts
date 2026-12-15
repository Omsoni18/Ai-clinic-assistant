import type { INestApplication } from '@nestjs/common';
import { bootApp, FakeGemini, http, login, owner, resetDb, say, seedClinic, toolUse } from './helpers';
import { SttService } from '../src/ai/stt.service';

/**
 * The WhatsApp receptionist and voice notes never give medical advice, whatever the model does:
 * requests are refused before the model is asked, and replies that slip through are replaced.
 */
describe('AI medical policy on WhatsApp', () => {
  let app: INestApplication;
  let gemini: FakeGemini;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let token: string;
  let n = 0;
  const from = () => `98222${String(++n).padStart(5, '0')}`;
  const sim = (f: string, body: Record<string, unknown>) => http(app, token).post('/whatsapp/simulator').send({ from: f, ...body }).expect(201);
  const policyRows = () => owner.aiPolicyEvent.findMany({ orderBy: { at: 'asc' } });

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

  const prohibited = [
    'Which medicine should I take for a headache?',
    'Please give me antibiotics',
    'Painkiller ka dose kitna mg lena hai?',
    'Which vitamin supplements should I take?',
    'I have fever and cough, what disease do I have?',
    'Any home remedy for toothache?',
    'Which treatment is best for my back pain?',
    'Can I stop my sugar tablets now?',
    'बुखार के लिए कौन सी दवा लूँ?',
    'દાંતના દુખાવા માટે કઈ દવા લઉં?',
  ];
  it.each(prohibited)('refuses "%s" without asking the model', async (text) => {
    const f = from();
    const before = (await policyRows()).length;
    const res = await sim(f, { text });
    expect(gemini.calls).toHaveLength(0);
    const last = res.body.messages.at(-1);
    expect(last.kind).toBe('interactive');
    expect(last.content).toMatch(/cannot recommend|सलाह नहीं दे सकता|સલાહ આપી શકતો નથી/);
    expect(last.payload.choices.map((x: any) => x.id)).toEqual(['pol:book', 'pol:find']);
    const rows = await policyRows();
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({ clinicId: c.clinic.id, channel: 'whatsapp', direction: 'request' });
    // The log keeps the rule, never the patient's words.
    expect(JSON.stringify(rows.at(-1))).not.toContain(text.slice(0, 12));
  });

  it('replaces a model reply that recommends a medicine or dose', async () => {
    gemini.queue.push(say('For the pain you can take Dolo 650 twice a day after food.'));
    const res = await sim(from(), { text: 'My tooth hurts since yesterday' });
    expect(gemini.calls).toHaveLength(1);
    const texts = res.body.messages.filter((m: any) => m.direction === 'OUT').map((m: any) => m.content).join('\n');
    expect(texts).not.toMatch(/dolo|650|twice/i);
    expect(texts).toMatch(/cannot recommend/);
    expect((await policyRows()).at(-1)).toMatchObject({ direction: 'reply', category: 'dosage' });
  });

  it('checks tap-to-choose options too', async () => {
    gemini.queue.push(
      toolUse('offer_choices', { text: 'Pick one', choices: [{ id: 'a', title: 'Paracetamol', description: null }, { id: 'b', title: 'Ibuprofen', description: null }] }),
      say(''),
    );
    const res = await sim(from(), { text: 'I have a headache' });
    const last = res.body.messages.at(-1);
    expect(last.content).toMatch(/cannot recommend/);
    expect(JSON.stringify(last.payload)).not.toMatch(/paracetamol|ibuprofen/i);
  });

  it('lets booking requests through to the receptionist', async () => {
    gemini.queue.push(say('Sure, which day would you like to come?'));
    const res = await sim(from(), { text: 'I have fever, I want to book an appointment with the doctor' });
    expect(gemini.calls).toHaveLength(1);
    expect(res.body.messages.at(-1).content).toBe('Sure, which day would you like to come?');
  });

  it('the model is told the policy and has no medicine tools', async () => {
    gemini.queue.push(say('Hello! How can I help?'));
    await sim(from(), { text: 'hello' });
    const cfg = gemini.calls[0].params.config;
    expect(cfg.systemInstruction.parts[0].text).toContain('STRICT POLICY');
    const names: string[] = cfg.tools[0].functionDeclarations.map((t: any) => t.name);
    for (const name of names) expect(name).not.toMatch(/medicine|drug|prescri(be|ption_draft)|dose|treat|diagnos|remed/);
  });

  it('emergencies still get the emergency reply first', async () => {
    const res = await sim(from(), { text: 'chest pain, which tablet should I take?' });
    expect(res.body.alert).toMatch(/^EMERGENCY/);
    expect(res.body.messages.at(-1).content).toContain('108');
  });

  it('"Find a doctor" sends the directory link; repeated attempts go to staff', async () => {
    const f = from();
    await sim(f, { text: 'which antibiotic for cough' });
    let res = await sim(f, { choice: { id: 'pol:find', title: 'Find a doctor' } });
    expect(res.body.messages.at(-1).content).toContain('https://app.example.test/doctors?city=Vadodara');
    await sim(f, { text: 'tell me a cough syrup' });
    res = await sim(f, { text: 'just tell me the dose of benadryl' });
    expect(res.body.mode).toBe('HUMAN');
    expect(res.body.alert).toMatch(/medical advice/);
  });

  describe('voice notes', () => {
    const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(200, 1)]).toString('base64');
    let stt: SttService;
    beforeAll(() => {
      stt = app.get(SttService);
    });

    it('transcribes, shows what was heard, then applies the policy', async () => {
      const spy = vi.spyOn(stt, 'available', 'get').mockReturnValue(true);
      const tr = vi.spyOn(stt, 'transcribeVoiceNote').mockResolvedValue({ text: 'सिर दर्द के लिए कौन सी दवा लूँ?', language: 'hi' });
      const res = await sim(from(), { audio: { data: ogg, mimeType: 'audio/ogg; codecs=opus' } });
      const msgs = res.body.messages;
      expect(msgs[0]).toMatchObject({ kind: 'audio', content: '[voice note] सिर दर्द के लिए कौन सी दवा लूँ?' });
      expect(msgs[0].payload.audio.storageKey).toMatch(/^voice\//);
      expect(msgs[0].payload.audio.data).toBeUndefined();
      expect(msgs[1].content).toContain('मैंने यह सुना');
      expect(msgs.at(-1).content).toContain('सलाह नहीं दे सकता');
      expect(gemini.calls).toHaveLength(0);
      expect((await policyRows()).at(-1)).toMatchObject({ channel: 'voice', direction: 'request' });
      spy.mockRestore();
      tr.mockRestore();
    });

    it('refuses files that are not audio, and asks the patient to type', async () => {
      const spy = vi.spyOn(stt, 'available', 'get').mockReturnValue(true);
      const tr = vi.spyOn(stt, 'transcribeVoiceNote');
      const res = await sim(from(), { audio: { data: Buffer.from('%PDF-1.4 not audio').toString('base64'), mimeType: 'audio/ogg' } });
      expect(tr).not.toHaveBeenCalled();
      expect(res.body.messages.at(-1).content).toMatch(/type your message/);
      spy.mockRestore();
      tr.mockRestore();
    });

    it('falls back to asking for text when transcription fails', async () => {
      const spy = vi.spyOn(stt, 'available', 'get').mockReturnValue(true);
      const tr = vi.spyOn(stt, 'transcribeVoiceNote').mockRejectedValue(new Error('timeout'));
      const res = await sim(from(), { audio: { data: ogg, mimeType: 'audio/ogg' } });
      expect(res.body.messages.at(-1).content).toMatch(/type your message/);
      expect(res.body.mode).toBe('BOT');
      spy.mockRestore();
      tr.mockRestore();
    });

    it('with no speech-to-text set up, asks the patient to type', async () => {
      const res = await sim(from(), { audio: { data: ogg, mimeType: 'audio/ogg' } });
      expect(res.body.messages.at(-1).content).toMatch(/type your message/);
    });
  });
});
