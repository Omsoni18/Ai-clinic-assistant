# Security audit, 16 December 2026

Full pass over the API, the web app, deployment files, dependencies and the whole git history,
building on the earlier login and access-control audit ([SECURITY-GAP-REPORT.md](SECURITY-GAP-REPORT.md),
fixed in PRs 29 to 38). Baseline: `main` at `f1bcd42`, 397 of 397 API tests passing.
After this change: 406 of 406 passing, web app builds, and every public and staff page was opened
in a real browser with the new headers with no blocked content.

## Summary

| Area | Finding | Status |
|---|---|---|
| Secrets in git | Every version of every file in all 88 commits scanned (detect-secrets plus pattern search). Only test placeholders and the documented development database password. No real key was ever committed. | Clean, nothing to rotate |
| API keys in the browser | Gemini, WhatsApp, MSG91 and Razorpay keys are read only by the API. The browser only gets `NEXT_PUBLIC_*` values (API path and support contact details), which are not secrets. Clinic Razorpay keys are stored encrypted (AES-256-GCM). | Clean |
| `.env` files | Ignored by git and by the Docker build. | Clean |
| Weak production settings | A server could start in production with `JWT_SECRET="change-me"` (anyone could forge sessions), no encryption key, or the development database password. | **Fixed**: production refuses to start and names the setting |
| Stored XSS | A clinic owner could save a map link like `javascript:…`. It showed as a "Map" button in patients' portal, so one click ran script as the patient. | **Fixed** (server refuses it, old values are hidden, links are checked again in the browser) |
| Website security headers | The API had them, the website pages had none: no Content Security Policy, could be framed (clickjacking), advertised Next.js. | **Fixed** |
| Rate limiting | Sign-in, booking, the assistant and the directory were limited; other endpoints had no ceiling. | **Fixed**: API-wide limit |
| WhatsApp webhook check | Echoed the challenge as HTML, accepted the example token `change-me`, compared it in variable time. | **Fixed** |
| Admin pages | Already locked on the server (passcode + authenticator + administrator code). Admin and sign-in pages could still be listed by search engines. | **Fixed**: kept out of search results |
| Dependencies | One high-severity advisory (`effect`, via Prisma), several patch releases behind. Two unused packages (`bullmq`, `ioredis`) and an unused Redis container open on the network. | **Fixed** (one dev-only moderate advisory remains, see below) |
| Debug mode | Production ignores the dev sign-in code switch. The Render blueprint ran in demo mode (codes on screen). | **Fixed**: `DEMO_MODE=false`; needs MSG91 set first, see below |

## What already held up (checked, not changed)

- Every one of about 200 API routes has an explicit rule: public, signed-in, patient portal, platform admin, or a clinic role list. The global guard denies anything unmarked.
- Clinics are isolated by Postgres row-level security; the API runs as a restricted role.
- Sessions are HttpOnly, Secure, SameSite=Strict cookies with a CSRF token; they are checked against the database on every request.
- No passwords exist for users (mobile OTP plus optional authenticator). The one admin passcode is a salted scrypt hash; OTPs and access codes are HMAC-SHA256 hashed; all compared in constant time.
- Request bodies are validated with zod schemas; no raw SQL is built from input.
- React escapes all text; no `dangerouslySetInnerHTML`, `eval` or `innerHTML` in the web app.
- Uploaded files are checked by their content (PDF, JPG, PNG, WebP only), stored encrypted, and served with `nosniff`.
- Razorpay and WhatsApp webhooks verify signatures; without a secret they refuse everything.
- CORS allows only `WEB_ORIGIN`, without credentials. The browser uses `/api` on the same site anyway.
- No source maps are shipped; `.git`, `.env` and backups are not served or copied into images.

## Changes in this branch

### API

- `src/config/production-check.ts`: with `NODE_ENV=production` the API stops at start-up if `JWT_SECRET` is missing, shorter than 32 characters or an example value; if `DATA_ENCRYPTION_KEY` is not 32 bytes; if `DATABASE_URL` uses the development `clinic_app` password or the owner role (which would skip clinic isolation); if `WHATSAPP_VERIFY_TOKEN` is `change-me`; or if `WEB_ORIGIN` is `*`. Missing separate peppers only warn. Development, tests and the Render demo are not affected.
- `src/common/safe-url.ts`: links that are shown to other people must be `http(s)`. The clinic map link is validated with it, and map and website links already in the database are dropped from API answers (directory, patient portal, WhatsApp bot) if they are not `http(s)`.
- `src/common/request-limit.ts`: every API call counts against a per-minute ceiling: 600 per signed-in session, 300 per address before sign-in (`API_RATE_LIMIT_PER_MIN`, `API_ANON_RATE_LIMIT_PER_MIN`). Sessions are counted separately so a clinic's staff behind one office address do not block each other. Webhooks and `/health` are not counted. Answers 429 with `Retry-After`.
- WhatsApp webhook verification echoes the challenge as plain text, only when it is a plain token, never accepts `change-me`, and compares in constant time.
- The device cookie id is now made with `crypto.randomBytes` instead of `Math.random`.
- CORS ignores a `*` in `WEB_ORIGIN`.

