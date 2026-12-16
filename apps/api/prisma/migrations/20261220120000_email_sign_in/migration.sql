-- Sign-in codes by email (until SMS is set up): a verified email per account, and where each code went.
ALTER TABLE "users" ADD COLUMN "email" TEXT;
ALTER TABLE "users" ADD COLUMN "email_verified_at" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN "mobile_verified_at" TIMESTAMP(3);
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

ALTER TABLE "otp_codes" ADD COLUMN "channel" TEXT NOT NULL DEFAULT 'sms';
ALTER TABLE "otp_codes" ADD COLUMN "email" TEXT;

-- Everyone who signed in before this did so with a code for their mobile number.
UPDATE "users" u SET "mobile_verified_at" = u."created_at"
WHERE EXISTS (SELECT 1 FROM "sessions" s WHERE s."user_id" = u."id");
