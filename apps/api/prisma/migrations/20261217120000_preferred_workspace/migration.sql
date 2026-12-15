-- A workspace a person chose to open straight after signing in. Only a preference; checked on use.
ALTER TABLE "users" ADD COLUMN "preferred_workspace" TEXT;
