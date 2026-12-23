-- UNDO for 8-delete-organisations.sql: puts the organisations and everything in them back from a backup schema.
-- By default it uses the newest clinic_backup_* schema; to pick another, write its name below.
-- Uploaded files themselves (x-rays, PDFs) are not in the database, so only their records come back.
-- When you no longer need a backup:  DROP SCHEMA <its name> CASCADE;
BEGIN;
SET LOCAL app.bypass_rls = 'on';
DO $$
DECLARE
  bk text := NULL;  -- e.g. 'clinic_backup_20261223_140500'; NULL = newest
  tables text[] := ARRAY['clinics','access_codes','access_grants','ai_policy_events','doctors','patients','appointments',
    'audit_logs','branches','consents','contact_audit','contact_points','contact_reports','contact_verifications',
    'conversations','doctor_schedules','gateway_events','holidays','invoices','memberships','messages',
    'treatment_packages','patient_packages','package_sittings','patient_files','patient_links','payments','visits',
    'prescriptions','refunds','reminders','sessions','subscription_payments','support_access_grants',
    'support_tickets','waitlist_entries','waitlist_offers'];
  t text;
BEGIN
  IF bk IS NULL THEN
    SELECT nspname INTO bk FROM pg_namespace WHERE nspname LIKE 'clinic_backup_%' ORDER BY nspname DESC LIMIT 1;
  END IF;
  IF bk IS NULL THEN RAISE EXCEPTION 'No clinic_backup_* schema found.'; END IF;
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('INSERT INTO public.%I SELECT * FROM %I.%I', t, bk, t);
  END LOOP;
  INSERT INTO platform_audit_logs (id, action, meta) VALUES (gen_random_uuid(), 'restore_organisations', jsonb_build_object('backup_schema', bk, 'via', 'sql'));
END $$;
COMMIT;
