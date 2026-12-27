import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { circuit } from '../common/circuit-breaker';
import { env } from '../config/env';

/**
 * "Sign in with Google" (OpenID Connect, authorization code flow with PKCE).
 *
 * 1. start(): random state, nonce and PKCE verifier, kept in a signed HttpOnly cookie for 10
 *    minutes, and the Google URL to open. Google sends the browser back to /login/google.
 * 2. finish(): the page posts the code and state. The state must match the cookie; the code is
 *    exchanged with Google directly (server to server, over TLS, with the client secret and the
 *    PKCE verifier), and the ID token is checked: issuer, audience, expiry, nonce, verified email.
 *    Only a verified email comes out. Nothing from the browser is trusted beyond the code.
 */
export const GOOGLE_COOKIE = 'cs_google';
const TTL_MS = 10 * 60_000;
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const sign = (data: string) => createHmac('sha256', env.jwtSecret).update(`google:${data}`).digest('base64url');

/** Signs a small JSON value (cookie or new-account ticket) so the browser cannot change it. */
export function seal(value: object): string {
  const data = b64u(JSON.stringify(value));
  return `${data}.${sign(data)}`;
}

export function unseal<T extends { exp: number }>(sealed: string | undefined): T | null {
  if (!sealed) return null;
  const [data, mac] = sealed.split('.');
  if (!data || !mac) return null;
  const want = Buffer.from(sign(data));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const v = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as T;
    return typeof v.exp === 'number' && v.exp > Date.now() ? v : null;
  } catch {
    return null;
  }
}

export interface GoogleFlow { state: string; nonce: string; verifier: string; portal?: string; register?: boolean; exp: number }
export interface NewAccountTicket { email: string; portal?: string; exp: number }

@Injectable()
export class GoogleAuthService {
  private readonly log = new Logger('GoogleAuth');
  fetchFn: typeof fetch = (...a) => fetch(...a);

  get enabled() { return !!env.googleClientId && !!env.googleClientSecret; }
  get redirectUri() { return `${env.publicBaseUrl.replace(/\/$/, '')}/login/google`; }

  start(portal?: string, register = false): { url: string; cookie: string } {
    if (!this.enabled) throw new ServiceUnavailableException('Sign in with Google is not set up.');
    const flow: GoogleFlow = {
      state: b64u(randomBytes(24)), nonce: b64u(randomBytes(24)), verifier: b64u(randomBytes(48)), portal, register, exp: Date.now() + TTL_MS,
    };
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: env.googleClientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: 'openid email',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: b64u(createHash('sha256').update(flow.verifier).digest()),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
    return { url: url.toString(), cookie: seal(flow) };
  }

  /** Returns the verified email (lower case), and the portal and page (Log in or Register) chosen before going to Google. */
  async finish(code: string, state: string, cookie: string | undefined): Promise<{ email: string; portal?: string; register: boolean }> {
    if (!this.enabled) throw new ServiceUnavailableException('Sign in with Google is not set up.');
    const flow = unseal<GoogleFlow>(cookie);
    const fail = () => new BadRequestException({ message: 'Google sign-in did not complete. Please try again.', code: 'GOOGLE_FAILED' });
    if (!flow || flow.state.length !== state.length || !timingSafeEqual(Buffer.from(flow.state), Buffer.from(state))) throw fail();

    let res: Response;
    try {
      res = await circuit('Google sign-in').fetch(() => this.fetchFn('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code, client_id: env.googleClientId, client_secret: env.googleClientSecret,
          redirect_uri: this.redirectUri, grant_type: 'authorization_code', code_verifier: flow.verifier,
        }).toString(),
        signal: AbortSignal.timeout(10_000),
      }));
    } catch (e) {
      this.log.error(`Google token endpoint unreachable: ${(e as Error).name}`);
      throw new ServiceUnavailableException('Could not reach Google. Please try again.');
    }
    const body = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string };
    if (!res.ok || !body.id_token) {
      this.log.warn(`Google refused the sign-in code: HTTP ${res.status} ${String(body.error ?? '').slice(0, 60)}`);
      throw fail();
    }
    // Received straight from Google's token endpoint over TLS, so the issuer is already proven
    // (OpenID Connect Core 3.1.3.7); the claims are still checked one by one.
    let claims: { iss?: string; aud?: string | string[]; exp?: number; nonce?: string; email?: string; email_verified?: boolean | string };
    try {
      claims = JSON.parse(Buffer.from(body.id_token.split('.')[1] ?? '', 'base64url').toString('utf8'));
    } catch {
      throw fail();
    }
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const ok = ISSUERS.has(claims.iss ?? '') && aud.includes(env.googleClientId) && (claims.exp ?? 0) * 1000 > Date.now()
      && claims.nonce === flow.nonce && (claims.email_verified === true || claims.email_verified === 'true') && !!claims.email;
    if (!ok) throw fail();
    return { email: claims.email!.trim().toLowerCase(), portal: flow.portal, register: !!flow.register };
  }
}
