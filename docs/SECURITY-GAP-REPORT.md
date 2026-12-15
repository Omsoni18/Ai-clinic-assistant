# Security gap report: login, authentication and access control

Audit date: 15 December 2026. Baseline: `main` at `390f636`, 135 of 135 API tests passing.

This report covers the login screen, the authentication backend, the database schema and how
access is enforced. It lists what is already solid, then every gap found, ranked. Each gap
says what the fix in this branch does.

## Status (2026-12-15)

Every Critical, High and Medium gap below is **fixed and covered by automated tests** (`apps/api/test/security.e2e.spec.ts`, 35 tests, plus updated existing suites: 170 of 170 API tests pass). The web screens were checked in a browser at phone and desktop size against a seeded database. Protection is enforced by the API and Postgres row-level security; the screens only follow what the server returns.

| Area | Where it is tested |
|---|---|
| OTP: parallel guessing, lockout, resend cooldown, per-IP limits, no plaintext or logged codes | `security.e2e` "OTP" |
| Portal choice grants nothing; workspace bound to session; role, clinic and patient ids from the client never trusted | `security.e2e` "portal logins", "sessions and privilege escalation" |
| Admin MFA, admin roles, support access only with the owner's time-limited grant | `security.e2e` "portal logins › platform admin" |
| Doctors only see patients they treat; emergency access with reason, 30 minutes, audited | `security.e2e` "clinical records" |
| Owner without a doctor profile, receptionist and accountant get no clinical data | `security.e2e`, `files.e2e` |
| Cross-clinic IDOR on patients, visits, prescriptions, files, bills | `security.e2e` "clinical records" (cross-clinic IDOR test), `auth-and-tenancy.e2e` |
| Patient portal: linking with consent and date of birth; appointment or prescription id alone never enough | `security.e2e` "patient portal", `admin-portal.e2e` |
| Step-up before refunds, bill cancel, gateway keys, data export and erase | `security.e2e` "finance", `billing.e2e`, `privacy.e2e` |
| HttpOnly cookie session, CSRF check, session revocation | `security.e2e` "browser cookies and CSRF" |
| Authenticator, recovery codes | `security.e2e` "authenticator and account recovery" |
| Security Center and owner clinic view | `security.e2e` "Security Center" |

## What is already solid (kept as is)

| Area | What exists | Where |
|---|---|---|
| Server-side OTP | 6-digit code from `crypto.randomInt`, hashed (never stored plain), 5-minute expiry, consumed atomically so a code signs in once | `src/auth/auth.service.ts` |
| Server-side sessions | The token only names a session; clinic and role are re-read from the database on every request, so sign-out, role change and staff removal apply at once | `src/common/auth.ts` |
| Idle and absolute expiry | 240 minutes idle, 12 hours maximum | `src/common/auth.ts` |
| Tenant isolation | Postgres row-level security, forced, on every clinic table; the API connects as a non-owner role and sets `app.clinic_id` per transaction | `migrations/*_tenant_isolation`, `src/db/prisma.service.ts` |
| Role checks | `@Roles()` guard on every staff endpoint; receptionists and accountants get contact details only | controllers, `patients.service.ts` |
| Treating-doctor rule for writing | Only the treating doctor can draft, edit and sign a prescription | `consultations.service.ts` |
| Patient portal IDOR | Portal prescription and cancel calls re-check that the row belongs to the signed-in number and answer 404, never 403 | `portal.service.ts` |
| Audit log | Every patient record read and change is logged; the app role cannot update or delete audit rows | `audit.service.ts`, migration |
| Encryption at rest (app level) | Patient files, prescription PDFs and gateway secrets use AES-256-GCM | `common/crypto.ts`, `storage.service.ts` |
| Transport headers | Helmet (HSTS, nosniff, frame deny), strict CORS origin, trusted-proxy-only client IP | `main.ts`, `proxy.ts` |
| Admin isolation | Platform admins are granted only from the server command line and see no patient data | `admin/*` |

## Gaps

Severity: **Critical** = patient data or accounts can be reached by the wrong person today.
**High** = a required control is missing. **Medium** = hardening.

### Critical

