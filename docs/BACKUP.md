# Backups and restore

The API ships a backup tool that saves the whole database and every stored file (prescription PDFs and patient uploads) into one encrypted file, and can restore it or check it.

## What a backup file contains

- A `pg_dump` of the database (custom format, all clinics, all tables, run as the owner with row security bypassed so nothing is filtered out).
- Every file under `STORAGE_DIR`. These are already encrypted with `DATA_ENCRYPTION_KEY`. Files kept in a separate storage bucket instead of `STORAGE_DIR` are not in the backup.
- A manifest with row counts per table, the latest migration, and the number and size of files. Restores are checked against it.

The whole bundle is encrypted with AES-256-GCM. Nothing inside it, not even table or patient names, is readable without the key, and any change to the file makes it fail to decrypt.

## Keys

The backup key is `BACKUP_ENCRYPTION_KEY` (64 hex characters). If it is not set, `DATA_ENCRYPTION_KEY` is used. A separate backup key is better, so that someone who steals a backup and the server's settings still needs a second secret.

You need **both** keys to recover:

- the backup key, to open the backup file;
- `DATA_ENCRYPTION_KEY`, to read the stored files and gateway secrets inside it.

Keep a copy of both outside the server, for example in a password manager owned by the clinic owner, plus a sealed paper copy. Losing them means the backups are useless.

## Turn on daily backups

The API makes one backup a day by itself and copies it to a storage bucket away from the server. It is
off until the four `BACKUP_S3_*` settings are filled in, because a free server has no disk that lasts.
Supabase's free plan makes no automatic backups, so until this is on there are none.

With Backblaze B2 (the first 10 GB are free with no time limit, and a private bucket needs no payment card):

1. Sign up at backblaze.com (**Start Free**) and confirm your email. If you are asked for a region, note that
   it cannot be changed later. Under **My Settings → Enabled Products**, tick **B2 Cloud Storage**.
2. **Buckets → Create a Bucket**: a name nobody else has used, **Private**. Copy the **Endpoint** it shows
   (`s3.<region>.backblazeb2.com`). In the bucket's **Lifecycle Settings** choose **Keep only the last
   version of the file**; otherwise deleted old backups stay hidden and use up the free space.
   **Application Keys → Add a New Application Key**: allow only that bucket, **Read and Write**. Copy the
   **keyID** (the access key ID) and the **applicationKey** (the secret), which is shown once.
3. In Render, **clinic-app → Environment**, set `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`,
   `BACKUP_S3_ACCESS_KEY_ID` and `BACKUP_S3_SECRET_ACCESS_KEY`, then save and deploy.
4. While there, copy `BACKUP_ENCRYPTION_KEY` and `DATA_ENCRYPTION_KEY` into your password manager.
   **A backup cannot be opened without them**, and Render would be gone in the case you need them.

The first backup is made a few minutes after the server starts. **Platform admin → Reliability** shows
the last one, and turns red when backups are off or more than two days old. Each backup is opened
and read through before it is uploaded, and the newest `BACKUP_KEEP` (default 14) are kept. A failed
one is tried again an hour later. `BACKUP_SCHEDULE_ENABLED=false` stops the schedule. Any other
S3-compatible storage works too, such as Cloudflare R2 or AWS S3; some need `BACKUP_S3_REGION`.

## Commands

Run from `apps/api`, with `MIGRATION_DATABASE_URL` and `STORAGE_DIR` set (the `.env` file is read).

| Command | What it does |
| --- | --- |
| `pnpm backup` | Writes `clinic-backup-<time>.cab` to `BACKUP_DIR` (default `./backups`) and keeps the newest `BACKUP_KEEP` files (default 14). |
| `pnpm backup:verify [file]` | Restores the newest (or the given) backup into a temporary database, compares it with the manifest, then drops the temporary database. Exits with 1 if anything does not match. |
| `pnpm backup:list`, `pnpm backup:fetch [name]` | Lists the backups in the bucket, or downloads one (the newest by default) into `BACKUP_DIR`. |
| `pnpm restore <file> --target <database url> [--storage <dir>] [--force]` | Restores into the target database and storage folder. Refuses if either already has data, unless `--force` is given. |

`pg_dump` and `pg_restore` must be installed, at the same major version as the server or newer.

## Schedule

With `BACKUP_S3_*` set the API does this daily by itself (above). On your own server without a bucket, run a backup every night and verify it straight after. With cron, as the user that runs the API:

```
30 2 * * * cd /srv/clinic/apps/api && pnpm -s backup && pnpm -s backup:verify >> /var/log/clinic-backup.log 2>&1
```

Then copy the newest file off the server, for example to object storage in an Indian region (such as AWS `ap-south-1` Mumbai) with versioning and a retention rule. The file is already encrypted, so the storage provider cannot read it. Alert someone if the job fails or no new file arrives for a day.

## Restoring after a loss

1. Set up a new server with the same code version (or newer) and an empty database created by the owner role. The restore creates the `clinic_app` role without a login if it is missing; give it its password the usual way (`apps/api/prisma/init-roles.sql`, or `deploy/render/prepare-db.cjs role`). The new database must not be older than the one backed up.
2. Put the same `DATA_ENCRYPTION_KEY` (and `BACKUP_ENCRYPTION_KEY`) in `.env`.
3. Copy the backup file over and run `pnpm restore <file> --target "$MIGRATION_DATABASE_URL" --storage "$STORAGE_DIR"`.
4. The tool prints row and file counts and says whether they match the manifest. Run `npx prisma migrate deploy` if the code is newer than the backup.
5. If files are kept in a bucket (`STORAGE_S3_*`), they are not in the backup file. Point the new server at the same bucket, or at a copy of it made at or after the time of the backup, with the same file names.
6. Start the API and sign in. Check today's appointments, and open a recent X-ray and a recent prescription PDF: the row counts do not show a missing file.

## Monthly drill

Once a month, pick a backup from the off-site copy (not the server) and run `pnpm backup:verify <file>` on a different machine. With a bucket for files, also download a few from its copy and compare their sizes. Write down the date, file and result. A backup that has never been restored is not a backup.

## What this does not cover

- Files in a storage bucket (`STORAGE_S3_*`). If that bucket is lost and has no copy, the records are restored but their X-rays and PDFs are not.
- Point-in-time recovery between nightly backups. For that, use a managed Postgres with continuous backups as well.
- Messages that are only on WhatsApp's side.
