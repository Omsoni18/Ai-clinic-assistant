# Deploying

This guide puts the app on one Linux server with Docker: Postgres, the API, the web app and Caddy, which provides HTTPS. It suits a pilot with a few clinics. The files are in `deploy/` and the root `Dockerfile`.

## Before you start: blockers for a real launch

These need accounts or paperwork that only you can do. Without them, the app runs, but the parts listed do not work for real users.

| Needed | Why | Without it |
|---|---|---|
| **SMS provider with DLT registration** (for example MSG91 or Gupshup) | Staff and patients sign in with a code sent by SMS | **Nobody can sign in in production.** The code is only shown on screen in dev mode, and dev mode is switched off when `NODE_ENV=production`. MSG91 is built in: set `SMS_PROVIDER=msg91`, `MSG91_AUTH_KEY` and `MSG91_OTP_TEMPLATE_ID` (see docs/ENVIRONMENT_VARIABLES.md). Without them the API refuses to send codes with a clear message. |
| Meta WhatsApp Business account, number and approved templates | The WhatsApp receptionist, reminders, payment links | Only the in-app simulator works. See README, "Connecting real WhatsApp" and "Message templates". |
| Google Gemini API key, on a paid (billing-enabled) Google project | AI replies on WhatsApp, prescription drafting and voice dictation. The free tier may use data to improve Google's models, so it is not for real patients. | The bot, AI drafting and voice dictation are off; everything else works. |
| Each clinic's Razorpay keys | Online payment links | Desk payments (cash, card, UPI) still work. |
| Your company's legal name, GSTIN and address | Tax invoices for clinic subscriptions | Subscription bills print as payment receipts. |
| A domain name | HTTPS and webhooks | Meta and Razorpay cannot reach the server. |

## Where to host

Keep patient data in India: pick an Indian region, such as AWS `ap-south-1` (Mumbai), Azure Central India or Google Cloud `asia-south1` (Mumbai). Put backups in object storage in the same country. A server with 2 vCPUs, 4 GB of memory and 40 GB of disk is enough for a pilot. The two images are about 3 GB each, because they carry the full build toolchain; slimming them is listed in docs/STATUS.md.

## Steps

1. Install Docker with the compose plugin, and point your domain's DNS A record at the server. Open ports 80 and 443 only.
2. Clone the repository on the server.
3. Create the settings file and fill it in:

   ```sh
   cp deploy/.env.prod.example deploy/.env.prod
   chmod 600 deploy/.env.prod
   ```

   Generate each secret (`JWT_SECRET`, `DATA_ENCRYPTION_KEY`, `BACKUP_ENCRYPTION_KEY`, both database passwords) with
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` or `openssl rand -hex 32`.
   Put your domain in `SITE_ADDRESS`, `PUBLIC_BASE_URL`, `API_PUBLIC_URL` (ending in `/api`) and `WEB_ORIGIN`.
   Save `DATA_ENCRYPTION_KEY` and `BACKUP_ENCRYPTION_KEY` outside the server too (see docs/BACKUP.md): without them, backups cannot be read.

4. Build the images and start the database:

   ```sh
   cd deploy
   C="docker compose -f docker-compose.prod.yml --env-file .env.prod"
   $C build
   $C up -d postgres
   ```

5. Create the tables, then start everything:

   ```sh
   $C run --rm api npx prisma migrate deploy
   $C up -d
   ```

   Caddy gets a certificate for `SITE_ADDRESS` from Let's Encrypt within a minute. Check with `curl https://<your domain>/api/health`, which answers `{"ok":true}`.

6. Make yourself platform admin, after signing in once with your mobile number:

   ```sh
   $C run --rm api node dist/src/admin/cli.js grant <your mobile>
   ```

7. Register the webhooks:
   - WhatsApp: `https://<your domain>/api/whatsapp/webhook`, with `WHATSAPP_VERIFY_TOKEN`, subscribed to `messages`.
   - Razorpay (in each clinic's own dashboard): the URL shown in that clinic's Settings → Online payments.

### Updating

```sh
git pull
$C build
$C run --rm api npx prisma migrate deploy
$C up -d
$C up -d --force-recreate caddy   # reads a changed Caddyfile
```

Take a backup before every update.

## How traffic flows

```
browser ──HTTPS──> Caddy ──/api/*──> API (port 4000, prefix removed)
                         └─other──> web (port 3000)
```

Webhooks from Meta and Razorpay also go through `/api/*`. Only Caddy is reachable from outside; the database, API and web app are on Docker's private network.

### Real user address

Sign-ins, the "where you are signed in" list and the audit log record each user's IP address, so it must be the user's real address and not one a browser made up.

- Caddy ignores any `X-Forwarded-For` the browser sends and sets its own, with the address that connected to it.
- The API believes `X-Forwarded-For` only from proxies on this machine or a private network (`TRUST_PROXY`, default `loopback, linklocal, uniquelocal`), which covers Caddy on the Docker network.
- The web app's own `/api` pass-through (used when there is no Caddy, as in development and Codespaces) drops `X-Forwarded-For` unless `WEB_TRUST_FORWARDED_FOR=true`. Set that only when a proxy you control sits in front of the web app and overwrites the header.

If you put a cloud load balancer in front of Caddy, add it to Caddy's `trusted_proxies` and keep the rest as is. If the API is reached through a proxy on a public address, list that address in `TRUST_PROXY` instead of widening it.

## Backups

The API image includes `pg_dump` and `pg_restore` 16. Run a backup every night and verify it, with cron on the server:

```
30 2 * * * cd /srv/clinic/deploy && docker compose -f docker-compose.prod.yml --env-file .env.prod run --rm api sh -c 'node dist/src/backup/cli.js backup && node dist/src/backup/cli.js verify' >> /var/log/clinic-backup.log 2>&1
```

Backup files are in the `backups` Docker volume. Copy the newest one off the server every day (object storage in India, with versioning). Restore and the monthly drill are in docs/BACKUP.md; inside Docker, use `node dist/src/backup/cli.js` in place of `pnpm`.

## Checklist before the first clinic

- [ ] `NODE_ENV=production`, `OTP_DEV_MODE=false`, and an SMS provider connected
- [ ] Every secret generated fresh; none copied from `.env.example`
- [ ] `DATA_ENCRYPTION_KEY` and `BACKUP_ENCRYPTION_KEY` stored outside the server
- [ ] `https://<domain>/api/health` answers `{"ok":true}`
- [ ] WhatsApp number connected, six templates approved in all three languages
- [ ] Nightly backup job running, one backup restored on another machine
- [ ] Only ports 80 and 443 open; SSH by key only
- [ ] Your company's details set in `PLATFORM_LEGAL_NAME`, `PLATFORM_GSTIN`, `PLATFORM_ADDRESS`

## What was checked

The images were built and the whole stack run on a test machine with `SITE_ADDRESS=:80` (plain HTTP, no certificate). Migrations applied, `/api/health` answered through Caddy, the web app served the sign-in page, a sign-in with a forged `X-Forwarded-For` was recorded with the real address, and a backup was written and passed the restore check inside the API container. Getting a real certificate and real webhooks needs a public domain and was not tested.
