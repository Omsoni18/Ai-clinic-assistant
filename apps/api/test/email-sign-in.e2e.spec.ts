import type { INestApplication } from '@nestjs/common';
import { AuthService } from '../src/auth/auth.service';
import { AdminService } from '../src/admin/admin.service';
import { PrismaService } from '../src/db/prisma.service';
import { GmailScriptSender, MissingEmailSender, createEmailSender, isAppsScriptUrl, maskEmail, parseFrom, type EmailCodeSender } from '../src/email/email-sender';
import { bootApp, http, login, owner, resetDb, seedClinic } from './helpers';

/** Captures emailed codes instead of sending them. */
class FakeEmail implements EmailCodeSender {
  readonly configured = true;
  sent: { to: string; code: string }[] = [];
  async send(to: string, code: string) { this.sent.push({ to, code }); }
  last() { return this.sent[this.sent.length - 1]; }
}

describe('sign-in codes by email (until SMS is set up)', () => {
  let app: INestApplication;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let auth: AuthService;
  let mail: FakeEmail;
  let ownerToken: string;
  const devMode = process.env.OTP_DEV_MODE;

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Mail Clinic', '93300');
    ({ app } = await bootApp());
    auth = app.get(AuthService);
    // The owner signs in by SMS before codes switch to email.
    ownerToken = (await login(app, c.users.owner.mobile, 'clinic')).token;
    mail = new FakeEmail();
    auth.emailSender = mail;
    process.env.OTP_DEV_MODE = 'false'; // codes really go out (to the fake), not on screen
  });
  afterAll(async () => {
    process.env.OTP_DEV_MODE = devMode;
    await app.close();
    await owner.$disconnect();
  });

  const request = (mobile: string, email?: string) => http(app).post('/auth/otp/request').send({ mobile, register: true, ...(email ? { email } : {}) });
  const verify = (mobile: string, code: string) => http(app).post('/auth/otp/verify').send({ mobile, code, register: true, tokenMode: 'bearer' });

  it('helpers: sender address and masked email', () => {
    expect(parseFrom('AI Clinic <codes@example.in>')).toEqual({ name: 'AI Clinic', email: 'codes@example.in' });
    expect(parseFrom('codes@example.in')).toEqual({ name: 'AI Clinic Assistant', email: 'codes@example.in' });
    expect(parseFrom('not an address')).toBeNull();
    expect(maskEmail('om@example.com')).toBe('o•••@example.com');
  });

  it('gmail: posts only the secret, address and code to the Apps Script, and fails safely', async () => {
    const URL_OK = 'https://script.google.com/macros/s/AKfycbx_example-ID_123/exec';
    expect(isAppsScriptUrl(URL_OK)).toBe(true);
    for (const bad of ['http://script.google.com/macros/s/AKfycbx_example-ID_123/exec', 'https://evil.example/macros/s/AKfycbx_example-ID_123/exec',
      'https://script.google.com/macros/s/AKfycbx_example-ID_123/dev', `${URL_OK}?x=1`, 'not a url']) expect(isAppsScriptUrl(bad)).toBe(false);

    const calls: { url: string; init: RequestInit }[] = [];
    const reply = (status: number, body: unknown) => async (url: any, init: any) => {
      calls.push({ url, init });
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    };
    const secret = 'x'.repeat(32);
    await new GmailScriptSender(URL_OK, secret, 'AI Clinic', reply(200, { ok: true }) as typeof fetch).send('om@example.com', '123456');
    expect(calls[0].url).toBe(URL_OK);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ secret, to: 'om@example.com', code: '123456', name: 'AI Clinic' });
    await expect(new GmailScriptSender(URL_OK, secret, 'A', reply(200, { ok: false, error: 'forbidden' }) as typeof fetch).send('om@example.com', '123456')).rejects.toMatchObject({ status: 503 });
    await expect(new GmailScriptSender(URL_OK, secret, 'A', reply(200, '<html>Sign in</html>') as typeof fetch).send('om@example.com', '123456')).rejects.toMatchObject({ status: 503 });
    await expect(new GmailScriptSender(URL_OK, secret, 'A', (async () => { throw new TypeError('fetch failed'); }) as typeof fetch).send('om@example.com', '123456')).rejects.toMatchObject({ status: 503 });

    const saved = { ...process.env };
    try {
      Object.assign(process.env, { EMAIL_PROVIDER: 'gmail', EMAIL_SCRIPT_URL: URL_OK, EMAIL_API_KEY: secret, EMAIL_FROM: 'AI Clinic Assistant' });
      expect(createEmailSender()).toBeInstanceOf(GmailScriptSender);
      process.env.EMAIL_API_KEY = 'short';
      expect(createEmailSender().configured).toBe(false);
      Object.assign(process.env, { EMAIL_API_KEY: secret, EMAIL_SCRIPT_URL: 'https://evil.example/exec' });
      expect(createEmailSender().configured).toBe(false);
    } finally {
      for (const k of ['EMAIL_PROVIDER', 'EMAIL_SCRIPT_URL', 'EMAIL_API_KEY', 'EMAIL_FROM']) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; }
    }
  });

  it('uses email only while no SMS provider is set, and refuses when neither is', async () => {
    expect(auth.codeChannel()).toBe('email');
    auth.emailSender = new MissingEmailSender();
    expect(auth.codeChannel()).toBe('sms');
    expect((await request('9333000001', 'x@example.com')).status).toBe(503);
    auth.emailSender = mail;
  });

  it('a new number gives its email, gets the code there, and the account is created with it', async () => {
    const mobile = '9333000002';
    expect((await request(mobile).expect(400)).body.code).toBe('EMAIL_REQUIRED');
    const r = await request(mobile, ' New.Person@Example.com ').expect(200);
    expect(r.body).toMatchObject({ channel: 'email', sentTo: 'n•••@example.com' });
    expect(r.body.devCode).toBeUndefined();
    expect(mail.last().to).toBe('new.person@example.com');
    await verify(mobile, '000000').expect(400);
    const v = await verify(mobile, mail.last().code).expect(200);
    expect(v.body.token).toBeTruthy();
    const u = await owner.user.findUniqueOrThrow({ where: { mobile: `91${mobile}` } });
    expect(u).toMatchObject({ email: 'new.person@example.com', mobileVerifiedAt: null });
    expect(u.emailVerifiedAt).not.toBeNull();
    const me = await http(app, v.body.token).get('/auth/me').expect(200);
    expect(me.body.user.email).toBe('new.person@example.com');
    expect(me.body.codeChannel).toBe('email');
  });

  it('logging in with a number nobody registered is refused before any code is sent', async () => {
    const before = mail.sent.length;
    const r = await http(app).post('/auth/otp/request').send({ mobile: '9333000098', email: 'someone.new@example.com' }).expect(403);
    expect(r.body.code).toBe('NOT_REGISTERED');
    expect(mail.sent.length).toBe(before);
  });

  it('an existing account always gets codes at its own email, whatever is typed', async () => {
    const mobile = '9333000002';
    await request(mobile, 'attacker@evil.test').expect(200);
    expect(mail.last().to).toBe('new.person@example.com');
  });

  it('an email already used by another account cannot open a new one', async () => {
    expect((await request('9333000003', 'new.person@example.com').expect(400)).body.code).toBe('EMAIL_IN_USE');
  });

  it('an existing account with no email cannot sign in by email until its owner adds one', async () => {
    const r = await request(c.users.receptionist.mobile, 'someone@example.com').expect(403);
    expect(r.body.code).toBe('EMAIL_NOT_SET');
    // Nobody can attach an email to it by signing in.
    expect(await owner.user.findUniqueOrThrow({ where: { mobile: `91${c.users.receptionist.mobile}` } })).toMatchObject({ email: null });
  });

  it('the owner adds a staff email once, cannot move an existing one, and the staff member signs in with it', async () => {
    const staff = await http(app, ownerToken).get('/clinic/staff').expect(200);
    const rec = staff.body.find((m: any) => m.role === 'RECEPTIONIST');
    await http(app, ownerToken).put(`/clinic/staff/${rec.id}/email`).send({ email: 'new.person@example.com' }).expect(409); // someone else's
    await http(app, ownerToken).put(`/clinic/staff/${rec.id}/email`).send({ email: 'Reception@Mail.test' }).expect(200);
    await http(app, ownerToken).put(`/clinic/staff/${rec.id}/email`).send({ email: 'other@mail.test' }).expect(409); // already set
    expect((await http(app, ownerToken).get('/clinic/staff').expect(200)).body.find((m: any) => m.id === rec.id).user.email).toBe('reception@mail.test');
    await request(c.users.receptionist.mobile).expect(200);
    expect(mail.last().to).toBe('reception@mail.test');
    await verify(c.users.receptionist.mobile, mail.last().code).expect(200);
    // New staff can be added with their email.
    await http(app, ownerToken).post('/clinic/staff').send({ mobile: '9333000010', name: 'New Nurse', role: 'NURSE', email: 'nurse@mail.test' }).expect(201);
    expect(await owner.user.findUniqueOrThrow({ where: { mobile: '919333000010' } })).toMatchObject({ email: 'nurse@mail.test' });
  });

  it('changing your own email needs a code sent to the new address, and a fresh check if you already had one', async () => {
    const mobile = '9333000002';
    await request(mobile).expect(200);
    const token = (await verify(mobile, mail.last().code).expect(200)).body.token;
    expect((await http(app, token).post('/auth/email/request').send({ email: 'changed@example.com' }).expect(403)).body.code).toBe('STEP_UP_REQUIRED');
    await http(app, token).post('/auth/step-up/request').expect(200);
    expect(mail.last().to).toBe('new.person@example.com'); // the check goes to the current email
    await http(app, token).post('/auth/step-up/verify').send({ code: mail.last().code }).expect(200);
    await http(app, token).post('/auth/email/request').send({ email: 'reception@mail.test' }).expect(400); // taken
    await http(app, token).post('/auth/email/request').send({ email: 'Changed@Example.com' }).expect(200);
    expect(mail.last().to).toBe('changed@example.com');
    await http(app, token).post('/auth/email/verify').send({ code: mail.last().code }).expect(200);
    expect((await http(app, token).get('/auth/me').expect(200)).body.user.email).toBe('changed@example.com');
  });

  it('an email-only account sees patient records only with the date of birth on file, and no clinic names before that', async () => {
    const patientMobile = '9330011111'; // Amit Joshi at Mail Clinic, no date of birth on file
    await request(patientMobile, 'amit@example.com').expect(200);
    const token = (await verify(patientMobile, mail.last().code).expect(200)).body.token;
    const r = await http(app, token).post('/auth/workspace').send({ kind: 'PATIENT' });
    const pt = r.status === 200 ? r.body.token ?? token : token;
    expect((await http(app, pt).get('/portal/links').expect(200)).body.available).toEqual([]);
    expect((await http(app, pt).post(`/portal/links/${c.clinic.id}`).send({ consent: true }).expect(403)).body.code).toBe('MOBILE_NOT_VERIFIED');

    await owner.patient.updateMany({ where: { mobile: `91${patientMobile}` }, data: { dob: new Date('1990-05-01') } });
    const links = (await http(app, pt).get('/portal/links').expect(200)).body.available;
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ clinicId: c.clinic.id, name: null, city: null, needsDob: true });
    await http(app, pt).post(`/portal/links/${c.clinic.id}`).send({ consent: true, dob: '1991-01-01' }).expect(400);
    const ok = await http(app, pt).post(`/portal/links/${c.clinic.id}`).send({ consent: true, dob: '1990-05-01' }).expect(200);
    expect(ok.body.method).toBe('email+dob');
  });

  it('platform admin can set the email of someone who cannot sign in, and replacing one signs them out', async () => {
    const admin = new AdminService(app.get(PrismaService));
    const actor = { userId: c.users.owner.id, ip: '127.0.0.1' };
    await expect(admin.setUserEmail(actor, '919333000002', 'reception@mail.test', 'support ticket 1')).rejects.toThrow(/another account/);
    const created = await admin.setUserEmail(actor, '919333000020', 'fresh@mail.test', 'new clinic owner');
    expect(created).toMatchObject({ created: true, replaced: false });
    const replaced = await admin.setUserEmail(actor, `91${c.users.receptionist.mobile}`, 'reception2@mail.test', 'lost access to old email');
    expect(replaced).toMatchObject({ created: false, replaced: true });
    expect(replaced.signedOut).toBeGreaterThan(0);
    await request(c.users.receptionist.mobile).expect(200);
    expect(mail.last().to).toBe('reception2@mail.test');
  });
});
