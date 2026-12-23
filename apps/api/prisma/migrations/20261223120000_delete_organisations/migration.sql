-- Platform admin can delete a paused organisation from the admin page, and restore it.
-- Everything the organisation holds is copied into deleted_organisations.snapshot first, so a
-- restore puts back exactly what was removed. The two functions run as the table owner because
-- the app role may not delete from the append-only tables (audit logs, access codes, plan payments).

CREATE TABLE "deleted_organisations" (
  "id"          UUID PRIMARY KEY,
  "clinic_id"   UUID NOT NULL,
  "name"        TEXT NOT NULL,
  "reason"      TEXT NOT NULL,
  "counts"      JSONB NOT NULL,
  "snapshot"    JSONB NOT NULL,
  "deleted_by"  UUID,
  "deleted_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "restored_at" TIMESTAMP(3),
  "restored_by" UUID
);
CREATE INDEX "deleted_organisations_deleted_at_idx" ON "deleted_organisations" ("deleted_at");
-- The app reads the list but never the snapshot (patient and billing rows); only the functions below write it.
REVOKE ALL ON "deleted_organisations" FROM clinic_app;
GRANT SELECT ("id", "clinic_id", "name", "reason", "counts", "deleted_by", "deleted_at", "restored_at", "restored_by")
  ON "deleted_organisations" TO clinic_app;

-- Every table that holds an organisation's rows, parents first. Deleting runs it backwards.
CREATE OR REPLACE FUNCTION org_tables() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['clinics','access_codes','access_grants','ai_policy_events','doctors','patients','appointments',
    'audit_logs','branches','consents','contact_audit','contact_points','contact_reports','contact_verifications',
    'conversations','doctor_schedules','gateway_events','holidays','invoices','memberships','messages',
    'treatment_packages','patient_packages','package_sittings','patient_files','patient_links','payments','visits',
    'prescriptions','refunds','reminders','sessions','subscription_payments','support_access_grants',
    'support_tickets','waitlist_entries','waitlist_offers']
$$;

CREATE OR REPLACE FUNCTION admin_delete_organisation(p_clinic uuid, p_actor uuid, p_reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  tbls text[] := org_tables();
  t text; k text; rows jsonb; n bigint;
  snap jsonb := '{}'; cnt jsonb := '{}';
  c record;
  out_id uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  SELECT id, name, suspended_at INTO c FROM public.clinics WHERE id = p_clinic FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'organisation_not_found'; END IF;
  IF c.suspended_at IS NULL THEN RAISE EXCEPTION 'organisation_not_paused'; END IF;

  -- Children first. Each table's copy is taken from its own DELETE, so the snapshot is exactly
  -- what was removed, even if something else changes those rows while this runs.
  FOR i IN REVERSE array_length(tbls, 1) .. 1 LOOP
    t := tbls[i];
    k := CASE WHEN t = 'clinics' THEN 'id' ELSE 'clinic_id' END;
    EXECUTE format('WITH d AS (DELETE FROM public.%I WHERE %I = $1 RETURNING *) SELECT coalesce(jsonb_agg(to_jsonb(d)), ''[]'') FROM d', t, k)
      INTO rows USING p_clinic;
    snap := snap || jsonb_build_object(t, rows);
    IF jsonb_array_length(rows) > 0 THEN cnt := cnt || jsonb_build_object(t, jsonb_array_length(rows)); END IF;
  END LOOP;

  INSERT INTO public.deleted_organisations (id, clinic_id, name, reason, counts, snapshot, deleted_by)
  VALUES (out_id, p_clinic, c.name, p_reason, cnt, snap, p_actor);
  RETURN out_id;
END $$;

CREATE OR REPLACE FUNCTION admin_restore_organisation(p_id uuid, p_actor uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  d record; t text; rows jsonb;
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  SELECT * INTO d FROM public.deleted_organisations WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'deletion_not_found'; END IF;
  IF d.restored_at IS NOT NULL THEN RAISE EXCEPTION 'already_restored'; END IF;
  IF EXISTS (SELECT 1 FROM public.clinics WHERE id = d.clinic_id) THEN RAISE EXCEPTION 'already_restored'; END IF;
  FOREACH t IN ARRAY org_tables() LOOP
    -- Old sign-ins are not brought back. Accounts deleted since then: their staff roles are left
    -- out and their doctor profiles come back unlinked.
    CONTINUE WHEN t = 'sessions';
    rows := coalesce(d.snapshot -> t, '[]');
    IF t = 'memberships' THEN
      SELECT coalesce(jsonb_agg(e), '[]') INTO rows FROM jsonb_array_elements(rows) e
       WHERE EXISTS (SELECT 1 FROM public.users u WHERE u.id = (e ->> 'user_id')::uuid);
    ELSIF t = 'clinics' THEN
      -- A WhatsApp number another organisation took meanwhile stays with that organisation.
      SELECT coalesce(jsonb_agg(
               e || CASE WHEN EXISTS (SELECT 1 FROM public.clinics o WHERE o.whatsapp_number = e ->> 'whatsapp_number'
                                         OR o.whatsapp_phone_number_id = e ->> 'whatsapp_phone_number_id')
                         THEN '{"whatsapp_number": null, "whatsapp_phone_number_id": null}'::jsonb ELSE '{}'::jsonb END), '[]')
        INTO rows FROM jsonb_array_elements(rows) e;
    ELSIF t = 'doctors' THEN
      SELECT coalesce(jsonb_agg(CASE WHEN e ->> 'user_id' IS NULL OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = (e ->> 'user_id')::uuid)
                                     THEN e ELSE e || '{"user_id": null}' END), '[]') INTO rows FROM jsonb_array_elements(rows) e;
    END IF;
    EXECUTE format('INSERT INTO public.%I SELECT * FROM jsonb_populate_recordset(NULL::public.%I, $1)', t, t) USING rows;
  END LOOP;
  -- Codes are never brought back to life: the admin issues the organisation a new sign-in code.
  UPDATE public.access_codes SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'revoked'
   WHERE clinic_id = d.clinic_id AND revoked_at IS NULL;
  UPDATE public.deleted_organisations SET restored_at = CURRENT_TIMESTAMP, restored_by = p_actor WHERE id = p_id;
  RETURN d.clinic_id;
END $$;

REVOKE ALL ON FUNCTION admin_delete_organisation(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION admin_restore_organisation(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_delete_organisation(uuid, uuid, text) TO clinic_app;
GRANT EXECUTE ON FUNCTION admin_restore_organisation(uuid, uuid) TO clinic_app;
