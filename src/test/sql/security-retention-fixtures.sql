-- Transactional acceptance fixture: every inserted fixture and retention run rolls back.
BEGIN;

DO $$
DECLARE
  org_a uuid := '11111111-1111-4111-8111-111111111111';
  org_b uuid := '22222222-2222-4222-8222-222222222222';
  lead_a uuid := '33333333-3333-4333-8333-333333333333';
  consent_a uuid := '44444444-4444-4444-8444-444444444444';
  event_old uuid := '55555555-5555-4555-8555-555555555555';
  event_active uuid := '66666666-6666-4666-8666-666666666666';
  attempt_old uuid := '77777777-7777-4777-8777-777777777777';
  webhook_old uuid := '88888888-8888-4888-8888-888888888888';
  webhook_active uuid := '99999999-9999-4999-8999-999999999999';
  webhook_b uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  actor uuid := 'e0c11b57-1d2f-4d92-b34f-da6f96b20ed6';
  result jsonb;
BEGIN
  INSERT INTO public.organizations(id, name) VALUES (org_a, 'Retention rollback test A'), (org_b, 'Retention rollback test B');
  INSERT INTO public.leads(id, organization_id, full_name, source, lead_created_at, status, quality)
    VALUES (lead_a, org_a, 'Rollback test lead', 'Manual', now(), 'New Lead', 'Warm');
  INSERT INTO public.meta_consent_evidence(id, organization_id, lead_id, advertising_accepted, matching_accepted, notice_version, evidence_reference, region, consent_source)
    VALUES (consent_a, org_a, lead_a, false, false, 'test-v1', 'rollback-fixture', 'test', 'rollback_fixture');
  INSERT INTO public.meta_conversion_events(id, organization_id, lead_id, consent_id, event_name, outcome_reference, occurred_at, action_source, status, created_at)
    VALUES
      (event_old, org_a, lead_a, consent_a, 'QualifiedLead', 'rollback-old', now() - interval '26 months', 'system_generated', 'blocked', now() - interval '26 months'),
      (event_active, org_a, lead_a, consent_a, 'QualifiedLead', 'rollback-active', now() - interval '26 months', 'system_generated', 'pending', now() - interval '26 months');
  INSERT INTO public.meta_conversion_delivery_attempts(id, event_id, organization_id, attempt_number, status, started_at)
    VALUES (attempt_old, event_old, org_a, 1, 'blocked', now() - interval '14 months');
  INSERT INTO public.meta_webhook_events(id, organization_id, leadgen_id, page_id, form_id, payload, processing_status, received_at)
    VALUES
      (webhook_old, org_a, 'rollback-old-a', 'page', 'form', '{}'::jsonb, 'succeeded', now() - interval '100 days'),
      (webhook_active, org_a, 'rollback-active-a', 'page', 'form', '{}'::jsonb, 'pending', now() - interval '100 days'),
      (webhook_b, org_b, 'rollback-old-b', 'page', 'form', '{}'::jsonb, 'succeeded', now() - interval '100 days');

  INSERT INTO public.retention_settings(organization_id, legal_hold, legal_hold_reason)
    VALUES (org_a, true, 'Rollback legal-hold test');
  result := public.run_workspace_retention(org_a, false, actor);
  IF result->'candidateCounts' <> '{"deliveryHistory":0,"conversionEvents":0,"incomingMetaData":0}'::jsonb THEN
    RAISE EXCEPTION 'Legal hold did not exclude every candidate: %', result;
  END IF;

  UPDATE public.retention_settings SET legal_hold = false, legal_hold_reason = NULL WHERE organization_id = org_a;
  result := public.run_workspace_retention(org_a, false, actor);
  IF result->'candidateCounts' <> '{"deliveryHistory":1,"conversionEvents":1,"incomingMetaData":1}'::jsonb THEN
    RAISE EXCEPTION 'Dry-run retention calculations are incorrect: %', result;
  END IF;
  IF result->'deletedCounts' <> '{"deliveryHistory":0,"conversionEvents":0,"incomingMetaData":0}'::jsonb THEN
    RAISE EXCEPTION 'Dry run reported deleted records: %', result;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.meta_conversion_events WHERE id = event_old)
    OR NOT EXISTS (SELECT 1 FROM public.meta_webhook_events WHERE id = webhook_old) THEN
    RAISE EXCEPTION 'Dry run deleted qualifying records';
  END IF;

  UPDATE public.retention_settings SET automatic_deletion_enabled = true, approved_by = actor, approved_at = now() WHERE organization_id = org_a;
  result := public.run_workspace_retention(org_a, true, actor);
  IF result->'deletedCounts' <> '{"deliveryHistory":1,"conversionEvents":1,"incomingMetaData":1}'::jsonb THEN
    RAISE EXCEPTION 'Approved deletion counts are incorrect: %', result;
  END IF;
  IF EXISTS (SELECT 1 FROM public.meta_conversion_delivery_attempts WHERE id = attempt_old)
    OR EXISTS (SELECT 1 FROM public.meta_conversion_events WHERE id = event_old)
    OR EXISTS (SELECT 1 FROM public.meta_webhook_events WHERE id = webhook_old) THEN
    RAISE EXCEPTION 'Qualifying records were not deleted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.meta_conversion_events WHERE id = event_active)
    OR NOT EXISTS (SELECT 1 FROM public.meta_webhook_events WHERE id = webhook_active) THEN
    RAISE EXCEPTION 'Active records were not preserved';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.meta_webhook_events WHERE id = webhook_b) THEN
    RAISE EXCEPTION 'Another workspace record was deleted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.meta_consent_evidence WHERE id = consent_a) THEN
    RAISE EXCEPTION 'Consent evidence was deleted';
  END IF;
  IF (SELECT count(*) FROM public.audit_logs WHERE organization_id = org_a AND action = 'retention_deleted') <> 1 THEN
    RAISE EXCEPTION 'Deletion audit count is incorrect';
  END IF;
END;
$$;

ROLLBACK;
