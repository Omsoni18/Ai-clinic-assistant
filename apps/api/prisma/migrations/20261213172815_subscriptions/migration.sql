-- CreateEnum
CREATE TYPE "BillingCycle" AS ENUM ('MONTHLY', 'YEARLY');

-- AlterTable
ALTER TABLE "clinics" ADD COLUMN     "billing_cycle" "BillingCycle" NOT NULL DEFAULT 'MONTHLY',
ADD COLUMN     "paid_until" DATE,
ADD COLUMN     "trial_ends_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "subscription_payments" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "plan" TEXT NOT NULL,
    "cycle" "BillingCycle" NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "base_paise" INTEGER NOT NULL,
    "setup_fee_paise" INTEGER NOT NULL DEFAULT 0,
    "gst_paise" INTEGER NOT NULL,
    "total_paise" INTEGER NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "recorded_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_counters" (
    "key" TEXT NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "platform_counters_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "subscription_payments_number_key" ON "subscription_payments"("number");

-- CreateIndex
CREATE INDEX "subscription_payments_clinic_id_created_at_idx" ON "subscription_payments"("clinic_id", "created_at");

-- AddForeignKey
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Subscription payments belong to a clinic: row security like other clinic data.
ALTER TABLE "subscription_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "subscription_payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "subscription_payments" USING (app_clinic_ok(clinic_id)) WITH CHECK (app_clinic_ok(clinic_id));
-- They are invoices: the app may add them but never change or delete them.
REVOKE UPDATE, DELETE ON "subscription_payments" FROM clinic_app;

-- Row security is forced even for the owner, so lift it for these data fixes.
SELECT set_config('app.bypass_rls', 'on', false);
-- Existing clinics start a 14-day trial from today; ones with several doctors move to the Clinic plan.
UPDATE "clinics" SET "trial_ends_at" = now() + interval '14 days' WHERE "trial_ends_at" IS NULL AND "paid_until" IS NULL;
UPDATE "clinics" c SET "plan" = 'clinic'
  WHERE "plan" = 'starter' AND (SELECT count(*) FROM "doctors" d WHERE d.clinic_id = c.id AND d.active) > 1;
SELECT set_config('app.bypass_rls', 'off', false);
