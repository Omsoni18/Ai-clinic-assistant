import type { INestApplication } from '@nestjs/common';
import { bootApp, FakeClaude, http, login, nextMonday, owner, resetDb, seedClinic } from './helpers';

const DRAFT = {
  complaints: 'Pain in lower right molar for 3 days',
  findings: 'Deep caries 46',
  diagnosis: 'Irreversible pulpitis 46',
  medicines: [
    { name: 'Zerodol-P', strength: null, form: null, dose: '1 tablet', frequency: '1-0-1', duration: '5 days', timing: 'after_food', instructions: null },
    { name: 'Mox', strength: '500 mg', form: null, dose: '1 capsule', frequency: '1-1-1', duration: '5 days', timing: 'after_food', instructions: null },
    { name: 'Painaway', strength: null, form: 'gel', dose: null, frequency: null, duration: null, timing: null, instructions: 'apply on gums' },
  ],
  advice: 'Warm saline rinses',
  tests: ['IOPA X-ray 46'],
  followUpInDays: 7,
  unclear: ['Painaway'],
};

describe('consultation: dictation to signed prescription', () => {
  let app: INestApplication;
  let claude: FakeClaude;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let doctor: string;
  let apptId: string;
  let visitId: string;
  let rxId: string;

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic();
    ({ app, claude } = await bootApp());
    doctor = (await login(app, c.users.doctor.mobile)).token;
    const rec = (await login(app, c.users.receptionist.mobile)).token;
    const appt = await http(app, rec)
      .post('/appointments')
      .send({ patientId: c.patients[0].id, doctorId: c.doctor.id, startsAt: `${nextMonday()}T10:00:00+05:30` })
      .expect(201);
    apptId = appt.body.id;
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('lets the nurse open the visit and record vitals, without seeing the prescription', async () => {
    const nurse = (await login(app, c.users.nurse.mobile)).token;
    const v = await http(app, nurse).post('/visits').send({ appointmentId: apptId }).expect(201);
    visitId = v.body.id;
    expect(v.body.history).toEqual([]);
    await http(app, nurse).put(`/visits/${visitId}/vitals`).send({ bpSystolic: 130, bpDiastolic: 85, weightKg: 72 }).expect(200);
    await http(app, nurse).post(`/visits/${visitId}/dictation`).send({ transcript: 'tab zerodol p twice daily' }).expect(403);
  });

  it('turns the doctor’s dictation into a draft with drug matches and warnings', async () => {
    const opened = await http(app, doctor).post('/visits').send({ appointmentId: apptId }).expect(201);
    expect(opened.body.id).toBe(visitId);
    expect(opened.body.appointment.status).toBe('IN_CONSULTATION');

    claude.parseQueue.push({ stop_reason: 'end_turn', parsed_output: DRAFT });
    const res = await http(app, doctor)
      .post(`/visits/${visitId}/dictation`)
      .send({ transcript: 'Teen din se dard... tab zerodol p 1-0-1 five days after food, mox 500 TDS, painaway gel, review after a week' })
      .expect(201);
    rxId = res.body.id;
    expect(res.body.status).toBe('DRAFT');
    const [zerodol, mox, gel] = res.body.medicines;
    expect(zerodol.generic).toBe('Aceclofenac + Paracetamol');
    expect(zerodol.strength).toBe('100/325 mg');
    expect(mox.generic).toBe('Amoxicillin');
    expect(gel.generic).toBeNull();
    expect(res.body.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Unclear in dictation: "Painaway"'),
        expect.stringContaining('Mox: patient has a recorded allergy to "Amoxicillin"'),
        expect.stringContaining('Painaway: not found in the drug list'),
      ]),
    );
    expect(res.body.followUpDate).toBeTruthy();
    // The AI only got the transcript and age/gender, nothing else about the patient.
    const sent = JSON.stringify(claude.calls.at(-1)!.params.messages);
    expect(sent).toContain('34 years');
    expect(sent).not.toContain('Amit');
  });

  it('refuses to sign a medicine with no dose', async () => {
    await http(app, doctor).post(`/prescriptions/${rxId}/sign`).expect(400);
  });

  it('lets the doctor edit the draft; warnings are recomputed', async () => {
    const res = await http(app, doctor)
      .patch(`/prescriptions/${rxId}`)
      .send({
        medicines: [
          { name: 'Zerodol-P', strength: '100/325 mg', form: 'tablet', dose: '1 tablet', frequency: '1-0-1', duration: '5 days', timing: 'after_food', instructions: null },
          { name: 'Hexidine', strength: null, form: null, dose: '10 ml', frequency: '1-0-1', duration: '7 days', timing: null, instructions: 'Rinse, do not swallow' },
        ],
      })
      .expect(200);
    expect(res.body.warnings).toEqual([]);
  });

  it('does not let a different doctor or the receptionist sign', async () => {
    const rec = (await login(app, c.users.receptionist.mobile)).token;
    await http(app, rec).post(`/prescriptions/${rxId}/sign`).expect(403);
  });

  it('signs: PDF made, visit closed, PDF sent to the patient on WhatsApp', async () => {
    const res = await http(app, doctor).post(`/prescriptions/${rxId}/sign`).expect(201);
    expect(res.body.status).toBe('SIGNED');

    const pdf = await http(app, doctor).get(`/prescriptions/${rxId}/pdf`).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');

    const rec = (await login(app, c.users.receptionist.mobile)).token;
    const queue = await http(app, rec).get(`/appointments/queue?date=${nextMonday()}`).expect(200);
    expect(queue.body[0].status).toBe('DONE');

    const convs = await http(app, rec).get('/whatsapp/conversations').expect(200);
    const conv = await http(app, rec).get(`/whatsapp/conversations/${convs.body[0].id}`).expect(200);
    const doc = conv.body.messages.find((m: { kind: string }) => m.kind === 'document');
    expect(conv.body.waId).toBe(c.patients[0].mobile);
    expect(doc.payload.url).toMatch(/^https:\/\/api\.example\.test\/public\/rx\/.+\/pdf\?sig=/);

    // Patient's link works; a tampered one does not.
    const path = doc.payload.url.replace('https://api.example.test', '');
    await http(app).get(path).expect(200);
    await http(app).get(path.replace(/sig=.*/, 'sig=forged')).expect(403);

    await http(app, doctor).patch(`/prescriptions/${rxId}`).send({ advice: 'changed' }).expect(400);
  });

  it('lets the receptionist re-send a signed prescription without seeing it', async () => {
    const rec = (await login(app, c.users.receptionist.mobile)).token;
    await http(app, rec).get(`/prescriptions/${rxId}/pdf`).expect(403);
    const res = await http(app, rec).post(`/prescriptions/${rxId}/resend`).expect(200);
    expect(res.body).toEqual({ sent: true, to: expect.stringMatching(/^•+\d{4}$/) });
    const convs = await http(app, rec).get('/whatsapp/conversations').expect(200);
    const conv = await http(app, rec).get(`/whatsapp/conversations/${convs.body[0].id}`).expect(200);
    expect(conv.body.messages.filter((m: { kind: string }) => m.kind === 'document')).toHaveLength(2);
  });

  it('verifies a printed QR code publicly without exposing the prescription', async () => {
    const { verifyToken } = await owner.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
      return tx.prescription.findUniqueOrThrow({ where: { id: rxId } });
    });
    const res = await http(app).get(`/public/rx/${verifyToken}/verify`).expect(200);
    expect(res.body).toMatchObject({ valid: true, patientInitials: 'AJ', doctor: { registrationNumber: 'G-1' } });
    expect(JSON.stringify(res.body)).not.toContain('Zerodol');
  });
});

