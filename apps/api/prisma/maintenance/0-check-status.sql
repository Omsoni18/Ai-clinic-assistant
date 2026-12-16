-- Read-only: did 2-clear-logins.sql already run?
SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'login_backup_20261216') AS backup_exists,
       (SELECT count(*) FROM users WHERE platform_admin = true)  AS admin_accounts,
       (SELECT count(*) FROM users WHERE platform_admin = false) AS other_accounts,
       (SELECT count(*) FROM access_codes) AS access_codes;
