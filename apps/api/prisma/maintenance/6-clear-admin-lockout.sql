-- Clears the platform admins' own sign-in lockouts only (wrong passcode / wrong admin access code).
-- Other people's access-code counters for hospital, clinic and client sign-in are left alone.
DELETE FROM rate_limits
 WHERE key LIKE 'admin-passcode%'
    OR key IN (SELECT 'acode-fail:' || left(encode(sha256(convert_to('acode:' || id::text, 'UTF8')), 'hex'), 32)
                 FROM users WHERE platform_admin = true);
