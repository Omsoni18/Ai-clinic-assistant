# AI Clinic Assistant

A public directory where anyone can find verified doctors, clinics, hospitals, companies and finance offices, contact them and book, plus a WhatsApp-first workspace for small Indian clinics and businesses: booking, a token queue, patient records, AI-drafted prescriptions the doctor reviews and signs, and a WhatsApp booking bot. This is milestone 1 of the product spec.

## What's in milestone 1

- **Login and roles.** Mobile OTP login. Roles: owner, doctor, receptionist, nurse, accountant. One user can belong to several clinics.
- **Clinic setup.** Clinic profile, branches, staff, doctors with registration details, fees and weekly timings, holidays.
- **Calendar and queue.** Open slots from doctor timings minus holidays and bookings, desk and walk-in booking, per-doctor daily tokens, status flow (booked, checked in, in consultation, done, no-show, cancelled), reschedule.
- **Patient records.** Search, family links, allergies and chronic conditions. What each role sees is limited (receptionists see contact details only), and every record read is written to the audit log.
- **Prescriptions.** The doctor dictates (or types) the consultation, the AI (Google Gemini) structures it into a draft, drugs are matched against the drug list with warnings (allergy, unknown drug, missing dose, high frequency, long duration), the doctor edits and signs, and a PDF with NMC fields and a verification QR code is generated and sent to the patient on WhatsApp. If AI is unavailable the doctor can write the prescription by hand. The AI never adds or suggests anything the doctor didn't say.
- **Other businesses.** At sign-up the owner picks the kind of business: a clinic (eleven kinds), or a gym, wellness centre, diagnostic lab, diet practice, CA or tax office, financial or insurance advisor, software or IT company, or other business. Non-clinics get their own words in English, Hindi and Gujarati (client or member instead of patient, consultant, trainer or advisor instead of doctor, business instead of clinic), start and finish appointments with one tap, and have no prescriptions, vitals, health history or medical registration fields. The AI receptionist is told the kind of business and its words.
- **WhatsApp bot.** Patients book, cancel, reschedule, check their queue position and fetch their latest prescription. Emergency and self-harm phrases (English, Hindi, Gujarati) get an immediate safety reply with helpline numbers and are handed to staff. Staff can take over a chat from the inbox. A simulator page lets you try the bot without a WhatsApp account.

Milestone 2: reminders, Razorpay UPI billing, day-end summary, Hindi and Gujarati screens and PDFs.

## Public website and directory

The root address `/` is a public homepage; no sign-in is needed to browse. Sign-in is asked for only when a private page or a booking needs it, and the person returns to that page afterwards. Patients and clients land on their dashboard at `/me` (appointments, Add New Appointment, WhatsApp Conversations, records or invoices, notifications, profile, settings). Staff open their workspace at `/today`.

- **Find:** `/doctors`, `/hospitals`, `/clinics`, `/companies`, `/finance`, `/nearby`, `/search` with filters (specialty, availability, fee, distance), list and map views, and profiles at `/listing/<id>` and `/doctors/<id>`.
- **Contact:** Call Now (`tel:`), WhatsApp (opens wa.me with an editable message; nothing is sent automatically), Get Directions (only from the address or map point the clinic gave).
- **Book:** `/appointment/<id>` picks doctor, branch, date and time; the person confirms their mobile with a code only at the last step and can only book for records on their own number.
- **Verified only:** owners fill **Settings → Public listing**; a platform admin verifies it at `/admin/listings`. Any later change to the public details hides the listing until it is verified again. Nothing is shown before that: there are no sample providers.
- **Assistant:** the floating "Ask the assistant" widget finds providers, gives contact details and directions, and helps book. It never recommends medicines, dosages, diagnoses, treatments, home remedies, supplements, tests or medication changes, on the website, WhatsApp text or WhatsApp voice notes. Those requests get: "I cannot recommend medicines, dosages, diagnoses or treatments. I can help you find a qualified doctor, clinic or hospital. Would you like to search for a healthcare professional near your selected location?" Emergencies are told to call 108 or 112 first.
- **Calendar:** staff have day, week and month views at `/calendar`. Today keeps showing the last queue when the connection drops.

