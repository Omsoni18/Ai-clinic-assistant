import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { configureApp } from '../src/main';
import { checkProductionSettings } from '../src/config/production-check';
import { isHttpUrl, safeHttpUrl } from '../src/common/safe-url';
import { resetRateLimits, setCounterStore } from '../src/common/rate-limit';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { GeminiService } from '../src/ai/gemini.service';
import { FakeGemini, http, login, owner, resetDb } from './helpers';

/** Boots the API the way main.ts does: security middleware first, then the routes. */
async function bootConfigured() {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(GeminiService).useValue(new FakeGemini()).compile();
  const app = mod.createNestApplication<NestExpressApplication>({ rawBody: true });
  configureApp(app);
  setCounterStore(null); // counts these tests can reset, even when REDIS_URL is set
  await app.init();
  return app;
}

describe('security hardening (16 Dec 2026 audit)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    await resetDb();
    app = await bootConfigured();
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  describe('links typed by a clinic cannot run script', () => {
    it('accepts only http(s) links', () => {
      for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'javascript://x.com/%0aalert(1)', 'data:text/html,<script>1</script>', 'vbscript:x', 'file:///etc/passwd', '//evil.test', 'not a url']) {
        expect(isHttpUrl(bad)).toBe(false);
        expect(safeHttpUrl(bad)).toBeNull();
      }
      expect(isHttpUrl('https://maps.google.com/?q=1')).toBe(true);
      expect(safeHttpUrl(' https://maps.app.goo.gl/x ')).toBe('https://maps.app.goo.gl/x');
    });

    it('refuses a javascript: map link on the clinic profile', async () => {
      const { token } = await login(app, '9123400001');
      const res = await http(app, token).post('/auth/clinics').send({ clinicName: 'Link Clinic', ownerName: 'Dr. Link' }).expect(201);
      const ownerHttp = http(app, res.body.token);
      await ownerHttp.patch('/clinic').send({ mapUrl: 'javascript:alert(document.cookie)' }).expect(400);
      await ownerHttp.patch('/clinic').send({ mapUrl: 'data:text/html,<script>alert(1)</script>' }).expect(400);
      await ownerHttp.patch('/clinic').send({ mapUrl: 'https://maps.google.com/?q=Link+Clinic' }).expect(200);
      expect((await ownerHttp.get('/clinic').expect(200)).body.mapUrl).toBe('https://maps.google.com/?q=Link+Clinic');
    });
  });

  describe('WhatsApp webhook check', () => {
    const verify = (token: string, challenge: string) =>
      http(app).get('/whatsapp/webhook').query({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': challenge });

    it('never accepts the example token, and echoes the challenge as plain text only', async () => {
      const before = process.env.WHATSAPP_VERIFY_TOKEN;
      try {
        process.env.WHATSAPP_VERIFY_TOKEN = 'change-me';
        await verify('change-me', '12345').expect(403);
        process.env.WHATSAPP_VERIFY_TOKEN = 'a-long-random-verify-token';
        await verify('wrong', '12345').expect(403);
        await verify('a-long-random-verify-token', '<script>alert(1)</script>').expect(403);
        const ok = await verify('a-long-random-verify-token', '1158201444').expect(200);
        expect(ok.text).toBe('1158201444');
        expect(ok.headers['content-type']).toMatch(/^text\/plain/);
      } finally {
        process.env.WHATSAPP_VERIFY_TOKEN = before;
      }
    });
  });

  describe('API-wide request limit', () => {
    it('slows down one address hammering the API, but not the health check', async () => {
      const before = process.env.API_ANON_RATE_LIMIT_PER_MIN;
      resetRateLimits();
      try {
        process.env.API_ANON_RATE_LIMIT_PER_MIN = '3';
        for (let i = 0; i < 3; i++) await http(app).get('/directory/specialties').expect(200);
        const res = await http(app).get('/directory/specialties').expect(429);
        expect(res.headers['retry-after']).toBeDefined();
        await http(app).get('/health').expect(200);
      } finally {
        process.env.API_ANON_RATE_LIMIT_PER_MIN = before;
        resetRateLimits();
      }
    });

    it('counts a signed-in session on its own, not the shared office address', async () => {
      const before = process.env.API_RATE_LIMIT_PER_MIN;
      const anon = process.env.API_ANON_RATE_LIMIT_PER_MIN;
      resetRateLimits();
      try {
        const { token } = await login(app, '9123400002');
        resetRateLimits(); // the sign-in itself was counted against the address
        process.env.API_RATE_LIMIT_PER_MIN = '2';
        process.env.API_ANON_RATE_LIMIT_PER_MIN = '1';
        await http(app).get('/directory/specialties').expect(200); // uses up the address's allowance
        await http(app, token).get('/auth/me').expect(200);
        await http(app, token).get('/auth/me').expect(200);
        await http(app, token).get('/auth/me').expect(429);
      } finally {
        process.env.API_RATE_LIMIT_PER_MIN = before;
        process.env.API_ANON_RATE_LIMIT_PER_MIN = anon;
        resetRateLimits();
      }
    });
  });

  describe('security headers', () => {
    it('sends standard protective headers and does not advertise the framework', async () => {
      const res = await http(app).get('/health').expect(200);
      expect(res.headers['x-powered-by']).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(res.headers['strict-transport-security']).toMatch(/max-age=/);
      expect(res.headers['content-security-policy']).toMatch(/default-src 'self'/);
    });

    it('does not let another website call the API from a visitor\'s browser', async () => {
      const res = await http(app).get('/health').set('Origin', 'https://evil.example').expect(200);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
      expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    });
  });

  describe('production settings check', () => {
    const good = {
      NODE_ENV: 'production',
      JWT_SECRET: 'f'.repeat(64),
      DATA_ENCRYPTION_KEY: 'ab'.repeat(32),
      DATABASE_URL: 'postgresql://clinic_app:Long-Random-Password@db:5432/clinic',
      OTP_PEPPER: 'p'.repeat(40),
      ACCESS_CODE_PEPPER: 'q'.repeat(40),
    };

    it('passes a properly configured server', () => {
      expect(checkProductionSettings(good)).toEqual({ errors: [], warnings: [] });
    });

    it('blocks example or missing secrets in production only', () => {
      const bad = checkProductionSettings({
        ...good, JWT_SECRET: 'change-me', DATA_ENCRYPTION_KEY: '', DATABASE_URL: 'postgresql://clinic_app:clinic_app@localhost/clinic',
        WHATSAPP_VERIFY_TOKEN: 'change-me',
      });
      expect(bad.errors).toHaveLength(4);
      expect(checkProductionSettings({ ...good, DATABASE_URL: 'postgresql://postgres:x@db/clinic' }).errors[0]).toMatch(/restricted clinic_app/);
      expect(checkProductionSettings({ ...good, JWT_SECRET: 'short' }).errors[0]).toMatch(/JWT_SECRET/);
      // A Render-style base64 key of 32 bytes is fine.
      expect(checkProductionSettings({ ...good, DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') }).errors).toEqual([]);
      // Development and tests are never blocked.
      expect(checkProductionSettings({ NODE_ENV: 'development', JWT_SECRET: 'change-me' }).errors).toEqual([]);
    });
  });
});
