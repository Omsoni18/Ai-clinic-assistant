# Backups and restore

The API ships a backup tool that saves the whole database and every stored file (prescription PDFs and patient uploads) into one encrypted file, and can restore it or check it.

## What a backup file contains

- A `pg_dump` of the database (custom format, all clinics, all tables, run as the owner with row security bypassed so nothing is filtered out).
- Every file under `STORAGE_DIR`. These are already encrypted with `DATA_ENCRYPTION_KEY`.
- A manifest with row counts per table, the latest migration, and the number and size of files. Restores are checked against it.

The whole bundle is encrypted with AES-256-GCM. Nothing inside it, not even table or patient names, is readable without the key, and any change to the file makes it fail to decrypt.

## Keys

The backup key is `BACKUP_ENCRYPTION_KEY` (64 hex characters). If it is not set, `DATA_ENCRYPTION_KEY` is used. A separate backup key is better, so that someone who steals a backup and the server's settings still needs a second secret.

You need **both** keys to recover:

- the backup key, to open the backup file;
- `DATA_ENCRYPTION_KEY`, to read the stored files and gateway secrets inside it.

Keep a copy of both outside the server, for example in a password manager owned by the clinic owner, plus a sealed paper copy. Losing them means the backups are useless.

## Commands

Run from `apps/api`, with `MIGRATION_DATABASE_URL` and `STORAGE_DIR` set (the `.env` file is read).

| Command | What it does |
| --- | --- |
| `pnpm backup` | Writes `clinic-backup-<time>.cab` to `BACKUP_DIR` (default `./backups`) and keeps the newest `BACKUP_KEEP` files (default 14). |
| `pnpm backup:verify [file]` | Restores the newest (or the given) backup into a temporary database, compares it with the manifest, then drops the temporary database. Exits with 1 if anything does not match. |
| `pnpm restore <file> --target <database url> [--storage <dir>] [--force]` | Restores into the target database and storage folder. Refuses if either already has data, unless `--force` is given. |

`pg_dump` and `pg_restore` must be installed, at the same major version as the server or newer.

## Schedule

Run a backup every night and verify it straight after. With cron, as the user that runs the API:

```
30 2 * * * cd /srv/clinic/apps/api && pnpm -s backup && pnpm -s backup:verify >> /var/log/clinic-backup.log 2>&1
```

Then copy the newest file off the server, for example to object storage in an Indian region (such as AWS `ap-south-1` Mumbai) with versioning and a retention rule. The file is already encrypted, so the storage provider cannot read it. Alert someone if the job fails or no new file arrives for a day.

## Restoring after a loss

1. Set up a new server with the same code version (or newer) and an empty database created by the owner role. Create the `clinic_app` role with `apps/api/prisma/init-roles.sql` (Docker does this for you), because the restored grants refer to it.
2. Put the same `DATA_ENCRYPTION_KEY` (and `BACKUP_ENCRYPTION_KEY`) in `.env`.
3. Copy the backup file over and run `pnpm restore <file> --target "$MIGRATION_DATABASE_URL" --storage "$STORAGE_DIR"`.
4. The tool prints row and file counts and says whether they match the manifest. Run `npx prisma migrate deploy` if the code is newer than the backup.
5. Start the API and sign in to check today's appointments.

## Monthly drill

Once a month, pick a backup from the off-site copy (not the server) and run `pnpm backup:verify <file>` on a different machine. Write down the date, file and result. A backup that has never been restored is not a backup.

## What this does not cover

- Point-in-time recovery between nightly backups. For that, use a managed Postgres with continuous backups as well.
- Messages that are only on WhatsApp's side.
