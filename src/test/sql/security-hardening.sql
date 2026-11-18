-- Read-only acceptance assertions for Super Admin MFA and retention controls.
BEGIN;
SET TRANSACTION READ ONLY;

DO $$
DECLARE
  restricted_table text;
  retention_definition text;
BEGIN
  FOREACH restricted_table IN ARRAY ARRAY['platform_admin_recovery_codes','retention_settings','retention_runs'] LOOP
    IF has_table_privilege('anon', 'public.' || restricted_table, 'SELECT')
      OR has_table_privilege('authenticated', 'public.' || restricted_table, 'SELECT') THEN
      RAISE EXCEPTION 'Browser role can read server-only security table %', restricted_table;
    END IF;
    IF NOT has_table_privilege('service_role', 'public.' || restricted_table, 'SELECT') THEN
      RAISE EXCEPTION 'Server role cannot manage security table %', restricted_table;
    END IF;
  END LOOP;

  IF has_function_privilege('authenticated', 'public.run_workspace_retention(uuid,boolean,uuid)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.run_workspace_retention(uuid,boolean,uuid)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.run_approved_retention(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Browser role can execute privileged retention functions';
  END IF;

  retention_definition := pg_get_functiondef('public.run_workspace_retention(uuid,boolean,uuid)'::regprocedure);
  IF position('a.organization_id = _organization_id' IN retention_definition) = 0
    OR position('e.organization_id = _organization_id' IN retention_definition) = 0
    OR position('w.organization_id = _organization_id' IN retention_definition) = 0 THEN
    RAISE EXCEPTION 'Retention candidates are not consistently workspace scoped';
  END IF;
  IF position('DELETE FROM public.meta_consent_evidence' IN retention_definition) > 0
    OR position('DELETE FROM public.audit_logs' IN retention_definition) > 0 THEN
    RAISE EXCEPTION 'Protected records are included in automatic deletion';
  END IF;
  IF position('interval ''13 months''' IN retention_definition) = 0
    OR position('interval ''25 months''' IN retention_definition) = 0
    OR position('interval ''90 days''' IN retention_definition) = 0 THEN
    RAISE EXCEPTION 'Retention periods do not match the approved policy';
  END IF;
  IF position('NOT legal_hold_active' IN retention_definition) = 0
    OR position('NOT settings.automatic_deletion_enabled' IN retention_definition) = 0 THEN
    RAISE EXCEPTION 'Legal holds or explicit approval are not enforced';
  END IF;

  retention_definition := pg_get_functiondef('public.is_platform_admin()'::regprocedure);
  IF position('aal2' IN retention_definition) = 0 OR position('auth.mfa_factors' IN retention_definition) = 0 THEN
    RAISE EXCEPTION 'Platform administrator access does not enforce post-enrollment AAL2';
  END IF;
END;
$$;

ROLLBACK;
