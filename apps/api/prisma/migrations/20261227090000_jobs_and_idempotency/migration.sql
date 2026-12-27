-- Background jobs, shared by every API server. A finished job is deleted; one that gave up stays
-- (status 'failed') for a week. Payloads hold message text, so the app encrypts them.
CREATE TABLE "jobs" (
  "id"           UUID PRIMARY KEY,
  "clinic_id"    UUID NOT NULL REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "kind"         TEXT NOT NULL,
  "payload"      TEXT NOT NULL,
  "dedupe_key"   TEXT,
  "subject"      TEXT,
  "patient_id"   UUID,
  "status"       TEXT NOT NULL DEFAULT 'queued',
  "attempts"     INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 6,
  "run_at"       TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_until" TIMESTAMPTZ(3),
  "locked_by"    TEXT,
  "last_error"   TEXT,
  "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "jobs_dedupe_key_key" ON "jobs"("dedupe_key");
CREATE INDEX "jobs_status_run_at_idx" ON "jobs"("status", "run_at");
CREATE INDEX "jobs_clinic_id_subject_idx" ON "jobs"("clinic_id", "subject");

ALTER TABLE "jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "jobs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "jobs" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

-- One row per Idempotency-Key a signed-in person sent, kept for a day with the (encrypted) answer.
-- clinic_id is empty for the patient portal and platform admin, so only system() can read those.
CREATE TABLE "idempotency_keys" (
  "user_id"      UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "key"          TEXT NOT NULL,
  "clinic_id"    UUID REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "request_hash" TEXT NOT NULL,
  "status"       TEXT NOT NULL DEFAULT 'running',
  "http_status"  INTEGER,
  "response"     TEXT,
  "patient_id"   UUID,
  "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("user_id", "key")
);
CREATE INDEX "idempotency_keys_created_at_idx" ON "idempotency_keys"("created_at");
CREATE INDEX "idempotency_keys_clinic_id_idx" ON "idempotency_keys"("clinic_id");

ALTER TABLE "idempotency_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "idempotency_keys" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "idempotency_keys" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON "jobs", "idempotency_keys" TO clinic_app;
