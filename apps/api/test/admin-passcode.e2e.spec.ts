import type { INestApplication } from '@nestjs/common';
import { randomBytes, scryptSync } from 'node:crypto';
import request from 'supertest';
import { hashPasscode, verifyPasscode } from '../src/auth/admin-passcode';
import { checkProductionSettings } from '../src/config/production-check';
import { bootApp, http, login, owner, resetDb, totpCode } from './helpers';

const MOBILE = '9811100001';
const PASS = 'correct horse battery';

describe('platform admin passcode sign-in', () => {
  let app: INestApplication;
  const post = (body: Record<string, unknown>) => request(app.getHttpServer()).post('/auth/admin/passcode').send({ tokenMode: 'bearer', ...body });

  beforeAll(async () => {
    await resetDb();
    ({ app } = await bootApp());
  });
  afterEach(async () => {
    await owner.rateLimit.deleteMany({});
  });
  afterAll(async () => {
    delete process.env.ADMIN_PASSCODE_HASH;
    delete process.env.ADMIN_PASSCODE_MOBILE;
    await app.close();
    await owner.$disconnect();
  });

  it('hashes with Argon2id and a salt', async () => {
    const a = await hashPasscode(PASS);
    expect(a).toMatch(/^argon2id:19456:3:1:/);
    expect(a).not.toContain(PASS);
    expect(await hashPasscode(PASS)).not.toBe(a);
    expect(await verifyPasscode(PASS, a)).toBe(true);
    expect(await verifyPasscode('wrong', a)).toBe(false);
    expect(await verifyPasscode(PASS, 'garbage')).toBe(false);
    // Settings too weak to be safe are refused even if they match.
    expect(await verifyPasscode(PASS, a.replace('argon2id:19456:3', 'argon2id:8:1'))).toBe(false);
  });

  it('a passcode hashed before Argon2id still signs in, and the server suggests replacing it', async () => {
    const salt = randomBytes(16);
    const old = ['scrypt', 32768, 8, 1, salt.toString('base64'), scryptSync(PASS, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 1 << 27 }).toString('base64')].join(':');
    process.env.ADMIN_PASSCODE_HASH = old;
    process.env.ADMIN_PASSCODE_MOBILE = MOBILE;
    await post({ mobile: MOBILE, passcode: 'wrong' }).expect(401);
    await post({ mobile: MOBILE, passcode: PASS }).expect(200);
    delete process.env.ADMIN_PASSCODE_HASH;
    delete process.env.ADMIN_PASSCODE_MOBILE;
    await resetDb();
    const warn = (hash: string) => checkProductionSettings({ NODE_ENV: 'production', ADMIN_PASSCODE_HASH: hash }).warnings.filter((w) => /ADMIN_PASSCODE_HASH/.test(w)).length;
    expect(warn(old)).toBe(1);
    expect(warn(await hashPasscode(PASS))).toBe(0);
  });

  it('is off unless the server has a hash and a number', async () => {
    await post({ mobile: MOBILE, passcode: PASS }).expect(401);
    expect(await owner.user.count({ where: { mobile: `91${MOBILE}` } })).toBe(0);
  });

  it('first sign-in grants admin, needs the authenticator, and sets it up from the web', async () => {
    process.env.ADMIN_PASSCODE_HASH = await hashPasscode(PASS);
    process.env.ADMIN_PASSCODE_MOBILE = MOBILE;
    const r = await post({ mobile: MOBILE, passcode: PASS }).expect(200);
    expect(r.body).toMatchObject({ workspace: 'ADMIN', mfaEnrolmentRequired: true });
    const tok = r.body.token as string;
    // No admin data before the authenticator is set up.
    const blocked = await http(app, tok).get('/admin/clinics').expect(403);
    expect(blocked.body.code).toBe('MFA_ENROLMENT_REQUIRED');
    const setup = await http(app, tok).post('/auth/mfa/setup').expect(200);
    await http(app, tok).post('/auth/mfa/enable').send({ code: await totpCode(setup.body.secret) }).expect(200);
    // Then the administrator access code is issued, once (deployment bootstrap), and admin opens.
    expect((await http(app, tok).get('/admin/clinics').expect(403)).body.code).toBe('ADMIN_ACCESS_CODE_REQUIRED');
    const issued = await http(app, tok).post('/auth/admin/access-code/bootstrap').expect(200);
    expect(issued.body.code).toMatch(/^ADM(-[0-9A-Z]{4}){4}$/);
    await http(app, tok).get('/admin/clinics').expect(200);
    const user = await owner.user.findUniqueOrThrow({ where: { mobile: `91${MOBILE}` } });
    expect(user.platformRole).toBe('SUPER');
    expect(await owner.platformAuditLog.count({ where: { userId: user.id, action: 'grant_admin' } })).toBe(1);

    // Next time the authenticator is asked for, and cannot be replaced from the web.
    // The passcode alone no longer opens admin; with the administrator code it does.
    const noCode = await post({ mobile: MOBILE, passcode: PASS }).expect(401);
    expect(noCode.body.message).toBe('Wrong number, passcode or administrator access code.');
    const again = await post({ mobile: MOBILE, passcode: PASS, accessCode: issued.body.code }).expect(200);
    expect(again.body).toMatchObject({ mfaRequired: true, mfaEnrolmentRequired: false });
    const t2 = again.body.token as string;
    await http(app, t2).get('/admin/clinics').expect(401);
    await http(app, t2).post('/auth/mfa/verify').send({ code: await totpCode(setup.body.secret) }).expect(200);
    await http(app, t2).get('/admin/clinics').expect(200);
    await http(app, t2).post('/auth/mfa/setup').expect(400);
  });

  it('refuses a wrong passcode or another number, and locks after five tries', async () => {
    process.env.ADMIN_PASSCODE_HASH = await hashPasscode(PASS);
    process.env.ADMIN_PASSCODE_MOBILE = MOBILE;
    await post({ mobile: '9811100002', passcode: PASS }).expect(401);
    for (let i = 0; i < 4; i++) await post({ mobile: MOBILE, passcode: `nope ${i}` }).expect(401);
    const locked = await post({ mobile: MOBILE, passcode: PASS }).expect(429);
    expect(locked.body.code).toBe('LOCKED');
    const fails = await owner.securityEvent.findMany({ where: { type: 'login_failed' } });
    expect(fails.length).toBeGreaterThanOrEqual(5);
    for (const f of fails) expect(JSON.stringify(f)).not.toContain('nope');
    expect(await owner.user.count({ where: { mobile: '919811100002', platformAdmin: true } })).toBe(0);
  });

  it('an admin who signed in by SMS code still cannot set up an authenticator from the web', async () => {
    process.env.ADMIN_PASSCODE_HASH = await hashPasscode(PASS);
    process.env.ADMIN_PASSCODE_MOBILE = MOBILE;
    await owner.user.create({ data: { mobile: '919811100003', platformAdmin: true, platformRole: 'SUPER' } });
    const { token } = await login(app, '9811100003', 'admin');
    const u = await owner.user.findUniqueOrThrow({ where: { mobile: '919811100003' } });
    await owner.session.updateMany({ where: { userId: u.id }, data: { stepUpAt: new Date() } });
    const r = await http(app, token).post('/auth/mfa/setup').expect(403);
    expect(r.body.message).toMatch(/from the server/);
  });
});
