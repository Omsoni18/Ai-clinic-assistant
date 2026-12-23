-- Read-only: every hospital, clinic and client organisation with what it holds.
-- Run in the Supabase SQL Editor. Changes nothing.
BEGIN;
SET LOCAL app.bypass_rls = 'on';
SELECT c.name, c.id, c.facility_type AS type, c.city, c.created_at::date AS created, c.plan,
       c.paid_until::date AS paid_until, (c.suspended_at IS NOT NULL) AS paused,
       (SELECT string_agg(u.mobile || ' ' || m.role, ', ') FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.clinic_id = c.id) AS members,
       (SELECT count(*) FROM patients p WHERE p.clinic_id = c.id) AS patients,
       (SELECT count(*) FROM appointments a WHERE a.clinic_id = c.id) AS appointments,
       (SELECT count(*) FROM visits v WHERE v.clinic_id = c.id) AS visits,
       (SELECT count(*) FROM prescriptions r WHERE r.clinic_id = c.id AND r.status = 'SIGNED') AS signed_prescriptions,
       (SELECT count(*) FROM invoices i WHERE i.clinic_id = c.id) AS invoices,
       (SELECT count(*) FROM payments y WHERE y.clinic_id = c.id) AS payments,
       (SELECT count(*) FROM subscription_payments s WHERE s.clinic_id = c.id) AS plan_payments,
       (SELECT count(*) FROM patient_files f WHERE f.clinic_id = c.id) AS files,
       (SELECT count(*) FROM access_codes k WHERE k.clinic_id = c.id AND k.revoked_at IS NULL) AS live_access_codes
FROM clinics c ORDER BY c.created_at;
ROLLBACK;
