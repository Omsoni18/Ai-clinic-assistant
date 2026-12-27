import type { NextFunction, Request, Response } from 'express';
import { peekToken, requestToken } from './auth';
import { rateLimit } from './rate-limit';

/**
 * A ceiling on requests for the whole API, on top of the tighter limits on sign-in, booking,
 * the assistant and the directory. It stops a script from hammering any endpoint.
 *
 * A signed-in browser is counted by its session, so staff of one clinic sharing an office
 * network (one address) do not use up each other's allowance. Anyone else is counted by address.
 * Webhooks (signed by WhatsApp and Razorpay, which send from many addresses) and the health
 * check are not counted.
 */
const perMinute = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const SKIP = [/^\/health\b/, /^\/whatsapp\/webhook\b/, /^\/payments\/razorpay\/webhook\//];

export async function requestLimit(req: Request, res: Response, next: NextFunction) {
  const path = req.path;
  if (SKIP.some((r) => r.test(path))) return next();
  try {
    const session = peekToken(requestToken(req).token);
    if (session) await rateLimit(`api-session:${session.sid}`, perMinute('API_RATE_LIMIT_PER_MIN', 600), 60_000);
    else await rateLimit(`api-ip:${req.ip ?? 'unknown'}`, perMinute('API_ANON_RATE_LIMIT_PER_MIN', 300), 60_000);
  } catch (e) {
    const body = (e as { getResponse?: () => { retryAfterSeconds?: number } }).getResponse?.() ?? {};
    res.setHeader('Retry-After', String(body.retryAfterSeconds ?? 60));
    res.status(429).json({ statusCode: 429, message: 'Too many requests. Please wait a minute and try again.' });
    return;
  }
  next();
}
