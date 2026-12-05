-- Called only by the server with the Supabase secret key after portfolio_admin auth.
-- A PostgreSQL function runs atomically: any FK error rolls the whole deletion back.
create or replace function public.delete_lead_cascade(target_lead_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- Lock the target row so two delete requests cannot both proceed.
  perform 1 from public.leads where id = target_lead_id for update;
  if not found then return false; end if;

  -- Break the two circular lead pointers before deleting their targets.
  update public.leads
     set current_assessment_id = null, current_draft_id = null
   where id = target_lead_id;

  delete from public.outbound_messages where lead_id = target_lead_id;
  delete from public.approvals where lead_id = target_lead_id;
  delete from public.activity_events where lead_id = target_lead_id;
  delete from public.lead_requests where lead_id = target_lead_id;

  -- Earlier drafts and retry executions can point to rows in the same lead.
  update public.response_drafts set previous_draft_id = null where lead_id = target_lead_id;
  delete from public.response_drafts where lead_id = target_lead_id;
  delete from public.lead_assessments where lead_id = target_lead_id;
  update public.workflow_executions set root_execution_id = null where lead_id = target_lead_id;
  delete from public.workflow_executions where lead_id = target_lead_id;
  delete from public.leads where id = target_lead_id;
  return true;
end;
$$;

revoke all on function public.delete_lead_cascade(uuid) from public, anon, authenticated;
grant execute on function public.delete_lead_cascade(uuid) to service_role;
