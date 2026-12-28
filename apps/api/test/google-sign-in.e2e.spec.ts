import type { INestApplication } from '@nestjs/common';
import { createHash } from 'crypto';
import request from 'supertest';
import { GoogleAuthService } from '../src/auth/google';
import { bootApp, http, owner, resetDb, seedClinic } from './helpers';

const CLIENT_ID = 'test-client.apps.googleusercontent.com';

/** An ID token as Google's token endpoint returns it (the signature part is not used: see google.ts). */
const idToken = (claims: Record<string, unknown>) =>
  ['{"alg":"RS256"}', JSON.stringify(claims), 'sig'].map((p, i) => (i < 2 ? Buffer.from(p).toString('base64url') : p)).join('.');

describe('sign in with Google', () => {
  let app: INestApplication;
  let c: Awaited<ReturnType<typeof seedClinic>>;
  let google: GoogleAuthService;
  let tokenCalls: URLSearchParams[] = [];
  let claims: (nonce: string) => Record<string, unknown>;

  beforeAll(async () => {
    process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret-value';
    await resetDb();
    c = await seedClinic('Google Clinic', '93400');
    ({ app } = await bootApp());
    google = app.get(GoogleAuthService);
  });
  afterAll(async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    await app.close();
    await owner.$disconnect();
  });

  /** Runs start → (Google) → verify, with Google's token endpoint replaced by a fake. */
  async function signIn(email: string, opts: { portal?: string; login?: boolean; claims?: Record<string, unknown>; state?: string; noCookie?: boolean } = {}) {
    const agent = request.agent(app.getHttpServer());
    const start = await agent.post('/auth/google/start').send({ portal: opts.portal, register: !opts.login }).expect(200);
    const url = new URL(start.body.url);
    const nonce = url.searchParams.get('nonce')!;
    const state = url.searchParams.get('state')!;
    google.fetchFn = (async (_u: string, init: RequestInit) => {
      tokenCalls.push(new URLSearchParams(String(init.body)));
      return new Response(JSON.stringify({ id_token: idToken({ iss: 'https://accounts.google.com', aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 600, nonce, email, email_verified: true, ...opts.claims }) }), { status: 200 });
    }) as never;
    const req = opts.noCookie ? http(app).post('/auth/google/verify') : agent.post('/auth/google/verify');
    const res = await req.send({ code: 'google-auth-code-123', state: opts.state ?? state, tokenMode: 'bearer' });
    return { start, url, res, agent };
  }

  it('is offered on the sign-in page when configured', async () => {
    expect((await http(app).get('/auth/options').expect(200)).body.google).toBe(true);
  });

  it('sends people to Google with state, nonce and a PKCE challenge, keeping the secrets in an HttpOnly cookie', async () => {
    tokenCalls = [];
    const { start, url } = await signIn('nobody-yet@gmail.com');
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: CLIENT_ID, redirect_uri: 'https://app.example.test/login/google', response_type: 'code', scope: 'openid email', code_challenge_method: 'S256',
    });
    const cookie = String(start.headers['set-cookie']);
    expect(cookie).toMatch(/cs_google=.*HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    // The verifier sent to Google matches the challenge in the URL; the client secret goes only server to server.
    const sent = tokenCalls[0];
    expect(createHash('sha256').update(sent.get('code_verifier')!).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
    expect(sent.get('client_secret')).toBe('test-secret-value');
    expect(url.searchParams.get('client_secret')).toBeNull();
  });

  it('refuses a wrong state, a missing cookie, and any ID token that fails a check', async () => {
    expect((await signIn('a@gmail.com', { state: 'x'.repeat(32) })).res.status).toBe(400);
    expect((await signIn('a@gmail.com', { noCookie: true })).res.status).toBe(400);
    for (const bad of [{ aud: 'someone-else' }, { nonce: 'replayed-nonce' }, { email_verified: false }, { exp: 1 }, { iss: 'https://evil.test' }]) {
      expect((await signIn('a@gmail.com', { claims: bad })).res.status).toBe(400);
    }
  });

  it('a Google email with no account asks for the mobile once, and never takes over an existing number', async () => {
    const first = await signIn('New.Patient@Gmail.com');
    expect(first.res.status).toBe(409);
    expect(first.res.body).toMatchObject({ code: 'MOBILE_REQUIRED', email: 'new.patient@gmail.com' });
    const ticket = first.res.body.ticket as string;
    // A number that already has an account is refused.
    expect((await http(app).post('/auth/google/verify').send({ ticket, mobile: c.users.receptionist.mobile }).expect(403)).body.code).toBe('MOBILE_HAS_ACCOUNT');
    // A tampered ticket is refused.
    const [data, mac] = ticket.split('.');
    const forged = Buffer.from(JSON.stringify({ email: 'victim@gmail.com', exp: Date.now() + 60_000 })).toString('base64url');
    await http(app).post('/auth/google/verify').send({ ticket: `${forged}.${mac}`, mobile: '9334000099' }).expect(400);
    void data;
    // A new number gets a new account with the Google email.
    const ok = await http(app).post('/auth/google/verify').send({ ticket, mobile: '9334000001', tokenMode: 'bearer' }).expect(200);
    const u = await owner.user.findUniqueOrThrow({ where: { mobile: '919334000001' } });
    expect(u).toMatchObject({ email: 'new.patient@gmail.com', mobileVerifiedAt: null });
    const me = await http(app, ok.body.token).get('/auth/me').expect(200);
    expect(me.body.user.email).toBe('new.patient@gmail.com');
    // Next time Google opens the same account straight away.
    const again = await signIn('new.patient@gmail.com');
    expect(again.res.status).toBe(200);
    expect(again.res.body.user.id).toBe(u.id);
  });

  it('a patient or customer registers with Google alone, with no mobile number', async () => {
    const { res } = await signIn('only.google@gmail.com', { portal: 'patient' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ registered: true, workspace: 'PATIENT' });
    expect(await owner.user.findUniqueOrThrow({ where: { email: 'only.google@gmail.com' } })).toMatchObject({ mobile: null });
  });

  it('Log in never makes an account: an unknown Google email is told to register', async () => {
    const { res } = await signIn('stranger@gmail.com', { login: true });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NOT_REGISTERED');
    expect(res.body.ticket).toBeUndefined();
    expect((await signIn('new.patient@gmail.com', { login: true })).res.status).toBe(200);
  });

  it('opens an existing account by its email, and the clinic still needs its access code', async () => {
    await owner.user.update({ where: { mobile: `91${c.users.receptionist.mobile}` }, data: { email: 'desk@gmail.com' } });
    const { res } = await signIn('desk@gmail.com', { portal: 'clinic' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ workspace: null, accessCodeRequired: true, portal: 'clinic' });
    await http(app, res.body.token).get('/patients').expect(403);
    const session = await owner.session.findFirstOrThrow({ where: { userId: res.body.user.id }, orderBy: { createdAt: 'desc' } });
    expect(session.via).toBe('google');
  });
});
