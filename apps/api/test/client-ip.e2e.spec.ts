import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { configureApp } from '../src/main';
import { bootApp, http, login, resetDb, seedClinic } from './helpers';

describe('user address behind proxies', () => {
  let app: INestApplication;
  let c: Awaited<ReturnType<typeof seedClinic>>;

  beforeAll(async () => {
    await resetDb();
    c = await seedClinic('Address Dental', '94000');
    ({ app } = await bootApp());
    configureApp(app as NestExpressApplication);
  });
  afterAll(async () => app.close());

  const ipAfterLogin = async (xff?: string) => {
    const req = (path: string) => {
      const r = http(app).post(path);
      return xff ? r.set('X-Forwarded-For', xff) : r;
    };
    const { body } = await req('/auth/otp/request').send({ mobile: c.users.receptionist.mobile }).expect(200);
    const v = await req('/auth/otp/verify').send({ mobile: c.users.receptionist.mobile, code: body.devCode, tokenMode: 'bearer' }).expect(200);
    const s = await http(app, v.body.token).get('/auth/sessions').expect(200);
    return s.body.find((x: any) => x.current).ip as string;
  };

  it('takes the address the local web proxy forwards', async () => {
    expect(await ipAfterLogin('203.0.113.7')).toBe('203.0.113.7');
  });

  it('skips load balancers on the private network and finds the user', async () => {
    // Trust stops at the first public address from the right; 1.1.1.1 to its left could be forged.
    expect(await ipAfterLogin('1.1.1.1, 198.51.100.20, 10.0.0.2')).toBe('198.51.100.20');
  });

  it('without a forwarded header it is the connection address', async () => {
    expect(await ipAfterLogin()).toMatch(/127\.0\.0\.1|::1|::ffff:127\.0\.0\.1/);
  });

  it('does not believe forwarded headers from addresses outside the trusted range', () => {
    const trust = (app as NestExpressApplication).getHttpAdapter().getInstance().get('trust proxy fn') as (a: string, i: number) => boolean;
    expect(trust('127.0.0.1', 0)).toBe(true);
    expect(trust('10.1.2.3', 0)).toBe(true);
    expect(trust('192.168.1.5', 0)).toBe(true);
    expect(trust('203.0.113.9', 0)).toBe(false);
  });
});
