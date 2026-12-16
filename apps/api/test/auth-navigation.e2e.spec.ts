import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { adminLogin, bootApp, http, login, loginTo, owner, resetDb, seedClinic } from './helpers';
import { accessCodeFor, currentOrgCode } from './helpers';

/**
 * Phase 16: signing out, signing in and where people may go. The browser side (redirect to the
 * homepage, /login always shown, no dashboard before sign-in) is checked by
 * apps/web/scripts/auth-navigation-check.mjs; these tests cover what the server guarantees.
 */
describe('auth navigation: logout, sign-in and workspace access', () => {
  let app: INestApplication;
  let clinic: Awaited<ReturnType<typeof seedClinic>>;
  let company: Awaited<ReturnType<typeof seedClinic>>;
  let finance: Awaited<ReturnType<typeof seedClinic>>;
  const asOwner = <T>(fn: (tx: typeof owner) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
      return fn(tx as unknown as typeof owner);
    });

  beforeAll(async () => {
    await resetDb();
    clinic = await seedClinic('Navigation Clinic', '93000');
    company = await seedClinic('Navigation Software Co', '93100');
    finance = await seedClinic('Navigation CA Office', '93200');
    await asOwner((tx) => tx.clinic.update({ where: { id: company.clinic.id }, data: { specialty: 'software' } }));
    await asOwner((tx) => tx.clinic.update({ where: { id: finance.clinic.id }, data: { specialty: 'ca' } }));
    ({ app } = await bootApp());
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  const cookiesOf = (res: request.Response) => ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  const cleared = (res: request.Response, name: string) =>
    cookiesOf(res).some((c) => c.startsWith(`${name}=;`) && /Expires=Thu, 01 Jan 1970/i.test(c));

  /** Logs out with a bearer token and checks the session is gone for good. */
  async function expectLogoutEnds(token: string) {
    await http(app, token).get('/auth/me').expect(200);
    const out = await http(app, token).post('/auth/logout').expect(200);
    expect(out.body).toEqual({ ok: true });
    expect(cleared(out, 'cs_session')).toBe(true);
    expect(cleared(out, 'cs_csrf')).toBe(true);
    expect(out.headers['clear-site-data']).toBe('"cache"');
    // The same token can never be used again, for anything.
    const me = await http(app, token).get('/auth/me').expect(401);
    expect(me.body.code).toBe('UNAUTHENTICATED');
    await http(app, token).get('/auth/workspaces').expect(401);
  }

  describe('1–6: every kind of user is signed out on the server', () => {
    it('patient', async () => {
      const { token, body } = await loginTo(app, '9300011111', 'PATIENT');
      expect(body.workspace).toBe('PATIENT');
      await http(app, token).get('/portal/appointments').expect(200);
      await expectLogoutEnds(token);
      await http(app, token).get('/portal/appointments').expect(401);
    });

    it('doctor', async () => {
      const { token, body } = await login(app, clinic.users.doctor.mobile);
      expect(body.role).toBe('DOCTOR');
      await expectLogoutEnds(token);
      await http(app, token).get('/patients').expect(401);
    });

    it('clinic owner', async () => {
      const { token, body } = await login(app, clinic.users.owner.mobile);
      expect(body.role).toBe('OWNER');
      await expectLogoutEnds(token);
    });

    it('company owner', async () => {
      const { token, body } = await login(app, company.users.owner.mobile);
      expect(body.clinicId).toBe(company.clinic.id);
      await expectLogoutEnds(token);
    });

    it('finance office user (CA office accountant)', async () => {
      const { token, body } = await login(app, finance.users.accountant.mobile);
      expect(body).toMatchObject({ clinicId: finance.clinic.id, role: 'ACCOUNTANT' });
      await expectLogoutEnds(token);
    });

    it('receptionist and nurse', async () => {
      for (const u of [clinic.users.receptionist, clinic.users.nurse]) {
        const { token } = await login(app, u.mobile);
        await expectLogoutEnds(token);
      }
    });

    it('platform administrator', async () => {
      const { token } = await adminLogin(app, '9300099999');
      await http(app, token).get('/admin/clinics').expect(200);
      await expectLogoutEnds(token);
      await http(app, token).get('/admin/clinics').expect(401);
    });
  });

  describe('browser logout', () => {
    async function browserSignIn(mobile: string) {
      const agent = request.agent(app.getHttpServer());
      const { devCode } = (await agent.post('/auth/otp/request').send({ mobile }).expect(200)).body;
      const v = await agent.post('/auth/otp/verify').send({ mobile, code: devCode }).expect(200);
      let csrf = decodeURIComponent(cookiesOf(v).find((c) => c.startsWith('cs_csrf='))!.split(';')[0].split('=')[1]);
      // Clinic staff then enter their clinic's access code.
      const coded = v.body.workspaces.find((w: any) => w.kind === 'CLINIC' && w.needsCode);
      if (!v.body.workspace && coded) {
        const o = await agent.post('/auth/portal').set('x-csrf-token', csrf).send({ portal: coded.portal, accessCode: accessCodeFor(coded.clinicId) }).expect(200);
        csrf = decodeURIComponent(cookiesOf(o).find((c) => c.startsWith('cs_csrf='))!.split(';')[0].split('=')[1]);
      }
      return { agent, csrf };
    }

    it('revokes the cookie session and clears both cookies; a later reuse gets nothing', async () => {
      const { agent, csrf } = await browserSignIn(clinic.users.receptionist.mobile);
      await agent.get('/patients').expect(200);
      const out = await agent.post('/auth/logout').set('x-csrf-token', csrf).expect(200);
      expect(cleared(out, 'cs_session')).toBe(true);
      expect(cleared(out, 'cs_csrf')).toBe(true);
      await agent.get('/patients').expect(401);
      await agent.get('/auth/me').expect(401);
    });

    it('another site cannot sign a person out (live session without the CSRF token is refused)', async () => {
      const { agent, csrf } = await browserSignIn(clinic.users.nurse.mobile);
      const no = await agent.post('/auth/logout').expect(403);
      expect(no.body.code).toBe('CSRF');
      await agent.get('/auth/me').expect(200);
      await agent.post('/auth/logout').set('x-csrf-token', csrf).expect(200);
    });

    it('logging out twice, or with no session at all, still answers ok and clears cookies', async () => {
      const { agent, csrf } = await browserSignIn(clinic.users.doctor.mobile);
      await agent.post('/auth/logout').set('x-csrf-token', csrf).expect(200);
      const again = await agent.post('/auth/logout').set('x-csrf-token', csrf).expect(200);
      expect(cleared(again, 'cs_session')).toBe(true);
      const none = await http(app).post('/auth/logout').expect(200);
      expect(cleared(none, 'cs_session')).toBe(true);
      // A made-up token is ignored, not trusted.
      await http(app, 'not-a-token').post('/auth/logout').expect(200);
    });
  });

  describe('14: expired sessions', () => {
    it('an expired or idle session is refused everywhere, and logout still clears its cookies', async () => {
      const { token, body } = await login(app, clinic.users.owner.mobile);
      const me = await http(app, token).get('/auth/me').expect(200);
      expect(me.body.clinicId).toBe(body.clinicId);
      await asOwner((tx) => tx.session.updateMany({ where: { userId: clinic.users.owner.id, revokedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } }));
      const r = await http(app, token).get('/auth/me').expect(401);
      expect(r.body.message).toMatch(/expired/i);
      await http(app, token).get('/patients').expect(401);
      const out = await http(app, token).post('/auth/logout').expect(200);
      expect(cleared(out, 'cs_session')).toBe(true);
    });
  });

  describe('15: answers are never kept by the browser cache', () => {
    it('every API answer, signed in or not, says no-store', async () => {
      const { token } = await login(app, clinic.users.receptionist.mobile);
      for (const path of ['/auth/me', '/patients']) {
        const r = await http(app, token).get(path).expect(200);
        expect(r.headers['cache-control']).toBe('no-store');
      }
      const anon = await http(app).get('/auth/me').expect(401);
      expect(anon.headers['cache-control']).toBe('no-store');
    });
  });

  describe('10–13: only the server decides where a signed-in person may go', () => {
    /** A person who is staff at two businesses and also a patient. */
    let multi: { mobile: string; id: string };
    beforeAll(async () => {
      const u = await asOwner((tx) => tx.user.create({ data: { mobile: '919300077777', name: 'Multi Role' } }));
      await asOwner((tx) => tx.membership.create({ data: { userId: u.id, clinicId: clinic.clinic.id, role: 'RECEPTIONIST' } }));
      await asOwner((tx) => tx.membership.create({ data: { userId: u.id, clinicId: company.clinic.id, role: 'OWNER' } }));
      await asOwner((tx) => tx.patient.create({ data: { clinicId: finance.clinic.id, name: 'Multi Role', mobile: '919300077777' } }));
      multi = { mobile: '9300077777', id: u.id };
    });

    it('11–12: sign-in returns the workspaces from the database and opens none when there are several', async () => {
      const { body, token } = await login(app, multi.mobile);
      expect(body.workspace).toBeNull();
      expect(body.clinicId).toBeNull();
      const kinds = body.workspaces.map((w: { kind: string; clinicId?: string; role?: string }) => (w.kind === 'CLINIC' ? `${w.role}@${w.clinicId}` : w.kind));
      expect(kinds.sort()).toEqual([`OWNER@${company.clinic.id}`, `RECEPTIONIST@${clinic.clinic.id}`, 'PATIENT'].sort());
      // No workspace open yet: business and portal data stay closed.
      await http(app, token).get('/patients').expect(403);
      await http(app, token).get('/portal/appointments').expect(403);
      const me = await http(app, token).get('/auth/me').expect(200);
      expect(me.body).toMatchObject({ workspace: null, role: null, clinicId: null, preferredWorkspace: null });
      // Picking one opens exactly that, with the role the membership gives.
      // A clinic opens only with its access code.
      expect((await http(app, token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: clinic.clinic.id }).expect(403)).body.code).toBe('ACCESS_CODE_REQUIRED');
      const w = await http(app, token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: clinic.clinic.id, accessCode: clinic.accessCode }).expect(200);
      expect(w.body).toMatchObject({ workspace: 'CLINIC', clinicId: clinic.clinic.id, role: 'RECEPTIONIST' });
      await http(app, w.body.token).get('/patients').expect(200);
      // The old, unbound session ended when the workspace opened.
      await http(app, token).get('/auth/me').expect(401);
    });

    it('10: a portal hint the account cannot use opens nothing and grants nothing', async () => {
      const { body, token } = await login(app, clinic.users.nurse.mobile, 'patient');
      // The nurse has no patient workspace: nothing opens, and only their real workspace is offered.
      expect(body.workspace).toBeNull();
      expect(body.workspaces.map((w: { kind: string }) => w.kind)).toEqual(['CLINIC']);
      await http(app, token).get('/portal/appointments').expect(403);
      const admin = await login(app, clinic.users.owner.mobile, 'admin');
      expect(admin.body.workspace).toBeNull();
      expect(admin.body.platformAdmin).toBe(false);
      await http(app, admin.token).get('/admin/clinics').expect(403);
    });

    it('13: a workspace the account does not have is refused and recorded', async () => {
      const { token } = await login(app, clinic.users.receptionist.mobile);
      const other = await http(app, token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: company.clinic.id }).expect(403);
      expect(other.body.message).toMatch(/not a member/i);
      await http(app, token).post('/auth/workspace').send({ kind: 'ADMIN' }).expect(403);
      // A staff member with no record of their own has no patient portal.
      await http(app, token).post('/auth/workspace').send({ kind: 'PATIENT' }).expect(403);
      const denied = await asOwner((tx) => tx.securityEvent.count({ where: { userId: clinic.users.receptionist.id, type: 'workspace_denied' } }));
      expect(denied).toBeGreaterThanOrEqual(3);
      // Pages of another workspace stay closed for an open session.
      await http(app, token).get('/portal/appointments').expect(403);
      await http(app, token).get('/admin/clinics').expect(403);
    });

    it('12: a remembered workspace opens straight away, and only while it is still allowed', async () => {
      const first = await login(app, multi.mobile);
      await http(app, first.token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: company.clinic.id, accessCode: await currentOrgCode(company.clinic.id), remember: true }).expect(200);

      // The choice is remembered, but a business still needs its access code at every sign-in.
      const next = await login(app, multi.mobile);
      expect(next.body.workspace).toBeNull();
      const me = await http(app, next.token).get('/auth/me').expect(200);
      expect(me.body.preferredWorkspace).toBe(`CLINIC:${company.clinic.id}`);
      await http(app, next.token).post('/auth/workspace').send({ kind: 'PATIENT', remember: true }).expect(200);
      const again = await login(app, multi.mobile);
      expect(again.body.workspace).toBe('PATIENT'); // a remembered patient portal opens straight away
      await http(app, again.token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: company.clinic.id, accessCode: await currentOrgCode(company.clinic.id), remember: true }).expect(200);

      // A page that asked for the patient portal still wins over the saved choice.
      const hinted = await login(app, multi.mobile, 'patient');
      expect(hinted.body.workspace).toBe('PATIENT');

      // Removed from that business: the saved choice is ignored and the person picks again.
      await asOwner((tx) => tx.membership.update({ where: { userId_clinicId: { userId: multi.id, clinicId: company.clinic.id } }, data: { active: false } }));
      const after = await login(app, multi.mobile);
      expect(after.body.workspace).toBeNull();
      const me2 = await http(app, after.token).get('/auth/me').expect(200);
      expect(me2.body.preferredWorkspace).toBeNull();
      await http(app, after.token).post('/auth/workspace').send({ kind: 'CLINIC', clinicId: company.clinic.id }).expect(403);

      // remember: false forgets the choice.
      await http(app, after.token).post('/auth/workspace').send({ kind: 'PATIENT', remember: false }).expect(200);
      const stored = await asOwner((tx) => tx.user.findUnique({ where: { id: multi.id }, select: { preferredWorkspace: true } }));
      expect(stored!.preferredWorkspace).toBeNull();
    });

    it('9: nothing private answers without a session', async () => {
      for (const path of ['/auth/me', '/patients', '/portal/appointments', '/admin/clinics', '/client', '/security/overview']) {
        await http(app).get(path).expect(401);
      }
    });
  });
});
