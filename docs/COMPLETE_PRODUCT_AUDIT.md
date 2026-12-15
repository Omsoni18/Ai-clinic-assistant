# Complete product audit

Date: 15 December 2026. Branch `claude/project-thread-x78zua` (PR 30) on top of `main` at `4bb5c91`
(which includes the secure multi-role sign-in from PR 29).

Statuses: **VERIFIED** = automated tests pass and checked in a browser. **IMPLEMENTED** = code and
tests, no live check. **BLOCKED** = code ready, needs an outside account or credential.
**PARTIAL** = some of the requirement is built. **NOT STARTED**.

Test baseline for this audit: 325 of 325 API tests pass (25 files). Web type check, translation
check (0 problems) and production build pass. Details in `docs/TEST_REPORT.md`.

| Area (from the master prompt) | Status | What exists | Gaps |
|---|---|---|---|
| Public homepage at `/` | VERIFIED | Brand, mandated hero and copy, search bar with location, sticky nav (Home, Find Doctors, Hospitals, Clinics, Companies, Finance Offices, Nearby Services, About Us, Contact Us; Login, Register, List Your Organization), six category cards, Explore Without Signing In, featured verified records only, nearby map, How It Works, Register Your Organization, FAQ, Contact, footer. Phone, tablet and desktop. | Public pages are English only. |
| Directory search and profiles | VERIFIED | `/doctors`, `/clinics`, `/hospitals`, `/companies`, `/finance`, `/nearby`, `/search`; filters (specialty, availability, fee, distance), list and map, pagination, suggestions, recent searches, empty states; provider and doctor profiles; Call (tel:), WhatsApp (wa.me, editable message, never auto-sent), Get Directions (only from verified data). | No logos or photos upload. Map tiles come from OpenStreetMap. |
| Verification workflow | VERIFIED | Owner edits listing in Settings → Public listing; platform admin verifies with a note; any later change hides the listing until re-verified (hash of public fields). Audit in platform and clinic logs. | Draft/Pending/Verified/Published/Suspended are expressed as off, awaiting verification, verified, changed since verification, and paused. No document upload for proof. |
| Public booking | VERIFIED | `/appointment/[id]`: doctor, branch, date and slot, in-person consultation, details, OTP sign-in only at confirmation, booking only for records on the signed-in number, no double booking, confirmation with token and reference. | Teleconsultation not built. |
| AI medical-advice restriction | VERIFIED | Deterministic request classifier and reply checker in `src/ai/medical-policy.ts` (en, hi, gu), mandated refusal text, emergency first, policy events logged without user text, repeat attempts hand over to staff, no medicine tools for the AI. Applies to WhatsApp text, WhatsApp voice notes and the website assistant. | Classifier is rule-based; new phrasings need adding (tests list 102 cases). |
| Website assistant | VERIFIED | Floating widget; the 14 acceptance scenarios pass in tests; refuses, finds, books, gives contact and directions; never invents providers. | |
| WhatsApp AI receptionist | IMPLEMENTED | Booking, cancel, reschedule, queue position, FAQ, handoff, templates, voice notes (encrypted, transcribed, then the same rules). | Live Meta account and approved templates: BLOCKED. Live Gemini: not tested. |
| Multi-role sign-in and portals | VERIFIED (PR 29) | Four portals, workspace bound to session, cookie sessions with CSRF, MFA for admins, step-up, Security Center. See `docs/SECURITY-GAP-REPORT.md`. | |
| SMS sign-in codes | BLOCKED | MSG91 sender (`src/sms`), tested with a stand-in; production refuses clearly when not set up. | Needs MSG91 account, DLT sender and template. Without it nobody can sign in on a production server. |
| Client Services Hub (Software, Finance, Health) | IMPLEMENTED (PR 29) | `/client`, `/client/software`, `/client/finance`, `/client/health`. | |
| Appointments and calendar | VERIFIED | Slots, booking, walk-ins, tokens, statuses, reschedule, waitlist; new Calendar page with day, week and month views and doctor filter. | Drag-to-reschedule not built (reschedule from Today). |
| Offline and mobile | PARTIAL | Today keeps the last queue for the open tab and shows an offline banner; changes pause offline. All screens work at phone width. | No service worker or installable app; nothing is queued for sync. |
| AI voice prescriptions | IMPLEMENTED | Dictation draft, doctor edits and signs, PDF, WhatsApp delivery. AI never signs. | Drug list is a seeded sample, not a licensed database: **must be replaced before real use**. |
| Billing and payments | IMPLEMENTED | Bills, GST, desk payments, Razorpay links with signed webhooks only, refunds with step-up, packages, GST export, plans. | Live Razorpay: BLOCKED (clinic account). |
| Security and privacy | VERIFIED | RLS, encryption at rest for files, audit, DPDP export and erasure, rate limits on public endpoints, no private data on public endpoints (tested). See `docs/SECURITY_AUDIT.md`. | Voice-note files are not yet deleted on patient erasure (see missing requirements). |
| India-region infrastructure | BLOCKED | Docker, Caddy, Render blueprint, guides. | Needs an Indian-region server, storage bucket and domain. See `docs/PRODUCTION_DEPLOYMENT.md`. |
| UI/UX redesign | PARTIAL | Public site uses the new palette (deep teal, white, mint, muted blue, lavender for AI). Staff app keeps the editorial monochrome dotted design. | Dark mode not built. Sign-in page still says "AI Client Assistance". |
| Documentation | VERIFIED | This audit, missing requirements, roadmap, security audit, deployment, backup and recovery, environment variables, test report, release notes. | |
