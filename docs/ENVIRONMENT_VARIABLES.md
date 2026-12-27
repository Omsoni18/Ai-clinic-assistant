# Environment variables

Every setting the API and web app read, what it does, and whether production needs it.
Values never go in git. Examples live in `apps/api/.env.example` and `apps/web/.env.example`;
the Render blueprint (`render.yaml`) declares the ones the free deployment uses.

Legend: **Req** = production refuses to work properly without it. **Rec** = recommended. **Opt** = optional.

## API (`apps/api`)

### Core

| Variable | Need | What it does |
|---|---|---|
| `DATABASE_URL` | Req | Postgres URL for the app role (`clinic_app`, no owner rights, row-level security applies). |
| `MIGRATION_DATABASE_URL` | Req | Postgres URL for the owner role, used only by migrations and backups. |
| `JWT_SECRET` | Req | Signs session tokens. Long random value. |
| `DATA_ENCRYPTION_KEY` | Req | AES-256-GCM key for files, prescription PDFs, voice notes, gateway secrets and MFA secrets. 64 hex characters (32 bytes). Losing it makes those unreadable. |
| `PORT` | Opt | API port (default 4000). |
| `PUBLIC_BASE_URL` | Req | Public web address. Used in WhatsApp links (for example `…/doctors?city=` when the bot refuses medical advice). |
| `API_PUBLIC_URL` | Req | Public API address (webhooks, QR links). |
| `WEB_ORIGIN` | Req | Allowed browser origin for CORS. |
| `TRUST_PROXY` | Rec | Which proxies' `X-Forwarded-For` to believe. Default: local and private networks. |
| `REDIS_URL` | Opt | Redis for the shared cache and request counts (`redis://` or `rediss://`). Holds doctors' next free times, drug-list searches, and how many requests each session or address made; never patient data. Empty: both live in the server's memory. The app keeps working if Redis stops or is full; set its eviction policy to `noeviction`, so request counts are never dropped early. |
| `STORAGE_DIR` | Rec | Where encrypted files are written when no bucket is set. Must be a persistent disk. |
| `STORAGE_S3_ENDPOINT`, `_REGION`, `_BUCKET`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY` | Rec | S3-compatible bucket for files; needed for more than one server. All or none (`_REGION` may be empty for Backblaze and AWS). See docs/SCALING.md. |
| `DB_POOL_MAX` | Opt | Database connections per API server (default 10). |
| `JOBS_CONCURRENCY`, `JOBS_POLL_SECONDS` | Opt | Background jobs run at once (4) and seconds between checks (5). |
| `NODE_ENV` | Req | `production` on servers. Turns off dev OTP codes and forces secure cookies. |
| `API_RATE_LIMIT_PER_MIN` | Opt | Requests one signed-in session may make to the API per minute (default 600). Sign-in, booking, the assistant and the directory have their own tighter limits. |
| `API_ANON_RATE_LIMIT_PER_MIN` | Opt | Requests one address may make before signing in, per minute (default 300). Webhooks and `/health` are not counted. |

With `NODE_ENV=production` the API refuses to start when `JWT_SECRET` is missing, short or an example value, when `DATA_ENCRYPTION_KEY` is not 32 bytes, when `DATABASE_URL` uses the development `clinic_app` password or the owner role, when `WHATSAPP_VERIFY_TOKEN` is `change-me`, or when `WEB_ORIGIN` is `*`. It names the setting to fix. Missing `OTP_PEPPER` or `ACCESS_CODE_PEPPER` only logs a warning.

### Sign-in and sessions

| Variable | Need | What it does |
|---|---|---|
| `OTP_DEV_MODE` | Opt | `true` shows the code in the API response. Ignored when `NODE_ENV=production`. Never logs codes. |
| `OTP_PEPPER` | Rec | HMAC key for stored code hashes. Falls back to `JWT_SECRET`. |
| `SMS_PROVIDER` | **Req** | `msg91` to send sign-in codes by SMS. Anything else: production answers 503 "not set up" instead of pretending a code was sent. |
| `MSG91_AUTH_KEY` | **Req** with msg91 | MSG91 account auth key. |
| `MSG91_OTP_TEMPLATE_ID` | **Req** with msg91 | DLT-approved MSG91 OTP template; its text must contain `##OTP##`. |
| `EMAIL_PROVIDER` | Opt | Sign-in codes by email while no SMS provider is set: `gmail` (your own Gmail through `docs/gmail-sender.gs`, no email company), `brevo` or `resend`. A new number gives its email at sign-in; an existing account needs an email first (added by its owner in Settings → Staff, by a platform admin, or by the person in Account). Accounts that only ever signed in by email open patient records only with the date of birth the clinic has on file. |
| `EMAIL_API_KEY` | With email | The provider's API key (Brevo: SMTP & API → API keys; Resend: API Keys). With `gmail`: the shared secret also pasted into the script, at least 24 characters. |
| `EMAIL_FROM` | With email | Sender, e.g. `AI Clinic Assistant <codes@example.in>`. With Brevo it must be a verified sender; Resend needs a verified domain. With `gmail` it only sets the display name; mail comes from the script owner's Gmail. |
| `EMAIL_SCRIPT_URL` | With `gmail` | The Apps Script Web app address, `https://script.google.com/macros/s/…/exec`. Any other address is refused. |
| `GOOGLE_CLIENT_ID` | Opt | Turns on "Continue with Google" at `/login`. A Web application OAuth client from Google Cloud with the redirect URI `PUBLIC_BASE_URL/login/google` (see `docs/RENDER.md`). Google only proves the email; access codes, roles and the admin passcode still apply. |
| `GOOGLE_CLIENT_SECRET` | With Google | That client's secret. Keep it in the host's secret settings, never in git. |
| `MSG91_CONTACT_TEMPLATE_ID` | Opt | DLT template for provider phone verification codes. Empty uses the sign-in OTP template. |
| `ADMIN_PASSCODE_HASH` | Req for admin | The **only** way into platform admin: sign-in with a passcode at `/login/admin` (SMS codes never open admin). Empty = admin is closed. Only the salted Argon2id hash, made with `pnpm --filter @clinic/api admin-passcode-hash`; never the passcode itself. A scrypt hash made before 27 December 2026 still works. The authenticator app is still required (set up on the first passcode sign-in). Five wrong tries lock it for an hour. |
| `ADMIN_PASSCODE_MOBILE` | Req for admin | The one mobile number the passcode works for. That number becomes a Super admin on its first passcode sign-in. Changing it closes admin for the previous number at once. |
| `OTP_RESEND_SECONDS`, `OTP_CODES_PER_15_MIN`, `OTP_IP_REQUESTS_PER_15_MIN`, `OTP_IP_VERIFIES_PER_15_MIN`, `OTP_FAILURES_BEFORE_LOCK`, `OTP_LOCK_MINUTES` | Opt | Code limits and lockouts (defaults 30 s, 5, 30, 60, 10, 60 min). |
| `SESSION_IDLE_MINUTES`, `SESSION_MAX_HOURS` | Opt | Session expiry (defaults 240 min idle, 12 h). |
| `STEP_UP_MINUTES` | Opt | How long a second check counts for refunds, exports and similar (default 10). |
| `COOKIE_SECURE` | Opt | Force `Secure` cookies on or off outside production. Over HTTPS the session, device and Google sign-in cookies are also named with the `__Host-` prefix (not `cs_csrf`, which the page has to read). |

