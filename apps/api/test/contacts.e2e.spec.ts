import type { INestApplication } from '@nestjs/common';
import { adminLogin, bootApp, http, login, owner, resetDb, seedClinic } from './helpers';
import { issueOrgCode } from './helpers';
import { ContactDelivery } from '../src/contacts/contact-delivery';
import { normalisePhone, waHref } from '../src/contacts/contact-rules';

type Seed = Awaited<ReturnType<typeof seedClinic>>;

/**
 * Multi-organisation contact management: every provider registers, verifies and publishes its
 * own phone and WhatsApp numbers; the platform never supplies one. Numbered tests follow the
 * acceptance list in the request.
 */
describe('provider-owned contact information', () => {
  let app: INestApplication;
  let hospital: Seed, clinic: Seed, finance: Seed, company: Seed;
  const tok: Record<string, string> = {};
  const ADMIN = '9555500077';
  let adminTok: string;
  const pub = () => http(app);
  const as = (name: string) => http(app, tok[name]);
  /** Every number the platform owner could have: the admin's own mobile, in every spelling. */
  const PLATFORM_NUMBERS = [ADMIN, `91${ADMIN}`, `+91${ADMIN}`];

  async function verify(name: string, contactId: string, channel: 'phone' | 'whatsapp') {
    const r = await as(name).post(`/contacts/${contactId}/verify/request`).send({ channel }).expect(200);
    expect(r.body.devCode).toMatch(/^\d{6}$/);
    expect(JSON.stringify(r.body)).not.toMatch(/codeHash|code_hash/);
    return as(name).post(`/contacts/${contactId}/verify/confirm`).send({ channel, code: r.body.devCode }).expect(200);
  }

  async function addAndVerify(name: string, body: Record<string, unknown>) {
    const c = (await as(name).post('/contacts').send(body).expect(201)).body;
    if (c.phone) await verify(name, c.id, 'phone');
    if (c.whatsapp) await verify(name, c.id, 'whatsapp');
    return c;
  }

  beforeAll(async () => {
    await resetDb();
    hospital = await seedClinic('Sterling City Hospital', '96100');
    clinic = await seedClinic('Gentle Teeth Clinic', '96200');
    finance = await seedClinic('Desai Finance Office', '96300');
    company = await seedClinic('Orbit Software Pvt Ltd', '96400');
    await owner.clinic.update({ where: { id: hospital.clinic.id }, data: { specialty: 'multispeciality' } });
    await owner.clinic.update({ where: { id: finance.clinic.id }, data: { specialty: 'ca' } });
    await owner.clinic.update({ where: { id: company.clinic.id }, data: { specialty: 'software' } });
    ({ app } = await bootApp());
    adminTok = (await adminLogin(app, ADMIN, 'SECURITY')).token;
    for (const [name, s] of Object.entries({ hospital, clinic, finance, company })) {
      tok[name] = (await login(app, s.users.owner.mobile)).token;
      await http(app, tok[name]).put('/directory/listing').send({ listed: true, facilityType: name === 'hospital' ? 'hospital' : 'clinic' }).expect(200);
      await http(app, adminTok).post(`/directory/admin/listings/${s.clinic.id}/verify`).send({ note: 'Checked by call' }).expect(200);
    }
    // Now a hospital: its staff sign in with a hospital code (a clinic code no longer opens it).
    await issueOrgCode(hospital.clinic.id);
    tok.hospitalDoctor = (await login(app, hospital.users.doctor.mobile)).token;
    tok.hospitalReception = (await login(app, hospital.users.receptionist.mobile)).token;
  });

  afterAll(async () => app?.close());

  it('normalises Indian and international numbers and builds official links', () => {
    expect(normalisePhone('98765 43210')).toBe('+919876543210');
    expect(normalisePhone('+91 (98765) 43-210')).toBe('+919876543210');
    expect(normalisePhone('0265 2111111')).toBe('+912652111111');
    expect(normalisePhone('+1 415 555 0100')).toBe('+14155550100');
    expect(normalisePhone('0044 20 7946 0958')).toBe('+442079460958');
    expect(normalisePhone('12345')).toBeNull();
    expect(normalisePhone('+91 12345')).toBeNull();
    expect(normalisePhone('call me')).toBeNull();
    expect(waHref('+919876543210', 'Hello & welcome?')).toBe('https://wa.me/919876543210?text=Hello%20%26%20welcome%3F');
  });

  it('1. a hospital registers its own phone and WhatsApp', async () => {
    const c = await addAndVerify('hospital', { purpose: 'reception', phone: '+91 79 4000 1000', whatsapp: '98250 10001', workingHours: '24 hours', contactPerson: 'Front desk' });
    expect(c.isPrimary).toBe(true);
    await addAndVerify('hospital', { purpose: 'emergency', phone: '+91 79 4000 1999' });
    const p = (await pub().get(`/directory/providers/${hospital.clinic.id}`).expect(200)).body;
    expect(p.phone).toBe('+917940001000');
    expect(p.whatsapp).toBe('919825010001');
    expect(p.contacts.map((x: any) => x.label)).toEqual(['Main reception', 'Emergency']);
  });

  it('2. a clinic registers different phone and WhatsApp numbers', async () => {
    await addAndVerify('clinic', { purpose: 'appointments', phone: '0265 2333444', whatsapp: '+91 99090 20002' });
    const p = (await pub().get(`/directory/providers/${clinic.clinic.id}`).expect(200)).body;
    expect(p.phone).toBe('+912652333444');
    expect(p.whatsapp).toBe('919909020002');
    expect(p.phone).not.toBe(`+${p.whatsapp}`);
  });

  it('3. a doctor registers their professional contact details', async () => {
    // Not yet verified by the hospital: refused.
    const r = await http(app, tok.hospitalDoctor).post('/contacts').send({ doctorId: hospital.doctor.id, purpose: 'professional', phone: '9898030003', whatsapp: '9898030004' }).expect(403);
    expect(r.body.code).toBe('DOCTOR_NOT_VERIFIED');
    await owner.doctor.update({ where: { id: hospital.doctor.id }, data: { registrationVerifiedAt: new Date() } });
    tok.d = tok.hospitalDoctor;
    await addAndVerify('d', { doctorId: hospital.doctor.id, purpose: 'professional', phone: '9898030003', whatsapp: '9898030004' });
    // Until the doctor opts in, the profile shows the hospital's number.
    let doc = (await pub().get(`/directory/doctors/${hospital.doctor.id}`).expect(200)).body;
    expect(doc.contact).toMatchObject({ source: 'clinic', phone: '+917940001000', whatsapp: '+919825010001' });
    await http(app, tok.d).put(`/contacts/doctors/${hospital.doctor.id}/settings`).send({ contactMode: 'own', directEnquiries: true, consultationPrefs: 'WhatsApp for reports, calls 5–7 PM' }).expect(200);
    doc = (await pub().get(`/directory/doctors/${hospital.doctor.id}`).expect(200)).body;
    expect(doc.contact).toMatchObject({ source: 'doctor', phone: '+919898030003', whatsapp: '+919898030004', consultationPrefs: 'WhatsApp for reports, calls 5–7 PM' });
    // The hospital's policy can keep doctors' own numbers private.
    await as('hospital').put('/contacts/policy').send({ doctorContactPolicy: 'clinic_only' }).expect(200);
    doc = (await pub().get(`/directory/doctors/${hospital.doctor.id}`).expect(200)).body;
    expect(doc.contact.source).toBe('clinic');
    expect(JSON.stringify(doc)).not.toContain('9898030003');
    await as('hospital').put('/contacts/policy').send({ doctorContactPolicy: 'doctor_choice' }).expect(200);
    // The owner cannot overwrite a signed-in doctor's own professional number.
    const mine = (await http(app, tok.d).get('/contacts').expect(200)).body.doctors[0].contacts[0];
    await as('hospital').patch(`/contacts/${mine.id}`).send({ phone: '9000000000' }).expect(403);
  });

  it('4. a finance office registers its own contact details', async () => {
    await addAndVerify('finance', { purpose: 'office', phone: '+91 22 6600 4000', whatsapp: '+91 97230 40004', email: 'office@desai.example', workingHours: 'Mon–Sat 10 AM–6 PM', preferredMethod: 'whatsapp' });
    const p = (await pub().get(`/directory/providers/${finance.clinic.id}`).expect(200)).body;
    expect(p).toMatchObject({ category: 'finance', phone: '+912266004000', whatsapp: '919723040004' });
    expect(p.contacts[0]).toMatchObject({ label: 'Main office', email: 'office@desai.example', preferredMethod: 'whatsapp' });
  });

  it('5. a company registers its own contact details', async () => {
    await addAndVerify('company', { purpose: 'enquiry', phone: '+1 415 555 0100', whatsapp: '+44 7700 900123', email: 'sales@orbit.example' });
    const p = (await pub().get(`/directory/providers/${company.clinic.id}`).expect(200)).body;
    expect(p).toMatchObject({ category: 'company', phone: '+14155550100', whatsapp: '447700900123' });
  });

  it('6. a branch registers separate contact details; the head office number is not copied to it', async () => {
    const north = await owner.branch.create({ data: { clinicId: hospital.clinic.id, name: 'North Wing', address: '12 Ring Road' } });
    const south = await owner.branch.create({ data: { clinicId: hospital.clinic.id, name: 'South Wing', address: '40 Lake Road' } });
    await addAndVerify('hospital', { branchId: north.id, purpose: 'reception', phone: '+91 79 4000 2000', whatsapp: '98250 20002' });
    const p = (await pub().get(`/directory/providers/${hospital.clinic.id}`).expect(200)).body;
    const b = p.branches.find((x: any) => x.id === north.id);
    expect(b.contacts[0]).toMatchObject({ phone: '+917940002000', whatsapp: '+919825020002' });
    // South Wing has no contacts of its own: it gets none, not the head office's.
    expect(p.branches.find((x: any) => x.id === south.id)).toBeUndefined();
    expect(p.phone).toBe('+917940001000');
  });

  it('7. phone OTP verification works, and a wrong or reused code does not', async () => {
    const c = (await as('clinic').post('/contacts').send({ purpose: 'secondary', phone: '9909099090' }).expect(201)).body;
    expect(c.phoneVerifiedAt).toBeNull();
    const r = await as('clinic').post(`/contacts/${c.id}/verify/request`).send({ channel: 'phone' }).expect(200);
    expect(r.body.to).not.toContain('9909099090');
    const wrong = r.body.devCode === '000000' ? '111111' : '000000';
    await as('clinic').post(`/contacts/${c.id}/verify/confirm`).send({ channel: 'phone', code: wrong }).expect(400);
    // A code is only for the phone channel.
    await as('clinic').post(`/contacts/${c.id}/verify/confirm`).send({ channel: 'whatsapp', code: r.body.devCode }).expect(400);
    const ok = await as('clinic').post(`/contacts/${c.id}/verify/confirm`).send({ channel: 'phone', code: r.body.devCode }).expect(200);
    expect(ok.body.phoneVerifiedAt).toBeTruthy();
    await as('clinic').post(`/contacts/${c.id}/verify/confirm`).send({ channel: 'phone', code: r.body.devCode }).expect(400);
    // Codes and their hashes never leave the server.
    const hist = (await as('clinic').get(`/contacts/${c.id}/history`).expect(200)).body;
    expect(hist.map((h: any) => h.action)).toEqual(expect.arrayContaining(['create', 'phone_code_sent', 'phone_verify_failed', 'phone_verified']));
    expect(JSON.stringify(hist)).not.toContain(r.body.devCode);
    // Changing the number takes its verification away.
    const changed = (await as('clinic').patch(`/contacts/${c.id}`).send({ phone: '9909099091' }).expect(200)).body;
    expect(changed.phoneVerifiedAt).toBeNull();
  });

  it('8. WhatsApp ownership is verified separately from the phone number', async () => {
    const c = (await as('finance').post('/contacts').send({ purpose: 'enquiry', phone: '9723050005', whatsapp: '9723050006' }).expect(201)).body;
    await verify('finance', c.id, 'whatsapp');
    let row = await owner.contactPoint.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.whatsappVerifiedAt).toBeTruthy();
    expect(row.phoneVerifiedAt).toBeNull();
    await verify('finance', c.id, 'phone');
    row = await owner.contactPoint.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.phoneVerifiedAt).toBeTruthy();
    // When codes cannot be delivered (no SMS or WhatsApp provider), nothing is pretended.
    const delivery = app.get(ContactDelivery);
    const was = process.env.OTP_DEV_MODE;
    process.env.OTP_DEV_MODE = 'false';
    try {
      const x = (await as('finance').post('/contacts').send({ purpose: 'billing', whatsapp: '9723050007' }).expect(201)).body;
      const r = await as('finance').post(`/contacts/${x.id}/verify/request`).send({ channel: 'whatsapp' }).expect(503);
      expect(r.body.code).toBe('NOT_SET_UP');
      expect(delivery.available('whatsapp')).toBe(false);
    } finally {
      process.env.OTP_DEV_MODE = was;
    }
  });

  it('9 and 10. Call and WhatsApp open the selected provider’s own number', async () => {
    const [h, c, f, co] = await Promise.all([hospital, clinic, finance, company].map(async (s) => (await pub().get(`/directory/providers/${s.clinic.id}`).expect(200)).body));
    const tel = (p: any) => `tel:${p.phone}`;
    const wa = (p: any) => `https://wa.me/${p.whatsapp}`;
    expect([tel(h), tel(c), tel(f), tel(co)]).toEqual(['tel:+917940001000', 'tel:+912652333444', 'tel:+912266004000', 'tel:+14155550100']);
    expect([wa(h), wa(c), wa(f), wa(co)]).toEqual(['https://wa.me/919825010001', 'https://wa.me/919909020002', 'https://wa.me/919723040004', 'https://wa.me/447700900123']);
    for (const p of [h, c, f, co]) expect(p.whatsapp).toMatch(/^\d+$/);
    // Search results carry the same numbers.
    const s = (await pub().get('/directory/search?q=desai').expect(200)).body.results[0];
    expect(s).toMatchObject({ phone: '+912266004000', whatsapp: '919723040004' });
  });

  it('11. editing one organisation’s number does not change another’s', async () => {
    const mine = (await as('clinic').get('/contacts').expect(200)).body.contacts.find((x: any) => x.purpose === 'appointments');
    await as('clinic').patch(`/contacts/${mine.id}`).send({ whatsapp: '9909020099' }).expect(200);
    const f = (await pub().get(`/directory/providers/${finance.clinic.id}`).expect(200)).body;
    const h = (await pub().get(`/directory/providers/${hospital.clinic.id}`).expect(200)).body;
    expect(f.whatsapp).toBe('919723040004');
    expect(h.whatsapp).toBe('919825010001');
    // The clinic's own changed WhatsApp is no longer shown until verified again.
    const c = (await pub().get(`/directory/providers/${clinic.clinic.id}`).expect(200)).body;
    expect(c.whatsapp).toBeNull();
    await verify('clinic', mine.id, 'whatsapp');
    expect((await pub().get(`/directory/providers/${clinic.clinic.id}`).expect(200)).body.whatsapp).toBe('919909020099');
  });

  it('12. unauthorised users cannot edit another organisation’s or role’s contacts', async () => {
    const theirs = (await as('finance').get('/contacts').expect(200)).body.contacts[0];
    // Another organisation's owner: the row is invisible to them (row-level security).
    await as('clinic').patch(`/contacts/${theirs.id}`).send({ phone: '9000000001' }).expect(404);
    await as('clinic').delete(`/contacts/${theirs.id}`).expect(404);
    await as('clinic').post(`/contacts/${theirs.id}/verify/request`).send({ channel: 'phone' }).expect(404);
    await as('clinic').post('/contacts').send({ doctorId: finance.doctor.id, purpose: 'professional', phone: '9000000002' }).expect(404);
    const branch = await owner.branch.findFirstOrThrow({ where: { clinicId: hospital.clinic.id } });
    await as('clinic').post('/contacts').send({ branchId: branch.id, purpose: 'reception', phone: '9000000003' }).expect(404);
    // Staff who are not the owner cannot open or change contact settings.
    await http(app, tok.hospitalReception).get('/contacts').expect(403);
    await http(app, tok.hospitalReception).post('/contacts').send({ purpose: 'main', phone: '9000000004' }).expect(403);
    // A doctor cannot change the organisation's numbers, only their own.
    const orgContact = (await as('hospital').get('/contacts').expect(200)).body.contacts[0];
    await http(app, tok.d).patch(`/contacts/${orgContact.id}`).send({ phone: '9000000005' }).expect(403);
    await http(app, tok.d).put('/contacts/policy').send({ doctorContactPolicy: 'doctor_choice' }).expect(403);
    // Visitors cannot change anything.
    await pub().post('/contacts').send({ purpose: 'main', phone: '9000000006' }).expect(401);
    const after = await owner.contactPoint.findUniqueOrThrow({ where: { id: theirs.id } });
    expect(after.phone).toBe(theirs.phone);
  });

  it('13. unverified numbers are not presented as verified', async () => {
    const c = (await as('company').post('/contacts').send({ purpose: 'appointments', phone: '+1 415 555 0199', whatsapp: '+1 415 555 0198', email: 'book@orbit.example' }).expect(201)).body;
    const p = (await pub().get(`/directory/providers/${company.clinic.id}`).expect(200)).body;
    const shown = p.contacts.find((x: any) => x.id === c.id);
    expect(shown).toMatchObject({ phone: null, whatsapp: null, email: 'book@orbit.example' });
    expect(JSON.stringify(p)).not.toContain('4155550199');
    // The dashboard reports the true state.
    const mine = (await as('company').get('/contacts').expect(200)).body.contacts.find((x: any) => x.id === c.id);
    expect(mine).toMatchObject({ phoneVerifiedAt: null, whatsappVerifiedAt: null });
  });

  it('14. missing contact information does not create broken buttons', async () => {
    const bare = await seedClinic('Quiet Clinic', '96500');
    const t = (await login(app, bare.users.owner.mobile)).token;
    await http(app, t).put('/directory/listing').send({ listed: true }).expect(200);
    await http(app, adminTok).post(`/directory/admin/listings/${bare.clinic.id}/verify`).send({ note: 'Checked by call' }).expect(200);
    const p = (await pub().get(`/directory/providers/${bare.clinic.id}`).expect(200)).body;
    expect(p).toMatchObject({ phone: null, whatsapp: null, contacts: [] });
    // Its settings phone (typed at sign-up, never verified) is not turned into a Call button.
    expect(JSON.stringify(p)).not.toContain('265 111 1111');
    // Nothing anywhere is empty-but-present: no "tel:" or "wa.me/" without a number.
    for (const c of [...p.contacts, ...p.doctors.map((d: any) => d.contact)]) {
      if (!c) continue;
      if (c.phone !== null) expect(c.phone).toMatch(/^\+\d{8,15}$/);
      if (c.whatsapp !== null) expect(c.whatsapp).toMatch(/^\+?\d{8,15}$/);
    }
    expect(p.doctors[0].contact).toMatchObject({ source: 'clinic', phone: null, whatsapp: null });
  });

  it('15. the platform owner’s number is never displayed for a provider', async () => {
    const pages = await Promise.all([hospital, clinic, finance, company].map(async (s) => JSON.stringify((await pub().get(`/directory/providers/${s.clinic.id}`).expect(200)).body)));
    const search = JSON.stringify((await pub().get('/directory/search').expect(200)).body);
    const featured = JSON.stringify((await pub().get('/directory/featured').expect(200)).body);
    for (const text of [...pages, search, featured]) for (const n of PLATFORM_NUMBERS) expect(text).not.toContain(n);
  });

  describe('platform admin', () => {
    let reported: any;

    it('a visitor reports a contact; admin reviews, suspends and reinstates it without editing the number', async () => {
      reported = (await pub().get(`/directory/providers/${clinic.clinic.id}`).expect(200)).body.contacts[0];
      await pub().post(`/directory/contacts/${reported.id}/report`).send({ reason: 'wrong_number', details: 'Rang a different business' }).expect(201);
      const list = (await http(app, adminTok).get('/admin/contacts?filter=reported').expect(200)).body;
      expect(list.map((x: any) => x.id)).toContain(reported.id);
      await http(app, adminTok).post(`/admin/contacts/${reported.id}/suspend`).send({ reason: 'Several wrong-number reports' }).expect(200);
      let p = (await pub().get(`/directory/providers/${clinic.clinic.id}`).expect(200)).body;
      expect(p.contacts.map((x: any) => x.id)).not.toContain(reported.id);
      expect(p.phone).not.toBe(reported.phone);
      // There is no admin endpoint that edits a provider's number.
      await http(app, adminTok).patch(`/admin/contacts/${reported.id}`).send({ phone: '9000000007' }).expect(404);
      await http(app, adminTok).patch(`/contacts/${reported.id}`).send({ phone: '9000000007' }).expect(403);
      // The owner sees the suspension and disputes it.
      const mine = (await as('clinic').get('/contacts').expect(200)).body.contacts.find((x: any) => x.id === reported.id);
      expect(mine.suspended.reason).toBe('Several wrong-number reports');
      await as('clinic').post(`/contacts/${reported.id}/dispute`).send({ note: 'This is our booking desk; we answered every call today.' }).expect(201);
      const detail = (await http(app, adminTok).get(`/admin/contacts/${reported.id}`).expect(200)).body;
      expect(detail.reports.map((r: any) => r.kind).sort()).toEqual(['dispute', 'report']);
      expect(JSON.stringify(detail)).not.toMatch(/codeHash|code_hash|reporterKey/);
      for (const r of detail.reports) await http(app, adminTok).post(`/admin/contacts/reports/${r.id}/resolve`).send({ outcome: r.kind === 'dispute' ? 'actioned' : 'dismissed', note: 'Called the clinic, number is theirs' }).expect(200);
      await http(app, adminTok).post(`/admin/contacts/${reported.id}/reinstate`).send({ reason: 'Dispute upheld' }).expect(200);
      p = (await pub().get(`/directory/providers/${clinic.clinic.id}`).expect(200)).body;
      expect(p.contacts.map((x: any) => x.id)).toContain(reported.id);
      const row = await owner.contactPoint.findUniqueOrThrow({ where: { id: reported.id } });
      expect(row.phone).toBe(reported.phone);
    });

    it('admin can withdraw a verification; every privileged change is in the audit history', async () => {
      await http(app, adminTok).post(`/admin/contacts/${reported.id}/revoke-verification`).send({ channel: 'whatsapp', reason: 'Ownership disputed by another business' }).expect(200);
      const p = (await pub().get(`/directory/providers/${clinic.clinic.id}`).expect(200)).body;
      expect(p.contacts.find((x: any) => x.id === reported.id).whatsapp).toBeNull();
      const audit = (await http(app, adminTok).get(`/admin/contacts/audit?clinicId=${clinic.clinic.id}`).expect(200)).body;
      const adminActions = audit.filter((a: any) => a.actorKind === 'platform_admin').map((a: any) => a.action);
      expect(adminActions).toEqual(expect.arrayContaining(['suspend', 'reinstate', 'revoke_whatsapp_verification', 'report_dismissed', 'dispute_actioned']));
      const platformLog = await owner.platformAuditLog.findMany({ where: { clinicId: clinic.clinic.id, action: { startsWith: 'contact_' } } });
      expect(platformLog.length).toBeGreaterThanOrEqual(5);
      // Admin review needs an admin; providers and visitors are refused.
      await as('clinic').get('/admin/contacts').expect(403);
      await pub().get('/admin/contacts').expect(401);
    });

    it('the change history is append-only for the app', async () => {
      const { PrismaService } = await import('../src/db/prisma.service');
      const db = app.get(PrismaService);
      await expect(db.system((tx) => tx.contactAudit.deleteMany({}))).rejects.toThrow();
      await expect(db.system((tx) => tx.contactAudit.updateMany({ data: { action: 'x' } }))).rejects.toThrow();
    });
  });

  it('the database refuses duplicate rows, two primaries and malformed numbers', async () => {
    await as('hospital').post('/contacts').send({ purpose: 'emergency', phone: '+91 79 4000 1888' }).expect(409);
    const set = async (sql: string) => owner.$executeRawUnsafe(sql);
    await expect(set(`INSERT INTO contact_points (id, clinic_id, purpose, phone, updated_at) VALUES (gen_random_uuid(), '${hospital.clinic.id}', 'main', '98765 43210', now())`)).rejects.toThrow();
    await expect(set(`INSERT INTO contact_points (id, clinic_id, purpose, updated_at) VALUES (gen_random_uuid(), '${hospital.clinic.id}', 'office', now())`)).rejects.toThrow();
    await expect(set(`INSERT INTO contact_points (id, clinic_id, purpose, phone, is_primary, updated_at) VALUES (gen_random_uuid(), '${hospital.clinic.id}', 'office', '+917940009999', true, now())`)).rejects.toThrow();
    await expect(set(`INSERT INTO contact_points (id, clinic_id, purpose, phone, phone_verified_at, updated_at) VALUES (gen_random_uuid(), '${hospital.clinic.id}', 'billing', NULL, now(), now())`)).rejects.toThrow();
    // A branch of another organisation cannot be attached.
    const otherBranch = await owner.branch.create({ data: { clinicId: finance.clinic.id, name: 'Elsewhere' } });
    await expect(set(`INSERT INTO contact_points (id, clinic_id, branch_id, purpose, phone, updated_at) VALUES (gen_random_uuid(), '${hospital.clinic.id}', '${otherBranch.id}', 'reception', '+917940008888', now())`)).rejects.toThrow();
  });
});
