# Release notes

## Anyone can register, by phone or email (27 December 2026)

- **Patients and customers register themselves** on `/register`, with a phone number or with only an email, and log in the same way. No organisation approves them.
- **They can book at any listed organisation.** The first booking puts them on that organisation's list. Someone who registered by email gives a phone number then, so the organisation can reach them. The public booking page can send its code by email too; before, a new visitor could not finish there while codes went by email.
- **Hospitals, clinics, businesses and their staff are unchanged**: a phone number and an access code.
- **Privacy.** An email proves no phone number, so an email account sees only what it made itself. An account whose number was never proved by SMS no longer sees the names, records or WhatsApp messages already on that number when booking.
- **Unlinking can be undone.** Someone without a proven number can show the records they made by booking again, from the same page or by booking again. Nothing else on that number opens.
- **Organisations.** Once codes go by SMS, a sign-in by email opens only the patient portal; staff use their mobile number (or Google) as before.
- **A number typed as a contact opens nothing.** The same goes for an account's own number until an SMS code has proved it, so while codes are not sent by SMS this covers every online booking that adds a patient. Prescriptions, payment links and receipts are not sent to it on WhatsApp, even by staff; the patient opens them in their account. Whoever holds it cannot get them by asking the assistant either, nor link the record online without the date of birth the organisation has. Opening a record online with the date of birth does not change that. If the organisation moves a patient to another number while the assistant is writing, its reply is not sent and staff take over. When the organisation corrects the number, the person who booked keeps their online access.
- A sign-in code sent to an email opens only the account it was asked for, even if the email moves to another account meanwhile (`otp_codes.user_id`). Where codes go by SMS, an email an owner added for a staff member opens nothing until that person has used it.
- A number that replied STOP at an organisation stays silent there for every patient added on it later (online, by the desk or by the assistant), and when the desk moves a patient to it.
- The booking pages say that whoever has the typed number on WhatsApp may get reminders (follow-ups too) and can book, confirm, move or cancel appointments there.
- A reminder still waiting to go out is dropped if the organisation has turned that kind off by the time it is due to be sent.
- Admin: **Sign a person out everywhere** also takes an email.
- **Going back to the release before this one:** see "Going back past email-only accounts" in `docs/RENDER.md`.
- Database: `users.mobile` may be empty when there is an email (`20261228090000_email_only_accounts`), and sign-in codes get an empty `otp_codes.user_id` (`20261228100000_email_code_account`). No existing row changes. API: `email` instead of `mobile` on `/auth/otp/request` and `/auth/otp/verify`; `mobile` on `/directory/book`.
- **Tests.** `apps/api/test/register-by-email.e2e.spec.ts`.

## Faster pages and lists (27 December 2026)

- **Fewer database queries.** The public search, homepage, provider pages, moving an appointment and the admin's organisation list read everything in a fixed number of queries. With 60 clinics of 3 doctors, a search went from 5,464 queries to 14.
- **Cache.** Doctors' next free times (30 seconds) and drug-list searches (10 minutes) are kept in Redis when `REDIS_URL` is set, otherwise in the server's memory. Booking pages always read free times afresh, and paused or unverified listings still disappear at once. No patient data is cached.
- **Long lists come a page at a time**: patients, bills, reminders, WhatsApp chats and the admin's clinics have **Load more**. API: `?limit=` and `?after=`; the `X-Next-Cursor` response header holds the next `after`. Bodies are still plain lists.
- **Search while typing** waits for a pause on the admin pages too, and a slow old answer never replaces a newer one.
- **Patient photos** show as small WebP thumbnails and a WebP preview (`GET /files/:id/preview?size=thumb|view`). The uploaded file is kept exactly as it was, behind **Open original**. The copies are encrypted, access-checked and audited like the originals, and erased with them.
- **Images and maps load when scrolled to.**
- **Brotli.** `apps/web/server.mjs` replaces `next start` and compresses with Brotli (gzip for old browsers). Caddy uses Zstandard for the API.
- **Fixed:** the Unpaid bills list missed unpaid bills older than the latest 200 bills, and chats with more than 200 messages showed the oldest ones instead of the latest.
- **Tests.** `apps/api/test/speed.e2e.spec.ts`.

## Separate Register and Log in (24 December 2026)

- **Register** (`/register`) is its own page, for patients, clients, hospitals and clinics using the app for the first time. Organisations get their access code at the end. A hospital can now register as a hospital (it used to be saved as a clinic and got a clinic code).
- **Log in** (`/login`) only opens accounts that exist. A number that never registered is refused by the server and can register from there, without a second one-time code when the first was by SMS.
- An owner or staff member with an invitation registers first, then enters the invitation code. A code typed under the wrong portal says which one it is for.
- API: `register: true` on `/auth/otp/request`, `/auth/otp/verify` and `/auth/google/start`; `portal` on `/auth/clinics`. No database change.
- Old `/login?register=1` links open `/register`.
- **Tests.** `apps/api/test/register.e2e.spec.ts`.

