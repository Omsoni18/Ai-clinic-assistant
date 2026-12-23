-- DELETE NAMED ORGANISATIONS and everything inside them: branches, doctors, staff roles, patients,
-- appointments, visits, prescriptions, bills, payments, plan payments, files (the database rows),
-- conversations, reminders, packages, contacts, access codes and invitations, sign-ins to them.
-- Kept: the history tables (platform audit log, security events, access-code events) and one
-- platform audit entry per deleted organisation. People's accounts stay; they just lose that organisation.
--
-- 1. Run 7-list-organisations.sql and check the names.
-- 2. Edit the names list below: one exact name per line. Comment a line out (--) to leave that one alone.
-- 3. Run. Each name must match exactly one organisation, and that organisation must be paused,
--    or nothing happens. Everything removed is first copied to a new schema clinic_backup_<time>;
--    the result shows its name and what was deleted.
-- If Supabase asks about RLS, pick "Run without RLS": the script locks the backup tables itself.
BEGIN;
SET LOCAL app.bypass_rls = 'on';
DO $$
DECLARE
  -- ===== The organisations to delete: exact names, one per line. =====
  names text[] := ARRAY[
    'dbscjs'
    -- , 'Sanjivani Multispeciality Clinic'   -- remove the two dashes at the start to delete it too
  ];
  -- =====================================================================
  -- Parents first. Deleting runs this list backwards; undo runs it forwards.
  tables text[] := ARRAY['clinics','access_codes','access_grants','ai_policy_events','doctors','patients','appointments',
    'audit_logs','branches','consents','contact_audit','contact_points','contact_reports','contact_verifications',
    'conversations','doctor_schedules','gateway_events','holidays','invoices','memberships','messages',
    'treatment_packages','patient_packages','package_sittings','patient_files','patient_links','payments','visits',
    'prescriptions','refunds','reminders','sessions','subscription_payments','support_access_grants',
    'support_tickets','waitlist_entries','waitlist_offers'];
  bk text := 'clinic_backup_' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MISS');
  ids uuid[];
  n record;
  t text;
  k text;
  rows bigint;
  report text := '';
BEGIN
  FOR n IN SELECT d.name, (SELECT count(*) FROM clinics c WHERE c.name = d.name) AS hits,
                  (SELECT count(*) FROM clinics c WHERE c.name = d.name AND c.suspended_at IS NOT NULL) AS paused
           FROM unnest(names) AS d(name) LOOP
    IF n.hits <> 1 THEN RAISE EXCEPTION 'Organisation "%" matches % rows, not exactly 1. Nothing was deleted.', n.name, n.hits; END IF;
    IF n.paused <> 1 THEN RAISE EXCEPTION 'Organisation "%" is not paused. Pause it in Admin first. Nothing was deleted.', n.name; END IF;
  END LOOP;
  SELECT array_agg(c.id) INTO ids FROM clinics c WHERE c.name = ANY(names);
  IF ids IS NULL THEN RAISE EXCEPTION 'No organisations listed.'; END IF;

  EXECUTE format('CREATE SCHEMA %I', bk);
  EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC', bk);
  FOREACH t IN ARRAY tables LOOP
    k := CASE WHEN t = 'clinics' THEN 'id' ELSE 'clinic_id' END;
    EXECUTE format('CREATE TABLE %I.%I AS SELECT * FROM public.%I WHERE %I = ANY($1)', bk, t, t, k) USING ids;
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', bk, t);
  END LOOP;

  INSERT INTO platform_audit_logs (id, action, clinic_id, meta)
  SELECT gen_random_uuid(), 'delete_organisation', c.id, jsonb_build_object('name', c.name, 'backup_schema', bk, 'via', 'sql')
  FROM clinics c WHERE c.id = ANY(ids);

  FOR i IN REVERSE array_length(tables, 1) .. 1 LOOP
    t := tables[i];
    k := CASE WHEN t = 'clinics' THEN 'id' ELSE 'clinic_id' END;
    EXECUTE format('DELETE FROM public.%I WHERE %I = ANY($1)', t, k) USING ids;
    GET DIAGNOSTICS rows = ROW_COUNT;
    IF rows > 0 THEN report := report || t || ' ' || rows || '; '; END IF;
  END LOOP;

  EXECUTE format('COMMENT ON SCHEMA %I IS %L', bk, report);
END $$;

-- The backup just made, and what was deleted.
SELECT n.nspname AS backup_schema, obj_description(n.oid, 'pg_namespace') AS rows_deleted
FROM pg_namespace n WHERE n.nspname LIKE 'clinic_backup_%' ORDER BY n.nspname DESC LIMIT 1;
COMMIT;