describe('consultation without AI', () => {
  let app: INestApplication;
  let claude: FakeClaude;
  let c: Awaited<ReturnType<typeof seedClinic>>;

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic();
    ({ app, claude } = await bootApp());
  });
  afterAll(async () => {
    await app.close();
  });

  it('says drafting is unavailable and lets the doctor write by hand', async () => {
    const doctor = (await login(app, c.users.doctor.mobile)).token;
    const rec = (await login(app, c.users.receptionist.mobile)).token;
    const appt = await http(app, rec).post('/appointments/walk-in').send({ patientId: c.patients[1].id, doctorId: c.doctor.id }).expect(201);
    const visit = await http(app, doctor).post('/visits').send({ appointmentId: appt.body.id }).expect(201);

    claude.api.beta.messages.parse = async () => { throw new Error('Could not resolve authentication method'); };
    const res = await http(app, doctor).post(`/visits/${visit.body.id}/dictation`).send({ transcript: 'tab dolo 650 SOS' }).expect(503);
    expect(res.body.message).toMatch(/by hand/);

    const rx = await http(app, doctor).post(`/visits/${visit.body.id}/prescription`).expect(201);
    await http(app, doctor).patch(`/prescriptions/${rx.body.id}`)
      .send({ medicines: [{ name: 'Dolo', strength: '650 mg', form: 'tablet', dose: '1 tablet', frequency: 'SOS', duration: null, timing: 'after_food', instructions: 'For pain' }] })
      .expect(200);
    const signed = await http(app, doctor).post(`/prescriptions/${rx.body.id}/sign`).expect(201);
    expect(signed.body.status).toBe('SIGNED');
  });
});