### AI and speech

| Variable | Need | What it does |
|---|---|---|
| `GEMINI_API_KEY` | Opt | Turns on the WhatsApp AI receptionist, prescription drafting, dictation and voice-note transcription. Empty = AI off; the medical-advice rules still apply because they run before and after the AI. |
| `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` | Opt | Model names (`none` turns the fallback off). |
| `STT_PROVIDER` | Opt | `gemini`, `none` or `auto` (Gemini when a key is set). Without it, voice notes get a polite "please type" reply. |

### WhatsApp

| Variable | Need | What it does |
|---|---|---|
| `WHATSAPP_MODE` | Req | `simulator` (no real messages) or `cloud`. |
| `WHATSAPP_ACCESS_TOKEN` | Req in cloud | Meta Cloud API token. Also used to download voice notes. |
| `WHATSAPP_VERIFY_TOKEN` | Req in cloud | Webhook verification token. |
| `WHATSAPP_APP_SECRET` | Req in cloud | Webhook signature check. Unsigned webhooks are refused. |
| `WHATSAPP_GRAPH_VERSION` | Opt | Graph API version. |
| `WHATSAPP_PLATFORM_PHONE_NUMBER_ID` | Rec | The platform's own WhatsApp Business `phone_number_id`, used only to send contact verification codes to providers' WhatsApp numbers. Empty means WhatsApp numbers cannot be verified (outside dev mode). It is never shown as anyone's contact number. |
| `WHATSAPP_VERIFY_TEMPLATE`, `WHATSAPP_VERIFY_TEMPLATE_LANG` | Opt | Approved WhatsApp *authentication* template (one code parameter, copy-code button) for those codes. Defaults `contact_verification`, `en`. |
| `REMINDERS_ENABLED` | Opt | `false` stops the reminder scheduler. |

