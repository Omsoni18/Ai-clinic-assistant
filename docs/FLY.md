# Always on with Fly.io (free up to $5 a month)

Render's free plan suspends the app when the workspace's 750 hours run out. Fly.io's free plan has no
hour limit: with a card added, each account gets **$5 of usage every month**, and the machine keeps
running all month.

## What it costs

| Item | Monthly |
|---|---|
| One shared-cpu-1x machine, 512 MB, Singapore | about $4.70 (Fly lists $3.69 in its cheapest US regions; Singapore is about 27% more) |
| Outgoing traffic | $0.04 per GB from Singapore; a small clinic uses well under 1 GB |
| Shared IPv4, IPv6, HTTPS certificate | free |
| Image builds | run on GitHub, not on Fly, so they cost nothing on Fly |
| **Total** | **about $4.75, inside the free $5** |

Things to know:

- **There is no spending cap.** If a month goes over $5, Fly moves the account to its paid plan by
  itself and bills the whole month (about $5, roughly ₹430), not only the part over $5. Fly emails
  you when $1 or less of the $5 is left. Don't add a second machine, a volume or a dedicated IPv4.
- Fly needs a card to give the $5. Without a card it stops every machine after 5 minutes.
- The app moves to a new address, `https://<name>.fly.dev`. Google sign-in, the uptime check and (once
  connected) the WhatsApp webhook need the new address.
- Settings are copied from Render unchanged, so the encryption keys stay the same and saved data
  stays readable.

## Steps

### 1. Make a Fly account

1. Go to fly.io and click **Sign Up**. Choose **Sign up with GitHub**.
2. Open **Billing** and add a card. The plan stays **Free**; the card unlocks the $5 a month.

### 2. Make two keys

1. Fly: in the dashboard's account menu open **Access Tokens**, click **Create token**, name it `github`, and copy it.
2. Render: open your avatar → **Account Settings** → **API Keys** → **Create API Key**, name it
   `fly-move`, and copy it. It is only used once to copy the settings; delete it afterwards.

### 3. Put them in GitHub

On the repository page: **Settings → Secrets and variables → Actions**.

- **Secrets** tab → **New repository secret**, twice:
  - `FLY_API_TOKEN`: the Fly token.
  - `RENDER_API_KEY`: the Render key.
- **Variables** tab → **New repository variable**, twice:
  - `FLY_APP`: the app's name, which becomes its address, for example `clinic-assistant-app`
    (lowercase letters, numbers and dashes; it must be free on Fly).
  - `RENDER_SERVICE_ID`: `srv-dcft82mgekts73eag8p0` (Render shows it on the clinic-app page).

### 4. Move the app

1. Open the repository's **Actions** tab → **Move to Fly.io** → **Run workflow** → **Run workflow**.
2. Wait about 15 minutes. When it turns green, the last step prints the new address.
3. If it says the name is taken, change the `FLY_APP` variable and run it again.

From now on every change merged into `main` goes live on Fly by itself once the tests pass
(workflow "Deploy to Fly.io").

### 5. Point things at the new address

1. Google sign-in: in console.cloud.google.com, **Google Auth Platform → Clients**, open the client and
   add `https://<name>.fly.dev` under **Authorized JavaScript origins** and
   `https://<name>.fly.dev/login/google` under **Authorized redirect URIs**. **Save**.
2. cron-job.org (if you still have it): change the URL to `https://<name>.fly.dev/api/health`. It is
   no longer needed to keep the app awake, but it tells you by email if the app goes down.
3. WhatsApp (only once a real number is connected): in Meta's app settings, change the webhook to
   `https://<name>.fly.dev/api/whatsapp/webhook`.
4. Online payments (only for clinics that set up Razorpay): in each clinic's Razorpay dashboard,
   change the webhook to the new address shown in that clinic's **Settings → Online payments**.
5. Links already sent with the old address (prescriptions, payment links, the patient portal in
   earlier WhatsApp messages and emails) stop working once Render is off. Send them again if needed.

Nothing else calls the app from outside: backups and files go from the app to Backblaze, and email
goes from the app to Gmail or Brevo, so those need no change.

### 6. Check the backups

About three minutes after the app starts it makes its first backup, then one every day. In the Fly
dashboard open the app → **Logs** and look for a line starting `Backup stored`. The four
`BACKUP_S3_*` settings and both encryption keys are copied from Render unchanged, so the existing
Backblaze backups stay readable.

### 7. Turn the Render copy off

In Render, open **clinic-app → Settings → Suspend Web Service**. Otherwise it comes back on the 1st of
the month and both copies send the same reminders. Delete the Render API key from step 2.

## How it works

- `fly.toml`: one machine (`--ha=false`), 512 MB, Singapore, never stopped when idle
  (`auto_stop_machines = "off"`), health check on `/api/health`.
- The image is the same as on Render (`deploy/render/Dockerfile`). `start.sh` takes the public
  address from Fly's `FLY_APP_NAME`.
- `.github/workflows/fly-move.yml` (run once by hand): creates the app, copies Render's settings with
  `deploy/fly/copy-render-settings.py` into Fly secrets (masked in the log, never printed), builds the
  image on GitHub and deploys it.
- `.github/workflows/fly-deploy.yml`: deploys `main` after CI passes, once `FLY_APP` is set.
- The "Release watch" workflow (automatic rollback) only knows Render, so it does not cover Fly yet.
- `SITE_URL`, `PUBLIC_BASE_URL`, `API_PUBLIC_URL` and `WEB_ORIGIN` are not copied when they hold the
  Render address; the app then uses the Fly address.
- `REDIS_URL` is not copied: it is Render's private address. Without it the cache lives in the app's
  memory, which is fine for one machine.
