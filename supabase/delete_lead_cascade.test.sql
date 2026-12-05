-- Run against a disposable local database after the schema and deletion migration.
-- The surrounding transaction ensures these fixture rows are never retained.
begin;
do $$
declare
  target_id uuid;
  other_id uuid;
  execution_id uuid;
  assessment_id uuid;
  draft_id uuid;
  approval_id uuid;
  gmail_count bigint;
begin
  select count(*) into gmail_count from public.gmail_integrations;
  assert not has_function_privilege('anon', 'public.delete_lead_cascade(uuid)', 'EXECUTE'), 'Anonymous role can execute deletion';
  assert not has_function_privilege('authenticated', 'public.delete_lead_cascade(uuid)', 'EXECUTE'), 'Client role can execute deletion';
  assert has_function_privilege('service_role', 'public.delete_lead_cascade(uuid)', 'EXECUTE'), 'Server role cannot execute deletion';

  insert into public.leads (name, email, requested_service, budget, timeline, description)
  values ('Delete test', 'delete@example.test', 'shopify', '$5,000', '4 weeks', 'A sufficiently detailed temporary test project')
  returning id into target_id;
  insert into public.leads (name, email, requested_service, budget, timeline, description)
  values ('Keep test', 'keep@example.test', 'wordpress', '$5,000', '4 weeks', 'Another sufficiently detailed temporary project')
  returning id into other_id;

  insert into public.lead_requests (lead_id, idempotency_key, payload_hash)
  values (target_id, 'delete-test-' || target_id::text, 'fixture');
  insert into public.workflow_executions (lead_id, workflow_name, idempotency_key)
  values (target_id, 'analysis', 'delete-exec-' || target_id::text)
  returning id into execution_id;
  insert into public.lead_assessments (lead_id, execution_id, version, classification, priority, detected_service, summary, raw_structured_output)
  values (target_id, execution_id, 1, 'qualified', 'medium', 'shopify', 'Test assessment', '{}')
  returning id into assessment_id;
  insert into public.response_drafts (lead_id, assessment_id, version, subject, body, authored_by)
  values (target_id, assessment_id, 1, 'Test subject', 'A draft body long enough for the constraint', 'ai')
  returning id into draft_id;
  update public.leads set current_assessment_id = assessment_id, current_draft_id = draft_id where id = target_id;
  insert into public.approvals (lead_id, draft_id, draft_version, decision, decided_by_label)
  values (target_id, draft_id, 1, 'approved', 'Test admin')
  returning id into approval_id;
  insert into public.outbound_messages (lead_id, draft_id, approval_id, idempotency_key, recipient_email, subject, body)
  values (target_id, draft_id, approval_id, 'delete-send-' || target_id::text, 'delete@example.test', 'Test subject', 'A draft body long enough for the constraint');
  insert into public.activity_events (lead_id, execution_id, event_type, title)
  values (target_id, execution_id, 'fixture.created', 'Fixture');

  assert public.delete_lead_cascade(target_id), 'Target was not deleted';
  assert not exists (select 1 from public.leads where id = target_id), 'Lead remains';
  assert not exists (select 1 from public.lead_requests where lead_id = target_id), 'Request remains';
  assert not exists (select 1 from public.workflow_executions where lead_id = target_id), 'Execution remains';
  assert not exists (select 1 from public.lead_assessments where lead_id = target_id), 'Assessment remains';
  assert not exists (select 1 from public.response_drafts where lead_id = target_id), 'Draft remains';
  assert not exists (select 1 from public.approvals where lead_id = target_id), 'Approval remains';
  assert not exists (select 1 from public.outbound_messages where lead_id = target_id), 'Outbound record remains';
  assert not exists (select 1 from public.activity_events where lead_id = target_id), 'Activity remains';
  assert exists (select 1 from public.leads where id = other_id), 'Other lead was affected';
  assert (select count(*) from public.gmail_integrations) = gmail_count, 'Gmail integration was affected';
end;
$$;
rollback;
