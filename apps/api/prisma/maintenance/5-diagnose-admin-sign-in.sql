-- Read-only: why does admin sign-in fail? Run in the Supabase SQL Editor and send the results.
BEGIN;
SET LOCAL app.bypass_rls = 'on';
SELECT 'ADMIN' AS section, mobile, platform_admin, platform_role::text AS role, created_at,
       (mfa_enabled_at IS NOT NULL) AS mfa_on, NULL::text AS detail
  FROM users WHERE platform_admin = true OR platform_role IS NOT NULL
UNION ALL
SELECT 'CODE', u.mobile, NULL, a.type::text, a.created_at, (a.revoked_at IS NULL),
       'hint ' || a.hint || ', kind ' || a.kind || coalesce(', revoked: ' || a.revoked_reason, '') || ', fails ' || a.failed_count
  FROM access_codes a LEFT JOIN users u ON u.id = a.user_id
UNION ALL
SELECT 'EVENT', coalesce(u.mobile, e.mobile_hint), NULL, e.type, e.at, NULL, e.meta::text
  FROM (SELECT * FROM security_events ORDER BY at DESC LIMIT 10) e LEFT JOIN users u ON u.id = e.user_id
UNION ALL
SELECT 'LOCK', key, NULL, NULL, window_start, NULL, 'count ' || count
  FROM rate_limits WHERE key LIKE 'admin-passcode%' OR key LIKE 'acode%'
ORDER BY 1, 5 DESC;
ROLLBACK;