### Website

- Security headers on every page (`next.config.ts`): Content Security Policy (scripts, styles, fonts and API calls only from this site; images also from OpenStreetMap tiles; no plugins; no framing; forms post only here), `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy, a permissions policy (microphone and location for this site only, camera and payment off), `Cross-Origin-Opener-Policy`, and HSTS in production. `X-Powered-By` removed.
- Links from data (map, website, directions, WhatsApp documents) go through `safeHref`, which drops anything that is not `http(s)`.
- Private pages and `/login/*` send `X-Robots-Tag: noindex, nofollow`. `robots.txt` blocks `/api/` only, so it does not list private addresses for anyone to read.

### Dependencies and clean-up

- Patch and minor updates: Nest 12.7.1, Next 16.5.2, `@google/genai` 3.10.0, `@swc/core`, `@types/react`.
- `effect` forced to 3.22.1 or later (high-severity ReDoS advisory GHSA-7589-6fvf-x4pw, pulled in by Prisma).
- Removed `bullmq` and `ioredis` (never imported) and the Redis container from `docker-compose.yml`. It had no password and was open on port 6379 to the local network.
- The development Postgres container now listens on 127.0.0.1 only.

### Remaining, with reason

- `glob` 7 (moderate, GHSA-c6wh-w8c3-cv3g) inside `ts-node-dev`, used only by `pnpm dev`. It is not in the production server and the advisory needs a path with braces. Replacing `ts-node-dev` is a separate tidy-up.
- The CSP allows inline scripts because Next.js needs them without per-request nonces. Everything else is locked to this site, and there are no HTML injection points.
- `prisma` 8 is still a release candidate; staying on 7.10.1.

## Your action

1. **Render demo mode is now off in `render.yaml` (`DEMO_MODE=false`).** Demo mode showed the sign-in code on screen, so anyone could sign in as any mobile number. Until SMS (DLT) is approved, codes go by email: set `EMAIL_PROVIDER`, `EMAIL_API_KEY` and `EMAIL_FROM` (Brevo's free plan works without a domain) before this deploys, or only the passcode admin can sign in. See `docs/RENDER.md`, "Sign-in codes".
2. On any production server, make sure `OTP_PEPPER` and `ACCESS_CODE_PEPPER` have their own long random values (Render generates `ACCESS_CODE_PEPPER` already).

## Sign-in codes by email (until SMS is approved)

- Codes go by email only while no SMS provider is set; SMS takes over by itself once MSG91 is configured.
- An existing account always gets codes at its own saved email; a typed email is used only to open a brand-new number, and never one another account already uses. Nobody can attach their email to someone else's existing account by signing in.
- An existing account without an email needs one added by its organisation owner (only if it has none), a platform admin (audited; replacing an email signs the person out everywhere), or the person themselves (code sent to the new address; replacing an existing email needs a fresh check first).
- An account that has only ever signed in by email has not proven it holds the mobile number, so a clinic's patient records open for it only with the date of birth on file, and clinic names stay hidden until then.
- Codes are never logged; emails come through the provider's HTTPS API (many free hosts block SMTP).
- `EMAIL_PROVIDER=gmail` sends from the owner's Gmail through their own Apps Script. Only a `https://script.google.com/macros/s/…/exec` address is accepted, a secret of at least 24 characters is required, and the script sends only the fixed six-digit-code email, so a leaked secret cannot send other content.

## Sign in with Google (optional)

- Turned on only when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set. Standard authorization-code flow with PKCE: the state, nonce and verifier sit in a signed, HttpOnly, SameSite=Strict cookie that lasts 10 minutes and is cleared after one use.
- The ID token comes straight from Google's token endpoint over TLS; its issuer, audience, expiry, nonce and `email_verified` are all checked. Only the email is used.
- A Google email opens only the account that already has that email. A new email must give a mobile number that has no account yet, so nobody can take over an existing number through Google.
- Google replaces the code only: access codes, roles, admin passcode plus authenticator, and step-up checks are unchanged. Start and finish are rate limited per address.

## Tests

`test/hardening.e2e.spec.ts` (9 tests): link validation and the clinic map link, the WhatsApp check, the API-wide limit for addresses and sessions, security headers and CORS, and the production settings check. `test/email-sign-in.e2e.spec.ts` (10) and `test/google-sign-in.e2e.spec.ts` (5) cover the two new sign-in paths.
