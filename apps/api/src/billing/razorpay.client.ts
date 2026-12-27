import { BadGatewayException, Injectable } from '@nestjs/common';
import { circuit, CircuitOpenError } from '../common/circuit-breaker';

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

/** No clear answer came back, so Razorpay may or may not have done it. */
export class RazorpayUnknownError extends BadGatewayException {}

/** Turned away because of the keys or the number of requests, which says nothing about earlier tries. */
export class RazorpayAccessError extends BadGatewayException {}

/**
 * Thin client for the two Razorpay calls the clinic needs. Kept behind this class so tests
 * (and a future Cashfree client) can stand in for it. Docs: razorpay.com/docs/api/payments/payment-links
 */
@Injectable()
export class RazorpayClient {
  private readonly base = process.env.RAZORPAY_API_BASE ?? 'https://api.razorpay.com/v1';

  private async call<T>(creds: RazorpayCreds, method: 'POST' | 'GET', path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const res = await circuit('Razorpay').fetch(() => fetch(`${this.base}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })).catch((e: Error) => {
      if (e instanceof CircuitOpenError) throw e;
      throw new RazorpayUnknownError(`Could not reach Razorpay: ${e.message}`);
    });
    const answer = await res.json().catch(() => undefined);
    if (res.ok && !answer) throw new RazorpayUnknownError('Razorpay sent an answer that could not be read');
    const json = (answer ?? {}) as { error?: { description?: string } } & T;
    // 409: the same request is still being worked on. 5xx: it may have gone through before the error.
    if (res.status >= 500 || res.status === 409) throw new RazorpayUnknownError(`Razorpay did not confirm: ${json.error?.description ?? res.status}`);
    if ([401, 403, 408, 429].includes(res.status)) throw new RazorpayAccessError(`Razorpay refused: ${json.error?.description ?? res.status}`);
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

  /** `notes.refund_id` is also the idempotency key: sending the same refund again never pays twice. */
  async refund(creds: RazorpayCreds, paymentId: string, amountPaise: number, notes: Record<string, string>): Promise<RefundResult> {
    const out = await this.call<{ id: string; status: string }>(creds, 'POST', `/payments/${encodeURIComponent(paymentId)}/refund`, {
      amount: amountPaise,
      notes,
    }, { 'X-Refund-Idempotency': notes.refund_id });
    if (!out.id) throw new RazorpayUnknownError('Razorpay sent no refund id');
    return { id: out.id, status: out.status };
  }

  /** The refund this app asked for under `refundId`, or null when the payment has none. */
  async findRefund(creds: RazorpayCreds, paymentId: string, refundId: string): Promise<RefundResult | null> {
    const out = await this.call<{ items?: { id: string; status: string; notes?: Record<string, string> }[] }>(creds, 'GET', `/payments/${encodeURIComponent(paymentId)}/refunds?count=100`);
    if (!Array.isArray(out.items)) throw new RazorpayUnknownError('Razorpay sent no list of refunds');
    const r = out.items.find((x) => x.notes?.refund_id === refundId);
    return r ? { id: r.id, status: r.status } : null;
  }
}