### Payments, plans, backups

| Variable | Need | What it does |
|---|---|---|
| `RAZORPAY_API_BASE` | Opt | Override for tests only. Each clinic's Razorpay keys are entered in Settings and stored encrypted. |
| `TRIAL_DAYS`, `PLATFORM_LEGAL_NAME`, `PLATFORM_GSTIN`, `PLATFORM_ADDRESS` | Rec | Plan trial length and the platform's details on subscription invoices. |
| `BACKUP_ENCRYPTION_KEY` | Rec | 64 hex characters. Key for backup files (falls back to `DATA_ENCRYPTION_KEY`; keep a copy off the server). |
| `BACKUP_DIR`, `BACKUP_KEEP` | Opt | Where backups go and how many to keep (default 14). |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | Rec | Bucket for the daily automatic backup (`docs/BACKUP.md`). Off until all four are set. |
| `BACKUP_S3_REGION`, `BACKUP_SCHEDULE_ENABLED` | Opt | Region, worked out from the endpoint for Backblaze B2, Cloudflare R2 and AWS; set it for others. `false` stops the daily schedule. |

### Logs, speed, tracing, time limits

See `docs/RELIABILITY.md`.

| Variable | Need | What it does |
|---|---|---|
| `LOG_FORMAT`, `LOG_DEBUG` | Opt | `json` (default in production) or `text`. `LOG_DEBUG=true` adds debug lines. |
| `P95_TARGET_MS` | Opt | p95 answer time above this is logged as a warning (default 1500). |
| `REQUEST_TIMEOUT_MS` | Opt | A request without an answer after this long gets a 503 (default 120000). |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_SERVICE_NAME` | Opt | Turns on OpenTelemetry tracing and says where to send it. Off when empty. |

## Web (`apps/web`)

| Variable | Need | What it does |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | Opt | API address for the browser. Default `/api` (proxied by the web server). |
| `API_INTERNAL_URL` | Opt | Where the web server forwards `/api` (default the API on the same machine). |
| `WEB_TRUST_FORWARDED_FOR` | Opt | `true` only behind a proxy that sets `X-Forwarded-For`. |
| `NEXT_PUBLIC_SUPPORT_EMAIL`, `NEXT_PUBLIC_SUPPORT_PHONE` | Rec | Shown on the public Contact Us page. Empty hides them; nothing is made up. |
| `NEXT_PUBLIC_SUPPORT_WHATSAPP` | Rec | Platform support WhatsApp number (with country code) for the floating WhatsApp button on general pages. Empty hides the button there; provider pages use the provider's registered number. |

## Never commit

`.env` files, API keys, passwords, the encryption keys above, patient data, production
database URLs and certificates. `.gitignore` already excludes `.env`.
