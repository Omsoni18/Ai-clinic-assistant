import type { INestApplication } from '@nestjs/common';
import { AccessCodesService } from '../src/access-codes/access-codes.service';
import { bootApp, http, owner, resetDb, seedClinic } from './helpers';

/** Register makes the account and gives the access code; Log in only opens accounts that exist. */
describe('register first, then log in', () => {
  let app: INestApplication;
  let c: Awaited<ReturnType<typeof seedClinic>>;

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Register Clinic', '93600');
    ({ app } = await bootApp());
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  const ask = async (mobile: string, register?: boolean) => (await http(app).post('/auth/otp/request').send({ mobile, register }).expect(200)).body.devCode as string;
  const verify = (mobile: string, code: string, extra: object = {}) => http(app).post('/auth/otp/verify').send({ mobile, code, tokenMode: 'bearer', ...extra });
  const accounts = (mobile: string) => owner.user.count({ where: { mobile: `91${mobile}` } });

  it('a number that never registered cannot log in, and no account is made', async () => {
    for (const portal of ['patient', 'client', 'hospital', 'clinic']) {
      const r = await verify('9361000001', await ask('9361000001'), { portal }).expect(403);
      expect(r.body.code).toBe('NOT_REGISTERED');
      expect(r.body.token).toBeUndefined();
    }
    expect(await accounts('9361000001')).toBe(0);
  });

  it('a wrong code says nothing about whether the number is registered', async () => {
    await ask('9361000001');
    expect((await verify('9361000001', '000000').expect(400)).body.code).toBe('INVALID_OTP');
  });

  it('a patient a clinic wrote down has no login until they register', async () => {
    const amit = '9360011111';
    expect((await verify(amit, await ask(amit), { portal: 'patient' }).expect(403)).body.code).toBe('NOT_REGISTERED');
  });

  it('the code refused at login still registers the number once, and later logins work', async () => {
    const mobile = '9361000002';
    const code = await ask(mobile);
    await verify(mobile, code, { portal: 'patient' }).expect(403);
    const r = await verify(mobile, code, { portal: 'patient', register: true }).expect(200);
    expect(r.body).toMatchObject({ registered: true, workspace: 'PATIENT' });
    await verify(mobile, code, { portal: 'patient', register: true }).expect(400); // used up
    const back = await verify(mobile, await ask(mobile), { portal: 'patient' }).expect(200);
    expect(back.body).toMatchObject({ registered: false, workspace: 'PATIENT' });
    // Registering again opens the same account; it never makes a second one.
    expect((await verify(mobile, await ask(mobile, true), { portal: 'patient', register: true }).expect(200)).body.registered).toBe(false);
    expect(await accounts(mobile)).toBe(1);
  });

  it.each([
    ['hospital', 'multispeciality', 'HSP-', '9361000003'],
    ['clinic', 'dental', 'CLN-', '9361000004'],
    ['client', 'software', 'CLT-', '9361000005'],
  ])('registering a %s gives its code, which login then asks for', async (portal, specialty, prefix, mobile) => {
    const reg = await verify(mobile, await ask(mobile, true), { portal, register: true }).expect(200);
    const made = await http(app, reg.body.token).post('/auth/clinics').send({ clinicName: `New ${portal}`, ownerName: 'First Owner', specialty, portal }).expect(201);
    const accessCode = made.body.accessCode.code as string;
    expect(accessCode.startsWith(prefix)).toBe(true);

    const back = await verify(mobile, await ask(mobile), { portal }).expect(200);
    expect(back.body).toMatchObject({ workspace: null, accessCodeRequired: true });
    await http(app, back.body.token).post('/auth/portal').send({ portal }).expect(400);
    const open = await http(app, back.body.token).post('/auth/portal').send({ portal, accessCode }).expect(200);
    expect(open.body).toMatchObject({ workspace: 'CLINIC', role: 'OWNER', portal });
  });

  it('a kind of organisation cannot be registered under the wrong portal', async () => {
    const { token } = (await verify('9361000006', await ask('9361000006', true), { register: true }).expect(200)).body;
    for (const [portal, specialty] of [['hospital', 'ca'], ['clinic', 'gym'], ['client', 'dental']]) {
      const r = await http(app, token).post('/auth/clinics').send({ clinicName: 'Mismatch', ownerName: 'Someone', specialty, portal }).expect(400);
      expect(r.body.code).toBe('WRONG_KIND');
    }
  });

  it('a first owner registers with an invitation, is given the sign-in code, and logs in with it', async () => {
    const mobile = '9361000007';
    const codes = app.get(AccessCodesService);
    const invite = await codes.createInvite({ userId: null }, { clinicId: c.clinic.id, role: 'OWNER', mobile: `91${mobile}` });
    await owner.accessCode.updateMany({ where: { clinicId: c.clinic.id, kind: 'LOGIN' }, data: { revokedAt: new Date(), revokedReason: 'revoked' } });
    // Login alone does not get them in, and does not use the invitation up.
    await verify(mobile, await ask(mobile), { portal: 'clinic' }).expect(403);
    const reg = await verify(mobile, await ask(mobile, true), { portal: 'clinic', register: true }).expect(200);
    const joined = await http(app, reg.body.token).post('/auth/portal').send({ portal: 'clinic', accessCode: invite.code }).expect(200);
    expect(joined.body).toMatchObject({ role: 'OWNER', redeemed: true });
    const accessCode = joined.body.accessCode.code as string;
    const back = await verify(mobile, await ask(mobile), { portal: 'clinic' }).expect(200);
    await http(app, back.body.token).post('/auth/portal').send({ portal: 'clinic', accessCode: invite.code }).expect(403); // one use
    await http(app, back.body.token).post('/auth/portal').send({ portal: 'clinic', accessCode }).expect(200);
  });
});
