# Release notes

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
