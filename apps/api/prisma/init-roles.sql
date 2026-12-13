-- Restricted role the API connects as. It is not a superuser and does not own the tables,
-- so row-level security policies apply to every query it runs.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'clinic_app') THEN
    CREATE ROLE clinic_app LOGIN PASSWORD 'clinic_app';
  END IF;
END $$;
