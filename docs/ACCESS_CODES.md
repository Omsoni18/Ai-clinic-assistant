# Sign-in portals and access codes

**Register first, then log in.** `/register` is for the first time only: it makes the account from a
verified number or, for a patient or customer, a verified email. A new client, hospital or clinic
(a verified number is needed) is set up there and shown its access code once.
Someone invited to an existing organisation also starts at `/register` and picks "I have an invitation
code". `/login` never makes an account: a number (or email) that never registered is refused by
the API with `NOT_REGISTERED` and offered Register. A first public booking also registers the person.
People added by their organisation owner or by the platform team are already registered.

One log-in page (`/login`) for five portals. **Anyone can register as a patient or customer**, with a phone number or with only an email, and no
organisation approves it. Their first booking puts them on that organisation's list; an email-only
account gives a contact number then. An email proves no number, so such an account sees only what it
made itself, never records an organisation already keeps under a number. Setting up or joining an
organisation still needs a mobile number (`MOBILE_NEEDED`). Once codes go by SMS, a sign-in by email
never opens an organisation: staff use their mobile number or Google.

Choosing a portal is only a request: the API decides
what opens, from the database, on every call.

| Portal | Who | Proof needed | Opens |
|---|---|---|---|
| Patient | Anyone with patient records, or a visitor who is not staff | Mobile or email OTP (+ authenticator if on) | `/me` |
| Client | Staff of businesses that are not hospitals or clinics (CA, finance, companies, gyms…) | Mobile OTP + the business's client access code (`CLT-…`) | that business |
| Hospital | Members of an organisation whose type is hospital | Mobile OTP + the hospital's access code (`HSP-…`) | that hospital |
| Clinic | Members of a healthcare organisation that is not a hospital | Mobile OTP + the clinic's access code (`CLN-…`) | that clinic |
| Administrator | The passcode admin (`ADMIN_PASSCODE_MOBILE`) | Admin passcode + their own administrator code (`ADM-…`) + authenticator | `/admin` |

If the sign-in works but the account may not open the chosen portal, nothing opens and the page says:
"You do not have permission to access this portal. Please select an authorized account or contact your
organization administrator." The person can pick another portal without a new SMS.

## Codes

- Random, 80 bits, shown once when made; stored only as HMAC-SHA256 keyed with `ACCESS_CODE_PEPPER`.
- Typed: a code works only in its own portal (hospital ≠ clinic ≠ client ≠ administrator).
- Organisation sign-in code (LOGIN): one active per hospital, clinic or client business, for its existing members only. Default 365 days.
  If a business changes kind (for example a gym becomes a physiotherapy clinic), the owner is given a code of the new type
  at once and the old one stops working.
- Invitation (INVITE): one use, optional mobile binding, adds the role to that organisation without touching other roles. Default 7 days.
- Administrator code: belongs to one admin. Default 180 days.
- Rotate: new code, old one stops at once, open sessions stay. Revoke: code stops and every session opened with it ends.
- Every make/use/failure/revoke/rotation is in `access_code_events`; failures also in security events.
- Limits: 5 wrong codes per account per 15 minutes, 60 tries per network per 15 minutes.

## Who manages what

- Platform admin → Admin → Access management: invitations (to a new or existing hospital, clinic or client business),
  sign-in codes (one at a time, or "Issue codes to all without one"), membership, revoke, regenerate, status, expiry, history, own admin code.
- Organisation owner → Settings → Access codes: rotate/revoke their own sign-in code, invite staff
  (never owners, never platform admin).
- Platform admin roles are still granted only from the server command line.

## Deployment steps

1. Set `ACCESS_CODE_PEPPER` (render.yaml generates it).
2. Deploy; `prisma migrate deploy` adds `access_codes`, `access_code_events`, two session columns and the `CLIENT`
   code type. Nothing is deleted.
3. Sign in to `/login/admin` with the passcode and authenticator, leaving the access code empty. Your
   administrator code is issued then and shown once. From then on it is required.
4. Existing hospitals, clinics and client businesses have no code yet, so their staff cannot open them until
   you issue one: Admin → Access management → **Issue codes to all without one**. Each organisation gets its own
   code (`HSP-`, `CLN-` or `CLT-` by its kind), listed once with a CSV download. Or on the server:
   `pnpm --filter @clinic/api access-code issue-missing` (list first with `access-code orgs-missing`; one at a time
   with `access-code org <id>`). Give each code to that organisation's owner. New organisations get their code
   automatically when they sign up.
5. Staff sessions from before this release are asked to sign in again with their code.

Lost administrator code: `pnpm --filter @clinic/api access-code admin <mobile>` on the server, or set
`ADMIN_ACCESS_CODE_RESET_AT` to the current time, sign in once to get a new code, then remove it.
