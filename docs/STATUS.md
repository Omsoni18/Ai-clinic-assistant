# MVP status and gap report

Living document, updated at the end of every development cycle. Statuses: NOT STARTED, IN PROGRESS, IMPLEMENTED, TESTING, VERIFIED, BLOCKED. VERIFIED means covered by passing automated tests and checked in a browser. IMPLEMENTED means code exists but is not yet fully tested.

Last updated: cycle 2 (2026-12-13).

## Summary

| Module | Status | Notes |
|---|---|---|
| 1. Clinic setup and administration | IN PROGRESS | Profile, branches, doctors, timings, holidays, fees, staff and roles are done. Missing: subscription plans, staff invitation messages, branch selection in the UI. |
| 2. Appointments and queue | IN PROGRESS | Slots, booking, walk-ins, tokens, statuses, reschedule, cancel, no-show and live refresh are done. Missing: waitlist, week calendar view. |
| 3. WhatsApp AI receptionist | IN PROGRESS | Booking, cancel, reschedule, queue position, FAQ, prescription resend, safety and handoff are done. Missing: voice notes (needs STT), payment links (needs Module 7), opt-in and preferences, message templates. |
| 4. Patient records | IN PROGRESS | Profiles, family, visits, vitals, allergies, conditions, prescriptions, search, audit are done. Missing: report and image uploads, consent screen for staff, data export. |
| 5. AI voice prescriptions | IN PROGRESS | Draft from dictation, drug matching, warnings, edit, sign, PDF, QR, WhatsApp delivery are done. Missing: speech-to-text provider, Hindi and Gujarati fonts in the PDF, licensed drug database. |
| 6. Reminders and follow-ups | NOT STARTED | Needs a job queue (Redis and BullMQ) and approved WhatsApp templates. |
| 7. Billing and payments | NOT STARTED | Needs a Razorpay or Cashfree account for live payments; invoices, cash and card records can be built first. |

## Gap report

### Critical (security, wrong data, broken core workflow)

| # | Issue | Status |
|---|---|---|
| C1 | Removing a staff member or changing their role did not take effect until their login expired (up to 12 hours), because the role was trusted from the login token. | VERIFIED (cycle 1) |
| C2 | No way to sign out remotely (lost phone, shared desk) and no idle timeout. Signing out only cleared the browser. | VERIFIED (cycle 1) |
| C3 | Receptionists could open prescription PDFs, but the spec says receptionists cannot access prescriptions. | VERIFIED (cycle 1): they can now only re-send a signed prescription to the patient's WhatsApp without seeing it. |
| C4 | The WhatsApp webhook accepted unsigned requests when no app secret was set (simulator mode). Anyone who found the URL could inject fake patient messages. | VERIFIED (cycle 1): refused unless the secret is set. |

### High (major functionality missing)

| # | Issue | Status |
|---|---|---|
| H1 | Reminders and follow-ups (Module 6): no job queue, no templates, no reminders. | NOT STARTED |
| H2 | Billing and payments (Module 7): no invoices, UPI links, payment records or webhook verification. | NOT STARTED |
| H3 | Hindi and Gujarati screens and PDFs. The spec requires all three languages at launch. | NOT STARTED |
| H4 | Mobile layout: below tablet width the main navigation is hidden and the queue table overflows, so the app is not usable on a phone. | VERIFIED (cycle 2): checked at 390px, 800px and 1280px. |
| H5 | Speech-to-text for doctor dictation and patient voice notes. | BLOCKED: provider not chosen (needs account and India data terms). Doctor can type or paste meanwhile. |
| H6 | Files (prescription PDFs) are stored unencrypted on the server's disk. Spec requires encrypted storage in an Indian region. | NOT STARTED: needs an S3-compatible bucket in Mumbai or similar. |
| H7 | Patient portal and platform admin roles from the spec do not exist yet. Patients use WhatsApp only. | NOT STARTED |

### Medium

| # | Issue | Status |
|---|---|---|
| M1 | Waitlist for full days. | NOT STARTED |
| M2 | Report and image uploads on the patient record. | NOT STARTED |
| M3 | Consent and communication preferences screen (opt-in, opt-out, promotional). Consent is recorded by the bot only. | NOT STARTED |
| M4 | Data export and deletion workflow for a patient (DPDP). | NOT STARTED |
| M5 | Backup and restore procedure: not documented or tested. | NOT STARTED |
| M6 | Subscription and plan management. | NOT STARTED |
| M7 | Live queue refresh. | VERIFIED: already refreshes every 20 seconds (cycle 1 report was wrong). |
| M8 | Today's queue is not available offline. | NOT STARTED |
| M9 | Security headers on the API (HSTS, no sniffing, no framing). | VERIFIED (cycle 1) |
| M10 | Device list shows the web server's address, not the user's, when requests come through the web app's `/api` proxy. | NOT STARTED |

### Low

| # | Issue | Status |
|---|---|---|
| L1 | Prescription PDF showed the signing time in UTC. | VERIFIED (cycle 1): now IST. |
| L2 | Prisma logs a harmless pg deprecation warning. | NOT STARTED |

## External services needed

| Service | Needed for | Status |
|---|---|---|
| Claude API key | Prescription drafting, WhatsApp bot | Code ready. Set `ANTHROPIC_API_KEY`. Not tested live yet. |
| Meta WhatsApp Business (Cloud API) | Real patient messages, reminders | Code ready for messages. Needs phone number ID, token, app secret, and approved templates for reminders. |
| Speech-to-text provider | Dictation, voice notes | Not chosen. |
| Razorpay or Cashfree | UPI links, QR, payment webhooks | Not set up. |
| SMS provider with DLT registration | Sending OTPs by SMS | Not set up. OTP shows on screen in dev mode only. |
| S3-compatible storage in India | Encrypted file storage, backups | Not set up. |

## Cycle log

### Cycle 1: access control and sessions

- Inspected: auth, roles, clinic isolation, prescriptions, WhatsApp webhook, web screens, mobile layout.
- Fixed: C1, C2, C3, C4, M9, L1.
- Tests: 38 API tests pass (6 new). Checked in a browser: receptionist sees "Resend prescription" and no PDF button; resend sends; owner signs a receptionist out and the receptionist is returned to login; device list works.
- Found: H4 (mobile layout), M10 (proxy hides user address).
- Next: H4 mobile layout, then H1 reminders.

### Cycle 2: phones and tablets

- Inspected: every screen at 390px (phone), 800px (tablet) and 1280px (desktop) as owner and doctor.
- Problems: on phones the main navigation disappeared, the queue table hid status and actions off-screen, and the WhatsApp inbox showed the chat list and the chat stacked. Badges and buttons wrapped awkwardly on tablets.
- Fixed: navigation moves to its own scrollable row on phones; the queue becomes cards on phones (token, patient, status, time, doctor, actions); the inbox shows the list or the open chat with a back link; badges and buttons no longer wrap.
- Tests: `tsc` and `next build` pass; every screen loaded with no page errors at all three widths; desktop layout unchanged. API tests unaffected (38 pass).
- Corrected: M7 (live queue) already worked.
- Next: H1 reminders and follow-ups.