## Documentation

| Topic | File |
|---|---|
| Product audit | [docs/COMPLETE_PRODUCT_AUDIT.md](docs/COMPLETE_PRODUCT_AUDIT.md) |
| What is missing | [docs/MISSING_REQUIREMENTS.md](docs/MISSING_REQUIREMENTS.md) |
| Next steps | [docs/IMPLEMENTATION_ROADMAP.md](docs/IMPLEMENTATION_ROADMAP.md) |
| Security | [docs/SECURITY_AUDIT.md](docs/SECURITY_AUDIT.md), [docs/SECURITY-GAP-REPORT.md](docs/SECURITY-GAP-REPORT.md) |
| Deploying | [docs/PRODUCTION_DEPLOYMENT.md](docs/PRODUCTION_DEPLOYMENT.md), [docs/DEPLOY.md](docs/DEPLOY.md), [docs/RENDER.md](docs/RENDER.md) |
| Logs, speed, tracing, time limits, tests | [docs/RELIABILITY.md](docs/RELIABILITY.md) |
| Backups | [docs/BACKUP_RECOVERY.md](docs/BACKUP_RECOVERY.md), [docs/BACKUP.md](docs/BACKUP.md) |
| Settings | [docs/ENVIRONMENT_VARIABLES.md](docs/ENVIRONMENT_VARIABLES.md) |
| Tests | [docs/TEST_REPORT.md](docs/TEST_REPORT.md) |
| Changes | [docs/RELEASE_NOTES.md](docs/RELEASE_NOTES.md) |

## Layout

```
apps/api   NestJS API, Prisma, Postgres (port 4000)
apps/web   Next.js web app (port 3000)
```

## A free link that is always there

To get a permanent link without Codespaces, deploy it for free on Render and Supabase: see [docs/RENDER.md](docs/RENDER.md). To keep it on all month with no hour limit, move it to Fly.io's free plan: [docs/FLY.md](docs/FLY.md).

## Try it in your browser (GitHub Codespaces)

No installs needed. On the repository page click **Code**, then the **Codespaces** tab, then **Create codespace on main**. If you want AI features, GitHub asks for a `GEMINI_API_KEY` on the create page (free from aistudio.google.com); you can leave it empty. The first start takes about 5 minutes while it installs everything and loads demo data. When the terminal says the app is starting, open the **Ports** tab and click the globe next to port **3000**.

The setup lives in `.devcontainer/`. The web app forwards `/api/*` to the API, so only port 3000 needs to be open in the browser.

## Running locally

Requirements: Node 22+, pnpm 10, Docker (or your own Postgres 16).

```bash
pnpm install
docker compose up -d                       # Postgres (creates the clinic_app role)
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
cd apps/api
pnpm db:deploy                             # runs migrations as the owner role
pnpm db:seed                               # demo clinic, staff, patients, sample drug list
cd ../..
pnpm dev                                   # API on :4000, web on :3000
```

Open http://localhost:3000 and log in with one of the demo numbers. In dev mode the OTP is shown on the login screen.

| Mobile | Who | Role |
|---|---|---|
| 9000000001 | Dr. Priya Shah | Owner and doctor |
| 9000000002 | Dr. Rahul Mehta | Doctor |
| 9000000003 | Komal Patel | Receptionist |
| 9000000004 | Neha Desai | Nurse |
| 9000000005 | Jignesh Shah | Accountant |

To try the bot, open **WhatsApp simulator** in the menu and message the clinic as a patient.

### Turning on AI