## Sign-out, sign-in and private pages (17 December 2026)

- **Logout always goes to the public homepage** (`/`) for every kind of user, with the note "You have successfully logged out." It never returns to a dashboard and never opens the login page by itself.
- **What logout does.** The session is revoked on the server (its token can never be used again), the session and CSRF cookies are cleared, the browser is told to drop cached API answers (`Clear-Site-Data: "cache"`), browser storage is cleared except the chosen language, the page reloads so no signed-in state survives, and other open tabs of the site sign out too. Logout also works for a session that already expired.
- **`/login` always shows the login form** to a signed-out visitor. Nothing stored in the browser (an old role, a last workspace) sends anyone anywhere. `/register` opens sign-up; `/services` opens the provider search.
- **Private pages need a session before anything is drawn.** The web server sends a visitor with no session straight to `/login?next=<page>`; the page then waits for the server to confirm the session and workspace. The return address is checked so it can only be a page on this site (no open redirects).
- **After sign-in only the server decides.** Workspaces and roles come from the database. One workspace opens directly; with several the person picks, and can tick "Always open the one I choose" (stored on the account and used only while it is still one of theirs). A page that the opened workspace may not see shows "No access to that page" with a button to the person's own workspace, instead of quietly going elsewhere.
- **Back after logout shows nothing private.** API answers and private pages are sent with `Cache-Control: no-store`, a page restored from the browser's back/forward cache re-checks the session, and Back to a private page asks to log in.
- **Expired sessions** go to `/login` with "Your session has ended. Please log in again." and return to the page afterwards.
- **Fixed:** refused workspace attempts are now really recorded as `workspace_denied` security events (they were rolled back with the refusal).
- **Database.** `users.preferred_workspace` (nullable text).
- **Tests.** `apps/api/test/auth-navigation.e2e.spec.ts` (17 tests) and the browser run `apps/web/scripts/auth-navigation-check.mjs` (18 checks).

## Provider-owned contact information (16 December 2026)

Every organisation, branch and doctor now registers, verifies and manages its own contact numbers. The platform never supplies a number for a provider, and there is no platform-wide fallback.

- **Contact information page** (`/settings/contacts`, "Contacts" in the menu). Owners add phone, WhatsApp (can differ from phone), email, contact person, department, working hours and preferred method for the organisation and for each branch. Each doctor manages their own professional number once the clinic has verified their registration, chooses the clinic's shared number or their own, picks an associated clinic number, and says whether they accept direct enquiries. A clinic can keep doctors' own numbers private ("always show the clinic's number").
- **Verification.** Phone numbers get an SMS code, WhatsApp numbers a WhatsApp code, verified separately. A changed number loses its verification. Codes are stored only as keyed hashes, expire in 10 minutes, allow 5 tries and are rate limited.
- **Public profiles.** Call Now, WhatsApp, Book Appointment and Get Directions use the selected provider's (or branch's, or doctor's) own verified numbers. Unverified numbers are never shown, and a missing number means no button. Visitors can pick a branch; a branch shows only its own numbers. `tel:+<country><number>` and `https://wa.me/<digits>?text=…` links; the enquiry message is worded for the provider and editable. The floating WhatsApp button no longer falls back to the support number on a provider page.
- **Reports and admin review.** Visitors can report a number. Platform admins (Security, Support) review reported, disputed, paused and unverified listings, pause or reinstate a listing, withdraw a verification and resolve reports. Admins cannot edit a provider's numbers. Providers can dispute.
- **Audit.** Every change by a provider or admin goes to an append-only `contact_audit` table; admin actions also go to the platform audit log.
- **Database.** New `contact_points`, `contact_verifications`, `contact_reports`, `contact_audit` tables with row-level security, E.164 format checks, one primary per scope, no duplicate rows, and branch and doctor foreign keys that must belong to the same organisation. Existing clinic phone and WhatsApp numbers were copied in as **unverified** main contacts: owners must verify them before the Call and WhatsApp buttons reappear.
- **Tests.** `test/contacts.e2e.spec.ts` covers the 15 acceptance cases plus admin, audit and database constraint checks.

## Patient and client dashboard (15 December 2026)

### For patients and clients
- **Public homepage first.** `/` is the public site; nobody is sent to sign in to browse, search,
  open profiles or see contact details and locations.
- **Sign in only when needed**: opening the dashboard or any private page, or confirming a booking.
  After signing in the person comes back to the page that asked (`/login?next=...`).
