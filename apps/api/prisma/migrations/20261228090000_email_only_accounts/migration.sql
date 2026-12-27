-- A person can register with only an email address: the mobile number becomes optional.
-- Every account still has at least one of the two. No existing row changes.
ALTER TABLE "users" ALTER COLUMN "mobile" DROP NOT NULL;
ALTER TABLE "users" ADD CONSTRAINT "users_mobile_or_email" CHECK ("mobile" IS NOT NULL OR "email" IS NOT NULL);
