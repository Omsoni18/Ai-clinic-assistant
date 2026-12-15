# Release notes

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
