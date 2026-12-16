-- Read-only checks for the brief-derived email reminder migration.

select
  column_name,
  data_type,
  column_default,
  case
    when column_name is null then 'FAIL (missing)'
    when data_type <> 'text' then 'FAIL (wrong type)'
    when column_default is distinct from '''auto''::text' then 'FAIL (wrong default)'
    else 'PASS'
  end as status
from information_schema.columns
where table_schema = 'public'
  and table_name = 'briefready_reminder_preferences'
  and column_name = 'default_timing';

select
  c.relname as table_name,
  c.relrowsecurity as rls_enabled,
  case
    when c.oid is null then 'FAIL (missing table)'
    when not c.relrowsecurity then 'FAIL (RLS disabled)'
    else 'PASS'
  end as status
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname = 'briefready_brief_deadline_reminders';

select
  policyname,
  cmd,
  qual,
  case
    when policyname is null then 'FAIL (missing select policy)'
    when cmd <> 'SELECT' then 'FAIL (wrong command)'
    else 'PASS'
  end as status
from pg_policies
where schemaname = 'public'
  and tablename = 'briefready_brief_deadline_reminders'
  and policyname = 'briefready_brief_reminders_select_own';

select
  to_regclass('public.briefready_brief_reminders_due_idx') is not null as due_index_exists,
  to_regclass('public.briefready_brief_reminders_one_active_per_brief_uidx') is not null as one_active_index_exists,
  to_regprocedure('public.briefready_claim_due_brief_reminders(integer)') is not null as claim_function_exists,
  to_regprocedure('public.briefready_renew_brief_reminder_lease(uuid,uuid)') is not null as renew_function_exists,
  to_regprocedure('public.briefready_cancel_brief_deadline_reminders()') is not null as cancellation_trigger_function_exists;

select
  has_function_privilege('authenticated', 'public.briefready_claim_due_brief_reminders(integer)', 'EXECUTE') as authenticated_can_claim,
  has_function_privilege('service_role', 'public.briefready_claim_due_brief_reminders(integer)', 'EXECUTE') as service_role_can_claim,
  has_function_privilege('authenticated', 'public.briefready_renew_brief_reminder_lease(uuid,uuid)', 'EXECUTE') as authenticated_can_renew,
  has_function_privilege('service_role', 'public.briefready_renew_brief_reminder_lease(uuid,uuid)', 'EXECUTE') as service_role_can_renew;

select
  tgname as trigger_name,
  pg_get_triggerdef(oid, true) as definition
from pg_trigger
where tgrelid = 'public.briefs'::regclass
  and tgname = 'briefready_cancel_brief_deadline_reminders'
  and not tgisinternal;
