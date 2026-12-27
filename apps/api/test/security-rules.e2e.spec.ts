import type { INestApplication } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { rateLimit, resetRateLimits, setCounterStore } from '../src/common/rate-limit';
import { RateLimitService } from '../src/security/rate-limit.service';
import { bootApp, http, login, owner, resetDb, seedClinic } from './helpers';

const ID = '00000000-0000-4000-8000-000000000000';
const VERBS = ['get', 'post', 'put', 'delete', 'patch'] as const;
const ROLES = ['DOCTOR', 'RECEPTIONIST', 'NURSE', 'ACCOUNTANT'] as const;

interface Route { verb: (typeof VERBS)[number]; path: string; name: string; public: boolean; userOnly: boolean; roles?: string[]; anyStaff: boolean }

/** Every route the API serves, with the access rule on it (read from the running app, so none is missed). */
function routesOf(app: INestApplication): Route[] {
  const out: Route[] = [];
  for (const mod of app.get(ModulesContainer).values()) {
    for (const { metatype } of mod.controllers.values()) {
      const cls = metatype as { prototype: Record<string, (...a: unknown[]) => unknown> };
      const base = String(Reflect.getMetadata('path', cls) ?? '');
      for (const key of Object.getOwnPropertyNames(cls.prototype)) {
        const fn = Object.getOwnPropertyDescriptor(cls.prototype, key)?.value;
        const method = typeof fn === 'function' ? Reflect.getMetadata('method', fn) : undefined;
        if (method === undefined) continue;
        const rule = (k: string) => Reflect.getMetadata(k, fn) ?? Reflect.getMetadata(k, cls);
        const path = `/${base}/${String(Reflect.getMetadata('path', fn))}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1').replace(/:\w+/g, ID);
        const verb = VERBS[method as number];
        out.push({ verb, path, name: `${verb.toUpperCase()} ${path.replaceAll(ID, ':id')}`, public: !!rule('public'), userOnly: !!rule('userOnly'), roles: rule('roles'), anyStaff: !!rule('anyStaff') });
      }
    }
  }
  return out;
}

const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? sources(join(dir, e.name)) : /\.(ts|tsx|mjs)$/.test(e.name) ? [join(dir, e.name)] : []);

const withEnv = async (vars: Record<string, string>, fn: () => Promise<void>) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { await fn(); } finally {
    for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
};

describe('security rules that must hold for the whole app', () => {
  let app: INestApplication;
  let a: Awaited<ReturnType<typeof seedClinic>>;
  let routes: Route[];

  beforeAll(async () => {
    await resetDb();
    a = await seedClinic('Rules A', '93500');
    ({ app } = await bootApp());
    routes = routesOf(app);
  });
  afterEach(async () => {
    setCounterStore(null);
    resetRateLimits();
    await owner.rateLimit.deleteMany({});
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  describe('roles', () => {
    it('every route says who may use it', () => {
      expect(routes.length).toBeGreaterThan(150);
      expect(routes.filter((r) => !r.public && !r.userOnly && !r.roles && !r.anyStaff).map((r) => r.name)).toEqual([]);
      // Open to every staff role: only the clinic's own basics.
      expect(routes.filter((r) => r.anyStaff).map((r) => r.name).sort()).toEqual(['GET /client', 'GET /clinic', 'GET /doctors', 'GET /holidays']);
    });

    it('nothing but the public routes answers without signing in', async () => {
      const open: string[] = [];
      for (const r of routes.filter((x) => !x.public)) {
        const res = await request(app.getHttpServer())[r.verb](r.path);
        if (res.status !== 401) open.push(`${r.name} ${res.status}`);
      }
      expect(open).toEqual([]);
    });

    it('each role is refused every clinic route outside its list', async () => {
      const who = { DOCTOR: a.users.doctor, RECEPTIONIST: a.users.receptionist, NURSE: a.users.nurse, ACCOUNTANT: a.users.accountant };
      const allowed: string[] = [];
      let checked = 0;
      for (const role of ROLES) {
        const { token } = await login(app, who[role].mobile);
        for (const r of routes.filter((x) => x.roles && !x.roles.includes(role))) {
          const res = await http(app, token)[r.verb](r.path);
          checked++;
          if (res.status !== 403 || res.body.message !== 'Your role cannot do this') allowed.push(`${role} ${r.name} ${res.status}`);
        }
      }
      expect(allowed).toEqual([]);
      expect(checked).toBeGreaterThan(150);
    });
  });

  describe('SQL injection', () => {
    it('no query is built from text: only parameterised queries are used', () => {
      const bad = sources(join(__dirname, '../src')).filter((f) => /\$(queryRaw|executeRaw)Unsafe|Prisma\.raw\(|\$(queryRaw|executeRaw)(<[^`]*>)?\(/.test(readFileSync(f, 'utf8')));
      expect(bad).toEqual([]);
      // Direct database clients exist only in the backup code, which takes nothing from a request.
      const direct = sources(join(__dirname, '../src')).filter((f) => /from 'pg'/.test(readFileSync(f, 'utf8'))).map((f) => f.split('/').pop());
      expect(direct.sort()).toEqual(['backup.ts', 'scheduler.ts']);
    });

    it('SQL typed into search boxes is only text', async () => {
      const { token } = await login(app, a.users.receptionist.mobile);
      const before = await owner.patient.count();
      for (const q of ["' OR '1'='1", "'; DROP TABLE patients; --", "%' UNION SELECT mobile FROM users --", "\\'; SELECT pg_sleep(5); --"]) {
        const r = await http(app, token).get('/patients').query({ q }).expect(200);
        expect(Array.isArray(r.body) ? r.body : r.body.items ?? r.body.patients).toEqual([]);
        await http(app).get('/directory/search').query({ q }).expect(200);
      }
      await http(app, token).get(`/patients/${encodeURIComponent("1' OR '1'='1")}`).expect(400);
      expect(await owner.patient.count()).toBe(before);
    });
  });

  describe('API keys stay on the server', () => {
    it('the web app reads only its public settings and never a key', () => {
      const allowed = new Set(['NODE_ENV', 'API_INTERNAL_URL', 'WEB_TRUST_FORWARDED_FOR', 'NEXT_PUBLIC_API_URL', 'NEXT_PUBLIC_SUPPORT_EMAIL', 'NEXT_PUBLIC_SUPPORT_PHONE', 'NEXT_PUBLIC_SUPPORT_WHATSAPP']);
      const web = join(__dirname, '../../web');
      const files = [...sources(join(web, 'src')), join(web, 'next.config.ts')];
      const used = files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/process\.env\.(\w+)/g)].map((m) => m[1]));
      // A public (NEXT_PUBLIC_) value is copied into the browser, so none may be named like a secret.
      expect(used.filter((n) => n.startsWith('NEXT_PUBLIC_') ? !allowed.has(n) && /KEY|SECRET|TOKEN|PASS|PEPPER/.test(n) : /KEY|SECRET|TOKEN|PASS|PEPPER|DATABASE/.test(n))).toEqual([]);
      const keys = /AIza[\w-]{30}|rzp_(live|test)_\w{10}|xkeysib-|GOCSPX-|EAA[A-Za-z0-9]{40}|PRIVATE KEY-----/;
      expect(files.filter((f) => keys.test(readFileSync(f, 'utf8')))).toEqual([]);
    });
  });

  describe('rate limits', () => {
    it('a costly action has its own limit per person, with Retry-After', async () => {
      const { token } = await login(app, a.users.doctor.mobile);
      const other = await login(app, a.users.owner.mobile);
      for (let i = 0; i < 40; i++) await http(app, token).post(`/visits/${ID}/dictation`).send({ transcript: 'x' }).expect(400);
      const r = await http(app, token).post(`/visits/${ID}/dictation`).send({ transcript: 'x' }).expect(429);
      expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
      await http(app, token).get('/doctors').expect(200); // the rest of the app still works
      await http(app, other.token).post(`/visits/${ID}/dictation`).send({ transcript: 'x' }).expect(400);
    });

    it('clean-up drops finished counters but keeps a sign-in lock that lasts longer', async () => {
      const limits = app.get(RateLimitService);
      const old = new Date(Date.now() - 60 * 3600_000); // 60 hours ago
      const random = vi.spyOn(Math, 'random').mockReturnValue(0); // always clean up
      try {
        await owner.rateLimit.create({ data: { key: 'old', windowStart: old, count: 10 } });
        await withEnv({ OTP_LOCK_MINUTES: '4320' }, async () => { await limits.hit('x', 1000); });
        expect(await limits.peek('old', 4320 * 60_000)).toBe(10);
        await limits.hit('x', 1000);
        expect(await limits.peek('old', 4320 * 60_000)).toBe(0);
      } finally { random.mockRestore(); }
    });

    it('uses a shared counter when one is plugged in, and falls back to memory if it fails', async () => {
      const shared = new Map<string, number>();
      setCounterStore({ hit: async (key) => { shared.set(key, (shared.get(key) ?? 0) + 1); return { count: shared.get(key)!, resetInMs: 1000 }; } });
      await rateLimit('k', 1, 1000);
      await expect(rateLimit('k', 1, 1000)).rejects.toMatchObject({ status: 429 });
      setCounterStore({ hit: async () => { throw new Error('down'); } });
      await rateLimit('m', 1, 1000);
      await expect(rateLimit('m', 1, 1000)).rejects.toMatchObject({ status: 429 });
    });
  });

  describe('cookies over HTTPS', () => {
    const signIn = async (mobile: string) => {
      const { devCode } = (await http(app).post('/auth/otp/request').send({ mobile }).expect(200)).body;
      const v = await http(app).post('/auth/otp/verify').send({ mobile, code: devCode }).expect(200);
      return ([] as string[]).concat(v.headers['set-cookie'] ?? []);
    };

    it('are locked to this exact site: __Host-, Secure, HttpOnly and SameSite=Strict', async () => {
      await withEnv({ COOKIE_SECURE: 'true' }, async () => {
        const cookies = await signIn(a.users.nurse.mobile);
        for (const name of ['__Host-cs_session=', '__Host-cs_device=']) {
          const c = cookies.find((x) => x.startsWith(name))!;
          expect(c).toMatch(/; Path=\/(;|$)/);
          expect(c).toMatch(/; HttpOnly/);
          expect(c).toMatch(/; Secure/);
          expect(c).toMatch(/; SameSite=Strict/);
          expect(c).not.toMatch(/Domain=/i);
        }
        const session = cookies.find((x) => x.startsWith('__Host-cs_session='))!.split(';')[0];
        await http(app).get('/auth/me').set('Cookie', session).expect(200);
      });
    });

    it('a session from before the rename keeps working, but a new one is refused under the old name', async () => {
      await withEnv({ COOKIE_SECURE: 'true' }, async () => {
        const cookies = await signIn(a.users.accountant.mobile);
        const token = cookies.find((x) => x.startsWith('__Host-cs_session='))!.split(';')[0].split('=')[1];
        await http(app).get('/auth/me').set('Cookie', `cs_session=${token}`).expect(401);
        const { h, ...before } = jwt.verify(token, process.env.JWT_SECRET!) as Record<string, unknown>;
        expect(h).toBe(1);
        const old = jwt.sign(before, process.env.JWT_SECRET!);
        await http(app).get('/auth/me').set('Cookie', `cs_session=${old}`).expect(200);
      });
    });
  });
});