| # | Gap | Evidence | Fix in this branch |
|---|---|---|---|
| C1 | A clinic owner sees all clinical data (history, prescriptions, files, allergies) because the role guard always lets `OWNER` through, even when the owner is not a doctor. Owning the subscription is enough. | `Roles()` "Owners always pass"; `CLINICAL_ROLES = [OWNER, DOCTOR]` | Clinical access needs a doctor profile in the clinic. A non-doctor owner gets the contact-only view, and visits, prescriptions and files answer 403. |
| C2 | Any doctor in a clinic can read any patient's full history, any visit, any prescription PDF and any file in that clinic, with no care relationship. | `getVisit`, `pdfForStaff`, `files` only check clinic | Care-relationship rule: a doctor sees clinical data only for patients who have an appointment or visit with them. Anything else needs time-limited emergency access with a written reason, which is audited and raised as a security alert. |
| C3 | Session token kept in `localStorage`. Any script injected into the page can read it and use it from anywhere for 12 hours. | `apps/web/src/lib/api.ts` | Session moves to an `HttpOnly`, `Secure`, `SameSite=Strict` cookie that page scripts cannot read, with a CSRF token checked on every state-changing request. Bearer tokens still work for API clients and tests. |
| C4 | OTP attempt limit can be exceeded with parallel requests: attempts are read, compared, then incremented in a separate step. | `verifyOtp` | The attempt is claimed with one conditional update (`attempts < 5`) before the code is compared. |

### High

| # | Gap | Fix in this branch |
|---|---|---|
| H1 | No per-IP or per-number lockout across codes: 5 codes × 5 tries every 15 minutes means 480 guesses a day per number, unlimited numbers per IP. | Per-IP limits on requesting and verifying, a 30-second resend cooldown, and a 1-hour lock on a number after 10 wrong codes in an hour. Limits are stored in Postgres so they hold across restarts and instances. |
| H2 | Dev-mode OTPs are written to the server log. | No OTP is logged in any mode. Dev mode only returns it in the response (still off in production). |
| H3 | OTP hash is plain SHA-256 keyed by concatenation with the JWT secret. | HMAC-SHA256 with a separate `OTP_PEPPER` (falls back to the JWT secret), compared in constant time. |
| H4 | No MFA anywhere. Platform admins sign in with an SMS code alone. | TOTP authenticator app (RFC 6238) with 10 one-time recovery codes. Required for platform admins before any admin call; optional for doctors and owners. Secrets encrypted with `DATA_ENCRYPTION_KEY`. |
| H5 | No step-up for sensitive financial actions: refunds, cancelling bills and changing payment gateway keys need only a normal session. | These actions require a fresh second verification (OTP, or the authenticator code when enrolled) within the last 10 minutes. |
| H6 | Picking a portal is not a server concept. A signed-in session with no clinic can call the patient portal and the admin API alike. | Sessions are bound to one workspace (clinic, patient or platform admin) chosen from the list the server returns after OTP. Portal and admin endpoints check the bound workspace. |
| H7 | Patient portal trusts the mobile number alone: anyone who later gets a recycled number sees every record registered to it at every clinic, with no consent step. | Patients link each clinic once: they see which clinics have records for their number (names only), give consent, and confirm date of birth when the clinic has it on file. Records show only for linked clinics; links break if the clinic changes the patient's number or erases the record. |
| H8 | Platform admin is one all-powerful flag. | Admin roles: Support, Billing, Security and Super admin, each limited to its own calls. Support can only view a clinic's setup while the owner has granted time-limited support access. |
| H9 | No login history, failed-attempt record, device tracking or suspicious-login detection. | `security_events` table: sign-ins, failures, lockouts, new devices, MFA changes, emergency access, session revocations. A sign-in from a new device or network, or after several failures, raises an alert. |
| H10 | No Security Center for users. | `/security` page for every portal: last sign-in, active devices with sign-out, failed attempts, alerts, MFA settings, and (patients) who at which clinic opened their records. Owners also see their staff's security events. |

### Medium

| # | Gap | Fix in this branch |
|---|---|---|
| M1 | Platform admins cannot revoke a user's sessions or review who has admin access. | Security admins can sign a user out everywhere; access review lists admins, roles, MFA status and last sign-in. |
| M2 | No support tickets or plan-change requests from the clinic side. | Software section: support tickets and plan-change requests that platform admin handles. |
| M3 | Clinic finance and platform subscription billing share one settings page. | Finance section separates "Your subscription (paid to the platform)" from "Clinic billing (patients pay you)", each with its own permission. |
| M4 | Account recovery for MFA users is undefined. | Recovery codes (hashed, single use) and owner/admin reset with audit. Mobile OTP stays the recovery path for the number itself. |

### Not changed, and why

- **Database encryption at rest** is a hosting setting (Supabase, RDS and managed Postgres encrypt disks by default). App-level encryption already covers files, PDFs, gateway secrets and now MFA secrets.
- **Passwords**: the app has no passwords; mobile OTP plus optional authenticator is kept. Nothing to hash.
- **SMS delivery** is still not wired to a provider (known gap in README). Production sign-in needs it.
- **Doctor medical registration** is checked for presence and format, not against the NMC register, which has no public API.
