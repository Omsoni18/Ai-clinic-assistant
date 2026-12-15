# MVP status and gap report

Living document, updated at the end of every development cycle. Statuses: NOT STARTED, IN PROGRESS, IMPLEMENTED, TESTING, VERIFIED, BLOCKED. VERIFIED means covered by passing automated tests and checked in a browser. IMPLEMENTED means code exists but is not yet fully tested.

Last updated: cycle 16 (2026-12-15). Cycle 15 added secure multi-role sign-in, the client workspace and the Security Center; see docs/SECURITY-GAP-REPORT.md. Cycle 16 added the public directory and homepage, the AI medical-advice rule, WhatsApp voice notes, SMS sign-in through MSG91 and the calendar; see docs/COMPLETE_PRODUCT_AUDIT.md.

## Summary

| Module | Status | Notes |
|---|---|---|
| 1. Clinic setup and administration | IN PROGRESS | Profile, branches, doctors, timings, holidays, fees, staff and roles are done. Missing: staff invitation messages, branch selection in the UI. Plans and subscriptions added in cycle 11. |
| 2. Appointments and queue | IN PROGRESS | Slots, booking, walk-ins, tokens, statuses, reschedule, cancel, no-show and live refresh are done. Waitlist (cycle 6) and day/week/month calendar (cycle 16) done. Public booking from the directory (cycle 16). |
| 3. WhatsApp AI receptionist | IN PROGRESS | Booking, cancel, reschedule, queue position, FAQ, prescription resend, safety and handoff, opt-out and templates, and sharing unpaid bills with a payment link are done. Voice notes are transcribed and answered (cycle 16). Medical-advice requests are refused by fixed rules before and after the AI (cycle 16). |
| 4. Patient records | IN PROGRESS | Profiles, family, visits, vitals, allergies, conditions, prescriptions, search, audit are done. Missing: report and image uploads, consent screen for staff, data export. |
| 5. AI voice prescriptions | IN PROGRESS | Draft from dictation, drug matching, warnings, edit, sign, PDF, QR, WhatsApp delivery are done. Missing: speech-to-text provider, Hindi and Gujarati fonts in the PDF, licensed drug database. |
| 6. Reminders and follow-ups | IN PROGRESS | Appointment reminders (day before, 2 hours before), one-tap confirm, change time and cancel, follow-up and missed follow-up reminders, STOP/START, per-patient preferences with consent records, per-clinic settings, reminders log: VERIFIED in simulator mode. Real WhatsApp needs approved templates (BLOCKED on Meta account). Chronic-care and vaccination reminders: NOT STARTED (optional; not relevant to dental launch). |
| 7. Billing and payments | IN PROGRESS | Bills with GST rules, cash/card/UPI-at-desk payments, part payments, refunds, cancellation, daily cash-up for the accountant, printable bill, Razorpay payment links with QR and signed webhook confirmation, encrypted gateway keys: VERIFIED with tests and a browser check against a local stand-in for Razorpay. Live Razorpay: BLOCKED (needs the clinic's Razorpay account; api.razorpay.com is not reachable from the build environment). Treatment packages and a GST summary with CSV export added in cycle 14. Not built: Cashfree, filing GST returns directly (the CSV is for the clinic's accountant). |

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
| H1 | Reminders and follow-ups (Module 6). | VERIFIED (cycle 3) in simulator mode; real sending needs approved templates. |
| H2 | Billing and payments (Module 7): no invoices, UPI links, payment records or webhook verification. | VERIFIED (cycle 4), except live Razorpay calls: BLOCKED on a Razorpay account. |
| H3 | Hindi and Gujarati screens and PDFs. The spec requires all three languages at launch. | VERIFIED (cycle 5) |
| H4 | Mobile layout: below tablet width the main navigation is hidden and the queue table overflows, so the app is not usable on a phone. | VERIFIED (cycle 2): checked at 390px, 800px and 1280px. |
| H5 | Speech-to-text for doctor dictation and patient voice notes. | BLOCKED: provider not chosen (needs account and India data terms). Doctor can type or paste meanwhile. |
| H6 | Files (prescription PDFs) are stored unencrypted on the server's disk. Spec requires encrypted storage in an Indian region. | IN PROGRESS: files are now AES-256-GCM encrypted before they reach disk (cycle 7). Deployment guide with Indian-region hosting added (cycle 14, docs/DEPLOY.md). Still needed: the actual server and an S3-compatible bucket in India (hosting account). |
| H7 | Patient portal and platform admin roles from the spec do not exist yet. Patients use WhatsApp only. | VERIFIED (cycle 10) |

