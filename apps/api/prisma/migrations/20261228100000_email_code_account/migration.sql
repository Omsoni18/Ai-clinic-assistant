-- The account an emailed sign-in code was asked for (empty when the address had none), so the code
-- can never open another account the address moved to in the meantime.
ALTER TABLE "otp_codes" ADD COLUMN "user_id" UUID;
