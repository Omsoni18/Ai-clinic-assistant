import { loadEnv } from './load-env';

loadEnv();

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`Missing env var ${name}`);
  return v;
}

/** Backblaze shows its endpoint without https://, so a bare address is accepted. */
export function bucketEndpoint(raw: string) {
  const given = raw.trim().replace(/\/+$/, '');
  return !given || given.includes('://') ? given : `https://${given}`;
}

export const env = {
  get databaseUrl() { return required('DATABASE_URL'); },
  get jwtSecret() { return required('JWT_SECRET'); },
  get port() { return Number(process.env.PORT ?? 4000); },
  get publicBaseUrl() { return process.env.PUBLIC_BASE_URL ?? 'http://localhost:3000'; },
  get apiPublicUrl() { return process.env.API_PUBLIC_URL ?? 'http://localhost:4000'; },
  /**
   * Which hops in X-Forwarded-For to believe. By default only proxies on this machine or the
   * private network (the web app's /api proxy, a load balancer), so a browser talking to the
   * API directly cannot fake its address. Set a number of hops, or a list of addresses, if the
   * proxies are elsewhere.
   */
  get trustProxy(): string | number | boolean {
    const v = (process.env.TRUST_PROXY ?? 'loopback, linklocal, uniquelocal').trim();
    if (v === 'true' || v === 'false') return v === 'true';
    return /^\d+$/.test(v) ? Number(v) : v;
  },
  get webOrigin() { return process.env.WEB_ORIGIN ?? 'http://localhost:3000'; },
  /**
   * S3-compatible bucket for uploaded files and PDFs (docs/SCALING.md). Empty: the local disk
   * (STORAGE_DIR), which only works with one server and is wiped on hosts without a disk.
   */
  get storageS3() {
    const v = (n: string) => (process.env[n] ?? '').trim();
    const endpoint = bucketEndpoint(v('STORAGE_S3_ENDPOINT'));
    // The region is part of the signature. Backblaze and AWS name it in the address.
    const region = v('STORAGE_S3_REGION') || endpoint.match(/\/\/s3[.-]([a-z0-9-]+)\.(?:backblazeb2|amazonaws)\.com$/)?.[1] || 'auto';
    return {
      endpoint, bucket: v('STORAGE_S3_BUCKET'), region,
      accessKeyId: v('STORAGE_S3_ACCESS_KEY_ID'), secretAccessKey: v('STORAGE_S3_SECRET_ACCESS_KEY'),
    };
  },
  /** Database connections each server may open. Servers x this must stay under the database's limit. */
  get dbPoolMax() { return Math.max(2, Math.floor(Number(process.env.DB_POOL_MAX)) || 10); },
  get storageDir() { return process.env.STORAGE_DIR ?? './storage'; },
  /** Key for hashing OTPs (HMAC-SHA256). Falls back to JWT_SECRET; set its own value in production. */
  get otpPepper() { return process.env.OTP_PEPPER || required('JWT_SECRET'); },
  /** Seconds before another code can be sent to the same number. */
  get otpResendSeconds() { return Number(process.env.OTP_RESEND_SECONDS ?? 30); },
  /** Codes one number may be sent in 15 minutes. */
  get otpCodesPer15Min() { return Number(process.env.OTP_CODES_PER_15_MIN ?? 5); },
  /** Codes one IP address may request in 15 minutes (all numbers together). */
  get otpIpRequestsPer15Min() { return Number(process.env.OTP_IP_REQUESTS_PER_15_MIN ?? 30); },
  /** Code checks one IP address may make in 15 minutes. */
  get otpIpVerifiesPer15Min() { return Number(process.env.OTP_IP_VERIFIES_PER_15_MIN ?? 60); },
  /** Wrong codes for one number within the lock window before the number is locked. */
  get otpFailuresBeforeLock() { return Number(process.env.OTP_FAILURES_BEFORE_LOCK ?? 10); },
  get otpLockMinutes() { return Number(process.env.OTP_LOCK_MINUTES ?? 60); },
  /** SMS provider for sign-in codes: 'msg91' or 'none'. */
  get smsProvider() { return (process.env.SMS_PROVIDER ?? 'none').trim().toLowerCase(); },
  get msg91AuthKey() { return (process.env.MSG91_AUTH_KEY ?? '').trim(); },
  /** DLT-approved MSG91 OTP template id (the template text must contain ##OTP##). */
  get msg91OtpTemplateId() { return (process.env.MSG91_OTP_TEMPLATE_ID ?? '').trim(); },
  /** Optional DLT template for provider contact verification codes; the sign-in template is used when empty. */
  get msg91ContactTemplateId() { return (process.env.MSG91_CONTACT_TEMPLATE_ID ?? '').trim(); },
  /** Platform-admin passcode sign-in: Argon2id hash (see src/auth/admin-passcode.ts). Empty turns it off. */
  get adminPasscodeHash() { return (process.env.ADMIN_PASSCODE_HASH ?? '').trim(); },
  /** The one mobile number the admin passcode works for (10 digits or with 91). */
  get adminPasscodeMobile() {
    const d = (process.env.ADMIN_PASSCODE_MOBILE ?? '').replace(/\D/g, '');
    return d.length === 10 ? `91${d}` : d;
  },
  /**
   * Key for hashing hospital, clinic and administrator access codes (HMAC-SHA256). Falls back to
   * OTP_PEPPER, then JWT_SECRET; set its own long random value in production. Changing it makes
   * every existing access code stop working.
   */
  get accessCodePepper() { return process.env.ACCESS_CODE_PEPPER || process.env.OTP_PEPPER || required('JWT_SECRET'); },
  /**
   * Deployment-only reset of the administrator access code: an ISO time. If the passcode admin has
   * no administrator code made after this time, their next passcode + authenticator sign-in may
   * issue a new one (and revokes the old ones). Unset: only when they never had one.
   */
  get adminAccessCodeResetAt() {
    const v = (process.env.ADMIN_ACCESS_CODE_RESET_AT ?? '').trim();
    const d = v ? new Date(v) : null;
    return d && !Number.isNaN(d.getTime()) ? d : null;
  },
  /** Access code tries one IP address may make in 15 minutes (right or wrong). */
  get accessCodeIpTriesPer15Min() { return Number(process.env.ACCESS_CODE_IP_TRIES_PER_15_MIN ?? 60); },
  /** Wrong access codes one account may enter in 15 minutes before it is locked out for the rest of the window. */
  get accessCodeFailuresBeforeLock() { return Number(process.env.ACCESS_CODE_FAILURES_BEFORE_LOCK ?? 5); },
  /** Email for sign-in codes when no SMS provider is set: 'gmail', 'brevo', 'resend' or 'none'. */
  get emailProvider() { return (process.env.EMAIL_PROVIDER ?? 'none').trim().toLowerCase(); },
  get emailApiKey() { return (process.env.EMAIL_API_KEY ?? '').trim(); },
  /** Sender, e.g. "AI Clinic Assistant <codes@example.in>". With Brevo it must be a verified sender. */
  get emailFrom() { return (process.env.EMAIL_FROM ?? '').trim(); },
  /** EMAIL_PROVIDER=gmail: the web app address of the Google Apps Script that sends from your Gmail. */
  get emailScriptUrl() { return (process.env.EMAIL_SCRIPT_URL ?? '').trim(); },
  /** "Sign in with Google" (OAuth client from Google Cloud). Both empty turns it off. */
  get googleClientId() { return (process.env.GOOGLE_CLIENT_ID ?? '').trim(); },
  get googleClientSecret() { return (process.env.GOOGLE_CLIENT_SECRET ?? '').trim(); },
  get otpDevMode() { return process.env.OTP_DEV_MODE === 'true' && process.env.NODE_ENV !== 'production'; },
  /** Google Gemini key for the AI features. Free from aistudio.google.com. Empty turns AI off. */
  get geminiApiKey() { return (process.env.GEMINI_API_KEY ?? '').trim(); },
  get geminiModel() { return process.env.GEMINI_MODEL || 'gemini-3.8-flash'; },
  /** Tried once when the main model is busy or over its free limit. 'none' turns it off. */
  get geminiFallbackModel() {
    const v = process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite';
    return v === 'none' ? '' : v;
  },
  /** Speech-to-text for doctor dictation: 'gemini', 'none', or 'auto' (gemini when a key is set). */
  get sttProvider() {
    const v = (process.env.STT_PROVIDER ?? '').trim();
    return !v || v === 'auto' ? (this.geminiApiKey ? 'gemini' : 'none') : v;
  },
  get whatsappMode() { return (process.env.WHATSAPP_MODE ?? 'simulator') as 'simulator' | 'cloud'; },
  get whatsappAccessToken() { return process.env.WHATSAPP_ACCESS_TOKEN ?? ''; },
  get whatsappVerifyToken() { return process.env.WHATSAPP_VERIFY_TOKEN ?? ''; },
  get whatsappAppSecret() { return process.env.WHATSAPP_APP_SECRET ?? ''; },
  get whatsappGraphVersion() { return process.env.WHATSAPP_GRAPH_VERSION ?? 'v23.0'; },
  /** The platform's own WhatsApp Business phone_number_id, used only to send contact verification codes. */
  get whatsappPlatformPhoneNumberId() { return (process.env.WHATSAPP_PLATFORM_PHONE_NUMBER_ID ?? '').trim(); },
  /** Approved WhatsApp authentication template (one code parameter, copy-code button). */
  get whatsappVerifyTemplate() { return (process.env.WHATSAPP_VERIFY_TEMPLATE ?? 'contact_verification').trim(); },
  get whatsappVerifyTemplateLang() { return (process.env.WHATSAPP_VERIFY_TEMPLATE_LANG ?? 'en').trim(); },
};
