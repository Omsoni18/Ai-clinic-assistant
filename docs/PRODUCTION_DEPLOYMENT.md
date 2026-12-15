# Production deployment

This page is the checklist for putting the platform in front of real patients. The step-by-step
server guide is `docs/DEPLOY.md` (Docker, Caddy, one server). The free demo link is
`docs/RENDER.md` and is **not** for real patient data.

## Rules

- Nothing deploys automatically. Merging a PR does not change production; a person runs the deploy.
- Patient data, files and backups stay in India: AWS `ap-south-1` (Mumbai), Azure Central India or
  Google Cloud `asia-south1` (Mumbai), with backups in object storage in the same country.
- Production uses `NODE_ENV=production`, which turns off on-screen sign-in codes and forces secure cookies.
- Secrets live only in the server's settings (`deploy/.env.prod`, mode 600) or the host's secret store.

## Before the first clinic

| Check | How |
|---|---|
| SMS sign-in works | Set the MSG91 variables, sign in with a real phone. |
| Encryption keys set and copied off the server | `DATA_ENCRYPTION_KEY`, `BACKUP_ENCRYPTION_KEY`, `JWT_SECRET`, `OTP_PEPPER`. Losing the data key makes files unreadable. |
| Database roles | The API connects as `clinic_app` (row-level security), migrations run as the owner. |
| Migrations | `npx prisma migrate deploy` (this PR adds `20261215130000_discovery_and_ai_policy`: new nullable listing columns on `clinics`, the `PORTAL` appointment source and the `ai_policy_events` table; no data is changed). |
| Backups | Nightly backup and verify, off-site copy, one restore drill (`docs/BACKUP_RECOVERY.md`). |
| WhatsApp | `WHATSAPP_MODE=cloud`, token, app secret, verify token, approved templates. |
| Gemini | Paid, billing-enabled project (free tier is not for patient data). |
| Medicine list | Replace the sample drug list with a licensed database. |
| Public site contact details | `NEXT_PUBLIC_SUPPORT_EMAIL`, `NEXT_PUBLIC_SUPPORT_PHONE`. |
| First listings | Owners fill Settings → Public listing; a platform admin verifies each by phone. Nothing shows publicly before that. |
| HTTPS and domain | Caddy obtains the certificate once DNS points at the server. |

## Render demo after this PR

The Render blueprint now declares `SMS_PROVIDER`, `MSG91_AUTH_KEY` and `MSG91_OTP_TEMPLATE_ID`
(values set in the dashboard). With them empty the demo cannot send sign-in codes, which was
already true before; the difference is that the API now says so instead of claiming the code was sent.

## Rollback

Deploy the previous image or commit. The new migration only adds columns and a table, so the
previous code runs against the migrated database.
