-- Provider-owned contact information: every organisation, branch and doctor registers and
-- verifies its own numbers. The platform never supplies a fallback number.

-- AlterTable
ALTER TABLE "clinics" ADD COLUMN     "doctor_contact_policy" TEXT NOT NULL DEFAULT 'doctor_choice';

-- AlterTable
ALTER TABLE "doctors" ADD COLUMN     "clinic_contact_id" UUID,
ADD COLUMN     "consultation_prefs" TEXT,
ADD COLUMN     "contact_mode" TEXT NOT NULL DEFAULT 'clinic',
ADD COLUMN     "direct_enquiries" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "contact_points" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "branch_id" UUID,
    "doctor_id" UUID,
    "purpose" TEXT NOT NULL,
    "label" TEXT,
    "contact_person" TEXT,
    "department" TEXT,
    "phone" TEXT,
    "phone_verified_at" TIMESTAMP(3),
    "phone_verified_by" UUID,
    "whatsapp" TEXT,
    "whatsapp_verified_at" TIMESTAMP(3),
    "whatsapp_verified_by" UUID,
    "email" TEXT,
    "working_hours" TEXT,
    "preferred_method" TEXT,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "is_public" BOOLEAN NOT NULL DEFAULT true,
    "suspended_at" TIMESTAMP(3),
    "suspended_reason" TEXT,
    "suspended_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "contact_points_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_verifications" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "channel" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumed_at" TIMESTAMP(3),
    "requested_by" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_reports" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'report',
    "reason" TEXT NOT NULL,
    "details" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "reporter_user_id" UUID,
    "reporter_key" TEXT,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMP(3),
    "resolution" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_audit" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "contact_id" UUID,
    "actor_user_id" UUID,
    "actor_kind" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "note" TEXT,
    "ip" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_audit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "contact_points_clinic_id_idx" ON "contact_points"("clinic_id");

-- CreateIndex
CREATE INDEX "contact_points_branch_id_idx" ON "contact_points"("branch_id");

-- CreateIndex
CREATE INDEX "contact_points_doctor_id_idx" ON "contact_points"("doctor_id");

-- CreateIndex
CREATE INDEX "contact_verifications_contact_id_channel_created_at_idx" ON "contact_verifications"("contact_id", "channel", "created_at");

-- CreateIndex
CREATE INDEX "contact_verifications_clinic_id_idx" ON "contact_verifications"("clinic_id");

-- CreateIndex
CREATE INDEX "contact_reports_status_created_at_idx" ON "contact_reports"("status", "created_at");

-- CreateIndex
CREATE INDEX "contact_reports_contact_id_idx" ON "contact_reports"("contact_id");

-- CreateIndex
CREATE INDEX "contact_reports_clinic_id_idx" ON "contact_reports"("clinic_id");

-- CreateIndex
CREATE INDEX "contact_audit_clinic_id_at_idx" ON "contact_audit"("clinic_id", "at");

-- CreateIndex
CREATE INDEX "contact_audit_contact_id_at_idx" ON "contact_audit"("contact_id", "at");

-- CreateIndex
CREATE UNIQUE INDEX "branches_id_clinic_id_key" ON "branches"("id", "clinic_id");

-- CreateIndex
CREATE UNIQUE INDEX "doctors_id_clinic_id_key" ON "doctors"("id", "clinic_id");

