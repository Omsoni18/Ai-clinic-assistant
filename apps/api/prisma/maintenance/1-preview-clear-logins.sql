-- STEP 1 of 2: PREVIEW ONLY. Changes nothing.
-- Shows who is kept (platform admins) and how many rows the clear-logins script would remove.
-- Run in the Supabase SQL editor (or psql as the database owner).
BEGIN;
SET LOCAL app.bypass_rls = 'on';

SELECT 'KEPT admin' AS what, mobile, name, platform_role::text AS role
FROM users WHERE platform_admin = true;

WITH admins AS (SELECT id FROM users WHERE platform_admin = true)
SELECT what, rows_to_delete FROM (VALUES
  ('users (every account that is not a platform admin)', (SELECT count(*) FROM users WHERE platform_admin = false)),
  ('memberships (staff/owner roles of those accounts)',  (SELECT count(*) FROM memberships WHERE user_id NOT IN (SELECT id FROM admins))),
  ('sessions (signed-in devices of those accounts)',     (SELECT count(*) FROM sessions WHERE user_id NOT IN (SELECT id FROM admins))),
  ('mfa_recovery_codes',                                 (SELECT count(*) FROM mfa_recovery_codes WHERE user_id NOT IN (SELECT id FROM admins))),
  ('patient_links (patient portal record links)',        (SELECT count(*) FROM patient_links WHERE user_id NOT IN (SELECT id FROM admins))),
  ('access_grants (emergency record access)',            (SELECT count(*) FROM access_grants WHERE user_id NOT IN (SELECT id FROM admins))),
  ('otp_codes (all sign-in codes)',                      (SELECT count(*) FROM otp_codes)),
  ('rate_limits (all sign-in lockout counters)',         (SELECT count(*) FROM rate_limits)),
  ('access_codes (hospital/clinic/client codes, invites)',(SELECT count(*) FROM access_codes WHERE NOT (type = 'ADMIN' AND user_id IN (SELECT id FROM admins)))),
  ('access_code_events (code sign-in history)',          (SELECT count(*) FROM access_code_events WHERE user_id IS NULL OR user_id NOT IN (SELECT id FROM admins))),
  ('security_events (sign-in history)',                  (SELECT count(*) FROM security_events WHERE user_id IS NULL OR user_id NOT IN (SELECT id FROM admins))),
  ('doctors.user_id unlinked (doctor profiles stay)',    (SELECT count(*) FROM doctors WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM admins)))
) t(what, rows_to_delete);

ROLLBACK;