### Critical found in cycle 3

| # | Issue | Status |
|---|---|---|
| C5 | Editing a patient (for example only the name) silently reset their allergies and chronic conditions to empty and their language to Hindi, because the edit form's validation filled in defaults. Patient-safety issue. | VERIFIED (cycle 3): edits only change the fields sent; regression test added. |

### Medium

| # | Issue | Status |
|---|---|---|
| M1 | Waitlist for full days. | VERIFIED (cycle 6) |
| M2 | Report and image uploads on the patient record. | VERIFIED (cycle 7) |
| M3 | Consent and communication preferences (opt-in, opt-out, promotional). | VERIFIED (cycle 3): patient page, STOP/START, consent history. |
| M4 | Data export and deletion workflow for a patient (DPDP). | VERIFIED (cycle 8) |
| M5 | Backup and restore procedure: not documented or tested. | VERIFIED (cycle 9) |
| M6 | Subscription and plan management. | VERIFIED (cycle 11). Online checkout for plans not built (needs the platform's own payment gateway account). |
| M7 | Live queue refresh. | VERIFIED: already refreshes every 20 seconds (cycle 1 report was wrong). |
| M8 | Today's queue is not available offline. | VERIFIED (cycle 16) read-only: the last queue stays visible in the open tab with an offline banner. No installable offline app. |
| M9 | Security headers on the API (HSTS, no sniffing, no framing). | VERIFIED (cycle 1) |
| M11 | Payment link and receipt messages are free-form WhatsApp text, so in Cloud mode they only reach patients who wrote in the last 24 hours. Needs a Utility template. | VERIFIED (cycle 12) in tests and simulator. Real delivery needs the two templates approved in Meta's WhatsApp Manager. |
| M12 | Treatment packages (multi-sitting plans billed together) and a GST summary export for the accountant. | VERIFIED (cycle 14) |
| M10 | Device list shows the web server's address, not the user's, when requests come through the web app's `/api` proxy. | VERIFIED (cycle 13). Shows the real address once a reverse proxy in front sets X-Forwarded-For (deployment). |

| M13 | Docker images are about 3 GB each because they carry all build tools. | NOT STARTED (works, only slower to ship) |
| M14 | Deployment: no production setup existed, and `pnpm start` for the API pointed at a file the build does not produce. | VERIFIED (cycle 14): images built, stack run behind Caddy, start command fixed. Real HTTPS certificate needs a domain. |

### Low

| # | Issue | Status |
|---|---|---|
| L1 | Prescription PDF showed the signing time in UTC. | VERIFIED (cycle 1): now IST. |
| L2 | Prisma logs a harmless pg deprecation warning. | NOT STARTED |

## External services needed

| Service | Needed for | Status |
|---|---|---|
| Google Gemini API key | Prescription drafting, voice dictation, WhatsApp bot | Code ready. Set `GEMINI_API_KEY` (free tier for demos; paid for real patients). Not tested live yet. |
| Meta WhatsApp Business (Cloud API) | Real patient messages, reminders | Code ready for messages. Needs phone number ID, token, app secret, and approved templates for reminders. |
| Speech-to-text | Dictation, voice notes | Doctor dictation and WhatsApp voice notes use Gemini. Not tested live. |
| Razorpay | Payment links, QR, refunds, webhooks | Code ready and tested against a stand-in. Needs the clinic's key id, key secret and webhook secret (Settings → Online payments), and `DATA_ENCRYPTION_KEY` on the server. Not tested live. |
| SMS provider with DLT registration | Sending OTPs by SMS | MSG91 code ready and tested with a stand-in (cycle 16). BLOCKED: needs `MSG91_AUTH_KEY`, a DLT-approved `MSG91_OTP_TEMPLATE_ID` and `SMS_PROVIDER=msg91`. |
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

### Cycle 3: reminders and follow-ups (Module 6)

- Built: a reminder scheduler (runs every minute inside the API, no extra service; each reminder is written before sending and unique keys stop duplicates across instances), WhatsApp template messages with quick-reply buttons, one-tap Confirm and Cancel handled without AI, Change time and Book handed to the AI receptionist (or to staff if AI is unavailable), STOP/START, patient preferences with consent history, clinic reminder settings, a Reminders page, and a "Confirmed" badge on the queue.
- Design choice: the spec suggests Redis and BullMQ. A database-backed scheduler covers reminders at the target scale without another service to run; a queue can be added later if needed.
- Found and fixed: C5 (editing a patient wiped allergies).
- Tests: 47 API tests pass (9 new: 24-hour and 2-hour rules, late bookings, walk-ins, opt-outs, clinic settings, one-tap confirm and cancel only from the patient's number, STOP/START with consent, follow-up due and already-booked, missed follow-up, Cloud API template format, allergies kept on edit, preference consent). Browser check: the live scheduler sent a Hindi reminder for a demo booking; tapping "पक्का करें" in the simulator confirmed it; the queue and Reminders page show "Confirmed"; preferences save with consent history.
- Not tested: sending through the real WhatsApp Cloud API (needs Meta account and approved templates).
- Next: Module 7, billing and payments.

### Cycle 4: billing and payments (Module 7)

- Built: bills with line items, per-financial-year numbers and GST (only with a GSTIN; CGST and SGST shown), cash, card and UPI-at-desk payments with part payments and an overpayment guard, Razorpay payment links (sent on WhatsApp, QR on the bill page, reused while unchanged, withdrawn when the amount changes), a signed webhook that confirms link payments and refunds exactly once, refunds (desk refunds recorded at once, online refunds through Razorpay), cancelling unpaid bills, the accountant's daily cash-up by method, a printable bill, owner-only gateway settings with AES-256-GCM encrypted secrets, and a `get_bill` tool for the WhatsApp assistant.
- Roles: receptionist, accountant and doctor create bills; receptionist and accountant take payments; only accountant and owner refund, cancel and see the cash-up; nurses have no billing access. The accountant searches patients by name and number only and still cannot open clinical records. The accountant now lands on Billing.
- Safety rules kept: a link payment is never counted until Razorpay's signed webhook says so; unsigned or wrongly signed webhooks are refused; retries are applied once; money paid on a withdrawn link is still recorded and the bill shows the overpayment to refund; the clinic API no longer returns the encrypted gateway secrets.
- Found and fixed during the cycle: a refund first reopened the bill as "due" (inviting staff to collect again); bills now track received and refunded separately.
- Tests: 59 API tests pass (12 new). Browser check: receptionist billed a finished visit from the queue (doctor fee prefilled), took ₹500 cash, saw the "not set up" message, owner saved Razorpay test keys, the link with QR went out on WhatsApp, a forged webhook got 403, the signed one marked the bill Paid and sent a receipt, the accountant landed on Billing with the cash-up and recorded a refund, phone layout checked, no page errors.
- Not tested: real Razorpay (api.razorpay.com is blocked in the build environment, so a local stand-in answered the API calls).
- Next: H3 Hindi and Gujarati screens and PDFs.

### Cycle 5: Hindi and Gujarati (H3)

- Built: an EN / हि / ગુ switch in the header and on the login and verify pages (remembered per browser), every staff screen translated (384 strings), dates shown in the chosen language, and a `check:i18n` script that fails if any screen string is missing in Hindi or Gujarati or has mismatched placeholders.
- Prescription PDF: Noto Sans Devanagari and Gujarati fonts (OFL) are bundled, so Hindi and Gujarati medicine instructions print correctly instead of as boxes. Section labels (Advice, Tests, Follow-up, timings) are printed in English plus the patient's language.
- Tests: 63 API tests pass (4 new PDF tests check the right fonts are embedded per language). `check:i18n`, type check and production build pass. Browser check: Today, patient, bill, settings, reminders and consult pages in Hindi at desktop width and Gujarati at phone width, no page errors; only names, addresses and medicine names stay in English.
- Not done: the translations are machine-quality and should be read by a native Hindi and Gujarati speaker before launch; ages still show as "34y" in the queue.
- Next: M1 waitlist.

### Cycle 6: waitlist for full days (M1)

- Built: a waitlist per doctor and day, added from the Book page when a day is full or by the WhatsApp assistant (only when the day really is full). Freed slots (cancellations and reschedules, from the desk, the assistant or a reminder button) are offered on WhatsApp within seconds to the first patient in line, with Book it, Not this time and Leave waitlist buttons. Offers last 30 minutes, then go to the next patient. The Today page shows the list with each patient's state (waiting, offered until when, booked with token, closed and why).
- Safety rules kept: nothing is booked until the patient taps; one open offer per slot (database index) so two patients are never offered the same time; the same slot is never offered twice to the same patient; only the patient's own number can act on an offer; if the desk books the slot first, the patient is told and stays on the list; a patient booked any other way is taken off the list; past days close automatically.
- Tests: 71 API tests pass (8 new). Browser check: a full day on the Book page offered "Add to waitlist"; cancelling a booking on Today sent the offer within 3 seconds; tapping "बुक करें" in the simulator booked the slot (token 29) and the Today list showed it booked; Hindi phone layout checked; no page errors.
- Not tested: the `waitlist_offer` template on the real WhatsApp Cloud API (needs Meta approval like the other templates).
- Next: M2 uploads (X-rays and reports on the patient record).

### Cycle 7: X-rays and reports (M2), files encrypted at rest (part of H6)

- Built: doctors and nurses upload X-rays, lab reports, photos and signed forms to a patient (PDF, JPG, PNG, WebP up to 10 MB; phones can take a photo directly). Files show on the patient page and in the consultation (uploads there are linked to the visit). Images open in a viewer, PDFs in a new tab. Doctors can remove a file from the record.
- Security: every file, and every new prescription PDF, is encrypted with AES-256-GCM (`DATA_ENCRYPTION_KEY`) before it is written, and written atomically. Older unencrypted files still open. The real file type is checked from its bytes, not its name. Receptionists and accountants cannot list or open files, other clinics get "not found", and every upload, list, view and removal is in the audit log. Downloads are sent with no-store and nosniff headers. In production the server refuses to store files without the key.
- Tests: 78 API tests pass (7 new): encrypted on disk and identical bytes back, wrong type, empty and over 10 MB refused, nurse allowed, receptionist and accountant refused, clinic isolation, visit must belong to the patient, only doctors remove, audit trail, legacy unencrypted files and path traversal. Browser check: a doctor uploaded an X-ray and a report, the X-ray opened in the viewer, a fake PDF was refused with a clear message, a receptionist saw no files section and got 403 from the API, the consultation page worked on a phone in Gujarati, and the file on disk starts with the encryption header.
- Not done: removed files keep their encrypted bytes until patient data deletion (M4). Files patients send on WhatsApp are not yet saved to their record.
- Next: M4 patient data export and deletion (DPDP).

### Cycle 8: patient data export and erasure (M4, DPDP)

- Built: the clinic owner can download a patient's full record as a ZIP (details, consents, appointments, visits and prescriptions, bills and payments, reminders, waitlist, WhatsApp messages, prescription PDFs and uploaded files, with a README), and can erase a patient's personal data after typing their name.
- Erasure removes name, number, date of birth, ABHA id and notes, deletes WhatsApp chats (kept but unlinked when family members share the number), reminders, uploaded files and prescription PDFs (the bytes too), withdraws consents, and cancels upcoming appointments and waitlist places. Visits, prescriptions and bills stay, without name or number, because medical and tax rules require clinics to keep them. Erased patients no longer show in search. Both actions are owner only and audited.
- Tests: 82 API tests pass (4 new): ZIP contents match the record byte for byte, roles, name confirmation, everything erased or kept as listed, files gone from disk, family-shared chats kept. Browser check: downloaded a ZIP (valid, with the X-ray), erased a test patient through the confirmation, the page shows "Erased patient" and search finds nothing; no page errors.
- Open question for the clinic: how long to keep de-identified treatment records and bills (commonly 3 years for medical records under the medical council rules and 6 years for GST records). There is no automatic purge after that yet.
- Next: M5 backup and restore.

### Cycle 9: encrypted backups and restore (M5)

- Built: `pnpm backup` writes one AES-256-GCM encrypted file with a full database dump, all stored files and a manifest of row and file counts, and keeps the newest 14. `pnpm backup:verify` restores a backup into a temporary database, checks it against the manifest and drops it. `pnpm restore` brings a backup back on a new server and refuses to overwrite data unless forced. The guide is in docs/BACKUP.md (schedule, off-site copy, keys, restore steps, monthly drill).
- Tests: 86 API tests pass (4 new): the file holds no readable names and a restore drill matches every table and file; a wrong key or a changed byte is refused; restore will not overwrite a database that has data; old backups are pruned. Manual run on the demo data: 322 rows and 3 files backed up and verified in under a second; the restored database kept its row security (the app role sees nothing without a clinic set); no patient names found in the file.
- Not done: the nightly schedule and off-site copy depend on the hosting choice (H6), so they are documented but not set up. No point-in-time recovery.
- Next: H7 patient and platform admin roles.

### Cycle 10: patient access and platform admin (H7)

- Built, patients: anyone can sign in with their mobile and OTP and open "My appointments and prescriptions". It shows, for every clinic that registered that number, upcoming appointments (with Cancel, which frees the slot for the waitlist), signed prescriptions with PDF download, and bills. Family members sharing a number are shown together, as on WhatsApp. Erased patients, notes, allergies and other patients are never shown. Every view, download and cancel is in the clinic's audit log, marked as from the portal.
- Built, platform admin: granted only from the server command line (`pnpm platform-admin grant <mobile>`). The admin page lists clinics with owner, staff, patient and 30-day visit counts, WhatsApp status and plan, and can pause or resume a clinic with a reason. A paused clinic's staff are blocked (the app says the account is paused), no WhatsApp messages, reminders or waitlist offers go out, and incoming messages are kept for later. Patients can still see their own records. Admins cannot enter a clinic or see patient data. Actions go to an append-only platform log and to the clinic's own audit log.
- Tests: 96 API tests pass (10 new): admin-only access, no patient data in the admin list, pause blocks staff and WhatsApp and resume restores them, audit in both logs, the app role cannot change the platform log; the portal shows family records across clinics and nothing else, PDF download and cancel only for one's own records, patients cannot reach staff endpoints. Browser check: patient signed in on a phone, cancelled one of two appointments, page works in Gujarati; another patient opened a prescription PDF; admin paused the demo clinic, the receptionist then saw it marked Paused at sign-in, and after resume signed straight in. No page errors.
- Not done: patients cannot book or reschedule from the portal yet (WhatsApp does this). Plan and billing for clinics (M6) is next to the pause switch but not built.
- Next: M6 subscriptions and plans.

### Cycle 11: plans and subscriptions (M6)

- Built: the three plans from the spec with doctor and branch limits, monthly or yearly billing (yearly = 10 months, no set-up fee), the ₹2,999 set-up fee on the first monthly payment, 18% GST, and a 14-day free trial of the Clinic plan for new clinics (existing clinics got a 14-day trial too). Owners get a Plan and billing page and a banner when the trial or payment is ending or over. Platform admin changes plan, cycle or trial end and records payments received; each payment extends the paid period from the last paid day and creates a numbered tax invoice with CGST/SGST or IGST. Payments cannot be changed or deleted, and every admin action is in the platform log and the clinic's log.
- Decision taken: nothing locks automatically when a plan lapses. There is a 7-day "payment due" period, then "expired"; platform admin pauses an account by hand. This avoids cutting off a clinic mid-day over a late bank transfer.
- Tests: 107 API tests pass (11 new): prices, periods, financial year, status changes; new-clinic trial; owner only; doctor and branch limits (refused doctor creates no login, deactivating frees a place, reactivating is checked, admin cannot downgrade below usage); admin only; payments chain periods and number invoices across clinics; GST split by state; other clinics get 404; payments are immutable. Browser check: admin set the demo trial to have ended, the owner saw the warning banner and "Payment due", admin recorded a UPI payment, the banner went away and the owner opened the printed tax invoice; a receptionist was refused the plan page. No page errors.
- Not done: online checkout for plans (needs the platform's own Razorpay account and webhook), WhatsApp fair-use message limits per plan, and the Pro plan's extra features (ABDM, teleconsultation).
- Next: M11 WhatsApp Utility templates for payment links and receipts.

### Cycle 12: payment messages as WhatsApp templates (M11)

- Built: the payment link and the payment receipt now go out as the Utility templates `payment_link` and `payment_receipt`, in the patient's language (English, Hindi or Gujarati), like reminders and waitlist offers. They reach patients outside WhatsApp's 24-hour window once the templates are approved. All template messages now go through one builder that also removes new lines and long runs of spaces from variables, which WhatsApp rejects. The README lists the two new templates and their variables.
- Tests: 109 API tests pass (2 new, 1 updated): the link and receipt are stored as templates with the right name, language and variables, the Cloud API body is correct, renamed templates are honoured, bad variables are cleaned.
- Not checked: real delivery through Meta, because the templates are not registered and this environment cannot reach Meta or Razorpay. The simulator path is covered by the tests (the gateway is mocked).
- Needs from you: register `payment_link` and `payment_receipt` (category Utility, en/hi/gu) in WhatsApp Manager with the wording in `apps/api/src/reminders/reminder-texts.ts`.
- Next: M10 real client address behind the web proxy, then M12 treatment packages and GST export.

### Cycle 13: real user address behind the web proxy (M10)

- Built: the web app's `/api` pass-through now drops `X-Forwarded-For`, `X-Real-IP` and `Forwarded` sent by browsers (unless `WEB_TRUST_FORWARDED_FOR=true`), and the API believes `X-Forwarded-For` only from proxies on the machine or a private network (`TRUST_PROXY`). The Account page hides private addresses instead of showing the server's.
- Tests: 4 new API tests on which addresses are believed. Checked by hand that forged headers are removed by the web app.

### Cycle 14: treatment packages, GST summary (M12) and deployment (M14)

- Built: package catalogue (owner), selling a package issues its bill in the same step, sittings counted once per visit up to the number sold, completion, stopping by the accountant, and cancelling a bill closes its package. All audited, all isolated per clinic. GST summary by rate with CGST/SGST and CSV download for the accountant and owner. Patient page card, bill page card, Settings section and GST page, in English, Hindi and Gujarati.
- Deployment: root `Dockerfile` (API and web images), `deploy/docker-compose.prod.yml` with Postgres, API, web and Caddy, a database init script that takes the app password from settings, `docs/DEPLOY.md`. Fixed the API start command (`dist/src/main.js`).
- Tests: 120 API tests pass (7 new for packages and GST: roles, one-step bill, other clinics refused, sitting limits and repeats, accountant-only stop, bill cancel closes package, GST by rate with cancelled bills left out, CSV totals, odd-paisa split). Web build, type check and the translation check (0 problems) pass.
- Browser check: owner added a package, receptionist started it for a patient and opened its bill, a nurse on a phone-sized screen recorded a sitting and had no option to sell, the accountant opened the GST summary and downloaded the CSV, a receptionist was refused the GST page. No page errors. Screenshots in the project files (cycle14).
- Docker check: both images built; with the stack running, migrations applied, health answered through Caddy, the sign-in page loaded, a sign-in with a forged `X-Forwarded-For` was recorded with the real address, and a backup was written and passed the restore check inside the container.
- Not checked: a real HTTPS certificate and real webhooks (need a public domain).
- Needs from you: an SMS provider with DLT registration (without it nobody can sign in on a production server), a server in an Indian region and a domain.

### Cycle 16: public directory, medical-advice rule, voice notes, SMS, calendar

- Built: public homepage at `/` and directory pages, verified listings with admin verification, public booking, website assistant, AI medical-advice rule on every channel, WhatsApp voice notes, MSG91 SMS sender, calendar views, offline Today. Staff Today moved to `/today`.
- Tests: 325 of 325 API tests pass (25 files). Web type check, translation check and build pass. Browser checks at phone and desktop width; screenshots in the project files (public-site-check). Details in docs/TEST_REPORT.md.
- Found and fixed: assistant crash after its first reply in current Chrome.
- Not checked live: SMS, WhatsApp, Gemini, Razorpay, map tiles.
- Open: voice-note files on erasure, public pages in Hindi and Gujarati, logos, teleconsultation, licensed drug database. See docs/MISSING_REQUIREMENTS.md.

