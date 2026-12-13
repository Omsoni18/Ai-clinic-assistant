-- Row-level security: each clinic can only see its own rows.
-- The API sets app.clinic_id per transaction (see src/db/prisma.service.ts).
-- Trusted system paths (OTP login, WhatsApp webhook routing, background jobs) set
-- app.bypass_rls = 'on' instead, and only from code that never takes the value from a request.

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'clinic_app') THEN
    CREATE ROLE clinic_app LOGIN PASSWORD 'clinic_app';
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO clinic_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO clinic_app;
-- Audit logs are append-only for the app.
REVOKE UPDATE, DELETE ON audit_logs FROM clinic_app;

CREATE OR REPLACE FUNCTION app_clinic_ok(row_clinic uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT current_setting('app.bypass_rls', true) = 'on'
      OR row_clinic::text = current_setting('app.clinic_id', true)
$$;

ALTER TABLE "clinics" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "clinics" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "clinics" USING (app_clinic_ok(id)) WITH CHECK (app_clinic_ok(id));

ALTER TABLE "branches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "branches" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "branches" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "memberships" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "doctors" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "doctors" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "doctors" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "doctor_schedules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "doctor_schedules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "doctor_schedules" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "holidays" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "holidays" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "holidays" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "patients" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "patients" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "patients" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "appointments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "appointments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "appointments" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "visits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "visits" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "visits" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "prescriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "prescriptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "prescriptions" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "conversations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "conversations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "conversations" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "messages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "messages" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "consents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consents" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "consents" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "audit_logs" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

-- One live booking per doctor per start time (cancelled and walk-ins excluded).
CREATE UNIQUE INDEX appointments_doctor_slot_live
  ON appointments (doctor_id, starts_at)
  WHERE status <> 'CANCELLED' AND source <> 'WALK_IN';
