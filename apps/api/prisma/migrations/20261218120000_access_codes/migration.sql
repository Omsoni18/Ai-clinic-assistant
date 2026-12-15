
-- CreateEnum
CREATE TYPE "AccessCodeType" AS ENUM ('HOSPITAL', 'CLINIC', 'ADMIN');

-- CreateEnum
CREATE TYPE "AccessCodeKind" AS ENUM ('LOGIN', 'INVITE');

-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "access_code_id" UUID,
ADD COLUMN     "access_verified_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "access_codes" (
    "id" UUID NOT NULL,
    "type" "AccessCodeType" NOT NULL,
    "kind" "AccessCodeKind" NOT NULL,
    "code_hash" TEXT NOT NULL,
    "hint" TEXT NOT NULL,
    "clinic_id" UUID,
    "user_id" UUID,
    "invite_mobile" TEXT,
    "invite_role" "Role",
    "label" TEXT,
    "expires_at" TIMESTAMP(3),
    "max_uses" INTEGER,
    "use_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "revoked_by_id" UUID,
    "revoked_reason" TEXT,
    "replaced_by_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "access_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "access_code_events" (
    "id" UUID NOT NULL,
    "code_id" UUID,
    "type" "AccessCodeType",
    "clinic_id" UUID,
    "user_id" UUID,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "ip" TEXT,
    "meta" JSONB,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "access_code_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "access_codes_code_hash_key" ON "access_codes"("code_hash");

-- CreateIndex
CREATE INDEX "access_codes_clinic_id_type_kind_idx" ON "access_codes"("clinic_id", "type", "kind");

-- CreateIndex
CREATE INDEX "access_codes_user_id_idx" ON "access_codes"("user_id");

-- CreateIndex
CREATE INDEX "access_code_events_code_id_at_idx" ON "access_code_events"("code_id", "at");

-- CreateIndex
CREATE INDEX "access_code_events_clinic_id_at_idx" ON "access_code_events"("clinic_id", "at");

-- CreateIndex
CREATE INDEX "access_code_events_at_idx" ON "access_code_events"("at");


-- Codes are looked up across organisations before anyone is signed in, so these tables are
-- reached only through the system path (like sessions). The history can be added to, never changed.
REVOKE UPDATE, DELETE ON "access_code_events" FROM clinic_app;
REVOKE DELETE ON "access_codes" FROM clinic_app;