- **New login page**: logo, heading, mobile number, OTP, the authenticator step when the account has
  one, workspace choice when there are several, account recovery help, Register, Terms and Privacy.
  No WhatsApp panel, video or chat preview. The four "portal" doors are gone; the admin passcode
  sign-in is still at `/login/admin`.
- **Dashboard at `/me`**: greeting and profile, notifications, appointment overview (upcoming,
  pending, confirmed, completed, cancelled), upcoming appointments, a prominent Add New Appointment
  button, quick actions and WhatsApp Conversations.
- **My Appointments** (`/me/appointments`): provider, category, doctor, date, time, branch, location,
  status, Call, WhatsApp, Directions, Reschedule, Cancel and View details.
- **Add New Appointment** (`/me/book`): category (doctors, clinics, hospitals, diagnostic centres,
  companies, finance offices, all), provider search, profile, branch, date, time, details, confirm,
  reference number. Same booking system as the public site, not a second one.
- **WhatsApp Conversations** (`/me/whatsapp`): every linked provider with its registered WhatsApp
  number and ready drafts (enquiry, confirm, reschedule, other). Message history is shown only for
  providers that answer through this platform's WhatsApp Business integration, and only messages
  since the person's account was created.
- Health Records (patients) or Invoices (clients), Notifications, My Profile and Settings pages.
  The menu is the patient menu, or the client menu when every linked provider is a company or
  finance office.
- **Floating WhatsApp button** on public and dashboard pages: the open provider's registered number,
  otherwise the support number in `NEXT_PUBLIC_SUPPORT_WHATSAPP` (hidden when that is empty).
- **No Security Center for patients/clients**: removed from their menus and pages; `/security`
  sends them to the dashboard. Staff and owners keep it.

### Backend
- Anyone who is not clinic staff gets the patient portal on sign-in, so a first-time visitor can book
  and manage appointments. Staff without a patient record of their own are still not offered it.
- New `/portal` endpoints: `appointments`, `appointments/:id/slots`, `appointments/:id/reschedule`,
  `notifications`, `whatsapp`, `profile` (GET, PUT). All check that the record belongs to the
  signed-in person (404 otherwise) and write to the audit log.
- Booking checks the doctor works for the provider, the chosen branch matches the time, the slot is
  free, and the same person has no other appointment at that time at any provider.
- A patient record created by the person while booking is linked to them at once; older records on
  the number still need linking with consent (and date of birth).
- `/security/overview`, `/security/alerts/:id/ack`, `/auth/mfa/setup` and `/auth/mfa/enable` refuse
  patient sessions (403 `NOT_IN_PATIENT_PORTAL`). OTP, an authenticator already turned on, session
  expiry, CSRF, rate limits, audit logging and session revocation are unchanged.

## PR 30 (15 December 2026): public directory, medical-advice rule, voice notes, SMS, calendar

### For visitors
- New public homepage at `/` ("Your Health. Your Services. All Connected."), with pages for
  doctors, hospitals, clinics, companies, finance offices and nearby services, search with
  filters, list and map views, and profiles.
- Call, WhatsApp (editable message, never sent automatically) and directions on every listing.
- Book an appointment without an account; the mobile number is confirmed with a code only at the end.
- An assistant that finds providers and helps book, and never gives medical advice.

### For clinics and businesses
- **Settings → Public listing**: address, area, PIN, map point, hours, services, contact details.
  A platform admin verifies it; editing public details hides it until verified again.
- **Calendar** with day, week and month views and a doctor filter.
- **Today offline**: the last queue stays visible in the open tab with an "offline" banner;
  changes wait until the connection is back.
- WhatsApp **voice notes** are transcribed (when speech-to-text is on), stored encrypted, and
  answered like text.
- Bookings from the website show on Today like any other booking.

### Safety
- The AI never recommends medicines, dosages, diagnoses, treatments, home remedies, supplements,
  tests or medication changes, on the website, WhatsApp text or voice notes. Requests get the
  mandated reply and a link to find a doctor; replies that slip through are replaced; repeated
  attempts are handed to staff; each case is logged without the person's words.
- Emergencies are always told to call 108 or 112 first.

### Platform
- Sign-in codes can be sent by SMS through MSG91. Without an SMS provider, production now says
  "not set up" instead of reporting a code as sent.
- Migration `20261215130000_discovery_and_ai_policy` adds listing columns to `clinics`, the
  `PORTAL` appointment source and the `ai_policy_events` table. No existing data changes.
- The staff Today screen moved from `/` to `/today`; sign-in sends staff there.

### Fixes
- The website assistant crashed after its first reply in current Chrome (an effect returned the
  Promise from `scrollIntoView`).

### Needs your action
- MSG91 account, DLT registration and OTP template (without it nobody can sign in in production).
- Licensed medicine database to replace the sample drug list.
- Hosting in India, WhatsApp Cloud API and Gemini keys for live use.
