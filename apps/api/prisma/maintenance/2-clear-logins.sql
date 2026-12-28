-- STEP 2 of 2: CLEAR ALL LOGIN DATA EXCEPT PLATFORM ADMINS.
-- Run 1-preview-clear-logins.sql first and check the numbers.
--
-- Keeps: platform admin accounts (users.platform_admin = true) with their sessions, MFA, memberships
--        and ADMIN access codes; every hospital, clinic, client, patient, appointment, bill and file.
-- Removes: every other account and its memberships, sessions, MFA recovery codes, patient-portal links
--        and emergency grants; all sign-in codes (OTP), lockout counters, organisation access codes
--        and invites; sign-in and access-code history of non-admins. Doctor profiles stay but are
--        unlinked from the deleted accounts.
--
-- Safety: everything removed is first copied into schema login_backup_20261216 (see 3-undo-clear-logins.sql).
-- In the Supabase SQL Editor, if it still asks about RLS, pick "Run without RLS" (never
-- "Run and enable RLS", which appends statements of its own).
-- All in one transaction: if anything fails, nothing changes. It refuses to run if no admin exists,
-- or once a patient has booked online with a number not proved by SMS at that time.
BEGIN;
SET LOCAL app.bypass_rls = 'on';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE platform_admin = true) THEN
    RAISE EXCEPTION 'No platform admin account found: refusing to delete every account.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'login_backup_20261216') THEN
    RAISE EXCEPTION 'Schema login_backup_20261216 already exists: this script has already been run.';
  END IF;
END $$;

-- Hold off sign-ins until COMMIT, so nothing is written between a backup copy and its delete
-- (reads still work).
LOCK TABLE users, memberships, sessions, mfa_recovery_codes, patient_links, access_grants, otp_codes,
  rate_limits, access_codes, access_code_events, security_events, doctors IN SHARE ROW EXCLUSIVE MODE;

-- Booking links are the only sign that a patient's number was just typed, not proved by an SMS
-- code. Without them, whoever holds that number could get the patient's bills on WhatsApp. An
-- account that proved the number since does not help: this script deletes that proof too.
-- Checked under the lock, so no booking can slip in between.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM patient_links l LEFT JOIN users u ON u.id = l.user_id WHERE l.method = 'booking' AND u.platform_admin IS NOT TRUE) THEN
    RAISE EXCEPTION 'Patients have booked online with a number not proved at the time: refusing to delete the links that keep their bills private.';
  END IF;
END $$;

CREATE SCHEMA login_backup_20261216;
REVOKE ALL ON SCHEMA login_backup_20261216 FROM PUBLIC;

-- 1. Back up everything that will be removed or changed.
CREATE TABLE login_backup_20261216.users              AS SELECT * FROM users WHERE id NOT IN (SELECT id FROM users WHERE platform_admin = true);
CREATE TABLE login_backup_20261216.memberships        AS SELECT * FROM memberships WHERE user_id NOT IN (SELECT id FROM users WHERE platform_admin = true);
CREATE TABLE login_backup_20261216.sessions           AS SELECT * FROM sessions WHERE user_id NOT IN (SELECT id FROM users WHERE platform_admin = true);
CREATE TABLE login_backup_20261216.mfa_recovery_codes AS SELECT * FROM mfa_recovery_codes WHERE user_id NOT IN (SELECT id FROM users WHERE platform_admin = true);
CREATE TABLE login_backup_20261216.patient_links      AS SELECT * FROM patient_links WHERE user_id NOT IN (SELECT id FROM users WHERE platform_admin = true);
CREATE TABLE login_backup_20261216.access_grants      AS SELECT * FROM access_grants WHERE user_id NOT IN (SELECT id FROM users WHERE platform_admin = true);
CREATE TABLE login_backup_20261216.otp_codes          AS SELECT * FROM otp_codes;
CREATE TABLE login_backup_20261216.rate_limits        AS SELECT * FROM rate_limits;
CREATE TABLE login_backup_20261216.access_codes       AS SELECT * FROM access_codes WHERE NOT (type = 'ADMIN' AND user_id IN (SELECT id FROM users WHERE platform_admin = true));
CREATE TABLE login_backup_20261216.access_code_events AS SELECT * FROM access_code_events WHERE user_id IS NULL OR user_id NOT IN (SELECT id FROM users WHERE platform_admin = true);
CREATE TABLE login_backup_20261216.security_events    AS SELECT * FROM security_events WHERE user_id IS NULL OR user_id NOT IN (SELECT id FROM users WHERE platform_admin = true);
-- Admin sessions whose code link is about to be cleared (their code is one of the codes removed below).
CREATE TABLE login_backup_20261216.admin_session_links AS SELECT id, access_code_id FROM sessions
  WHERE user_id IN (SELECT id FROM users WHERE platform_admin = true)
    AND access_code_id IN (SELECT id FROM login_backup_20261216.access_codes);
CREATE TABLE login_backup_20261216.doctor_user_links  AS SELECT id, user_id FROM doctors WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM users WHERE platform_admin = true);

-- Backups are private: no row-level access for Supabase's anon/authenticated keys.
-- (This is also why the Supabase SQL Editor's RLS warning no longer appears.)
DO $$ DECLARE t text; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'login_backup_20261216' LOOP
    EXECUTE format('ALTER TABLE login_backup_20261216.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- 2. Remove. Tables without a foreign key to users first; deleting users then cascades to
--    memberships, sessions and MFA recovery codes, and unlinks doctors (ON DELETE SET NULL).
DELETE FROM patient_links      WHERE user_id NOT IN (SELECT id FROM users WHERE platform_admin = true);
DELETE FROM access_grants      WHERE user_id NOT IN (SELECT id FROM users WHERE platform_admin = true);
DELETE FROM otp_codes;
DELETE FROM rate_limits;
DELETE FROM access_codes       WHERE NOT (type = 'ADMIN' AND user_id IN (SELECT id FROM users WHERE platform_admin = true));
DELETE FROM access_code_events WHERE user_id IS NULL OR user_id NOT IN (SELECT id FROM users WHERE platform_admin = true);
DELETE FROM security_events    WHERE user_id IS NULL OR user_id NOT IN (SELECT id FROM users WHERE platform_admin = true);
-- Admin sessions opened with a deleted organisation code lose only that link (they stay signed in).
UPDATE sessions SET access_code_id = NULL WHERE access_code_id IS NOT NULL AND access_code_id NOT IN (SELECT id FROM access_codes);
DELETE FROM users              WHERE id NOT IN (SELECT id FROM users WHERE platform_admin = true);

-- 3. What is left.
SELECT (SELECT count(*) FROM users) AS accounts_left,
       (SELECT count(*) FROM sessions) AS sessions_left,
       (SELECT count(*) FROM access_codes) AS access_codes_left,
       (SELECT count(*) FROM clinics) AS organisations_kept,
       (SELECT count(*) FROM patients) AS patients_kept;

COMMIT;
