-- Clears the admin sign-in lockout counters (wrong passcode / wrong access code tries).
-- Safe: it only resets the try counters, so the next sign-in starts from zero tries.
DELETE FROM rate_limits WHERE key LIKE 'admin-passcode%' OR key LIKE 'acode%';
