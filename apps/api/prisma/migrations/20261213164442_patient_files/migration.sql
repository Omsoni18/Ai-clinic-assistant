-- CreateEnum
CREATE TYPE "FileKind" AS ENUM ('XRAY', 'REPORT', 'PHOTO', 'CONSENT_FORM', 'OTHER');

-- CreateTable
CREATE TABLE "patient_files" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "visit_id" UUID,
    "kind" "FileKind" NOT NULL,
    "title" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "uploaded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMP(3),
    "deleted_by_id" UUID,

    CONSTRAINT "patient_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "patient_files_storage_key_key" ON "patient_files"("storage_key");

-- CreateIndex
CREATE INDEX "patient_files_clinic_id_patient_id_created_at_idx" ON "patient_files"("clinic_id", "patient_id", "created_at");

-- AddForeignKey
ALTER TABLE "patient_files" ADD CONSTRAINT "patient_files_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_files" ADD CONSTRAINT "patient_files_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Clinic isolation
ALTER TABLE "patient_files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "patient_files" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "patient_files" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));
