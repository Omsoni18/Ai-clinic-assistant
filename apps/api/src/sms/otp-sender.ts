import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { circuit } from '../common/circuit-breaker';
import { env } from '../config/env';

/** Sends a sign-in code by SMS. Implementations must never log or store the code. */
export interface OtpSender {
  readonly configured: boolean;
  send(mobile: string, code: string): Promise<void>;
}

const NOT_SET_UP = 'Sign-in codes by SMS are not set up yet. Please contact support.';

/**
 * MSG91 OTP API (v5). Needs a DLT-approved OTP template on the MSG91 account; the template must
 * contain the ##OTP## variable. The code is sent in the request only, never logged.
 * Docs: https://docs.msg91.com (Send OTP).
 */
export class Msg91OtpSender implements OtpSender {
  readonly configured = true;
  private readonly log = new Logger('Msg91OtpSender');

  constructor(
    private readonly authKey: string,
    private readonly templateId: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly baseUrl = 'https://control.msg91.com',
  ) {}

  async send(mobile: string, code: string): Promise<void> {
    const url = new URL('/api/v5/otp', this.baseUrl);
    url.searchParams.set('template_id', this.templateId);
    url.searchParams.set('mobile', mobile);
    url.searchParams.set('otp', code);
    url.searchParams.set('otp_expiry', '10');
    let res: Response;
    try {
      res = await circuit('SMS (MSG91)').fetch(() => this.fetchFn(url, {
        method: 'POST',
        headers: { authkey: this.authKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(10_000),
      }));
    } catch (e) {
      this.log.error(`MSG91 unreachable for ${mask(mobile)}: ${(e as Error).name}`);
      throw new ServiceUnavailableException('Could not send the code right now. Please try again in a minute.');
    }
    const body = (await res.json().catch(() => ({}))) as { type?: string; message?: string };
    if (!res.ok || body.type !== 'success') {
      // MSG91's message describes the account problem (template, balance, DLT); it never echoes the code.
      this.log.error(`MSG91 refused OTP for ${mask(mobile)}: HTTP ${res.status} ${String(body.message ?? '').slice(0, 120)}`);
      throw new ServiceUnavailableException('Could not send the code right now. Please try again in a minute.');
    }
  }
}

/** Used when no SMS provider is configured: refuses, so nobody waits for a code that never comes. */
export class MissingOtpSender implements OtpSender {
  readonly configured = false;
  private readonly log = new Logger('OtpSender');
  async send(mobile: string): Promise<void> {
    this.log.error(`No SMS provider configured (SMS_PROVIDER); sign-in code for ${mask(mobile)} not sent`);
    throw new ServiceUnavailableException(NOT_SET_UP);
  }
}

export function createOtpSender(templateId?: string): OtpSender {
  if (env.smsProvider === 'msg91' && env.msg91AuthKey && (templateId || env.msg91OtpTemplateId)) {
    return new Msg91OtpSender(env.msg91AuthKey, templateId || env.msg91OtpTemplateId);
  }
  return new MissingOtpSender();
}

const mask = (mobile: string) => `••••${mobile.slice(-4)}`;
