import { describe, expect, it, vi } from 'vitest';
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { MissingOtpSender, Msg91OtpSender } from '../src/sms/otp-sender';

const ok = () => new Response(JSON.stringify({ type: 'success', request_id: 'r1' }), { status: 200 });

describe('SMS sign-in codes', () => {
  it('calls the MSG91 OTP API with the template, number and code', async () => {
    const fetchFn = vi.fn().mockResolvedValue(ok());
    await new Msg91OtpSender('key-1', 'tpl-1', fetchFn as never).send('919812345678', '123456');
    const [url, init] = fetchFn.mock.calls[0];
    const u = new URL(String(url));
    expect(u.origin + u.pathname).toBe('https://control.msg91.com/api/v5/otp');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ template_id: 'tpl-1', mobile: '919812345678', otp: '123456' });
    expect(init.method).toBe('POST');
    expect(init.headers.authkey).toBe('key-1');
  });

  it('fails clearly, without logging the code, when MSG91 refuses or is unreachable', async () => {
    const errors: string[] = [];
    const spy = vi.spyOn(Logger.prototype, 'error').mockImplementation((m: unknown) => { errors.push(String(m)); });
    const refused = vi.fn().mockResolvedValue(new Response(JSON.stringify({ type: 'error', message: 'Invalid template' }), { status: 200 }));
    await expect(new Msg91OtpSender('k', 't', refused as never).send('919812345678', '654321')).rejects.toBeInstanceOf(ServiceUnavailableException);
    const down = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    await expect(new Msg91OtpSender('k', 't', down as never).send('919812345678', '654321')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(errors.length).toBe(2);
    for (const e of errors) {
      expect(e).not.toContain('654321');
      expect(e).not.toContain('9812345678');
    }
    spy.mockRestore();
  });

  it('refuses to pretend a code was sent when no provider is set up', async () => {
    const spy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const s = new MissingOtpSender();
    expect(s.configured).toBe(false);
    await expect(s.send('919812345678')).rejects.toBeInstanceOf(ServiceUnavailableException);
    spy.mockRestore();
  });
});
