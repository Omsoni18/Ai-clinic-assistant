# Test report

## Sign-out, sign-in and private pages (17 December 2026)

| Suite | Result |
|---|---|
| API (vitest, 29 files) | **375 passed, 0 failed** (17 new in `auth-navigation.e2e.spec.ts`) |
| Web type check (`tsc --noEmit`) | passed |
| Web translation check | 1126 strings, 0 problems |
| Web production build | passed |
| Browser run (`apps/web/scripts/auth-navigation-check.mjs`, seeded demo data) | 18 of 18 checks |

Acceptance tests: 1–6 logout of patient, doctor, clinic owner, company owner, finance user and
platform admin (server: session revoked, cookies cleared, token refused; browser: lands on `/`
with the note, storage and cookies cleared; admin logout is checked on the server only, as admin
sign-in needs the passcode and authenticator), 7 `/login` shows login, 8 `/` does not, 9 private
pages redirect to `/login?next=…` before anything is drawn, 10 stored roles cause no redirect,
11 workspaces and roles come from the server, 12 several workspaces get a picker and a remembered
choice, 13 another workspace is refused (server 403 and a "No access" page), 14 expired sessions,
15 Back after logout shows nothing private. Also: open-redirect attempts, return to the requested
page, logout in one tab signs out the others, `no-store` on private pages and API answers.

## Patient and client dashboard (15 December 2026)

| Suite | Result |
|---|---|
| API (vitest, 27 files) | **339 passed, 0 failed** (9 new in `patient-dashboard.e2e.spec.ts`) |
| Web type check (`tsc --noEmit`) | passed |
| Web translation check | 1025 strings, 0 problems |
| Web production build | passed |
| Browser acceptance run (Playwright, seeded demo data) | 20 of 20 checks |

Browser checks: homepage first, no login to browse, provider profile, WhatsApp / call / directions,
login asked for `/me` and returns there, no WhatsApp on login, dashboard after login, booking with a
reference, appointment on the dashboard, reschedule, cancel, WhatsApp Conversations, no Security
Center in the patient menu, `/security` and the authenticator API refused to patients, signed-out
requests refused, staff (doctor to Today, accountant to Workspace) unchanged.

---

Run on 15 December 2026, branch `claude/project-thread-x78zua` after merging `main` (PR 29).
Local Postgres 16 with migrations applied; outside services replaced by stand-ins (Gemini,
speech-to-text, MSG91, Razorpay, WhatsApp Cloud API).

## Summary

| Suite | Result |
|---|---|
| API (vitest, 25 files) | **325 passed, 0 failed** |
| Web type check (`tsc --noEmit`) | passed |
| Web translation check (`scripts/check-i18n.mjs`) | 0 problems |
| Web production build (`next build`) | passed |

## API tests by file

| File | Passed | Failed |
|---|---|---|
| `admin-portal.e2e.spec.ts` | 10 | 0 |
| `ai-error.spec.ts` | 7 | 0 |
| `ai-policy.e2e.spec.ts` | 20 | 0 |
| `appointments.e2e.spec.ts` | 7 | 0 |
| `auth-and-tenancy.e2e.spec.ts` | 16 | 0 |
| `backup.e2e.spec.ts` | 4 | 0 |
| `billing.e2e.spec.ts` | 12 | 0 |
| `client-ip.e2e.spec.ts` | 4 | 0 |
| `consultation.e2e.spec.ts` | 9 | 0 |
| `discovery.e2e.spec.ts` | 29 | 0 |
| `files.e2e.spec.ts` | 7 | 0 |
| `gemini.spec.ts` | 3 | 0 |
| `medical-policy.spec.ts` | 102 | 0 |
| `packages.e2e.spec.ts` | 7 | 0 |
| `pdf-text.spec.ts` | 4 | 0 |
| `plans.spec.ts` | 4 | 0 |
| `privacy.e2e.spec.ts` | 4 | 0 |
| `reminders.e2e.spec.ts` | 9 | 0 |
| `security.e2e.spec.ts` | 35 | 0 |
| `sms.spec.ts` | 3 | 0 |
| `stt.spec.ts` | 2 | 0 |
| `subscriptions.e2e.spec.ts` | 7 | 0 |
| `templates.spec.ts` | 2 | 0 |
| `waitlist.e2e.spec.ts` | 8 | 0 |
| `whatsapp-bot.e2e.spec.ts` | 10 | 0 |

## New in this release

- `medical-policy.spec.ts`: 102 cases. Requests that must be refused (medicines, dosages, diagnoses, treatments, home remedies, supplements, tests, medication changes) in English, Hindi and Gujarati; requests that must pass (booking, finding doctors, addresses such as "12 MG Road"); AI replies that must be blocked.
- `ai-policy.e2e.spec.ts`: 20 tests on WhatsApp: refusal for ten phrasings, AI reply replaced when it breaks the rules, booking still works, no medicine tools in the AI's prompt, emergencies first, link to `/doctors`, staff handoff after repeated attempts, voice notes transcribed and checked, non-audio refused, failures fall back to "please type".
- `discovery.e2e.spec.ts`: 29 tests: only verified listings, no private data in public responses, a change hides the listing, categories and filters, validation, contact and directions, booking rules, permissions, the 14 acceptance scenarios for the website assistant, emergency, logging and rate limits.
- `sms.spec.ts`: 3 tests: MSG91 request shape, failures without logging the code or number, refusal when not set up.
- `appointments.e2e.spec.ts`: calendar range, clinic isolation, limits.

## Browser checks (Playwright, Chromium)

Done against local servers at 390 px and 1280 px:

- Homepage, category pages, search, nearby, clinic profile, booking page, About, Contact, List your organization.
- Mobile menu opens with all links.
- Assistant refuses "Which medicine should I take for fever?" with the mandated text, then finds a dentist in Vadodara. A crash after the first reply was found and fixed.
- Booking with an on-screen code (dev mode) shows the confirmation with token and reference; the booking appears on staff Today.
- Receptionist signs in, picks the clinic and lands on `/today`; Calendar day, week and month views; Today shows the saved queue and an offline banner when the network is cut.

Not checked live: real SMS, WhatsApp, Gemini and Razorpay (no accounts in this environment), and
map tiles (OpenStreetMap is blocked in this environment, so maps render without tiles here).
