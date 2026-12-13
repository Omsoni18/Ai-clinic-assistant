-- CreateEnum
CREATE TYPE "ReminderKind" AS ENUM ('APPOINTMENT_24H', 'APPOINTMENT_2H', 'FOLLOW_UP', 'FOLLOW_UP_MISSED');

-- CreateEnum
CREATE TYPE "ReminderStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- AlterTable
ALTER TABLE "appointments" ADD COLUMN     "confirmed_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "clinics" ADD COLUMN     "reminder_settings" JSONB;

-- AlterTable
ALTER TABLE "patients" ADD COLUMN     "promo_opt_in" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reminders_opt_out" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "reminders" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "kind" "ReminderKind" NOT NULL,
    "appointment_id" UUID,
    "prescription_id" UUID,
    "status" "ReminderStatus" NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMP(3),

    CONSTRAINT "reminders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "reminders_clinic_id_created_at_idx" ON "reminders"("clinic_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "reminders_kind_appointment_id_key" ON "reminders"("kind", "appointment_id");

-- CreateIndex
CREATE UNIQUE INDEX "reminders_kind_prescription_id_key" ON "reminders"("kind", "prescription_id");

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_prescription_id_fkey" FOREIGN KEY ("prescription_id") REFERENCES "prescriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Clinic isolation, same as every other clinic table.
ALTER TABLE "reminders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reminders" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "reminders" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));