Prescription drafting, voice dictation and the bot use Google Gemini. Get a free key at [aistudio.google.com](https://aistudio.google.com) (**Get API key**) and set `GEMINI_API_KEY` in `apps/api/.env`. The model is set by `GEMINI_MODEL` (default `gemini-3.8-flash`). Without a key, everything else works and the doctor types or writes prescriptions by hand.

**The free tier is for demos only.** Google may use what is sent on the free tier to improve its models, so do not use it with real patients. For a live clinic, turn on billing for the key's Google Cloud project (paid tier data is not used that way).

The doctor's microphone button sends the recording to Gemini for a word-for-word transcript (`STT_PROVIDER=auto` uses Gemini whenever a key is set; `none` turns it off). WhatsApp voice notes are not transcribed yet; the bot asks the patient to type.

### Tests

```bash
createdb clinic_test   # once; tests use the clinic_test database
cd apps/api && pnpm test
```

The tests boot the real API against Postgres with a fake Gemini client, and cover login, clinic isolation, booking conflicts, the consultation flow and the bot.

## Clinic isolation

Every clinic-owned table has Postgres row-level security, forced even for the table owner. The API connects as `clinic_app`, a non-superuser, and every request runs inside a transaction that sets `app.clinic_id`, so a query can only ever see its own clinic's rows. Migrations run as the owner (`MIGRATION_DATABASE_URL`). `audit_logs` cannot be updated or deleted by the app role.

## Environment variables (API)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Connection as `clinic_app` (restricted role) |
| `MIGRATION_DATABASE_URL` | Connection as the owner, for migrations and seed |
| `JWT_SECRET` | Signs login tokens. Use a long random value in production |
| `PUBLIC_BASE_URL` | Web URL, used in prescription QR codes |
| `API_PUBLIC_URL` | API URL, used in PDF links sent to patients |
| `WEB_ORIGIN` | Allowed CORS origin |
| `TRUST_PROXY` | Which proxies' `X-Forwarded-For` the API believes (default: this machine and private networks) |
| `WEB_TRUST_FORWARDED_FOR` | Web app only. `true` when a load balancer or reverse proxy in front of the web app sets `X-Forwarded-For`; otherwise the header is dropped so browsers cannot fake their address |
| `STORAGE_DIR` | Where prescription PDFs are stored |
| `SESSION_IDLE_MINUTES`, `SESSION_MAX_HOURS` | Sign-out after inactivity (default 240 minutes) and maximum session length (default 12 hours) |
| `OTP_DEV_MODE` | Shows OTP in the response (never in logs). Ignored when `NODE_ENV=production` |
| `OTP_PEPPER` | Secret for HMAC of stored sign-in codes (falls back to `JWT_SECRET`; set its own in production) |
| `OTP_RESEND_SECONDS`, `OTP_CODES_PER_15_MIN`, `OTP_IP_REQUESTS_PER_15_MIN`, `OTP_IP_VERIFIES_PER_15_MIN`, `OTP_FAILURES_BEFORE_LOCK`, `OTP_LOCK_MINUTES` | Sign-in code limits (defaults 30 s, 5, 30, 60, 10, 60 min) |
| `SMS_PROVIDER`, `MSG91_AUTH_KEY`, `MSG91_OTP_TEMPLATE_ID` | Sign-in codes by SMS through MSG91 (`SMS_PROVIDER=msg91` and a DLT-approved OTP template). Without them production answers "not set up" instead of pretending to send |
| `COOKIE_SECURE` | Session cookies are `Secure` in production; `true` forces it elsewhere |
| `STEP_UP_MINUTES` | How long a "confirm it is you" check lasts before sensitive actions ask again (default 10) |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Google Gemini key and model (default `gemini-3.8-flash`) |
| `GEMINI_FALLBACK_MODEL` | Tried once when the main model is busy or over its free limit (default `gemini-3.5-flash-lite`; `none` turns it off) |
| `REMINDERS_ENABLED` | Set to `false` to stop the reminder scheduler on this instance (on by default) |
| `STT_PROVIDER` | `auto` (Gemini when a key is set), `gemini` or `none` |
| `WHATSAPP_MODE` | `simulator` or `cloud` |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_GRAPH_VERSION` | WhatsApp Cloud API |
| `DATA_ENCRYPTION_KEY` | 64 hex characters (32 bytes). Encrypts each clinic's payment gateway secrets with AES-256-GCM. Back it up: without it saved keys cannot be read. Codespaces setup generates one |
| `BACKUP_ENCRYPTION_KEY` | 64 hex characters. Encrypts backup files (falls back to `DATA_ENCRYPTION_KEY`) |
| `BACKUP_DIR`, `BACKUP_KEEP` | Where backups go (default `./backups`) and how many to keep (default 14) |

## Connecting real WhatsApp

1. Create a Meta app with WhatsApp, and note the phone number ID, a permanent access token and the app secret.
2. Set `WHATSAPP_MODE=cloud` and the `WHATSAPP_*` variables.
3. In the clinic's settings set the WhatsApp number and the phone number ID (the bot finds the clinic by phone number ID).
4. Point the webhook at `{API_PUBLIC_URL}/whatsapp/webhook` with your verify token and subscribe to `messages`.

Incoming webhooks are checked against `X-Hub-Signature-256`. Messages outside WhatsApp's 24-hour window need approved templates; see Message templates below.

### Message templates

WhatsApp only lets a business start a conversation (for example a reminder) with a pre-approved template. Register these six templates in Meta's WhatsApp Manager, each in English (`en`), Hindi (`hi`) and Gujarati (`gu`), category **Utility**. The exact wording in all three languages is in `apps/api/src/reminders/reminder-texts.ts`, and it is what the inbox shows.

| Template name | Body variables | Quick-reply buttons |
|---|---|---|
| `appointment_reminder` | {{1}} patient first name, {{2}} doctor, {{3}} clinic, {{4}} day, {{5}} time | Confirm, Change time, Cancel |
| `follow_up_reminder` | {{1}} patient, {{2}} doctor, {{3}} clinic, {{4}} follow-up day | Book a time |
| `follow_up_missed` | {{1}} patient, {{2}} doctor, {{3}} clinic, {{4}} follow-up day | Book a time |
| `waitlist_offer` | {{1}} patient, {{2}} doctor, {{3}} clinic, {{4}} day, {{5}} time | Book it, Not this time, Leave waitlist |
| `payment_link` | {{1}} patient, {{2}} clinic, {{3}} bill number, {{4}} amount, {{5}} payment link, {{6}} days the link works | none |
| `payment_receipt` | {{1}} patient, {{2}} clinic, {{3}} amount, {{4}} bill number | none |

If you register them under other names, set `WHATSAPP_TEMPLATE_APPOINTMENT_REMINDER`, `WHATSAPP_TEMPLATE_FOLLOW_UP_REMINDER`, `WHATSAPP_TEMPLATE_FOLLOW_UP_MISSED`, `WHATSAPP_TEMPLATE_WAITLIST_OFFER`, `WHATSAPP_TEMPLATE_PAYMENT_LINK` and `WHATSAPP_TEMPLATE_PAYMENT_RECEIPT`. In simulator mode no templates are needed.

When reminders go out: a day before (only for bookings made more than a day ahead), 2 hours before (only for bookings made more than 3 hours ahead), 2 days before a follow-up date the doctor set (unless a visit is already booked), and once after a missed follow-up. Follow-up reminders are sent between 10 am and 8 pm. Patients who reply STOP get none until they reply START. Each clinic can switch each kind off in Settings.

### Waitlist

When a doctor's day is full, the desk (Book page) or the WhatsApp assistant can put a patient on that day's waitlist. When a time opens up (a cancellation or a reschedule), the first patient in line gets the `waitlist_offer` message within seconds and has 30 minutes to tap **Book it**; if they pass or don't answer, the next patient gets it. Nothing is booked until the patient taps, the desk can still book the slot meanwhile (the patient is then told it has gone and stays on the list), and times less than 45 minutes away are not offered. The list for a day is on the Today page. Entries close on their own once the day has passed.

## Patient files

Doctors and nurses can add X-rays, lab reports, photos and signed forms (PDF, JPG, PNG or WebP, up to 10 MB) on the patient page or during a consultation. Every file, and every prescription PDF, is encrypted with AES-256-GCM using `DATA_ENCRYPTION_KEY` before it is written under `STORAGE_DIR`; keep that key safe and backed up separately, because files cannot be read without it. In production the API refuses to store files if the key is missing. Receptionists and accountants cannot see files, and every view is in the audit log.

## Sign-in, portals and security

One sign-in page with four portals: **Clinic / Client**, **Doctor**, **Patient** and **Platform admin**. Picking a portal grants nothing: after the SMS code the server lists the workspaces this account may open, and the session is bound to the one chosen. Sessions live in an `HttpOnly`, `SameSite=Strict` cookie with a CSRF token; API clients can still ask for a bearer token. Codes are stored as HMAC hashes, never logged, and limited per number and per IP.

- **Client workspace** (`/client`): three separate areas. *Software* (plan, usage, staff, integrations, support tickets, time-limited support access) for the owner; *Finance* (clinic billing, collections, refunds, and the platform subscription kept apart) for the owner and accountant; *Health* (doctors and registration checks, branches, today's counts) for owner and care staff. None of them opens patient records.
- **Clinical records** open only for the doctor treating the patient (appointment or visit) and for nurses (vitals). Any other doctor can ask for 30 minutes of emergency access with a written reason, which the owner sees.
- **Step-up**: refunds, cancelling bills, payment keys, data export and erase, and support access ask for a fresh code (or the authenticator) first.
- **Authenticator app** (TOTP) with recovery codes, optional for staff and patients, required for platform admins.
- **Security Center** (`/security`) for everyone: how this session was verified, devices with sign-out, sign-in history, failed attempts and alerts. Owners also see their clinic's staff sign-ins and emergency access.

See [docs/SECURITY-GAP-REPORT.md](docs/SECURITY-GAP-REPORT.md) for the audit and how each gap is tested, and [docs/SECURITY-AUDIT-2026-12-16.md](docs/SECURITY-AUDIT-2026-12-16.md) for the full-site audit (secrets, headers, XSS, rate limits, dependencies).

## Sign-in portals and access codes

One `/login` page for Patient, Client, Hospital, Clinic and Administrator. Client, hospital, clinic and administrator sign-in each need their own access code (`CLT-`, `HSP-`, `CLN-`, `ADM-`). See [docs/ACCESS_CODES.md](docs/ACCESS_CODES.md).

## Patients and platform admin

Patients sign in with the **Patient** portal. Each clinic that has records for their number is listed by name only until they link it: they tick a consent box and, when the clinic has one, confirm the date of birth. Linked clinics then show upcoming appointments (they can cancel), signed prescriptions (PDF download) and bills. Family members sharing a number are shown together.

Patients can unlink a clinic and see who opened their records. Platform staff are made admins from the server only: `pnpm --filter @clinic/api platform-admin grant <mobile> [SUPPORT|BILLING|SECURITY|SUPER]` (or `revoke`, or `mfa-reset`); it prints the authenticator key and recovery codes, and the admin must use the authenticator at every sign-in. Support handles tickets and sees a clinic's setup only while its owner allows it; Billing manages plans; Security sees security events, reviews admin access and signs people out. The **Platform admin** page lists clinics, and Security admins can pause or resume one; a paused clinic's staff cannot use the app and no WhatsApp messages go out. Admins never see patient records.

## Plans and subscriptions

Plans follow the spec: Starter ₹1,999 a month (1 doctor), Clinic ₹3,999 (3 doctors), Pro ₹6,999 (10 doctors, several branches), plus 18% GST. Yearly costs 10 months; monthly plans pay a one-time ₹2,999 set-up fee. New clinics get a free trial of the Clinic plan (`TRIAL_DAYS`, default 14). Adding a doctor or branch beyond the plan is refused with a message.

The owner sees the plan, usage, next amount and invoices under Settings → Plan and billing, and a warning banner when the trial or paid period is ending or over. Nothing locks automatically: platform admin decides whether to pause a clinic that has not paid. Platform admin changes plans and records payments received (UPI, bank transfer and so on) on the Platform admin page; each payment extends the paid period and creates a numbered GST invoice (`SUB/2026-27/0001`, SAC 998314, CGST and SGST or IGST from the GSTIN state codes). Set `PLATFORM_LEGAL_NAME`, `PLATFORM_GSTIN` and `PLATFORM_ADDRESS` before issuing real invoices. Online checkout for plans is not built yet.

## Backups

`pnpm --filter @clinic/api backup` saves the database and all stored files into one encrypted file; `backup:verify` restores it into a temporary database to prove it works; `restore` brings it back on a new server. With a storage bucket set, the API does this every day by itself. Schedule, keys and the restore steps are in [docs/BACKUP.md](docs/BACKUP.md).

## Patient data requests (DPDP)

On a patient's page the clinic owner can **Download all data (ZIP)**, which includes the full record, prescription PDFs and files, and can **Erase personal data** after typing the patient's name. Erasure removes the patient's identity, chats, files and PDFs and cancels anything upcoming. It keeps visits, prescriptions and bills without a name or number, because clinics must retain them. Both actions are recorded in the audit log.

## Languages

Staff screens come in English, Hindi and Gujarati; the switch is in the header (EN / हि / ગુ). Screen text is keyed by its English wording in `apps/web/src/lib/i18n/hi.ts` and `gu.ts`. Run `pnpm --filter @clinic/web check:i18n` after changing any text: it lists strings missing in either language. Prescription PDFs use the Noto Sans Devanagari and Gujarati fonts in `apps/api/assets/fonts` (SIL Open Font License).

## Billing and online payments

Bills work without any gateway: staff create a bill (from the queue's **Bill** button or Billing → New bill), and record cash, card or UPI received at the desk. Invoice numbers run per financial year (`INV/2026-27/0001`). GST can only be charged once the clinic's GSTIN is set (slabs 5, 18 and 40 percent; clinical care is normally exempt), and it is shown as CGST and SGST. Refunds and cancelling a bill are for the accountant or owner; every bill, payment, refund and cancellation is written to the audit log.

Online payment uses the clinic's own Razorpay account:

1. In Razorpay, create API keys (test keys first) and a webhook secret.
2. In the app, Settings → Online payments: enter the key id, key secret and webhook secret. Secrets are encrypted with `DATA_ENCRYPTION_KEY` and never shown again.
3. In the Razorpay dashboard add a webhook to the URL shown there (`{API_PUBLIC_URL}/payments/razorpay/webhook/{clinicId}`) with events `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled`, `refund.processed`, `refund.failed`.

A payment link stays "waiting" and is not counted until Razorpay's signed webhook says it was paid; unsigned or wrongly signed calls are refused, and retried deliveries are applied once. The patient gets the link and the receipt on WhatsApp, and the bill page shows a QR code of the link for paying at the desk. Refunds of online payments go through Razorpay and are counted when Razorpay reports them processed. Without keys, the payment link button says online payment is not set up.

The link and the receipt go out as the `payment_link` and `payment_receipt` templates in the patient's language, so in Cloud mode they reach patients who have not messaged the clinic recently, once those templates are approved in Meta's WhatsApp Manager (see Message templates).

### Treatment packages and GST summary

For treatments over several sittings (a physiotherapy course, laser sessions, a root canal), the owner sets up packages in Settings with a fixed price, number of sittings and GST rate. The desk or the doctor starts a package from the patient page, which issues one bill for the full price; payment is taken on that bill as usual. Doctors, nurses and the desk tick off each sitting, once per visit, and the package completes after the last one. Only the accountant (or owner) can stop a package, and cancelling the bill closes its package. Everything is in the audit log.

Billing → GST summary (accountant and owner) totals bills by GST rate for any range of dates up to a year, split into CGST and SGST, with cancelled bills listed but not counted, and downloads it as a CSV for the clinic's accountant. Patient services are treated as supplied within the clinic's state.

## Deploying

[docs/DEPLOY.md](docs/DEPLOY.md) covers a single-server setup with Docker (Postgres, API, web and Caddy for HTTPS), the settings checklist, backups inside Docker, and what must be in place before a real launch (an SMS provider first: without it nobody can sign in in production).

## Status

What is done, what is missing and what each next cycle covers is tracked in [docs/STATUS.md](docs/STATUS.md).

## Known gaps

- The drug list is a small sample; production needs a licensed drug database.
- SMS sign-in needs an MSG91 account with DLT registration and an approved template. Until it is set, nobody can sign in on a production server.
- Public pages are English only; listings have no logos or photos yet; no teleconsultation.
- WhatsApp voice-note files are not yet removed when a patient is erased.
- Files are stored on local disk unless a bucket is set (docs/SCALING.md); production should use one in an India region.
- Prisma logs a harmless pg deprecation warning ("client.query while executing").
