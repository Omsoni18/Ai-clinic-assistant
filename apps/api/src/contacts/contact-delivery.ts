import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { circuit } from '../common/circuit-breaker';
import { env } from '../config/env';
import { createOtpSender, type OtpSender } from '../sms/otp-sender';
import type { Channel } from './contact-rules';

/**
 * Delivers a contact verification code to the number being verified: by SMS for a phone number,
 * by a WhatsApp authentication template for a WhatsApp number. The code is never logged.
 * Replaceable in tests.
 */
@Injectable()
export class ContactDelivery {
  private readonly log = new Logger('ContactDelivery');
  /** SMS sender; uses MSG91_CONTACT_TEMPLATE_ID when set, otherwise the sign-in OTP template. */
  sms: OtpSender = createOtpSender(env.msg91ContactTemplateId || undefined);
  fetchFn: typeof fetch = (...args) => fetch(...args);

  /** Whether codes can really be delivered on this channel (dev mode shows the code instead). */
  available(channel: Channel): boolean {
    if (env.otpDevMode) return true;
    if (channel === 'phone') return this.sms.configured;
    return env.whatsappMode === 'cloud' && !!env.whatsappAccessToken && !!env.whatsappPlatformPhoneNumberId;
  }

  async send(channel: Channel, e164: string, code: string): Promise<void> {
    if (env.otpDevMode) return;
    if (channel === 'phone') return this.sms.send(e164.replace(/^\+/, ''), code);
    if (!this.available('whatsapp')) {
      throw new ServiceUnavailableException('WhatsApp verification is not set up yet. Please contact support.');
    }
    const res = await circuit('WhatsApp').fetch(() => this.fetchFn(`https://graph.facebook.com/${env.whatsappGraphVersion}/${env.whatsappPlatformPhoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.whatsappAccessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: e164.replace(/\D/g, ''),
        type: 'template',
        // A WhatsApp "authentication" template with a copy-code button: the body and the button
        // both take the code as their one parameter.
        template: {
          name: env.whatsappVerifyTemplate,
          language: { code: env.whatsappVerifyTemplateLang },
          components: [
            { type: 'body', parameters: [{ type: 'text', text: code }] },
            { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
          ],
        },
      }),
      signal: AbortSignal.timeout(10_000),
    })).catch(() => null);
    if (!res || !res.ok) {
      const body = res ? ((await res.json().catch(() => ({}))) as { error?: { message?: string } }) : {};
      this.log.error(`WhatsApp verification send failed (${res?.status ?? 'network'}): ${String(body.error?.message ?? '').slice(0, 120)}`);
      throw new ServiceUnavailableException('Could not send the WhatsApp code right now. Check that the number uses WhatsApp, then try again.');
    }
  }
}
