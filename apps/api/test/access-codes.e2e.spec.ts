import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AdminService } from '../src/admin/admin.service';
import { PrismaService } from '../src/db/prisma.service';
import { hashCode, INVALID_CODE as INVALID, normalize } from '../src/access-codes/codes';
import {
  accessCodeFor, adminLogin, bootApp, http, issueOrgCode, login, otpLogin, owner, resetDb, seedClinic, TEST_ADMIN_PASSCODE, totpCode,
  useAdminPasscodeFor,
} from './helpers';

const DENIED = 'You do not have permission to access this portal. Please select an authorized account or contact your organization administrator.';
const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
    return fn(tx);
  });

/** OTP, then the chosen portal (with an access code for hospital and clinic). */
async function portalLogin(app: INestApplication, mobile: string, portal: string, accessCode?: string, mfaSecret?: string) {
  const first = await otpLogin(app, mobile, portal);
  if (first.body.mfaRequired && mfaSecret) await http(app, first.token).post('/auth/mfa/verify').send({ code: await totpCode(mfaSecret) }).expect(200);
  const r = await http(app, first.token).post('/auth/portal').send({ portal, accessCode });
  return { first, res: r, token: (r.body.token as string | undefined) ?? first.token };
}

describe('multi-role login and separate access codes', () => {
  let app: INestApplication;
  let hospital: Awaited<ReturnType<typeof seedClinic>>;
  let clinic: Awaited<ReturnType<typeof seedClinic>>;
  let company: Awaited<ReturnType<typeof seedClinic>>;
  let adminTok: string;
  let adminSecret: string;
  const ADMIN = '9877700001';

  beforeAll(async () => {
    await resetDb();
    hospital = await seedClinic('City Hospital', '97100');
    clinic = await seedClinic('Smile Clinic', '97200');
    company = await seedClinic('Shah Tax Office', '97300');
    await owner.clinic.update({ where: { id: hospital.clinic.id }, data: { specialty: 'multispeciality', facilityType: 'hospital' } });
    await owner.clinic.update({ where: { id: company.clinic.id }, data: { specialty: 'ca' } });
    hospital.accessCode = (await issueOrgCode(hospital.clinic.id)).plain; // now a HOSPITAL code
    company.accessCode = (await issueOrgCode(company.clinic.id)).plain; // now a CLIENT code
    ({ app } = await bootApp());
    const a = await adminLogin(app, ADMIN, 'SUPER');
    adminTok = a.token;
    adminSecret = a.secret;
  });
  afterEach(async () => { await owner.rateLimit.deleteMany({}); });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  // ---------------------------------------------------------------- 1, 17: patients

  it('1, 17: existing patient sign-in works with no access code, and their records and appointments are intact', async () => {
    const appt = await asOwner((tx) => tx.appointment.create({
      data: {
        clinicId: clinic.clinic.id, patientId: clinic.patients[0].id, doctorId: clinic.doctor.id, date: new Date('2027-01-04'),
        startsAt: new Date('2027-01-04T05:00:00Z'), endsAt: new Date('2027-01-04T05:30:00Z'), token: 1, source: 'DESK',
      },
    }));
    const { body, token } = await login(app, '9972011111', 'patient'); // Amit, a patient of Smile Clinic
    expect(body).toMatchObject({ workspace: 'PATIENT', accessCodeRequired: false, portalDenied: null });
    await http(app, token).get('/portal').expect(200);
    await http(app, token).get('/portal/appointments').expect(200);
    await http(app, token).get('/patients').expect(403);
    expect(await owner.appointment.findUnique({ where: { id: appt.id } })).toMatchObject({ patientId: clinic.patients[0].id, status: 'BOOKED' });
    expect(await owner.patient.count({ where: { clinicId: clinic.clinic.id } })).toBe(2);
  });

  // ---------------------------------------------------------------- 2: client

  it('2: client sign-in needs the client business\'s own code; the server checks membership', async () => {
    expect(company.accessCode).toMatch(/^CLT-/);
    const first = await otpLogin(app, company.users.owner.mobile, 'client');
    expect(first.body).toMatchObject({ workspace: null, accessCodeRequired: true, portalDenied: null });
    expect(first.body.workspaces[0]).toMatchObject({ portal: 'client', needsCode: true });
    await http(app, first.token).get('/client').expect(403); // nothing open after the OTP alone
    expect((await http(app, first.token).post('/auth/portal').send({ portal: 'client' }).expect(400)).body.code).toBe('ACCESS_CODE_REQUIRED');
    const ok = await http(app, first.token).post('/auth/portal').send({ portal: 'client', accessCode: company.accessCode }).expect(200);
    expect(ok.body).toMatchObject({ workspace: 'CLINIC', clinicId: company.clinic.id, role: 'OWNER', portal: 'client' });
    await http(app, ok.body.token).get('/client').expect(200);
    expect((await http(app, ok.body.token).get('/auth/me').expect(200)).body.portal).toBe('client');
    // A clinic's staff choosing Client are refused, and nothing opens: not with their clinic code, not with the client code.
    const r = await otpLogin(app, clinic.users.receptionist.mobile, 'client');
    expect(r.body.workspace).toBeNull();
    const withClinic = await http(app, r.token).post('/auth/portal').send({ portal: 'client', accessCode: clinic.accessCode }).expect(403);
    expect(withClinic.body.message).toBe(INVALID);
    const withClient = await http(app, r.token).post('/auth/portal').send({ portal: 'client', accessCode: company.accessCode }).expect(403);
    expect(withClient.body).toMatchObject({ code: 'PORTAL_DENIED', message: DENIED });
    await http(app, r.token).get('/patients').expect(403);
  });

  it('2b: client, hospital and clinic codes never cross portals', async () => {
    const c = await otpLogin(app, company.users.owner.mobile, 'hospital');
    expect((await http(app, c.token).post('/auth/portal').send({ portal: 'hospital', accessCode: company.accessCode }).expect(403)).body.message).toBe(INVALID);
    expect((await http(app, c.token).post('/auth/portal').send({ portal: 'clinic', accessCode: company.accessCode }).expect(403)).body.message).toBe(INVALID);
    const h = await otpLogin(app, hospital.users.owner.mobile, 'client');
    expect((await http(app, h.token).post('/auth/portal').send({ portal: 'client', accessCode: hospital.accessCode }).expect(403)).body.message).toBe(INVALID);
  });

  // ---------------------------------------------------------------- 3, 4: hospital and clinic

  it('3: hospital sign-in needs the hospital code', async () => {
    const first = await otpLogin(app, hospital.users.receptionist.mobile, 'hospital');
    expect(first.body).toMatchObject({ workspace: null, accessCodeRequired: true });
    await http(app, first.token).get('/patients').expect(403); // nothing open after the OTP alone
    expect((await http(app, first.token).post('/auth/portal').send({ portal: 'hospital' }).expect(400)).body.code).toBe('ACCESS_CODE_REQUIRED');
    const ok = await http(app, first.token).post('/auth/portal').send({ portal: 'hospital', accessCode: hospital.accessCode }).expect(200);
    expect(ok.body).toMatchObject({ workspace: 'CLINIC', clinicId: hospital.clinic.id, role: 'RECEPTIONIST', portal: 'hospital' });
    await http(app, ok.body.token).get('/patients').expect(200);
    // Typed by hand: lower case, spaces, no dashes, even without the prefix.
    const loose = hospital.accessCode.toLowerCase().replace(/-/g, ' ').slice(4);
    const again = await portalLogin(app, hospital.users.nurse.mobile, 'hospital', loose);
    expect(again.res.status).toBe(200);
  });

  it('4: clinic sign-in needs the clinic code', async () => {
    const none = await portalLogin(app, clinic.users.doctor.mobile, 'clinic');
    expect(none.res.status).toBe(400);
    const ok = await portalLogin(app, clinic.users.doctor.mobile, 'clinic', clinic.accessCode);
    expect(ok.res.body).toMatchObject({ workspace: 'CLINIC', clinicId: clinic.clinic.id, role: 'DOCTOR', portal: 'clinic' });
    await http(app, ok.token).get(`/patients/${clinic.patients[0].id}`).expect(200);
  });

  // ---------------------------------------------------------------- 5: administrator

  it('5: administrator sign-in needs the passcode, the administrator access code and the authenticator', async () => {
    await useAdminPasscodeFor(ADMIN);
    const post = (body: object) => request(app.getHttpServer()).post('/auth/admin/passcode').send({ mobile: ADMIN, passcode: TEST_ADMIN_PASSCODE, tokenMode: 'bearer', ...body });
    // Without the code, or with a wrong one, the answer does not say which part was wrong.
    expect((await post({}).expect(401)).body.message).toBe('Wrong number, passcode or administrator access code.');
    await post({ accessCode: 'ADM-0000-0000-0000-0000' }).expect(401);
    await owner.rateLimit.deleteMany({});
    const code = (await http(app, adminTok).post('/admin/access/admin-code/rotate').expect(200)).body.code as string;
    expect(code).toMatch(/^ADM-/);
    const r = await post({ accessCode: code }).expect(200);
    expect(r.body.mfaRequired).toBe(true);
    await http(app, r.body.token).get('/admin/access/codes').expect(401); // authenticator still needed
    await http(app, r.body.token).post('/auth/mfa/verify').send({ code: await totpCode(adminSecret) }).expect(200);
    await http(app, r.body.token).get('/admin/access/codes').expect(200);
    // An SMS sign-in never opens admin, whatever the portal chosen.
    const sms = await otpLogin(app, ADMIN, 'admin');
    expect(sms.body.workspace).toBeNull();
    await http(app, sms.token).post('/auth/mfa/verify').send({ code: await totpCode(adminSecret) }).expect(200);
    expect((await http(app, sms.token).post('/auth/portal').send({ portal: 'admin', accessCode: code }).expect(403)).body.code).toBe('ADMIN_SIGN_IN');
    adminTok = r.body.token;
  }, 120_000);

  // ---------------------------------------------------------------- 6–11: codes are separate, and must be valid

  it('6: a hospital code cannot open a clinic (nor the other way round)', async () => {
    const r = await portalLogin(app, hospital.users.receptionist.mobile, 'clinic', hospital.accessCode);
    expect(r.res.status).toBe(403);
    expect(r.res.body.code).toBe('INVALID_ACCESS_CODE');
    const r2 = await portalLogin(app, clinic.users.receptionist.mobile, 'hospital', clinic.accessCode);
    expect(r2.res.body.code).toBe('INVALID_ACCESS_CODE');
    // A member of the clinic who types the hospital's code gets nothing from the hospital either.
    const r3 = await portalLogin(app, clinic.users.receptionist.mobile, 'hospital', hospital.accessCode);
    expect(r3.res.body).toMatchObject({ code: 'PORTAL_DENIED', message: DENIED });
    await http(app, r3.token).get('/patients').expect(403);
    const ev = await owner.accessCodeEvent.findMany({ where: { action: 'verify_failed' } });
    expect(ev.map((e) => (e.meta as any).reason)).toEqual(expect.arrayContaining(['wrong_type', 'not_a_member']));
  });

  it('7: a clinic code (or hospital code) cannot open administrator', async () => {
    await useAdminPasscodeFor(ADMIN);
    for (const accessCode of [clinic.accessCode, hospital.accessCode, clinic.accessCode.replace(/^CLN/, 'ADM')]) {
      await request(app.getHttpServer()).post('/auth/admin/passcode').send({ mobile: ADMIN, passcode: TEST_ADMIN_PASSCODE, accessCode, tokenMode: 'bearer' }).expect(401);
    }
  });

  it('8: an administrator code cannot be used as a hospital or clinic code', async () => {
    const code = (await http(app, adminTok).post('/admin/access/admin-code/rotate').expect(200)).body.code as string;
    // Even when the admin is also staff of the hospital.
    await asOwner(async (tx) => {
      const u = await tx.user.findUniqueOrThrow({ where: { mobile: `91${ADMIN}` } });
      await tx.membership.create({ data: { userId: u.id, clinicId: hospital.clinic.id, role: 'DOCTOR' } });
    });
    const first = await otpLogin(app, ADMIN, 'hospital');
    await http(app, first.token).post('/auth/mfa/verify').send({ code: await totpCode(adminSecret) }).expect(200);
    for (const portal of ['hospital', 'clinic']) {
      const r = await http(app, first.token).post('/auth/portal').send({ portal, accessCode: code }).expect(403);
      expect(r.body.code).toBe('INVALID_ACCESS_CODE');
    }
    // The admin's real hospital code still works for them as a doctor (multi-role).
    expect((await http(app, first.token).post('/auth/portal').send({ portal: 'hospital', accessCode: hospital.accessCode }).expect(200)).body)
      .toMatchObject({ role: 'DOCTOR', portal: 'hospital' });
    await owner.rateLimit.deleteMany({});
    await useAdminPasscodeFor(ADMIN);
    const r = await request(app.getHttpServer()).post('/auth/admin/passcode').send({ mobile: ADMIN, passcode: TEST_ADMIN_PASSCODE, accessCode: code, tokenMode: 'bearer' }).expect(200);
    await http(app, r.body.token).post('/auth/mfa/verify').send({ code: await totpCode(adminSecret) }).expect(200);
    adminTok = r.body.token;
  }, 120_000);

  it('9: invalid codes are rejected, and repeated wrong codes lock the account for a while', async () => {
    for (const bad of ['', 'nope', 'CLN-0000-0000-0000-0000', 'XYZ-1234-5678-9ABC-DEFG']) {
      const r = await portalLogin(app, clinic.users.nurse.mobile, 'clinic', bad || undefined);
      expect([400, 403]).toContain(r.res.status);
    }
    const first = await otpLogin(app, clinic.users.nurse.mobile, 'clinic');
    for (let i = 0; i < 5; i++) await http(app, first.token).post('/auth/portal').send({ portal: 'clinic', accessCode: 'CLN-AAAA-BBBB-CCCC-DDDD' });
    const locked = await http(app, first.token).post('/auth/portal').send({ portal: 'clinic', accessCode: clinic.accessCode }).expect(429);
    expect(locked.body.code).toBe('LOCKED'); // even the right code waits
    expect(await owner.securityEvent.count({ where: { type: 'access_code_failed' } })).toBeGreaterThan(5);
  });

  it('10: expired codes are rejected', async () => {
    const { plain, row } = await issueOrgCode(clinic.clinic.id);
    await owner.accessCode.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const r = await portalLogin(app, clinic.users.nurse.mobile, 'clinic', plain);
    expect(r.res.body.code).toBe('INVALID_ACCESS_CODE');
    expect((await owner.accessCodeEvent.findFirst({ where: { codeId: row.id, action: 'verify_failed' } }))!.meta).toMatchObject({ reason: 'expired' });
    await issueOrgCode(clinic.clinic.id);
    clinic.accessCode = accessCodeFor(clinic.clinic.id);
  });

  it('11: revoked codes are rejected, and sessions opened with them end', async () => {
    const before = await portalLogin(app, clinic.users.receptionist.mobile, 'clinic', clinic.accessCode);
    await http(app, before.token).get('/patients').expect(200);
    const row = (await owner.accessCode.findFirstOrThrow({ where: { codeHash: hashCode(normalize(clinic.accessCode, 'CLINIC')!) } }));
    await http(app, adminTok).post(`/admin/access/codes/${row.id}/revoke`).send({ reason: 'Leaked on a sticky note' }).expect(200);
    await http(app, before.token).get('/patients').expect(401);
    const r = await portalLogin(app, clinic.users.receptionist.mobile, 'clinic', clinic.accessCode);
    expect(r.res.body.code).toBe('INVALID_ACCESS_CODE');
    // Regenerating gives a new code; the old one stays dead.
    const fresh = (await http(app, adminTok).post('/admin/access/login-codes').send({ clinicId: clinic.clinic.id }).expect(200)).body;
    expect(fresh.code).toMatch(/^CLN-/);
    expect((await portalLogin(app, clinic.users.receptionist.mobile, 'clinic', fresh.code)).res.status).toBe(200);
    clinic.accessCode = fresh.code;
  });

  it('rotation: the new code works, the old one stops, sessions stay; codes are stored only as hashes', async () => {
    const ownerTok = (await portalLogin(app, clinic.users.owner.mobile, 'clinic', clinic.accessCode)).token;
    const staffTok = (await portalLogin(app, clinic.users.nurse.mobile, 'clinic', clinic.accessCode)).token;
    await http(app, ownerTok).post('/organisation/access/rotate').expect(403); // step-up first
    const r = await request(app.getHttpServer()).post('/auth/step-up/request').set('Authorization', `Bearer ${ownerTok}`).expect(200);
    await http(app, ownerTok).post('/auth/step-up/verify').send({ code: r.body.devCode }).expect(200);
    const rotated = (await http(app, ownerTok).post('/organisation/access/rotate').expect(200)).body;
    await http(app, staffTok).get('/patients').expect(200); // rotation does not sign people out
    expect((await portalLogin(app, clinic.users.nurse.mobile, 'clinic', clinic.accessCode)).res.body.code).toBe('INVALID_ACCESS_CODE');
    expect((await portalLogin(app, clinic.users.nurse.mobile, 'clinic', rotated.code)).res.status).toBe(200);
    clinic.accessCode = rotated.code;
    const all = await owner.accessCode.findMany();
    const dump = JSON.stringify(all);
    expect(dump).not.toContain(rotated.code);
    expect(dump).not.toContain(rotated.code.replace(/-/g, ''));
    const overview = (await http(app, ownerTok).get('/organisation/access').expect(200)).body;
    expect(overview.codes.find((c: any) => c.status === 'active' && c.kind === 'LOGIN')).toMatchObject({ useCount: 1, hint: `…${rotated.code.slice(-4)}` });
    expect(JSON.stringify(overview)).not.toMatch(/codeHash|code_hash/);
  });

  // ---------------------------------------------------------------- 12: nobody gives themselves a role

  it('12: unauthorized users cannot assign themselves roles', async () => {
    const rec = (await portalLogin(app, clinic.users.receptionist.mobile, 'clinic', clinic.accessCode)).token;
    await http(app, rec).get('/organisation/access').expect(403);
    await http(app, rec).post('/organisation/access/invitations').send({ role: 'DOCTOR' }).expect(403);
    await http(app, rec).post('/admin/access/memberships').send({ clinicId: hospital.clinic.id, mobile: clinic.users.receptionist.mobile, role: 'OWNER' }).expect(403);
    await http(app, rec).post('/admin/access/invitations').send({ type: 'HOSPITAL', clinicId: hospital.clinic.id, role: 'OWNER' }).expect(403);
    // An owner cannot invite another owner, or touch another organisation's codes.
    const own = (await portalLogin(app, clinic.users.owner.mobile, 'clinic', clinic.accessCode)).token;
    await http(app, own).post('/organisation/access/invitations').send({ role: 'OWNER' }).expect(400);
    const hospitalCode = await owner.accessCode.findFirstOrThrow({ where: { clinicId: hospital.clinic.id, revokedAt: null } });
    await http(app, own).post(`/organisation/access/codes/${hospitalCode.id}/revoke`).expect(404);
    // An organisation's sign-in code never makes someone a member.
    const outsider = await portalLogin(app, '9877712345', 'clinic', clinic.accessCode);
    expect(outsider.res.body).toMatchObject({ code: 'PORTAL_DENIED', message: DENIED });
    expect(await owner.membership.count({ where: { user: { mobile: '919877712345' } } })).toBe(0);
    // And nothing in the app grants platform admin.
    expect(await owner.user.count({ where: { mobile: { in: [`91${clinic.users.owner.mobile}`, '919877712345'] }, OR: [{ platformAdmin: true }, { platformRole: { not: null } }] } })).toBe(0);
  });

  it('invitations: one-time, bound to a number, and add the role without removing others', async () => {
    const own = (await portalLogin(app, clinic.users.owner.mobile, 'clinic', clinic.accessCode)).token;
    const inv = (await http(app, own).post('/organisation/access/invitations').send({ role: 'NURSE', mobile: '9877720000' }).expect(201)).body;
    expect(inv.code).toMatch(/^CLN-/);
    // Someone else cannot use it.
    expect((await portalLogin(app, '9877720001', 'clinic', inv.code)).res.body.code).toBe('PORTAL_DENIED');
    const ok = await portalLogin(app, '9877720000', 'clinic', inv.code);
    expect(ok.res.body).toMatchObject({ workspace: 'CLINIC', clinicId: clinic.clinic.id, role: 'NURSE', redeemed: true });
    // Used up: it cannot be used again, by anyone.
    expect((await portalLogin(app, '9877720000', 'clinic', inv.code)).res.body.code).toBe('INVALID_ACCESS_CODE');
    // From now on this nurse signs in with the clinic code like everyone else.
    expect((await portalLogin(app, '9877720000', 'clinic', clinic.accessCode)).res.body.role).toBe('NURSE');
  });

  // ---------------------------------------------------------------- 13: multi-role

  it('13: a multi-role account keeps every role; each portal opens only its own', async () => {
    const MOBILE = '9877730000';
    await asOwner(async (tx) => {
      const u = await tx.user.create({ data: { mobile: `91${MOBILE}`, name: 'Many Hats' } });
      await tx.membership.create({ data: { userId: u.id, clinicId: clinic.clinic.id, role: 'OWNER' } });
      await tx.membership.create({ data: { userId: u.id, clinicId: company.clinic.id, role: 'ACCOUNTANT' } });
      await tx.patient.create({ data: { clinicId: clinic.clinic.id, name: 'Many Hats', mobile: `91${MOBILE}` } });
    });
    // Hospital invitation from admin as a doctor: added, nothing else changes.
    const inv = (await http(app, adminTok).post('/admin/access/invitations').send({ type: 'HOSPITAL', clinicId: hospital.clinic.id, role: 'DOCTOR', mobile: MOBILE }).expect(201)).body;
    const h = await portalLogin(app, MOBILE, 'hospital', inv.code);
    expect(h.res.body).toMatchObject({ role: 'DOCTOR', portal: 'hospital' });
    const roles = await owner.membership.findMany({ where: { user: { mobile: `91${MOBILE}` } }, select: { clinicId: true, role: true } });
    expect(roles.map((r) => `${r.role}@${r.clinicId}`).sort()).toEqual([
      `OWNER@${clinic.clinic.id}`, `ACCOUNTANT@${company.clinic.id}`, `DOCTOR@${hospital.clinic.id}`,
    ].sort());
    // Every portal opens with its own check, and only the one asked for.
    expect((await login(app, MOBILE, 'patient')).body.workspace).toBe('PATIENT');
    expect((await portalLogin(app, MOBILE, 'client', company.accessCode)).res.body).toMatchObject({ workspace: 'CLINIC', clinicId: company.clinic.id, role: 'ACCOUNTANT' });
    expect((await portalLogin(app, MOBILE, 'clinic', clinic.accessCode)).res.body).toMatchObject({ clinicId: clinic.clinic.id, role: 'OWNER' });
    expect((await portalLogin(app, MOBILE, 'hospital', hospital.accessCode)).res.body).toMatchObject({ clinicId: hospital.clinic.id, role: 'DOCTOR' });
    // Switching from one to another: the clinic still needs its code.
    const p = await login(app, MOBILE, 'patient');
    expect((await http(app, p.token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: clinic.clinic.id }).expect(403)).body.code).toBe('ACCESS_CODE_REQUIRED');
    expect((await http(app, p.token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: company.clinic.id }).expect(403)).body.code).toBe('ACCESS_CODE_REQUIRED');
    await http(app, p.token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: company.clinic.id, accessCode: company.accessCode }).expect(200);
  });

  // ---------------------------------------------------------------- 14–16: direct access, logout

  it('14: direct calls cannot skip the checks', async () => {
    // Signed in by OTP only: no hospital or clinic data.
    const otp = await otpLogin(app, hospital.users.doctor.mobile, 'hospital');
    for (const url of ['/patients', '/today', '/client', '/organisation/access', '/admin/access/codes', '/admin/clinics']) {
      const r = await http(app, otp.token).get(url);
      expect([401, 403, 404]).toContain(r.status);
      expect(r.status).not.toBe(200);
    }
    // A clinic session from before access codes (none checked) must sign in again.
    const ok = await portalLogin(app, hospital.users.doctor.mobile, 'hospital', hospital.accessCode);
    await owner.session.updateMany({ where: { userId: hospital.users.doctor.id }, data: { accessVerifiedAt: null, accessCodeId: null } });
    const stale = await http(app, ok.token).get('/patients').expect(401);
    expect(stale.body.code).toBe('ACCESS_CODE_REQUIRED');
    // An admin session that never checked the administrator code is refused admin data.
    await owner.session.updateMany({ where: { user: { mobile: `91${ADMIN}` }, workspace: 'ADMIN' }, data: { accessVerifiedAt: null } });
    expect((await http(app, adminTok).get('/admin/access/codes').expect(403)).body.code).toBe('ADMIN_ACCESS_CODE_REQUIRED');
    await owner.session.updateMany({ where: { user: { mobile: `91${ADMIN}` }, workspace: 'ADMIN' }, data: { accessVerifiedAt: new Date() } });
  });

  it('15: logout ends the session at once', async () => {
    const s = await portalLogin(app, clinic.users.nurse.mobile, 'clinic', clinic.accessCode);
    await http(app, s.token).post('/auth/logout').expect(200);
    await http(app, s.token).get('/auth/me').expect(401);
    await http(app, s.token).get('/patients').expect(401);
  });

  // ---------------------------------------------------------------- access management

  it('admin access management: invite a new hospital owner, who gets the hospital code once; history and status are shown', async () => {
    const inv = (await http(app, adminTok).post('/admin/access/invitations').send({
      type: 'HOSPITAL', organisation: { name: 'Riverside Hospital', city: 'Surat' }, role: 'OWNER', mobile: '9877740000', days: 3,
    }).expect(201)).body;
    expect(inv).toMatchObject({ type: 'HOSPITAL', kind: 'INVITE', status: 'active', inviteRole: 'OWNER' });
    const org = await owner.clinic.findUniqueOrThrow({ where: { id: inv.clinicId } });
    expect(org).toMatchObject({ facilityType: 'hospital', name: 'Riverside Hospital' });
    // A clinic invitation cannot be made for a hospital.
    await http(app, adminTok).post('/admin/access/invitations').send({ type: 'CLINIC', clinicId: org.id, role: 'DOCTOR' }).expect(400);
    // The owner joins; the hospital's own sign-in code is made and shown to them once.
    const joined = await portalLogin(app, '9877740000', 'hospital', inv.code);
    expect(joined.res.body).toMatchObject({ role: 'OWNER', redeemed: true, accessCode: { type: 'HOSPITAL' } });
    const loginCode = joined.res.body.accessCode.code as string;
    expect((await portalLogin(app, '9877740000', 'hospital', loginCode)).res.body.role).toBe('OWNER');
    // Admin sees statuses, organisations and history, never a code or its hash.
    const list = (await http(app, adminTok).get(`/admin/access/codes?clinicId=${org.id}`).expect(200)).body;
    expect(list.map((c: any) => `${c.kind}:${c.status}`).sort()).toEqual(['INVITE:used', 'LOGIN:active']);
    expect(JSON.stringify(list)).not.toContain(loginCode);
    const orgs = (await http(app, adminTok).get('/admin/access/organisations?q=Riverside').expect(200)).body;
    expect(orgs[0]).toMatchObject({ portal: 'hospital', hasLoginCode: true });
    const hist = (await http(app, adminTok).get(`/admin/access/history?clinicId=${org.id}`).expect(200)).body;
    expect(hist.map((h: any) => h.action)).toEqual(expect.arrayContaining(['created', 'redeemed', 'used']));
    // Membership assignment by admin keeps the person's other roles.
    await http(app, adminTok).post('/admin/access/memberships').send({ clinicId: clinic.clinic.id, mobile: '9877740000', role: 'DOCTOR' }).expect(201);
    expect(await owner.membership.count({ where: { user: { mobile: '919877740000' } } })).toBe(2);
    expect(await owner.platformAuditLog.count({ where: { action: { in: ['access_invite_created', 'membership_assigned', 'access_code_revoked'] } } })).toBeGreaterThanOrEqual(3);
  });

  it('a new clinic or client business made at sign-up gets its own code, shown once; a business that becomes a clinic gets a clinic code', async () => {
    const { token } = await login(app, '9877750000');
    const made = await http(app, token).post('/auth/clinics').send({ clinicName: 'Bright Eyes', ownerName: 'Dr Bright', specialty: 'eye' }).expect(201);
    expect(made.body.accessCode).toMatchObject({ type: 'CLINIC', code: expect.stringMatching(/^CLN-/) });
    await http(app, made.body.token).get('/patients').expect(200);
    expect((await portalLogin(app, '9877750000', 'clinic', made.body.accessCode.code)).res.status).toBe(200);
    const biz = await http(app, (await login(app, '9877750001')).token).post('/auth/clinics').send({ clinicName: 'Fit Gym', ownerName: 'Coach', specialty: 'gym' }).expect(201);
    expect(biz.body.accessCode).toMatchObject({ type: 'CLIENT', code: expect.stringMatching(/^CLT-/) });
    expect((await portalLogin(app, '9877750001', 'client', biz.body.accessCode.code)).res.status).toBe(200);
    const changed = await http(app, biz.body.token).patch('/clinic').send({ specialty: 'physiotherapy' }).expect(200);
    expect(changed.body.accessCode.code).toMatch(/^CLN-/);
    await http(app, biz.body.token).get('/patients').expect(200); // not locked out
    // The old client code stopped working; the new clinic code opens the Clinic portal.
    expect((await portalLogin(app, '9877750001', 'client', biz.body.accessCode.code)).res.status).toBe(403);
    expect((await portalLogin(app, '9877750001', 'clinic', changed.body.accessCode.code)).res.status).toBe(200);
    // A save that does not change the kind of business issues nothing new.
    expect((await http(app, biz.body.token).patch('/clinic').send({ city: 'Surat' }).expect(200)).body.accessCode).toBeUndefined();
  });

  it('admin code: individually assigned, rotated by its own admin, bootstrap closed once issued', async () => {
    const svc = new AdminService(app.get(PrismaService));
    expect(svc).toBeTruthy();
    const mine = (await http(app, adminTok).get('/admin/access/codes?type=ADMIN').expect(200)).body;
    expect(mine.filter((c: any) => c.status === 'active')).toHaveLength(1);
    await http(app, adminTok).post('/auth/admin/access-code/bootstrap').expect(403);
  });

  it('admin can give every organisation without a code its own code in one step', async () => {
    const lone = await asOwner((tx) => tx.clinic.create({ data: { name: 'Old Firm', specialty: 'software' } }));
    const before = (await http(app, adminTok).get('/admin/access/organisations').expect(200)).body;
    expect(before.find((o: any) => o.id === lone.id)).toMatchObject({ portal: 'client', hasLoginCode: false });
    const r = await http(app, adminTok).post('/admin/access/login-codes/missing').send({}).expect(200);
    const mine = r.body.issued.find((i: any) => i.clinicId === lone.id);
    expect(mine).toMatchObject({ portal: 'client', type: 'CLIENT', code: expect.stringMatching(/^CLT-/) });
    // Organisations that already had a code are not touched.
    expect(r.body.issued.find((i: any) => i.clinicId === hospital.clinic.id)).toBeUndefined();
    const stored = await owner.accessCode.findFirstOrThrow({ where: { clinicId: lone.id } });
    expect(stored.codeHash).toBe(hashCode(normalize(mine.code, 'CLIENT')!));
    expect(JSON.stringify(stored)).not.toContain(mine.code.slice(4));
    // Running it again issues nothing new.
    expect((await http(app, adminTok).post('/admin/access/login-codes/missing').send({}).expect(200)).body.issued.find((i: any) => i.clinicId === lone.id)).toBeUndefined();
    const support = (await adminLogin(app, '9877700009', 'SUPPORT')).token;
    await http(app, support).post('/admin/access/login-codes/missing').send({}).expect(403);
    await useAdminPasscodeFor(ADMIN);
  });
});
