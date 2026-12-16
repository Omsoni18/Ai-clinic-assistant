# Sign-in portals and access codes

One sign-in page (`/login`) for five portals. Choosing a portal is only a request: the API decides
what opens, from the database, on every call.

| Portal | Who | Proof needed | Opens |
|---|---|---|---|
| Patient | Anyone with patient records, or a visitor who is not staff | Mobile OTP (+ authenticator if on) | `/me` |
| Client | Staff of businesses that are not hospitals or clinics (CA, finance, companies, gyms…) | Mobile OTP | that business |
| Hospital | Members of an organisation whose type is hospital | Mobile OTP + the hospital's access code (`HSP-…`) | that hospital |
| Clinic | Members of a healthcare organisation that is not a hospital | Mobile OTP + the clinic's access code (`CLN-…`) | that clinic |
| Administrator | The passcode admin (`ADMIN_PASSCODE_MOBILE`) | Admin passcode + their own administrator code (`ADM-…`) + authenticator | `/admin` |

If the sign-in works but the account may not open the chosen portal, nothing opens and the page says:
"You do not have permission to access this portal. Please select an authorized account or contact your
organization administrator." The person can pick another portal without a new SMS.

## Codes

- Random, 80 bits, shown once when made; stored only as HMAC-SHA256 keyed with `ACCESS_CODE_PEPPER`.
- Typed: a code works only in its own portal (hospital ≠ clinic ≠ administrator).
- Organisation sign-in code (LOGIN): one active per hospital/clinic, for its existing members only. Default 365 days.
- Invitation (INVITE): one use, optional mobile binding, adds the role to that organisation without touching other roles. Default 7 days.
- Administrator code: belongs to one admin. Default 180 days.
- Rotate: new code, old one stops at once, open sessions stay. Revoke: code stops and every session opened with it ends.
- Every make/use/failure/revoke/rotation is in `access_code_events`; failures also in security events.
- Limits: 5 wrong codes per account per 15 minutes, 60 tries per network per 15 minutes.

## Who manages what

- Platform admin → Admin → Access management: invitations (to a new or existing hospital/clinic),
  sign-in codes, membership, revoke, regenerate, status, expiry, history, own admin code.
- Organisation owner → Settings → Access codes: rotate/revoke their own sign-in code, invite staff
  (never owners, never platform admin).
- Platform admin roles are still granted only from the server command line.

## Deployment steps

1. Set `ACCESS_CODE_PEPPER` (render.yaml generates it).
2. Deploy; `prisma migrate deploy` adds `access_codes`, `access_code_events` and two session columns. Nothing is deleted.
3. Sign in to `/login/admin` with the passcode and authenticator, leaving the access code empty. Your
   administrator code is issued then and shown once. From then on it is required.
4. Existing hospitals and clinics have no code yet, so their staff cannot open them until you issue one:
   Admin → Access management → "Issue sign-in code" (or `pnpm --filter @clinic/api access-code orgs-missing`
   and `access-code org <id>`). Give each code to that organisation's owner.
5. Staff sessions from before this release are asked to sign in again with their code.

Lost administrator code: `pnpm --filter @clinic/api access-code admin <mobile>` on the server, or set
`ADMIN_ACCESS_CODE_RESET_AT` to the current time, sign in once to get a new code, then remove it.
