import { BadGatewayException, Injectable } from '@nestjs/common';

export interface RazorpayCreds { keyId: string; keySecret: string }

export interface LinkRequest {
  amountPaise: number;
  description: string;
  referenceId: string;
  customer: { name: string; contact: string };
  expireBy: Date;
  notes: Record<string, string>;
}

export interface LinkResult { id: string; shortUrl: string; status: string }
export interface RefundResult { id: string; status: string }

/**
 * Thin client for the two Razorpay calls the clinic needs. Kept behind this class so tests
 * (and a future Cashfree client) can stand in for it. Docs: razorpay.com/docs/api/payments/payment-links
 */
@Injectable()
export class RazorpayClient {
  private readonly base = process.env.RAZORPAY_API_BASE ?? 'https://api.razorpay.com/v1';

  private async call<T>(creds: RazorpayCreds, method: 'POST' | 'GET', path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    }).catch((e: Error) => {
      throw new BadGatewayException(`Could not reach Razorpay: ${e.message}`);
    });
    const json = (await res.json().catch(() => ({}))) as { error?: { description?: string } } & T;
    if (!res.ok) throw new BadGatewayException(`Razorpay refused: ${json.error?.description ?? res.status}`);
    return json;
  }

  async createLink(creds: RazorpayCreds, r: LinkRequest): Promise<LinkResult> {
    const out = await this.call<{ id: string; short_url: string; status: string }>(creds, 'POST', '/payment_links', {
      amount: r.amountPaise,
      currency: 'INR',
      accept_partial: false,
      description: r.description.slice(0, 2048),
      reference_id: r.referenceId.slice(0, 40),
      customer: { name: r.customer.name, contact: `+${r.customer.contact}` },
      // The clinic sends the link on WhatsApp itself.
      notify: { sms: false, email: false },
      reminder_enable: false,
      expire_by: Math.floor(r.expireBy.getTime() / 1000),
      notes: r.notes,
    });
    return { id: out.id, shortUrl: out.short_url, status: out.status };
  }

  async cancelLink(creds: RazorpayCreds, linkId: string): Promise<void> {
    await this.call(creds, 'POST', `/payment_links/${encodeURIComponent(linkId)}/cancel`);
  }

  async refund(creds: RazorpayCreds, paymentId: string, amountPaise: number, notes: Record<string, string>): Promise<RefundResult> {
    const out = await this.call<{ id: string; status: string }>(creds, 'POST', `/payments/${encodeURIComponent(paymentId)}/refund`, {
      amount: amountPaise,
      notes,
    });
    return { id: out.id, status: out.status };
  }
}