-- AddForeignKey
ALTER TABLE "contact_points" ADD CONSTRAINT "contact_points_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_points" ADD CONSTRAINT "contact_points_branch_id_clinic_id_fkey" FOREIGN KEY ("branch_id", "clinic_id") REFERENCES "branches"("id", "clinic_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_points" ADD CONSTRAINT "contact_points_doctor_id_clinic_id_fkey" FOREIGN KEY ("doctor_id", "clinic_id") REFERENCES "doctors"("id", "clinic_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_verifications" ADD CONSTRAINT "contact_verifications_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contact_points"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_reports" ADD CONSTRAINT "contact_reports_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contact_points"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------- Constraints

ALTER TABLE "clinics" ADD CONSTRAINT "clinics_doctor_contact_policy_check"
  CHECK ("doctor_contact_policy" IN ('doctor_choice', 'clinic_only'));
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_contact_mode_check"
  CHECK ("contact_mode" IN ('clinic', 'own'));

ALTER TABLE "contact_points"
  ADD CONSTRAINT "contact_points_purpose_check" CHECK ("purpose" IN (
    'main', 'secondary', 'reception', 'appointments', 'whatsapp_appointments', 'enquiry',
    'emergency', 'department', 'office', 'billing', 'professional')),
  -- International format, stored without spaces: + then 8 to 15 digits.
  ADD CONSTRAINT "contact_points_phone_check" CHECK ("phone" IS NULL OR "phone" ~ '^\+[1-9][0-9]{7,14}$'),
  ADD CONSTRAINT "contact_points_whatsapp_check" CHECK ("whatsapp" IS NULL OR "whatsapp" ~ '^\+[1-9][0-9]{7,14}$'),
  ADD CONSTRAINT "contact_points_email_check" CHECK ("email" IS NULL OR "email" ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  ADD CONSTRAINT "contact_points_something_check" CHECK ("phone" IS NOT NULL OR "whatsapp" IS NOT NULL OR "email" IS NOT NULL),
  -- A number that is not there cannot be verified.
  ADD CONSTRAINT "contact_points_phone_verified_check" CHECK ("phone" IS NOT NULL OR "phone_verified_at" IS NULL),
  ADD CONSTRAINT "contact_points_whatsapp_verified_check" CHECK ("whatsapp" IS NOT NULL OR "whatsapp_verified_at" IS NULL),
  ADD CONSTRAINT "contact_points_preferred_check" CHECK ("preferred_method" IS NULL OR "preferred_method" IN ('call', 'whatsapp', 'email')),
  -- A doctor's contact belongs to the doctor, not to a branch.
  ADD CONSTRAINT "contact_points_scope_check" CHECK ("branch_id" IS NULL OR "doctor_id" IS NULL),
  ADD CONSTRAINT "contact_points_professional_check" CHECK (("purpose" = 'professional') = ("doctor_id" IS NOT NULL));

-- One primary contact per scope (organisation, each branch, each doctor).
CREATE UNIQUE INDEX "contact_points_one_primary" ON "contact_points" (
  "clinic_id",
  COALESCE("branch_id", '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE("doctor_id", '00000000-0000-0000-0000-000000000000'::uuid)
) WHERE "is_primary";

-- No duplicate rows: one row per scope, purpose and label.
CREATE UNIQUE INDEX "contact_points_no_duplicates" ON "contact_points" (
  "clinic_id",
  COALESCE("branch_id", '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE("doctor_id", '00000000-0000-0000-0000-000000000000'::uuid),
  "purpose",
  lower(COALESCE("label", ''))
);

ALTER TABLE "contact_verifications"
  ADD CONSTRAINT "contact_verifications_channel_check" CHECK ("channel" IN ('phone', 'whatsapp'));
ALTER TABLE "contact_reports"
  ADD CONSTRAINT "contact_reports_kind_check" CHECK ("kind" IN ('report', 'dispute')),
  ADD CONSTRAINT "contact_reports_status_check" CHECK ("status" IN ('open', 'dismissed', 'actioned'));
ALTER TABLE "contact_audit"
  ADD CONSTRAINT "contact_audit_actor_check" CHECK ("actor_kind" IN ('member', 'platform_admin', 'public'));

-- ---------------------------------------------------------------- Existing numbers

-- Runs before row-level security is switched on for the table, so the owner role can copy every clinic.

-- Each organisation's existing phone and WhatsApp numbers become its main contact, NOT verified:
-- the public profile shows them as buttons only after the organisation confirms them by OTP.
WITH src AS (
  SELECT id,
    CASE
      WHEN phone IS NULL THEN NULL
      WHEN btrim(phone) LIKE '+%' THEN '+' || regexp_replace(phone, '\D', '', 'g')
      WHEN length(regexp_replace(phone, '\D', '', 'g')) = 10 THEN '+91' || regexp_replace(phone, '\D', '', 'g')
      WHEN length(regexp_replace(phone, '\D', '', 'g')) = 11 AND regexp_replace(phone, '\D', '', 'g') LIKE '0%' THEN '+91' || substr(regexp_replace(phone, '\D', '', 'g'), 2)
      WHEN length(regexp_replace(phone, '\D', '', 'g')) = 12 AND regexp_replace(phone, '\D', '', 'g') LIKE '91%' THEN '+' || regexp_replace(phone, '\D', '', 'g')
    END AS p,
    CASE
      WHEN whatsapp_number IS NULL THEN NULL
      WHEN btrim(whatsapp_number) LIKE '+%' THEN '+' || regexp_replace(whatsapp_number, '\D', '', 'g')
      WHEN length(regexp_replace(whatsapp_number, '\D', '', 'g')) = 10 THEN '+91' || regexp_replace(whatsapp_number, '\D', '', 'g')
      WHEN length(regexp_replace(whatsapp_number, '\D', '', 'g')) = 12 AND regexp_replace(whatsapp_number, '\D', '', 'g') LIKE '91%' THEN '+' || regexp_replace(whatsapp_number, '\D', '', 'g')
    END AS w,
    public_email AS e
  FROM "clinics"
), ok AS (
  SELECT id,
    CASE WHEN p ~ '^\+[1-9][0-9]{7,14}$' THEN p END AS p,
    CASE WHEN w ~ '^\+[1-9][0-9]{7,14}$' THEN w END AS w,
    CASE WHEN e ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN e END AS e
  FROM src
)
INSERT INTO "contact_points" ("id", "clinic_id", "purpose", "phone", "whatsapp", "email", "is_primary", "is_public", "updated_at")
SELECT gen_random_uuid(), id, 'main', p, w, e, true, true, CURRENT_TIMESTAMP
FROM ok WHERE p IS NOT NULL OR w IS NOT NULL OR e IS NOT NULL;

-- ---------------------------------------------------------------- Row-level security

ALTER TABLE "contact_points" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contact_points" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "contact_points" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "contact_verifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contact_verifications" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "contact_verifications" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "contact_reports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contact_reports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "contact_reports" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "contact_audit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contact_audit" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "contact_audit" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));
-- The contact change history is append-only for the app.
GRANT SELECT, INSERT ON "contact_audit" TO clinic_app;
REVOKE UPDATE, DELETE ON "contact_audit" FROM clinic_app;
