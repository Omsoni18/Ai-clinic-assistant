-- Patients can book from the website (healthcare directory and portal).
ALTER TYPE "AppointmentSource" ADD VALUE IF NOT EXISTS 'PORTAL';

-- Public healthcare directory listing, shown only after platform verification.
ALTER TABLE "clinics"
  ADD COLUMN "directory_listed" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "facility_type" TEXT NOT NULL DEFAULT 'clinic',
  ADD COLUMN "area" TEXT,
  ADD COLUMN "pincode" TEXT,
  ADD COLUMN "latitude" DOUBLE PRECISION,
  ADD COLUMN "longitude" DOUBLE PRECISION,
  ADD COLUMN "opening_hours" TEXT,
  ADD COLUMN "website" TEXT,
  ADD COLUMN "description" TEXT,
  ADD COLUMN "services" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "public_email" TEXT,
  ADD COLUMN "directory_verified_at" TIMESTAMP(3),
  ADD COLUMN "directory_verified_by" UUID,
  ADD COLUMN "directory_verified_hash" TEXT;

CREATE INDEX "clinics_directory_listed_city_idx" ON "clinics"("directory_listed", "city");

-- Medical-advice policy log. No user text is stored, only which rule matched.
CREATE TABLE "ai_policy_events" (
  "id" UUID NOT NULL,
  "clinic_id" UUID,
  "channel" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "rule" TEXT NOT NULL,
  "conversation_id" UUID,
  "visitor_key" TEXT,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_policy_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ai_policy_events_clinic_id_at_idx" ON "ai_policy_events"("clinic_id", "at");
CREATE INDEX "ai_policy_events_conversation_id_at_idx" ON "ai_policy_events"("conversation_id", "at");
CREATE INDEX "ai_policy_events_visitor_key_at_idx" ON "ai_policy_events"("visitor_key", "at");

-- Clinic rows are visible to their clinic; rows without a clinic (website) only to system paths.
ALTER TABLE "ai_policy_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_policy_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ai_policy_events" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));
-- The policy log is append-only for the app.
GRANT SELECT, INSERT ON "ai_policy_events" TO clinic_app;
REVOKE UPDATE, DELETE ON "ai_policy_events" FROM clinic_app;
