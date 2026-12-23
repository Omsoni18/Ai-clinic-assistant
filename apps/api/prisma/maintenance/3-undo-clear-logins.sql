-- UNDO for 2-clear-logins.sql: puts back everything it removed, from schema login_backup_20261216.
-- Only works while that schema exists. Accounts created since then with the same mobile or email
-- make it fail (nothing changes); remove those first.
-- Once you are happy with the result, delete the backup with:  DROP SCHEMA login_backup_20261216 CASCADE;
BEGIN;
SET LOCAL app.bypass_rls = 'on';
INSERT INTO users              SELECT * FROM login_backup_20261216.users;
INSERT INTO memberships        SELECT * FROM login_backup_20261216.memberships;
INSERT INTO sessions           SELECT * FROM login_backup_20261216.sessions;
INSERT INTO mfa_recovery_codes SELECT * FROM login_backup_20261216.mfa_recovery_codes;
INSERT INTO patient_links      SELECT * FROM login_backup_20261216.patient_links;
INSERT INTO access_grants      SELECT * FROM login_backup_20261216.access_grants;
INSERT INTO otp_codes          SELECT * FROM login_backup_20261216.otp_codes ON CONFLICT DO NOTHING;
INSERT INTO rate_limits        SELECT * FROM login_backup_20261216.rate_limits ON CONFLICT DO NOTHING;
INSERT INTO access_codes       SELECT * FROM login_backup_20261216.access_codes;
INSERT INTO access_code_events SELECT * FROM login_backup_20261216.access_code_events;
INSERT INTO security_events    SELECT * FROM login_backup_20261216.security_events;
-- Admin sessions' links to restored codes (backups made before this table was added don't have it).
DO $$ BEGIN
  IF to_regclass('login_backup_20261216.admin_session_links') IS NOT NULL THEN
    UPDATE sessions s SET access_code_id = b.access_code_id FROM login_backup_20261216.admin_session_links b
      WHERE s.id = b.id AND s.access_code_id IS NULL;  -- never over a link made since
  END IF;
END $$;
UPDATE doctors d SET user_id = b.user_id FROM login_backup_20261216.doctor_user_links b WHERE d.id = b.id;
COMMIT;
