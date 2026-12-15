# Missing requirements

What the master prompt asks for that is not finished, as of 15 December 2026. Ordered by impact.

## Blocked on outside accounts (code is ready)

| Item | What is needed from you | Effect until then |
|---|---|---|
| SMS sign-in codes | MSG91 account, DLT entity and sender registration, an approved OTP template with `##OTP##`. Set `SMS_PROVIDER=msg91`, `MSG91_AUTH_KEY`, `MSG91_OTP_TEMPLATE_ID`. | Nobody can sign in on a production server (the API answers "not set up"). |
| WhatsApp Cloud API | Meta business verification, phone number, token, app secret, approved Utility templates (reminders, waitlist, payment link, receipt). | Simulator only. |
| Gemini | API key (paid tier for real patient data). | AI replies, drafting and voice notes off; refusals still work. |
| Razorpay | Each clinic's key id, secret and webhook secret. | Online payment links unavailable; desk payments work. |
| Hosting in India | Server, S3-compatible bucket and Postgres in an Indian region, a domain for HTTPS. | Only the free Render demo, which is not for real patient data. |
| Licensed medicine database | A licensed Indian drug database (for example CIMS or a similar licensed source). | The seeded list is a sample and must not be used for real prescriptions. |

## Not built yet

| Item | Notes |
|---|---|
| Voice-note files on patient erasure | Voice notes are stored encrypted under `voice/<clinic>/<message>`. The erasure flow (owned by the privacy module) deletes chats but should also delete these files. Small change in `privacy.service.ts`. |
| Teleconsultation | Booking offers in-person only. |
| Public pages in Hindi and Gujarati | Staff app is translated; public site is English. |
| Logos and photos for listings | Needs upload, image checks and moderation. |
| Proof documents for verification | Admin verifies by note (for example a phone call); no document upload. |
| Doctor registration check | Registration numbers are shown as "provided by the clinic, not checked against the council register". The NMC register has no public API. |
| Installable offline app | Today works read-only offline in an open tab; no service worker, no queued changes. |
| Dark mode | Not started. |
| Drag-to-reschedule on the calendar | Reschedule from Today or the Book page. |
| Patient portal booking and rescheduling | Patients book from the public site; reschedule happens on WhatsApp or at the desk. |
| Sign-in page brand | Still reads "AI Client Assistance"; the mandated brand is "AI Clinic Assistant". |
