# A free, always-on link (Render + Supabase)

This puts the app on the internet for free, with a link like `https://clinic-app-xxxx.onrender.com`
that works from any phone or computer. It uses three free services:

- **Supabase** (supabase.com) holds the database. It stays on all the time.
- **Render** (render.com) runs the app. The settings are in `render.yaml` and `deploy/render/`.
- **cron-job.org** opens the app every 10 minutes so Render never puts it to sleep.

It runs in **real mode** (`DEMO_MODE=false`): sign-in codes are sent by SMS only, never shown on
screen, and no demo clinic is loaded. Set up MSG91 (below) **before** deploying, or nobody except the
passcode admin can sign in. `DEMO_MODE=true` shows codes on screen so anyone can sign in as anyone;
use it only for a throwaway trial with no real data.

## Free-tier limits

| What | What happens |
|---|---|
| Render sleeps the app after 15 minutes without visits | The cron-job.org check every 10 minutes prevents it. Render's 750 free hours a month cover one app running all month |
| Render's 750 free hours are shared by every free web service in the same Render workspace | Free web services use hours only while running, and Render suspends all of them once their combined hours use up the 750. This app stays awake all month, which uses 672 to 744 hours depending on the month's length. That leaves only 6 hours for every other free web service in a 31-day month (54 to 78 in February). **Any other free service that runs longer than that uses up the rest**, and Render then suspends both until the 1st of the next month. (Static sites don't use these hours.) To run two apps all month, put one on a paid plan (0.5 CPU and 512 MB, $7 a month) and keep the other free; paid services don't use the free hours. This app holds patient records and bookings, so it's the one to pay for. Because this app was set up from the Blueprint, change `plan: free` to `plan: 0.5c-512mb` for `clinic-app` in `render.yaml` and let the Blueprint sync. If you change the plan only on the dashboard, the next Blueprint sync can put it back on free. Otherwise suspend the other free service (its **Settings** page, **Suspend Web Service**). Don't open extra workspaces just to get more free hours: Render's acceptable use policy forbids getting around usage limits. Usage is on Render's **Billing** page, under Monthly Included Usage |
| Uploaded files (x-rays, PDFs) | Lost when the app restarts or is updated; free Render has no disk |
| Database | 500 MB. Supabase pauses a free project after a week with no activity; the app uses it every minute, so this should not happen. If it does, click **Restore** in Supabase |

Why not Neon: its free plan gives 100 compute hours a month, and an app that is awake all the
time uses the database every minute (appointment reminders), so the database would stop halfway
through the month.

To keep uploaded files for free, set up a Backblaze bucket (docs/SCALING.md, "Files in a bucket"). Or change `plan: free` to `plan: 0.5c-512mb` ($7 a month) and add a `disk`
(see `docs/DEPLOY.md`).

## Steps

### 1. Make the database (Supabase)

1. Go to supabase.com and click **Start your project**. Choose **Continue with GitHub**.
2. Click **New project**: any name, a database password (click **Generate a password** and copy it
   somewhere safe), region **South Asia (Mumbai)**.
3. When the project is ready, click **Connect** at the top.
4. Under **Session pooler**, copy the connection string. It looks like
   `postgresql://postgres.abcd:[YOUR-PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:5432/postgres`.
5. Replace `[YOUR-PASSWORD]` (including the brackets) with the password from step 2.

Use the session pooler, not the "Direct connection": Render cannot reach Supabase's direct address.

### 2. Start the app (Render)

1. Go to render.com and click **Get Started**. Choose **GitHub** to sign up.
2. Click **New +**, then **Blueprint**.
3. Click **Connect GitHub** (or **Configure account**), allow access to the `ai-clinic-assistant` repository, and pick it.
4. Render reads `render.yaml` and asks for two values:
   - `DATABASE_OWNER_URL`: paste the Supabase connection string.
   - `GEMINI_API_KEY`: a free Google Gemini key for the AI features (get one at aistudio.google.com, **Get API key**), or leave it empty.
5. Click **Apply** (or **Deploy Blueprint**). The first build takes about 10 minutes.
6. Open **clinic-app**. The link is at the top of the page. Sign in at `/login/admin` with your admin
   passcode, then sign up your clinic at `/login`; the code arrives by SMS.

Already set up with another database? In Render open **clinic-app → Environment**, change
`DATABASE_OWNER_URL` to the Supabase string and click **Save, rebuild, and deploy**. The demo clinic
is loaded again in the new database.

### 3. Keep it awake (cron-job.org)

1. Go to cron-job.org and click **Sign up** (free).
2. Click **Create cronjob**.
3. Title: `Clinic app`. URL: your app link followed by `/api/health`, for example
   `https://clinic-app-xxxx.onrender.com/api/health`.
4. Schedule: **Every 10 minutes**. Click **Create**.

Each check answers `{"ok":true}` when the app and the database are working.

Each time a change is merged into `main` and its tests pass, Render rebuilds and updates the app by itself.

### 4. Daily backups

Supabase's free plan makes no backups. Turn on the app's own: `docs/BACKUP.md`, "Turn on daily backups".

## Bad releases

Three things stand between a mistake and your users:

1. **Tests.** GitHub runs the API tests, the web build and a trial start of the server on every change.
   Render deploys `main` only when they pass (`autoDeployTrigger: checksPass`).
2. **Health check.** Render sends visitors to a new release only after `/api/health` answers, which needs
   the web app, the API and the database. Until then the old release keeps serving.
3. **Release watch.** Every 10 minutes GitHub checks the live site. If a release less than six hours old
   has left it down, it puts the release before it back and emails you
   (except past email-only accounts, below). GitHub can run this late when
   it is busy.

To turn on the third, in GitHub open **Settings → Secrets and variables → Actions**:

- **Variables**: `APP_URL` = your app link, `RENDER_SERVICE_ID` = the `srv-…` part of the address of
  your service's page in Render.
- **Secrets**: `RENDER_API_KEY` = a key from Render, **Account Settings → Create API key**, with only the
  **Deploys** permissions (view and run).

Without the key it only emails you that the site is down.

Going back changes the code, not the database. Migrations must therefore keep the previous release
working: add columns and tables first, and remove old ones in a later release.

Going back to a release from before 27 December 2026 (PR 44) also brings back the old session cookie
name. People sign in again, and signing out there does not end the session they had on the newer
release. Before you move forward again, end those sessions in Supabase's SQL editor; everyone then
signs in once: `UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL;`

That older release also cannot read an Argon2id `ADMIN_PASSCODE_HASH`. When you replace the hash, keep
the old value somewhere safe for a week or so, and put it back if you go back to that release.

### Going back past email-only accounts

The release that lets people register with only an email makes `users.mobile` optional
(`20261228090000_email_only_accounts`). **Do not go back to a release from before it.** Older releases
treat every number typed in a booking or at sign-up as proven, so whoever holds that number could get
someone else's bills and prescriptions on WhatsApp, or see their name and records online.

Fix the problem and release forward. If the site must not stay up meanwhile, suspend the service in
Render. Release watch follows this too: it never puts back a release from before this one, and only
emails you that the site is down. If a newer commit may still be going live, that email waits until the
commit is 45 minutes old, because a failed check would stop Render from deploying it.

Do not delete those accounts, make `users.mobile` required again, or restore an older backup to go
back: that would lose real bookings.

## Sign-in codes

The site sends 6-digit sign-in codes by SMS once MSG91 is set, and by email until then.

**Email from your own Gmail (no email company, free, about 100 emails a day):**

Render's free plan blocks normal email sending (SMTP), so a Gmail "app password" cannot work there.
Instead a small script runs inside your Google account and sends each code from your Gmail.

1. Make a secret: any long random text of at least 24 characters, for example from a password
   manager. You will paste it in two places. Do not use your Gmail password.
2. Open script.google.com, signed in to the Gmail that should send the codes. Click **New project**
   and name it "Sign-in codes".
3. Delete what is in the editor, paste the whole of `docs/gmail-sender.gs` from this repository, and
   replace `PASTE-YOUR-SECRET-HERE` with your secret. Click the save icon.
4. In the function list at the top choose `testSend` and click **Run**. Google asks for permission:
   **Review permissions** → pick your account → **Advanced** → **Go to Sign-in codes (unsafe)** →
   **Allow**. ("Unsafe" only means Google has not reviewed your own script.) A test email arrives.
5. Click **Deploy → New deployment** → the gear icon → **Web app**. Set **Execute as: Me** and
   **Who has access: Anyone**, then **Deploy**. Copy the **Web app URL** (it ends in `/exec`).
6. In Render, **clinic-app → Environment**: `EMAIL_PROVIDER` = `gmail`, `EMAIL_SCRIPT_URL` = the Web app
   URL, `EMAIL_API_KEY` = your secret, and optionally `EMAIL_FROM` = `AI Clinic Assistant` (the name
   people see). **Save, rebuild, and deploy**.
7. Sign in at `/login` with a new number: the page asks for an email and the code arrives there.
   Check the spam folder the first time.

If you change the script later, use **Deploy → Manage deployments → Edit → Version: New version**
so the URL stays the same. Gmail sends about 100 of these a day; for more, use Brevo below.

**Email with Brevo's free plan (300 emails a day):**

1. Sign up at brevo.com.
2. Open **Senders, Domains & Dedicated IPs → Senders → Add a sender**. Enter a name (for example
   "AI Clinic Assistant") and an email you can open; Brevo emails it a code to confirm.
3. Open **SMTP & API → API Keys → Generate a new API key** and copy it.
4. In Render, **clinic-app → Environment**: `EMAIL_PROVIDER` = `brevo`, `EMAIL_API_KEY` = the key,
   `EMAIL_FROM` = `AI Clinic Assistant <the-sender@example.com>`. **Save, rebuild, and deploy**.
5. Sign in at `/login` with a new number: the page asks for an email and the code arrives there.
   Check the spam folder the first time. Sending from your own domain later lands better.

Who gets codes by email: a new number types its email at sign-in. An account that already exists
without an email (staff added by an owner, or people who signed in during demo mode) needs one
added first: the owner in **Settings → Staff → Add sign-in email**, the platform admin in
**Admin → Security → Set a sign-in email**, or the person in **Account**. An account that has only
signed in by email opens a clinic's patient records only with the date of birth the clinic has on file.

**SMS (MSG91)** takes over automatically once `SMS_PROVIDER=msg91` and its key and template are set.

## Sign in with Google

A "Continue with Google" button appears on `/login` once two settings are in Render. It takes about
ten minutes in the free Google Cloud console. Anyone setting up their own copy does the same steps.

1. Open console.cloud.google.com and sign in with the Google account that should own the app.
2. At the top, click the project picker → **New project**. Name it (for example "AI Clinic Assistant")
   and click **Create**. Make sure the new project is selected at the top.
3. In the search bar type **Google Auth Platform** and open it. Click **Get started**.
   - **App information**: the app name people will see ("AI Clinic Assistant") and a support email.
   - **Audience**: choose **External**.
   - **Contact information**: your email. Agree to the policy and click **Create**.
4. Open **Data Access → Add or remove scopes**, tick `openid` and `.../auth/userinfo.email`, then
   **Update** and **Save**. These need no Google review.
5. Open **Audience**. While it says "Testing", only Gmail addresses added under **Test users** can sign
   in. When you are ready for everyone, click **Publish app** (no review is needed for these scopes).
6. Open **Clients → Create client**.
   - **Application type**: Web application. **Name**: anything, for example "Render".
   - **Authorized JavaScript origins**: `https://<your-app>.onrender.com`
   - **Authorized redirect URIs**: `https://<your-app>.onrender.com/login/google` (exactly this, no
     slash at the end; add your own domain's version too if you use one).
   - Click **Create**. Copy the **Client ID** and the **Client secret** straight away: Google shows the
     secret only once. If you lose it, add a new secret on the client and delete the old one.
7. In Render, **clinic-app → Environment**: `GOOGLE_CLIENT_ID` = the client ID and
   `GOOGLE_CLIENT_SECRET` = the secret. **Save, rebuild, and deploy**.
8. Open `/login`: click **Continue with Google**, pick an account, and you are back on the site.

How it matches people: Google gives the site only a verified email address. If an account already
has that email (set in **Account**, **Settings → Staff**, or by the admin), that account opens. A patient
or customer registers with a new Google email alone. Someone registering for an organisation is also
asked for a mobile number once, which then belongs to that email. A number that
already has an account cannot be claimed this way: add the Gmail address to that account first.
Access codes, roles and the admin passcode work exactly as before; Google only replaces the code.
Keep email or SMS codes set up too, because actions that need a fresh check (like changing your
email) still ask for a code or an authenticator.

## Going live with real patients

1. Set up sign-in codes: email now ("Sign-in codes" above), and SMS once DLT is approved: register on a
   DLT portal, get a sender ID and an OTP template with `##OTP##` approved, add them in MSG91, then set
   `SMS_PROVIDER=msg91`, `MSG91_AUTH_KEY` and `MSG91_OTP_TEMPLATE_ID` (see `docs/DEPLOY.md`).
2. `DEMO_MODE` is `false` in `render.yaml`. If your service was created earlier with `true`, set it to
   `false` in **Environment**. The server then runs with `NODE_ENV=production`, which also turns on the
   start-up check of secrets (see `docs/ENVIRONMENT_VARIABLES.md`).
3. If the demo clinic was loaded earlier, suspend it in Admin so its made-up numbers get no codes.
4. Move to paid plans with a disk, so uploaded files are kept.

## How it works

`deploy/render/Dockerfile` builds one image with the API and the web app. On start,
`deploy/render/start.sh`:

1. creates the restricted `clinic_app` database role (`deploy/render/prepare-db.cjs role`), so
   row-level security applies to the app, as in the Docker Compose setup;
2. runs the database migrations as the owner;
3. on Supabase, removes the app's tables from Supabase's built-in web API roles (`anon`,
   `authenticated`), so the data is reachable only through this app (`prepare-db.cjs lockdown`);
4. loads the demo clinic when `DEMO_MODE=true` (only once);
5. runs the API on port 4000 inside the container, and the web app on `$PORT`, which forwards
   `/api/*` to the API.

The public address comes from Render's `RENDER_EXTERNAL_URL`. Secrets (`JWT_SECRET`,
`DATA_ENCRYPTION_KEY`, `BACKUP_ENCRYPTION_KEY`, `APP_DB_PASSWORD`) are generated by Render on the
first deploy. Copy `DATA_ENCRYPTION_KEY` somewhere safe: without it, saved payment keys cannot be read.
