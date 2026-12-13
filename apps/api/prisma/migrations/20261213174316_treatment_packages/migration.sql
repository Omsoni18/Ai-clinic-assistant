-- CreateEnum
CREATE TYPE "PackageStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'CANCELLED');

-- CreateTable
CREATE TABLE "treatment_packages" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sittings" INTEGER NOT NULL,
    "price_paise" INTEGER NOT NULL,
    "gst_rate" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "treatment_packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_packages" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "package_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sittings_total" INTEGER NOT NULL,
    "sittings_used" INTEGER NOT NULL DEFAULT 0,
    "invoice_id" UUID NOT NULL,
    "status" "PackageStatus" NOT NULL DEFAULT 'ACTIVE',
    "cancelled_reason" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "package_sittings" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "patient_package_id" UUID NOT NULL,
    "appointment_id" UUID,
    "note" TEXT,
    "recorded_by_id" UUID,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "package_sittings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "treatment_packages_clinic_id_idx" ON "treatment_packages"("clinic_id");

-- CreateIndex
CREATE UNIQUE INDEX "patient_packages_invoice_id_key" ON "patient_packages"("invoice_id");

-- CreateIndex
CREATE INDEX "patient_packages_clinic_id_patient_id_idx" ON "patient_packages"("clinic_id", "patient_id");

-- CreateIndex
CREATE INDEX "package_sittings_clinic_id_idx" ON "package_sittings"("clinic_id");

-- CreateIndex
CREATE UNIQUE INDEX "package_sittings_patient_package_id_appointment_id_key" ON "package_sittings"("patient_package_id", "appointment_id");

-- AddForeignKey
ALTER TABLE "treatment_packages" ADD CONSTRAINT "treatment_packages_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_packages" ADD CONSTRAINT "patient_packages_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_packages" ADD CONSTRAINT "patient_packages_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_packages" ADD CONSTRAINT "patient_packages_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "treatment_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_packages" ADD CONSTRAINT "patient_packages_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_sittings" ADD CONSTRAINT "package_sittings_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_sittings" ADD CONSTRAINT "package_sittings_patient_package_id_fkey" FOREIGN KEY ("patient_package_id") REFERENCES "patient_packages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "treatment_packages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "treatment_packages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "treatment_packages" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "patient_packages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "patient_packages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "patient_packages" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

ALTER TABLE "package_sittings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "package_sittings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "package_sittings" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));
