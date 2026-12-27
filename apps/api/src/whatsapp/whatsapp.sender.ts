import { Injectable, Logger } from '@nestjs/common';
import { circuit } from '../common/circuit-breaker';
import { env } from '../config/env';
import { PermanentJobError } from '../jobs/jobs.service';

export interface Choice { id: string; title: string; description?: string }

export type Outgoing =
  | { kind: 'text'; text: string }
  | { kind: 'interactive'; text: string; choices: Choice[]; listButton?: string }
  | { kind: 'document'; url: string; filename: string; caption?: string }
  /**
   * Pre-approved WhatsApp template, needed to message a patient outside the 24-hour window
   * (reminders). `text` is our rendering of the template for the inbox and simulator;
   * `params` fill the template body; each choice becomes a quick-reply button.
   */
  | { kind: 'template'; name: string; language: string; params: string[]; text: string; choices: Choice[] };

/**
 * Sends messages through Meta's WhatsApp Cloud API. In simulator mode nothing leaves the
 * server: messages are only stored, and the in-app simulator shows them.
 */
@Injectable()
export class WhatsAppSender {
  private readonly log = new Logger(WhatsAppSender.name);

  async send(phoneNumberId: string | null, to: string, msg: Outgoing): Promise<string | null> {
    if (env.whatsappMode !== 'cloud') return null;
    if (!phoneNumberId || !env.whatsappAccessToken) {
      throw new PermanentJobError('WhatsApp is not connected for this clinic');
    }
    const res = await circuit('WhatsApp').fetch(() => fetch(`https://graph.facebook.com/${env.whatsappGraphVersion}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.whatsappAccessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, ...toCloudPayload(msg) }),
      signal: AbortSignal.timeout(15_000),
    }));
    const body = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message: string } };
    if (!res.ok) {
      this.log.error(`WhatsApp send failed (${res.status}): ${body.error?.message ?? 'unknown'}`);
      const message = body.error?.message ?? `WhatsApp send failed (${res.status})`;
      // Meta refused this message itself; too many requests or trouble on their side is worth another try.
      const refused = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
      throw refused ? new PermanentJobError(message) : new Error(message);
    }
    return body.messages?.[0]?.id ?? null;
  }
}

/** Builds the Cloud API body. Up to 3 choices become reply buttons, more become a list. */
export function toCloudPayload(msg: Outgoing): Record<string, unknown> {
  if (msg.kind === 'text') return { type: 'text', text: { body: msg.text, preview_url: false } };
  if (msg.kind === 'document') {
    return { type: 'document', document: { link: msg.url, filename: msg.filename, caption: msg.caption } };
  }
  if (msg.kind === 'template') {
    return {
      type: 'template',
      template: {
        name: msg.name,
        language: { code: msg.language },
        components: [
          { type: 'body', parameters: msg.params.map((text) => ({ type: 'text', text })) },
          ...msg.choices.map((c, i) => ({
            type: 'button', sub_type: 'quick_reply', index: String(i), parameters: [{ type: 'payload', payload: c.id }],
          })),
        ],
      },
    };
  }
  if (msg.choices.length <= 3) {
    return {
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: msg.text },
        action: { buttons: msg.choices.map((c) => ({ type: 'reply', reply: { id: c.id, title: c.title.slice(0, 20) } })) },
      },
    };
  }
  return {
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: msg.text },
      action: {
        button: (msg.listButton ?? 'Choose').slice(0, 20),
        sections: [{ title: 'Options', rows: msg.choices.slice(0, 10).map((c) => ({ id: c.id, title: c.title.slice(0, 24), description: c.description?.slice(0, 72) })) }],
      },
    },
  };
}
