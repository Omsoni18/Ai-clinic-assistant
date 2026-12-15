import type { INestApplication } from '@nestjs/common';
import { existsSync } from 'fs';
import { join } from 'path';
import { inflateRawSync } from 'zlib';
import { StorageService } from '../src/storage/storage.service';
import { bootApp, http, login, owner, resetDb, seedClinic, stepUp } from './helpers';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('xray-bytes')]);
const PDF = Buffer.from('%PDF-1.4\n% prescription for Amit Joshi\n%%EOF');
const HOUR = 3600_000;

/** Reads the archives our own zip() writes (local headers, deflate). */
function unzip(buf: Buffer): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const size = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26);
    const extra = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString('utf8');
    const start = i + 30 + nameLen + extra;
    out[name] = inflateRawSync(buf.subarray(start, start + size));
    i = start + size;
  }
  return out;
}

const binary = (res: any, cb: (e: Error | null, b: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (d: Buffer) => chunks.push(d));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

describe('patient data export and erasure (DPDP)', () => {
  let app: INestApplication;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  const tok: Record<string, string> = {};
  let rxId: string;
  let fileKey: string;
  let pdfKey: string;

  const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
      return fn(tx);
    });

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Privacy Dental', '97000');
    ({ app } = await bootApp());
    for (const r of ['owner', 'doctor', 'nurse', 'receptionist'] as const) tok[r] = (await login(app, c.users[r].mobile)).token;
    // Export and erasure need a fresh identity check.
    await stepUp(app, tok.owner);

    const p = c.patients[0];
    pdfKey = `prescriptions/${c.clinic.id}/test-rx.pdf`;
    await app.get(StorageService).put(pdfKey, PDF);
    const ids = await asOwner(async (tx) => {
      await tx.consent.create({ data: { clinicId: c.clinic.id, patientId: p.id, purpose: 'whatsapp_reminders', scope: 'test' } });
      const past = await tx.appointment.create({
        data: { clinicId: c.clinic.id, patientId: p.id, doctorId: c.doctor.id, date: new Date('2026-12-01T00:00:00Z'), startsAt: new Date('2026-12-01T05:00:00Z'), endsAt: new Date('2026-12-01T05:30:00Z'), token: 1, source: 'DESK', status: 'DONE' },
      });
      const future = new Date(Date.now() + 48 * HOUR);
      await tx.appointment.create({
        data: { clinicId: c.clinic.id, patientId: p.id, doctorId: c.doctor.id, date: new Date(future.toISOString().slice(0, 10) + 'T00:00:00Z'), startsAt: future, endsAt: new Date(future.getTime() + 30 * 60_000), token: 7, source: 'WHATSAPP', notes: 'Wants morning' },
      });
      const visit = await tx.visit.create({ data: { clinicId: c.clinic.id, patientId: p.id, doctorId: c.doctor.id, appointmentId: past.id, diagnosis: 'Caries 36' } });
      const rx = await tx.prescription.create({
        data: { clinicId: c.clinic.id, visitId: visit.id, patientId: p.id, doctorId: c.doctor.id, status: 'SIGNED', signedAt: new Date(), diagnosis: 'Caries 36', medicines: [{ name: 'Paracetamol' }], pdfPath: pdfKey, transcript: 'Amit Joshi has pain' },
      });
      await tx.invoice.create({
        data: { clinicId: c.clinic.id, patientId: p.id, number: 'INV/2026-27/0001', items: [{ description: 'Filling', amountPaise: 150000 }], subtotalPaise: 150000, gstPaise: 0, totalPaise: 150000, receivedPaise: 150000, paidPaise: 150000, status: 'PAID' },
      });
      const conv = await tx.conversation.create({ data: { clinicId: c.clinic.id, waId: p.mobile, patientId: p.id } });
      await tx.message.create({ data: { clinicId: c.clinic.id, conversationId: conv.id, direction: 'IN', author: 'PATIENT', kind: 'text', content: 'Hello, Amit here', status: 'received' } });
      return { rx: rx.id };
    });
    rxId = ids.rx;
    const up = await http(app, tok.doctor).post(`/patients/${p.id}/files`).attach('file', PNG, 'x.png').field('kind', 'XRAY').field('title', 'OPG X-ray').expect(201);
    fileKey = (await asOwner((tx) => tx.patientFile.findUniqueOrThrow({ where: { id: up.body.id } }))).storageKey;
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('gives the owner a ZIP with the full record, prescription PDFs and files', async () => {
    for (const who of ['doctor', 'nurse', 'receptionist']) await http(app, tok[who]).get(`/patients/${c.patients[0].id}/export`).expect(403);
    const r = await http(app, tok.owner).get(`/patients/${c.patients[0].id}/export`).buffer(true).parse(binary).expect(200);
    expect(r.headers['content-type']).toMatch(/application\/zip/);
    expect(r.headers['content-disposition']).toMatch(/attachment; filename="patient-data-Amit-Joshi.zip"/);
    const files = unzip(r.body as Buffer);
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['README.txt', 'patient.json']));
    const data = JSON.parse(files['patient.json'].toString());
    expect(data.patient).toMatchObject({ name: 'Amit Joshi', mobile: c.patients[0].mobile, allergies: ['Amoxicillin'] });
    expect(data.appointments).toHaveLength(2);
    expect(data.visits[0].prescription).toMatchObject({ diagnosis: 'Caries 36', medicines: [{ name: 'Paracetamol' }] });
    expect(data.bills[0]).toMatchObject({ number: 'INV/2026-27/0001', total: 1500 });
    expect(data.whatsapp[0].messages[0]).toMatchObject({ from: 'patient', text: 'Hello, Amit here' });
    expect(data.consents[0]).toMatchObject({ purpose: 'whatsapp_reminders' });
    const pdf = Object.entries(files).find(([n]) => n.startsWith('prescriptions/'));
    expect(Buffer.compare(pdf![1], PDF)).toBe(0);
    expect(Buffer.compare(files['files/01-OPG X-ray.png'], PNG)).toBe(0);
    const audit = await asOwner((tx) => tx.auditLog.findMany({ where: { entityId: c.patients[0].id, action: 'export' } }));
    expect(audit).toHaveLength(1);
  });

  it('only the owner can erase, and only after typing the name', async () => {
    for (const who of ['doctor', 'nurse', 'receptionist']) {
      await http(app, tok[who]).post(`/patients/${c.patients[0].id}/erase`).send({ confirmName: 'Amit Joshi' }).expect(403);
    }
    await http(app, tok.owner).post(`/patients/${c.patients[0].id}/erase`).send({ confirmName: 'Amit' }).expect(400);
    await http(app, tok.owner).post(`/patients/${c.patients[0].id}/erase`).send({}).expect(400);
  });

  it('erases identity, chats, files and PDFs, cancels what is upcoming, and keeps treatment and bills de-identified', async () => {
    const id = c.patients[0].id;
    const r = await http(app, tok.owner).post(`/patients/${id}/erase`).send({ confirmName: ' amit joshi ' }).expect(200);
    expect(r.body).toEqual({ erased: true, filesDeleted: 2 });

    const p = await asOwner((tx) => tx.patient.findUniqueOrThrow({ where: { id } }));
    expect(p).toMatchObject({ name: 'Erased patient', dob: null, ageYears: null, gender: null, notes: null, abhaId: null, remindersOptOut: true });
    expect(p.mobile).toMatch(/^erased-[0-9a-f]{12}$/);
    expect(p.erasedAt).toBeInstanceOf(Date);

    const search = await http(app, tok.receptionist).get('/patients?q=Erased').expect(200);
    expect(search.body).toHaveLength(0);
    const byOld = await http(app, tok.receptionist).get(`/patients?q=${c.patients[0].mobile.slice(-6)}`).expect(200);
    expect(byOld.body).toHaveLength(0);

    const left = await asOwner(async (tx) => ({
      appts: await tx.appointment.findMany({ where: { patientId: id }, orderBy: { startsAt: 'asc' } }),
      rx: await tx.prescription.findUniqueOrThrow({ where: { id: rxId } }),
      invoices: await tx.invoice.count({ where: { patientId: id } }),
      convs: await tx.conversation.count({ where: { waId: c.patients[0].mobile } }),
      msgs: await tx.message.count({ where: { content: { contains: 'Amit' } } }),
      consents: await tx.consent.findMany({ where: { patientId: id } }),
      files: await tx.patientFile.findMany({ where: { patientId: id } }),
    }));
    expect(left.appts.map((a) => a.status)).toEqual(['DONE', 'CANCELLED']);
    expect(left.appts.every((a) => !a.notes || a.notes.startsWith('Cancelled'))).toBe(true);
    expect(left.rx).toMatchObject({ diagnosis: 'Caries 36', pdfPath: null, transcript: null });
    expect(left.invoices).toBe(1);
    expect(left.convs).toBe(0);
    expect(left.msgs).toBe(0);
    expect(left.consents.every((x) => x.withdrawnAt)).toBe(true);
    expect(left.files.every((f) => f.deletedAt && f.title === 'Erased')).toBe(true);

    expect(existsSync(join(process.env.STORAGE_DIR!, fileKey))).toBe(false);
    expect(existsSync(join(process.env.STORAGE_DIR!, pdfKey))).toBe(false);

    const audit = await asOwner((tx) => tx.auditLog.findMany({ where: { entityId: id, action: 'erase' } }));
    expect(audit).toHaveLength(1);
    await http(app, tok.owner).post(`/patients/${id}/erase`).send({ confirmName: 'Erased patient' }).expect(400);
  });

  it('keeps the WhatsApp chat when family members still use the same number', async () => {
    const mobile = c.patients[1].mobile;
    const child = await asOwner(async (tx) => {
      const kid = await tx.patient.create({ data: { clinicId: c.clinic.id, name: 'Riya Rao', mobile, ageYears: 9 } });
      const conv = await tx.conversation.create({ data: { clinicId: c.clinic.id, waId: mobile, patientId: kid.id } });
      await tx.message.create({ data: { clinicId: c.clinic.id, conversationId: conv.id, direction: 'IN', author: 'PATIENT', kind: 'text', content: 'Book for Sunita', status: 'received' } });
      return kid;
    });
    await http(app, tok.owner).post(`/patients/${child.id}/erase`).send({ confirmName: 'Riya Rao' }).expect(200);
    const conv = await asOwner((tx) => tx.conversation.findFirstOrThrow({ where: { waId: mobile }, include: { messages: true } }));
    expect(conv.patientId).toBeNull();
    expect(conv.messages).toHaveLength(1);
  });
});
