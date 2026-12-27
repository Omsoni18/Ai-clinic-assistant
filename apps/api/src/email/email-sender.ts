import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { circuit } from '../common/circuit-breaker';
import { env } from '../config/env';

/** Sends a sign-in code by email. Implementations must never log or store the code. */
export interface EmailCodeSender {
  readonly configured: boolean;
  send(to: string, code: string): Promise<void>;
}

/** "Name <address>" or a bare address. */
export function parseFrom(value: string): { name: string; email: string } | null {
  const m = value.trim().match(/^(?:"?([^"<]*?)"?\s*<([^<>\s]+@[^<>\s]+)>|([^<>\s]+@[^<>\s]+))$/);
  if (!m) return null;
  return { name: (m[1] ?? '').trim() || 'AI Clinic Assistant', email: (m[2] ?? m[3]).trim() };
}

/** Shows a@b.com as a•••@b.com, so the screen confirms where the code went without revealing it. */
export function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  return `${user.slice(0, 1)}•••@${domain}`;
}

const SUBJECT = 'Your sign-in code';
const text = (code: string) =>
  `Your sign-in code is ${code}\n\nIt works for 5 minutes. Never share it: we will never call or message you to ask for it.\nIf you did not try to sign in, ignore this email.`;
const html = (code: string) =>
  `<p>Your sign-in code is</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">${code}</p>` +
  '<p>It works for 5 minutes. Never share it: we will never call or message you to ask for it.</p>' +
  '<p style="color:#666">If you did not try to sign in, ignore this email.</p>';

const FAILED = 'Could not send the email right now. Please try again in a minute.';

/**
 * Email through a provider's HTTPS API (not SMTP, which many free hosts block).
 * Brevo: free 300 emails a day and can send from a single verified address without a domain.
 * Resend: free 3,000 a month, needs a verified domain to email anyone but yourself.
 */
export class HttpEmailSender implements EmailCodeSender {
  readonly configured = true;
  private readonly log = new Logger('EmailCodeSender');

  constructor(
    private readonly provider: 'brevo' | 'resend',
    private readonly apiKey: string,
    private readonly from: { name: string; email: string },
    private readonly fetchFn: typeof fetch = (...a) => fetch(...a),
  ) {}

  async send(to: string, code: string): Promise<void> {
    const req = this.provider === 'brevo'
      ? {
          url: 'https://api.brevo.com/v3/smtp/email',
          headers: { 'api-key': this.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: { sender: this.from, to: [{ email: to }], subject: SUBJECT, textContent: text(code), htmlContent: html(code) },
        }
      : {
          url: 'https://api.resend.com/emails',
          headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
          body: { from: `${this.from.name} <${this.from.email}>`, to: [to], subject: SUBJECT, text: text(code), html: html(code) },
        };
    let res: Response;
    try {
      res = await circuit(`Email (${this.provider})`).fetch(() => this.fetchFn(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(req.body), signal: AbortSignal.timeout(10_000) }));
    } catch (e) {
      this.log.error(`${this.provider} unreachable for ${maskEmail(to)}: ${(e as Error).name}`);
      throw new ServiceUnavailableException(FAILED);
    }
    if (!res.ok) {
      // The provider's message names the account problem (key, sender); it never contains the code.
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      this.log.error(`${this.provider} refused the email to ${maskEmail(to)}: HTTP ${res.status} ${String(body.message ?? '').slice(0, 120)}`);
      throw new ServiceUnavailableException(FAILED);
    }
  }
}

/** The Apps Script web app address: https://script.google.com/macros/s/<id>/exec (no other host). */
export function isAppsScriptUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && u.hostname === 'script.google.com' && /^\/macros\/s\/[\w-]{10,}\/exec$/.test(u.pathname) && !u.search;
  } catch { return false; }
}

/**
 * Email from your own Gmail, with no email company: a small Google Apps Script (docs/gmail-sender.gs)
 * runs in your Google account and sends the code with MailApp. We call it over HTTPS, because
 * Render's free plan blocks SMTP, so a Gmail app password cannot work there.
 * The script only ever sends the fixed sign-in-code email, and only with the shared secret, so even a
 * leaked secret cannot be used to send other content. Gmail allows about 100 emails a day this way.
 */
export class GmailScriptSender implements EmailCodeSender {
  readonly configured = true;
  private readonly log = new Logger('EmailCodeSender');

  constructor(
    private readonly scriptUrl: string,
    private readonly secret: string,
    private readonly name: string,
    private readonly fetchFn: typeof fetch = (...a) => fetch(...a),
  ) {}

  async send(to: string, code: string): Promise<void> {
    let res: Response;
    try {
      // Apps Script answers a POST with a redirect to its result; fetch follows it.
      res = await circuit('Email (gmail)').fetch(() => this.fetchFn(this.scriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ secret: this.secret, to, code, name: this.name }),
        redirect: 'follow',
        signal: AbortSignal.timeout(15_000),
      }));
    } catch (e) {
      this.log.error(`gmail script unreachable for ${maskEmail(to)}: ${(e as Error).name}`);
      throw new ServiceUnavailableException(FAILED);
    }
    const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    if (!res.ok || body?.ok !== true) {
      // "forbidden" means EMAIL_API_KEY differs from the script's SECRET; an HTML page means the
      // deployment is not "Anyone" or the address is not the /exec one. Never contains the code.
      this.log.error(`gmail script refused the email to ${maskEmail(to)}: HTTP ${res.status} ${body ? String(body.error ?? '').slice(0, 120) : 'not JSON (check the deployment access and address)'}`);
      throw new ServiceUnavailableException(FAILED);
    }
  }
}

export class MissingEmailSender implements EmailCodeSender {
  readonly configured = false;
  async send(): Promise<void> {
    throw new ServiceUnavailableException('Sign-in codes are not set up yet. Please contact support.');
  }
}

export function createEmailSender(): EmailCodeSender {
  const from = parseFrom(env.emailFrom);
  if (env.emailProvider === 'gmail') {
    if (isAppsScriptUrl(env.emailScriptUrl) && env.emailApiKey.length >= 24) {
      // Gmail always sends from the script owner's address; EMAIL_FROM only sets the display name.
      const name = from?.name ?? (env.emailFrom.replace(/[<>"]/g, '').trim() || 'AI Clinic Assistant');
      return new GmailScriptSender(env.emailScriptUrl, env.emailApiKey, name);
    }
    new Logger('EmailCodeSender').error('EMAIL_PROVIDER=gmail needs EMAIL_SCRIPT_URL (https://script.google.com/macros/s/…/exec) and EMAIL_API_KEY of at least 24 characters.');
    return new MissingEmailSender();
  }
  if ((env.emailProvider === 'brevo' || env.emailProvider === 'resend') && env.emailApiKey && from) {
    return new HttpEmailSender(env.emailProvider, env.emailApiKey, from);
  }
  return new MissingEmailSender();
}
