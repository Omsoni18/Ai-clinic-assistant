-- How each session was signed in. Platform admin is reachable only from admin-passcode sessions.
ALTER TABLE "sessions" ADD COLUMN "via" TEXT;

-- Admin sessions opened before this change (by SMS code) stop working.
UPDATE "sessions" SET "revoked_at" = now(), "revoked_reason" = 'admin_passcode_only'
WHERE "workspace" = 'ADMIN' AND "revoked_at" IS NULL;
