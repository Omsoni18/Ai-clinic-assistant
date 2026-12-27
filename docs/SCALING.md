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
are lost at every restart. With Backblaze B2 (the first 10 GB are free):

1. **Buckets → Create a Bucket**: a new name, **Private**. Do not reuse the backup bucket. Copy the
   **Endpoint** it shows (`s3.<region>.backblazeb2.com`).
2. In the bucket's **Lifecycle Settings** choose **Keep only the last version of the file**. Otherwise files
   of an erased patient are only hidden, not removed.
3. **Application Keys → Add a New Application Key**: allow only this bucket, **Read and Write**. The
   `applicationKey` is shown once.
4. In Render open **clinic-app → Environment** and set all four. If only some are set, the app does not start.

   | Setting | Value |
   |---|---|
   | `STORAGE_S3_ENDPOINT` | the endpoint |
   | `STORAGE_S3_BUCKET` | the bucket's name |
   | `STORAGE_S3_ACCESS_KEY_ID` | the `keyID` |
   | `STORAGE_S3_SECRET_ACCESS_KEY` | the `applicationKey` |

5. **Save and deploy**, then add a file to a test patient, restart the app and open the file again.

`STORAGE_S3_REGION` is read from the address for Backblaze and AWS. Supabase Storage works too: a private
bucket, then the **S3 connection** in the Storage settings gives the endpoint (ending in `/storage/v1/s3`), the
region, which must be set, and a key. That key opens every bucket in the project. For files kept in India,
use a bucket in an Indian region, such as AWS S3 in Mumbai.

Files are encrypted with `DATA_ENCRYPTION_KEY` before they leave the server. Keep the keys only in Render.
Files already on a server's disk are still read from there, but only by that server.

**Moving files from a disk:** if the app has run with a disk that lasts, copy its files before you remove the
disk or add servers. On that server, with `STORAGE_S3_*` set, run `pnpm storage:copy` in `apps/api`. It copies
and checks every file and can be run again. Then open an old X-ray and an old prescription from a second
server, or with the disk's folder renamed, before you delete anything.

**Backups:** `pnpm backup` saves the database and the files on the disk. Files in a bucket are not in
the backup file, so copy the bucket to a second place too, soon after each database backup. See
"Restoring after a loss" in docs/BACKUP.md.

## On one server with Docker

Caddy, already in `deploy/`, is the load balancer. In `deploy/.env.prod` set `API_REPLICAS=2` and
`WEB_REPLICAS=2`, then run `$C up -d` and
`$C up -d --force-recreate caddy` (with `C` from docs/DEPLOY.md; Caddy reads its file only when it starts). It sends each request to the least
busy copy and skips one it cannot connect to. All copies share the same storage volume, so a bucket is
not needed here. Keep `API_REPLICAS` × `DB_POOL_MAX` under 100, Postgres' usual limit.

## On Render

Render balances the load itself, but its free plan allows one server only, and a service with a disk
cannot have more than one. To run two or more:

1. Set up the bucket above, and move existing files into it.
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
