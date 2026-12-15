# Backup and recovery

The full procedure (commands, keys, schedule, restore steps, monthly drill) is in `docs/BACKUP.md`.
This page adds the recovery targets and what changed with the public directory.

## Targets for a pilot

| | Target | How |
|---|---|---|
| Data loss (RPO) | At most 24 hours | Nightly encrypted backup with verify. Use a managed Postgres with continuous backups for less. |
| Time to restore (RTO) | About 2 hours | New server, same keys, `pnpm restore`, migrate, start. |

## What a backup covers

- The whole database, including public listing details, verification records and AI policy events.
- Every stored file: X-rays and reports, prescription PDFs and, since this release, WhatsApp voice
  notes (encrypted under `voice/<clinic>/<message>`).

## What it does not cover

- Point-in-time recovery between backups.
- Messages that only exist on WhatsApp's side, and SMS delivery logs held by MSG91.
- Map tiles and other third-party content.

## After a restore

1. Check a few public listings still show as verified (a listing is hidden if its public fields
   do not match what was verified, which also protects against a partial restore).
2. Sign in as staff and open Today and the Calendar.
3. Send yourself a test WhatsApp message in the simulator.
