# Running on more than one server

The app runs well on one server. This page is for when one is no longer enough, or when the site must
stay up while a server restarts. Nothing here needs a new service, except where a cost is named.

## What makes it safe

| Part | How it works |
|---|---|
| **No state in a server** | Sessions, sign-in limits, jobs and records are in Postgres. Uploaded files and PDFs go to a bucket when `STORAGE_S3_*` is set. Any server can answer any request. |
| **Job queue** (`src/jobs`) | WhatsApp messages to answer, prescriptions, receipts and reminders to send, and refunds without a clear answer are rows in the `jobs` table. A job is saved together with the change it belongs to. Each is run by one server at a time, tried again after 10 seconds, 1, 5, 15 and 60 minutes, and taken over by another server if its own one stops. Jobs that gave up stay in the table for 7 days with the reason. |
| **Circuit breakers** (`src/common/circuit-breaker.ts`) | After 5 failures in a row within a minute, Gemini, WhatsApp, Razorpay, MSG91, email, Google sign-in or the bucket is left alone for 30 seconds and calls to it fail at once, so one broken service does not slow down everything else. |
| **Idempotency keys** (`src/idempotency`) | New bills, payments, payment links, refunds, bookings, walk-ins, new patients, package sales and sittings carry an `Idempotency-Key`. Sending one again, after a double click or a lost connection, returns the first answer instead of doing it twice. Answers are kept encrypted for a day. |
| **Clean stops** | A server told to stop finishes its requests and running jobs (up to 20 seconds) before the database closes. |

One limit is still counted per server: the general request ceiling (`API_RATE_LIMIT_PER_MIN`) and the limits on public search and booking. With two servers each allows the full number.

## Files in a bucket

Do this first. Files on one server's disk cannot be seen by another, and on Render's free plan they
are lost at every restart. Supabase Storage works with the project you already have:

1. In Supabase open **Storage** and click **New bucket**. Name it `clinic-files` and leave **Public bucket** off.
2. In the **Storage** settings, turn on the **S3 connection** and copy the **Endpoint** and **Region**. Create a new access key there and copy both parts.
3. In Render open **clinic-app → Environment** and set:

   | Setting | Value |
   |---|---|
   | `STORAGE_S3_ENDPOINT` | the endpoint, ending in `/storage/v1/s3` |
   | `STORAGE_S3_REGION` | the region |
   | `STORAGE_S3_BUCKET` | `clinic-files` |
   | `STORAGE_S3_ACCESS_KEY_ID` | the access key id |
   | `STORAGE_S3_SECRET_ACCESS_KEY` | the secret |

4. **Save, rebuild, and deploy**, then add a file to a test patient and open it again.

Files are encrypted with `DATA_ENCRYPTION_KEY` before they leave the server. The access key opens every
bucket in the project, so keep it only in Render. Files already on a server's disk are still read from
there, but are not copied. AWS S3 in Mumbai and other S3-compatible stores work the same way.

**Backups:** `pnpm backup` saves the database and the files on the disk. Files in a bucket are not in
the backup file, so back up the bucket separately.

## On one server with Docker

Caddy, already in `deploy/`, is the load balancer. In `deploy/.env.prod` set `API_REPLICAS=2` and
`WEB_REPLICAS=2`, then run `$C up -d` (with `C` from docs/DEPLOY.md). It sends each request to the least
busy copy and skips one it cannot connect to. All copies share the same storage volume, so a bucket is
not needed here. Keep `API_REPLICAS` × `DB_POOL_MAX` under 100, Postgres' usual limit.

## On Render

Render balances the load itself, but its free plan allows one server only, and a service with a disk
cannot have more than one. To run two or more:

1. Set up the bucket above.
2. Choose a paid instance type for **clinic-app**. Every server is charged at that price.
3. Under **Scaling**, set the number of instances.
4. Keep instances × `DB_POOL_MAX`, doubled for the moment of an update, under the pool size in Supabase
   (**Database settings**). Raise the pool or lower `DB_POOL_MAX` if it does not fit.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `DB_POOL_MAX` | 10 | Database connections per server |
| `JOBS_CONCURRENCY` | 4 | Jobs one server runs at the same time |
| `JOBS_POLL_SECONDS` | 5 | How often a server looks for retries and jobs left by others |
| `STORAGE_S3_*` | empty | The bucket (above). Empty keeps files on the disk (`STORAGE_DIR`) |

`REMINDERS_ENABLED=false` turns off a server's background timers: reminders, waitlist and looking for jobs.
