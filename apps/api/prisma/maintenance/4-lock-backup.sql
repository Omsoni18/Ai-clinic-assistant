-- Only needed if an earlier run of 2-clear-logins.sql went through before the RLS step was added:
-- turns on row-level security for the backup tables so Supabase's anon/authenticated keys can't read them.
DO $$ DECLARE t text; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'login_backup_20261216' LOOP
    EXECUTE format('ALTER TABLE login_backup_20261216.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
