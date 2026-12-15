# Implementation roadmap

Next steps after PR 30, in order. Each step is small enough for one pull request.

1. **Merge PR 30** after review. No deployment happens automatically.
2. **SMS provider (you):** MSG91 account, DLT registration and OTP template. Then set the three
   variables in Render and test a real sign-in on the demo site.
3. **Delete voice-note files on patient erasure** and add a test (privacy module).
4. **Brand on the sign-in page:** change "AI Client Assistance" to "AI Clinic Assistant".
5. **Licensed medicine database:** choose a licensed source, import it, remove the sample list.
6. **Hosting in India (you):** pick the provider, then follow `docs/PRODUCTION_DEPLOYMENT.md`.
   Run the backup drill in `docs/BACKUP_RECOVERY.md` on the new server before the first clinic.
7. **WhatsApp Cloud API (you):** approve the templates listed in the README, switch `WHATSAPP_MODE=cloud`.
8. **First verified listings:** clinic owners fill Settings → Public listing; a platform admin
   verifies each by phone. The homepage shows nothing until then (no sample providers).
9. **Public pages in Hindi and Gujarati.**
10. **Logos and photos** for listings, with moderation.
11. **Teleconsultation** (needs a video provider decision).
12. **Installable offline app** (service worker, queued check-ins).
13. **Dark mode.**
