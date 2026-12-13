-- CreateEnum
CREATE TYPE "WaitlistStatus" AS ENUM ('WAITING', 'BOOKED', 'CLOSED');

-- CreateEnum
CREATE TYPE "WaitlistOfferStatus" AS ENUM ('OPEN', 'TAKEN', 'DECLINED', 'EXPIRED', 'GONE');

-- CreateTable
CREATE TABLE "waitlist_entries" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "doctor_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "status" "WaitlistStatus" NOT NULL DEFAULT 'WAITING',
    "source" "AppointmentSource" NOT NULL,
    "note" TEXT,
    "appointment_id" UUID,
    "closed_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waitlist_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waitlist_offers" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "doctor_id" UUID NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "status" "WaitlistOfferStatus" NOT NULL DEFAULT 'OPEN',
    "expires_at" TIMESTAMP(3) NOT NULL,
    "answered_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waitlist_offers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "waitlist_entries_appointment_id_key" ON "waitlist_entries"("appointment_id");

-- CreateIndex
CREATE INDEX "waitlist_entries_clinic_id_date_status_idx" ON "waitlist_entries"("clinic_id", "date", "status");

-- CreateIndex
CREATE INDEX "waitlist_entries_doctor_id_date_status_idx" ON "waitlist_entries"("doctor_id", "date", "status");

-- CreateIndex
CREATE INDEX "waitlist_offers_status_expires_at_idx" ON "waitlist_offers"("status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "waitlist_offers_entry_id_starts_at_key" ON "waitlist_offers"("entry_id", "starts_at");

-- AddForeignKey
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "doctors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waitlist_offers" ADD CONSTRAINT "waitlist_offers_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waitlist_offers" ADD CONSTRAINT "waitlist_offers_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "waitlist_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One open offer per doctor slot, so two patients are never offered the same time.
CREATE UNIQUE INDEX "waitlist_offers_open_slot_key" ON "waitlist_offers" ("doctor_id", "starts_at") WHERE "status" = 'OPEN';

-- Clinic isolation
ALTER TABLE "waitlist_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "waitlist_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "waitlist_entries" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));
ALTER TABLE "waitlist_offers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "waitlist_offers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "waitlist_offers" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));

-- A patient is on a doctor's waitlist for a date at most once at a time.
CREATE UNIQUE INDEX "waitlist_entries_waiting_key" ON "waitlist_entries" ("patient_id", "doctor_id", "date") WHERE "status" = 'WAITING';
