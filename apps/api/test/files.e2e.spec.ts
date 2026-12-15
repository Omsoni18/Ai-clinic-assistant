import type { INestApplication } from '@nestjs/common';
import { readFile, readdir, writeFile, mkdir } from 'fs/promises';
import { join } from 'path';
import { StorageService } from '../src/storage/storage.service';
import { bootApp, http, login, owner, resetDb, seedClinic, careLink } from './helpers';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body SECRET-XRAY-MARKER')]);
const PDF = Buffer.from('%PDF-1.4\n% lab report SECRET-REPORT-MARKER\n%%EOF');

describe('patient files (X-rays and reports)', () => {
  let app: INestApplication;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let other: Awaited<ReturnType<typeof seedClinic>>;
  const tok: Record<string, string> = {};

  const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
      return fn(tx);
    });
  const upload = (who: string, patientId: string, buf: Buffer, name: string, fields: Record<string, string> = {}) => {
    let r = http(app, tok[who]).post(`/patients/${patientId}/files`).attach('file', buf, name);
    for (const [k, v] of Object.entries({ kind: 'XRAY', title: 'OPG X-ray', ...fields })) r = r.field(k, v);
    return r;
  };

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Files Dental', '96000');
    other = await seedClinic('Other Dental', '96100');
    ({ app } = await bootApp());
    for (const r of ['doctor', 'nurse', 'receptionist', 'accountant', 'owner'] as const) {
      tok[r] = (await login(app, c.users[r].mobile)).token;
    }
    tok.otherDoctor = (await login(app, other.users.doctor.mobile)).token;
    // The doctor treats both patients (care relationship), so their files are open to them.
    await careLink(c, c.patients[0].id);
    await careLink(c, c.patients[1].id, 31);
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('stores an uploaded X-ray encrypted on disk and gives the same bytes back to the doctor', async () => {
    const r = await upload('doctor', c.patients[0].id, PNG, 'xray.png').expect(201);
    expect(r.body).toMatchObject({ kind: 'XRAY', title: 'OPG X-ray', mimeType: 'image/png', sizeBytes: PNG.length });

    const dir = join(process.env.STORAGE_DIR!, 'files', c.clinic.id, c.patients[0].id);
    const [name] = await readdir(dir);
    const onDisk = await readFile(join(dir, name));
    expect(onDisk.subarray(0, 4).toString()).toBe('CAE1');
    expect(onDisk.includes(Buffer.from('SECRET-XRAY-MARKER'))).toBe(false);

    const got = await http(app, tok.doctor).get(`/files/${r.body.id}`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(got.headers['content-type']).toMatch(/^image\/png/);
    expect(got.headers['cache-control']).toBe('private, no-store');
    expect(Buffer.compare(got.body as Buffer, PNG)).toBe(0);
  });

  it('checks the real file type, not the name', async () => {
    await upload('doctor', c.patients[0].id, Buffer.from('<html><script>alert(1)</script>'), 'report.pdf').expect(400);
    await upload('doctor', c.patients[0].id, Buffer.alloc(0), 'empty.png').expect(400);
    await upload('doctor', c.patients[0].id, PDF, 'r.pdf', { kind: 'NOT_A_KIND' }).expect(400);
    const big = Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]);
    await upload('doctor', c.patients[0].id, big, 'big.pdf').expect(413);
  });

  it('lets nurses upload and view, but not receptionists or accountants', async () => {
    const r = await upload('nurse', c.patients[0].id, PDF, 'cbc.pdf', { kind: 'REPORT', title: 'CBC report' }).expect(201);
    const list = await http(app, tok.nurse).get(`/patients/${c.patients[0].id}/files`).expect(200);
    expect(list.body.map((f: { title: string }) => f.title)).toContain('CBC report');
    expect(list.body.find((f: { title: string }) => f.title === 'CBC report').uploadedBy).toBeTruthy();

    for (const who of ['receptionist', 'accountant']) {
      await upload(who, c.patients[0].id, PDF, 'x.pdf').expect(403);
      await http(app, tok[who]).get(`/patients/${c.patients[0].id}/files`).expect(403);
      await http(app, tok[who]).get(`/files/${r.body.id}`).expect(403);
    }
    // An owner who is not a doctor here runs the business, not the care: no clinical files.
    await http(app, tok.owner).get(`/files/${r.body.id}`).expect(403);
  });

  it('keeps clinics apart', async () => {
    const r = await upload('doctor', c.patients[1].id, PDF, 'r.pdf', { kind: 'REPORT', title: 'Biopsy' }).expect(201);
    await http(app, tok.otherDoctor).get(`/files/${r.body.id}`).expect(404);
    await http(app, tok.otherDoctor).get(`/patients/${c.patients[1].id}/files`).expect(404);
    await upload('otherDoctor', c.patients[1].id, PDF, 'r.pdf').expect(404);
  });

  it('refuses a visit that belongs to another patient', async () => {
    const visit = await asOwner((tx) => tx.visit.create({ data: { clinicId: c.clinic.id, patientId: c.patients[1].id, doctorId: c.doctor.id } }));
    await upload('doctor', c.patients[0].id, PDF, 'r.pdf', { visitId: visit.id }).expect(400);
    const ok = await upload('doctor', c.patients[1].id, PDF, 'r.pdf', { visitId: visit.id }).expect(201);
    expect(ok.body.visitId).toBe(visit.id);
  });

  it('lets only doctors remove a file, and audits uploads, views and removals', async () => {
    const r = await upload('doctor', c.patients[0].id, PNG, 'p.png', { kind: 'PHOTO', title: 'Smile photo' }).expect(201);
    await http(app, tok.nurse).delete(`/files/${r.body.id}`).expect(403);
    await http(app, tok.doctor).get(`/files/${r.body.id}`).expect(200);
    await http(app, tok.doctor).delete(`/files/${r.body.id}`).expect(200);
    await http(app, tok.doctor).get(`/files/${r.body.id}`).expect(404);
    const list = await http(app, tok.doctor).get(`/patients/${c.patients[0].id}/files`).expect(200);
    expect(list.body.map((f: { id: string }) => f.id)).not.toContain(r.body.id);

    const audit = await asOwner((tx) => tx.auditLog.findMany({ where: { entityId: r.body.id }, orderBy: { at: 'asc' } }));
    expect(audit.map((a) => a.action)).toEqual(['create', 'read', 'delete']);
  });

  it('still reads files written before encryption was switched on', async () => {
    const storage = app.get(StorageService);
    const dir = join(process.env.STORAGE_DIR!, 'legacy');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'old.pdf'), PDF);
    expect(Buffer.compare(await storage.get('legacy/old.pdf'), PDF)).toBe(0);
    await expect(storage.get('../../etc/passwd')).rejects.toThrow('Invalid storage key');
  });
});
