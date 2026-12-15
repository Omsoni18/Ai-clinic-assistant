-- CreateEnum
CREATE TYPE "PlatformRole" AS ENUM ('SUPPORT', 'BILLING', 'SECURITY', 'SUPER');

-- CreateEnum
CREATE TYPE "Workspace" AS ENUM ('CLINIC', 'PATIENT', 'ADMIN');

-- AlterTable
ALTER TABLE "doctors" ADD COLUMN     "registration_verified_at" TIMESTAMP(3),
ADD COLUMN     "registration_verified_by_id" UUID;

-- AlterTable
ALTER TABLE "otp_codes" ADD COLUMN     "ip" TEXT,
ADD COLUMN     "purpose" TEXT NOT NULL DEFAULT 'login';

-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "device_hash" TEXT,
ADD COLUMN     "mfa_at" TIMESTAMP(3),
ADD COLUMN     "revoked_reason" TEXT,
ADD COLUMN     "step_up_at" TIMESTAMP(3),
ADD COLUMN     "workspace" "Workspace";

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "mfa_enabled_at" TIMESTAMP(3),
ADD COLUMN     "mfa_pending_enc" TEXT,
ADD COLUMN     "mfa_secret_enc" TEXT,
ADD COLUMN     "platform_role" "PlatformRole";

-- CreateTable
CREATE TABLE "mfa_recovery_codes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "code_hash" TEXT NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mfa_recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "security_events" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "mobile_hint" TEXT,
    "clinic_id" UUID,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'info',
    "ip" TEXT,
    "user_agent" TEXT,
    "device_hash" TEXT,
    "meta" JSONB,
    "acknowledged_at" TIMESTAMP(3),
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "security_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_limits" (
    "key" TEXT NOT NULL,
    "window_start" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "rate_limits_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "patient_links" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "mobile" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "consent_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "patient_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "access_grants" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "access_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "requested_plan" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "reply" TEXT,
    "replied_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_access_grants" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "granted_by_id" UUID NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_access_grants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mfa_recovery_codes_user_id_idx" ON "mfa_recovery_codes"("user_id");

-- CreateIndex
CREATE INDEX "security_events_user_id_at_idx" ON "security_events"("user_id", "at");

-- CreateIndex
CREATE INDEX "security_events_clinic_id_at_idx" ON "security_events"("clinic_id", "at");

-- CreateIndex
CREATE INDEX "security_events_type_at_idx" ON "security_events"("type", "at");

-- CreateIndex
CREATE INDEX "patient_links_clinic_id_idx" ON "patient_links"("clinic_id");

-- CreateIndex
CREATE UNIQUE INDEX "patient_links_user_id_patient_id_key" ON "patient_links"("user_id", "patient_id");

-- CreateIndex
CREATE INDEX "access_grants_clinic_id_user_id_patient_id_idx" ON "access_grants"("clinic_id", "user_id", "patient_id");

-- CreateIndex
CREATE INDEX "support_tickets_clinic_id_created_at_idx" ON "support_tickets"("clinic_id", "created_at");

-- CreateIndex
CREATE INDEX "support_tickets_status_created_at_idx" ON "support_tickets"("status", "created_at");

-- CreateIndex
CREATE INDEX "support_access_grants_clinic_id_idx" ON "support_access_grants"("clinic_id");

-- AddForeignKey
ALTER TABLE "mfa_recovery_codes" ADD CONSTRAINT "mfa_recovery_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Existing platform admins keep full rights until a narrower role is set.
UPDATE "users" SET "platform_role" = 'SUPER' WHERE "platform_admin" = true;

-- Clinic-owned tables: row-level security like every other clinic table.
ALTER TABLE "patient_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "patient_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "patient_links" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "access_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "access_grants" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "access_grants" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "support_tickets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "support_tickets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "support_tickets" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "support_access_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "support_access_grants" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "support_access_grants" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

-- Security events and emergency-access grants are evidence: the app can add them, never delete them.
GRANT SELECT, INSERT, UPDATE ON "security_events" TO clinic_app;
REVOKE DELETE ON "security_events" FROM clinic_app;
GRANT SELECT, INSERT ON "access_grants" TO clinic_app;
REVOKE UPDATE, DELETE ON "access_grants" FROM clinic_app;
