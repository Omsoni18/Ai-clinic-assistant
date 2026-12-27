# Security audit

Date: 15 December 2026. Covers the whole platform after PR 29 (secure sign-in, merged) and PR 30
(public directory, AI medical policy, voice notes, SMS, calendar). The detailed sign-in and
access-control audit, with every gap and its fix, is `docs/SECURITY-GAP-REPORT.md`.

## Summary

No known Critical or High issue is open. Two items need outside action before real patients:
SMS sign-in (MSG91) and hosting in India. One Medium item is open (voice-note files on erasure).

## Controls

| Area | Control | Tested in |
|---|---|---|
| Tenant isolation | Postgres row-level security on every clinic table, app connects without owner rights | `auth-and-tenancy`, `security` |
| Sessions | HttpOnly cookie, CSRF check, server-side sessions, idle and absolute expiry, remote sign-out | `security` |
| Sign-in codes | Random 6 digits, HMAC hashed, never logged or stored plain, lockouts, per-IP limits, resend cooldown; production refuses when no SMS provider is set | `security`, `sms` |
| Roles and portals | Workspace bound to the session; portal choice grants nothing; platform admin opens only through the admin passcode (hashed setting, one number, lockout) plus the authenticator, never through an SMS code; doctors see only patients they treat | `security`, `admin-portal` |
| Payments | Only Razorpay's signed webhook marks a link paid; browser success is never trusted; step-up for refunds | `billing`, `security` |
| Files | AES-256-GCM at rest, type checked from bytes, no-store headers | `files` |
| Privacy | DPDP export and erasure, consent records, audit log the app cannot edit | `privacy` |
| AI medical advice | Rules run before and after the AI on WhatsApp text, voice notes and the website; the AI has no medicine tools; violations logged without the user's words; repeat attempts go to staff | `medical-policy`, `ai-policy`, `discovery` |
| Public directory | Only verified, unchanged listings are visible; public responses carry no patient, staff, financial or internal data (tested by scanning responses for private fields); reads 120/min per IP, assistant 20/min, booking 10 per 10 min per user | `discovery` |
| Public booking | Needs an OTP sign-in at confirmation; can only book for records on the signed-in number; the appointment id alone grants nothing | `discovery` |
| Location | The browser asks only when the person taps "use my location"; coordinates are rounded to about 1 km before leaving the browser | browser check |
| Voice notes | Size limit 16 MB, audio type checked by magic bytes, download host checked, stored encrypted | `ai-policy` |
| Headers | Helmet: HSTS, nosniff, frame deny; strict CORS | `client-ip` and manual |

## Hardening, 27 December 2026

| Item | What is in place | Tested in |
|---|---|---|
| Passcode hashing | The admin passcode (the only password in the app) is hashed with Argon2id: 19 MiB, 3 passes, 16-byte salt. Older scrypt hashes still sign in; production logs a reminder to replace them. One-time codes and access codes stay as keyed HMACs: they are random and short-lived or 80 bits long, so a slow hash adds nothing. | `admin-passcode` |
| API keys | Read only by the API. A test fails if web code reads a secret setting or contains a key. | `security-rules` |
| Roles | Clinic routes without `@Roles` or `@AnyStaff` are refused. A test walks every route: none but the public ones answer without a sign-in, and each role is refused every route outside its list. | `security-rules` |
| SQL injection | Only parameterised queries. A test fails if a raw text query is added, and tries injection strings in search. | `security-rules` |
| Rate limits | Per person: dictation 40, uploads 60, WhatsApp replies 150, simulator 100, prescription re-sends 30 in 10 minutes; exports, emergency access and tickets 20, new organisations 10 an hour. Per address: prescription QR and PDF links 60 a minute. WhatsApp AI answers 40 in 10 minutes per chat, then staff take over; emergency replies are never limited. | `security-rules` |
| Cookies | Over HTTPS the session, device and Google sign-in cookies are named `__Host-…` (Secure, HttpOnly, SameSite=Strict, this exact address only). Sessions from before the change work until they end. | `security-rules` |

## Open items

| # | Severity | Item | Plan |
|---|---|---|---|
| S1 | Medium | WhatsApp voice-note files are not deleted when a patient is erased (the chat rows are). | Delete `voice/<clinic>/<message>` files for the patient's messages in the erasure flow; add a test. |
| S2 | Low | The API-wide ceiling and directory limits are kept in memory, so they reset on restart and are per instance. Sign-in and costly actions are counted in Postgres. | Before running more than one API instance, call `setCounterStore(redisCounterStore(client))` at start-up (`src/common/rate-limit.ts`). |
| S3 | Low | Map tiles load from OpenStreetMap, which sees the visitor's IP and the map area. | Self-host tiles or use a paid tile provider with a privacy agreement for production. |
| S4 | Low | Doctor registration numbers are shown as supplied by the clinic. | Labelled on every card as "not checked against the council register". |
| S5 | Info | The medical-advice classifier is rule-based. | New phrasings found in the policy log should be added with tests. |
