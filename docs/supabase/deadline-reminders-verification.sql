-- Verification SQL for the deadline-reminder migration.
-- This file validates the original task-based v1 migration only. After applying
-- 20261216000000_brief_deadline_reminders.sql, use
-- brief-deadline-reminders-verification.sql for the current brief-based schema.
-- Catalog checks are read-only. The lease behavior test uses temporary
-- transaction-scoped records and rolls all changes back.

-- 1. Required Step 6 relations and RLS.
-- Expected: one explicit PASS row per relation. In particular, missing
-- namespaced tables are returned as FAIL rather than omitted.
with expected as (
  select *
  from (values
    ('profiles', null::text, true),
    ('briefs', null::text, true),
    ('briefready_tasks', 'BriefReady deadline-reminder tasks v1', true),
    ('briefready_reminder_preferences', 'BriefReady reminder preferences v1', true),
    ('briefready_deadline_reminders', 'BriefReady deadline reminders v1', true)
  ) as v(table_name, expected_marker, expected_rls)
)
select
  format('public.%I', e.table_name) as relation_name,
  e.table_name,
  c.relkind = 'r' as is_ordinary_table,
  c.relrowsecurity as rls_enabled,
  obj_description(c.oid, 'pg_class') as actual_marker,
  case
    when c.oid is null then 'FAIL (missing relation)'
    when c.relkind <> 'r' then 'FAIL (not an ordinary table)'
    when e.expected_marker is not null
      and obj_description(c.oid, 'pg_class') is distinct from e.expected_marker
      then 'FAIL (wrong migration marker)'
    when e.expected_rls and not c.relrowsecurity then 'FAIL (RLS disabled)'
    else 'PASS'
  end as status
from expected e
left join pg_namespace n on n.nspname = 'public'
left join pg_class c on c.relnamespace = n.oid and c.relname = e.table_name
order by e.table_name;

-- Step 6 ownership prerequisites.
-- Expected: every row is PASS. These are read-only checks of the documented
-- profiles -> auth.users and briefs -> profiles ownership relationships.
with expected as (
  select *
  from (values
    ('profiles', 'profiles_pkey', 'p', 'primarykeyid'),
    ('profiles', 'profiles_id_fkey', 'f', 'foreignkeyidreferencesauth.usersidondeletecascade'),
    ('briefs', 'briefs_pkey', 'p', 'primarykeyid'),
    ('briefs', 'briefs_user_id_fkey', 'f', 'foreignkeyuser_idreferencesprofilesidondeletecascade')
  ) as v(table_name, constraint_name, constraint_type, normalized_definition)
),
actual as (
  select
    c.relname as table_name,
    con.conname as constraint_name,
    con.contype::text as constraint_type,
    con.convalidated,
    regexp_replace(
      replace(lower(pg_get_constraintdef(con.oid, true)), 'public.', ''),
      '[()[:space:]]', '', 'g'
    ) as normalized_definition
  from pg_constraint con
  join pg_class c on c.oid = con.conrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname in ('profiles', 'briefs')
)
select
  e.table_name,
  e.constraint_name,
  a.normalized_definition,
  case
    when a.constraint_name is null then 'FAIL (missing)'
    when a.constraint_type is distinct from e.constraint_type then 'FAIL (wrong type)'
    when not a.convalidated then 'FAIL (not validated)'
    when a.normalized_definition is distinct from e.normalized_definition then 'FAIL (wrong definition)'
    else 'PASS'
  end as status
from expected e
left join actual a
  on a.table_name = e.table_name
 and a.constraint_name = e.constraint_name
order by e.table_name, e.constraint_name;

with expected as (
  select *
  from (values
    ('profiles', 'id', 'uuid', 'NO', null::text),
    ('briefs', 'id', 'uuid', 'NO', '^((public|extensions)\.)?gen_random_uuid\(\)$'),
    ('briefs', 'user_id', 'uuid', 'NO', null::text),
    ('briefs', 'title', 'text', 'NO', null::text),
    ('briefs', 'done', 'boolean', 'NO', '^false$'),
    ('briefs', 'deleted_at', 'timestamp with time zone', 'YES', null::text)
  ) as v(table_name, column_name, data_type, is_nullable, default_regex)
),
actual as (
  select table_name, column_name, data_type, is_nullable, column_default
  from information_schema.columns
  where table_schema = 'public'
)
select
  e.table_name,
  e.column_name,
  a.data_type,
  a.is_nullable,
  a.column_default,
  case
    when a.column_name is null then 'FAIL (missing)'
    when a.data_type is distinct from e.data_type then 'FAIL (wrong type)'
    when a.is_nullable is distinct from e.is_nullable then 'FAIL (wrong nullability)'
    when e.default_regex is null and a.column_default is not null then 'FAIL (unexpected default)'
    when e.default_regex is not null and coalesce(a.column_default, '') !~* e.default_regex then 'FAIL (wrong default)'
    else 'PASS'
  end as status
from expected e
left join actual a
  on a.table_name = e.table_name
 and a.column_name = e.column_name
order by e.table_name, e.column_name;

-- 2. Database constraints.
-- Expected: tasks = 6, preferences = 2, reminders = 8, total = 16; all
-- validated. Ownership rows enforce project/task/reminder consistency.
with expected as (
  select *
  from (values
    ('briefready_tasks', 'briefready_tasks_pkey', 'PRIMARY KEY',
     'primarykeyid'),
    ('briefready_tasks', 'briefready_tasks_title_check', 'CHECK',
     'checkchar_lengthbtrimtitle>=1andchar_lengthbtrimtitle<=200'),
    ('briefready_tasks', 'briefready_tasks_reminder_policy_check', 'CHECK',
     'checkreminder_policy=anyarray[''today_or_tomorrow_2h''::text,''other_24h''::text]'),
    ('briefready_tasks', 'briefready_tasks_user_id_fkey', 'FOREIGN KEY',
     'foreignkeyuser_idreferencesprofilesidondeletecascade'),
    ('briefready_tasks', 'briefready_tasks_project_owner_fk', 'FOREIGN KEY',
     'foreignkeyproject_id,user_idreferencesbriefsid,user_idondeletecascade'),
    ('briefready_tasks', 'briefready_tasks_id_project_owner_key', 'UNIQUE',
     'uniqueid,project_id,user_id'),
    ('briefready_reminder_preferences', 'briefready_reminder_preferences_pkey', 'PRIMARY KEY',
     'primarykeyuser_id'),
    ('briefready_reminder_preferences', 'briefready_reminder_preferences_user_id_fkey', 'FOREIGN KEY',
     'foreignkeyuser_idreferencesprofilesidondeletecascade'),
    ('briefready_deadline_reminders', 'briefready_deadline_reminders_pkey', 'PRIMARY KEY',
     'primarykeyid'),
    ('briefready_deadline_reminders', 'briefready_deadline_reminders_reminder_policy_check', 'CHECK',
     'checkreminder_policy=anyarray[''today_or_tomorrow_2h''::text,''other_24h''::text]'),
    ('briefready_deadline_reminders', 'briefready_deadline_reminders_status_check', 'CHECK',
     'checkstatus=anyarray[''scheduled''::text,''processing''::text,''sent''::text,''failed''::text,''cancelled''::text,''skipped''::text]'),
    ('briefready_deadline_reminders', 'briefready_deadline_reminders_email_delivery_status_check', 'CHECK',
     'checkemail_delivery_status=anyarray[''pending''::text,''sent''::text,''failed''::text,''skipped''::text,''cancelled''::text]'),
    ('briefready_deadline_reminders', 'briefready_deadline_reminders_attempt_count_check', 'CHECK',
     'checkattempt_count>=0'),
    ('briefready_deadline_reminders', 'briefready_reminders_task_project_user_fk', 'FOREIGN KEY',
     'foreignkeytask_id,project_id,user_idreferencesbriefready_tasksid,project_id,user_idondeletecascade'),
    ('briefready_deadline_reminders', 'briefready_reminders_project_user_fk', 'FOREIGN KEY',
     'foreignkeyproject_id,user_idreferencesbriefsid,user_idondeletecascade'),
    ('briefready_deadline_reminders', 'briefready_reminders_user_fk', 'FOREIGN KEY',
     'foreignkeyuser_idreferencesprofilesidondeletecascade')
  ) as v(table_name, constraint_name, constraint_type, normalized_definition)
),
actual as (
  select
    c.relname::text as table_name,
    con.conname::text as constraint_name,
    case con.contype
      when 'p' then 'PRIMARY KEY'
      when 'f' then 'FOREIGN KEY'
      when 'u' then 'UNIQUE'
      when 'c' then 'CHECK'
      else con.contype::text
    end as constraint_type,
    con.convalidated,
    pg_get_constraintdef(con.oid, true) as definition,
    regexp_replace(
      replace(lower(pg_get_constraintdef(con.oid, true)), 'public.', ''),
      '[()[:space:]]', '', 'g'
    ) as normalized_definition
  from pg_constraint con
  join pg_class c on c.oid = con.conrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relname in (
      'briefready_tasks',
      'briefready_reminder_preferences',
      'briefready_deadline_reminders'
    )
)
select
  e.table_name,
  e.constraint_name,
  a.definition,
  a.convalidated,
  case
    when a.constraint_name is null then 'FAIL (missing)'
    when a.constraint_type is distinct from e.constraint_type then 'FAIL (wrong type)'
    when not a.convalidated then 'FAIL (not validated)'
    when a.normalized_definition is distinct from e.normalized_definition then 'FAIL (wrong definition)'
    else 'PASS'
  end as status
from expected e
left join actual a
  on a.table_name = e.table_name
 and a.constraint_name = e.constraint_name
order by e.table_name, e.constraint_name;

select
  c.relname as table_name,
  count(con.oid) as constraint_count,
  case
    when count(con.oid) = case c.relname
      when 'briefready_tasks' then 6
      when 'briefready_reminder_preferences' then 2
      when 'briefready_deadline_reminders' then 8
    end then 'PASS'
    else 'FAIL (unexpected constraint count)'
  end as count_status,
  count(*) filter (where con.oid is not null and not con.convalidated) as unvalidated_constraints
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
left join pg_constraint con on con.conrelid = c.oid
where n.nspname = 'public'
  and c.relname in (
    'briefready_tasks',
    'briefready_reminder_preferences',
    'briefready_deadline_reminders'
  )
group by c.relname
order by c.relname;

select
  count(*) as total_constraints,
  case when count(*) = 16 then 'PASS' else 'FAIL (expected 16)' end as status
from pg_constraint con
join pg_class c on c.oid = con.conrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in (
    'briefready_tasks',
    'briefready_reminder_preferences',
    'briefready_deadline_reminders'
  );

-- Required reminder-table columns, types, nullability, and defaults.
-- Expected: every row is PASS. Preference defaults are disabled; lease fields
-- are nullable and are populated atomically by the claim function.
with expected as (
  select *
  from (values
    ('briefready_tasks', 'id', 'uuid', 'NO', '^((public|extensions)\.)?gen_random_uuid\(\)$'),
    ('briefready_tasks', 'project_id', 'uuid', 'NO', null::text),
    ('briefready_tasks', 'user_id', 'uuid', 'NO', null::text),
    ('briefready_tasks', 'title', 'text', 'NO', null::text),
    ('briefready_tasks', 'original_deadline', 'text', 'YES', null::text),
    ('briefready_tasks', 'deadline_at', 'timestamp with time zone', 'YES', null::text),
    ('briefready_tasks', 'timezone', 'text', 'YES', null::text),
    ('briefready_tasks', 'reminder_policy', 'text', 'YES', null::text),
    ('briefready_tasks', 'reminder_at', 'timestamp with time zone', 'YES', null::text),
    ('briefready_tasks', 'completed_at', 'timestamp with time zone', 'YES', null::text),
    ('briefready_tasks', 'deleted_at', 'timestamp with time zone', 'YES', null::text),
    ('briefready_tasks', 'created_at', 'timestamp with time zone', 'NO', '^now\(\)$'),
    ('briefready_tasks', 'updated_at', 'timestamp with time zone', 'NO', '^now\(\)$'),
    ('briefready_reminder_preferences', 'user_id', 'uuid', 'NO', null::text),
    ('briefready_reminder_preferences', 'email_reminders_enabled', 'boolean', 'NO', '^false$'),
    ('briefready_reminder_preferences', 'timezone', 'text', 'NO', '^''UTC''(::text)?$'),
    ('briefready_reminder_preferences', 'created_at', 'timestamp with time zone', 'NO', '^now\(\)$'),
    ('briefready_reminder_preferences', 'updated_at', 'timestamp with time zone', 'NO', '^now\(\)$'),
    ('briefready_deadline_reminders', 'id', 'uuid', 'NO', '^((public|extensions)\.)?gen_random_uuid\(\)$'),
    ('briefready_deadline_reminders', 'task_id', 'uuid', 'NO', null::text),
    ('briefready_deadline_reminders', 'project_id', 'uuid', 'NO', null::text),
    ('briefready_deadline_reminders', 'user_id', 'uuid', 'NO', null::text),
    ('briefready_deadline_reminders', 'original_deadline', 'text', 'NO', null::text),
    ('briefready_deadline_reminders', 'deadline_at', 'timestamp with time zone', 'NO', null::text),
    ('briefready_deadline_reminders', 'timezone', 'text', 'NO', null::text),
    ('briefready_deadline_reminders', 'reminder_at', 'timestamp with time zone', 'NO', null::text),
    ('briefready_deadline_reminders', 'reminder_policy', 'text', 'NO', null::text),
    ('briefready_deadline_reminders', 'status', 'text', 'NO', '^''scheduled''(::text)?$'),
    ('briefready_deadline_reminders', 'email_delivery_status', 'text', 'NO', '^''pending''(::text)?$'),
    ('briefready_deadline_reminders', 'attempt_count', 'integer', 'NO', '^0$'),
    ('briefready_deadline_reminders', 'last_attempted_at', 'timestamp with time zone', 'YES', null::text),
    ('briefready_deadline_reminders', 'processing_token', 'uuid', 'YES', null::text),
    ('briefready_deadline_reminders', 'processing_lease_until', 'timestamp with time zone', 'YES', null::text),
    ('briefready_deadline_reminders', 'sent_at', 'timestamp with time zone', 'YES', null::text),
    ('briefready_deadline_reminders', 'next_attempt_at', 'timestamp with time zone', 'YES', null::text),
    ('briefready_deadline_reminders', 'error_details', 'jsonb', 'YES', null::text),
    ('briefready_deadline_reminders', 'cancellation_reason', 'text', 'YES', null::text),
    ('briefready_deadline_reminders', 'created_at', 'timestamp with time zone', 'NO', '^now\(\)$'),
    ('briefready_deadline_reminders', 'updated_at', 'timestamp with time zone', 'NO', '^now\(\)$')
  ) as v(table_name, column_name, data_type, is_nullable, default_regex)
),
actual as (
  select table_name, column_name, data_type, is_nullable, column_default
  from information_schema.columns
  where table_schema = 'public'
)
select
  e.table_name,
  e.column_name,
  a.data_type,
  a.is_nullable,
  a.column_default,
  case
    when a.column_name is null then 'FAIL (missing)'
    when a.data_type is distinct from e.data_type then 'FAIL (wrong type)'
    when a.is_nullable is distinct from e.is_nullable then 'FAIL (wrong nullability)'
    when e.default_regex is null and a.column_default is not null then 'FAIL (unexpected default)'
    when e.default_regex is not null and coalesce(a.column_default, '') !~* e.default_regex then 'FAIL (wrong default)'
    else 'PASS'
  end as status
from expected e
left join actual a
  on a.table_name = e.table_name
 and a.column_name = e.column_name
order by e.table_name, e.column_name;

-- 3. Reminder indexes.
-- Expected: four rows, valid/ready. The partial unique index covers only active
-- reminder states, allowing a later replacement after cancellation or delivery.
with expected as (
  select * from (values
    ('briefs', 'briefready_briefs_id_user_uidx', true, '^CREATE UNIQUE INDEX briefready_briefs_id_user_uidx ON (public\.)?briefs USING btree \(id, user_id\)$'),
    ('briefready_tasks', 'briefready_tasks_owner_project_idx', false, '^CREATE INDEX briefready_tasks_owner_project_idx ON (public\.)?briefready_tasks USING btree \(user_id, project_id\)$'),
    ('briefready_deadline_reminders', 'briefready_reminders_due_idx', false, '^CREATE INDEX briefready_reminders_due_idx ON (public\.)?briefready_deadline_reminders USING btree \(status, reminder_at, next_attempt_at\)$'),
    ('briefready_deadline_reminders', 'briefready_reminders_one_active_per_task_uidx', true, '^CREATE UNIQUE INDEX briefready_reminders_one_active_per_task_uidx ON (public\.)?briefready_deadline_reminders USING btree \(task_id\) WHERE .*status.*scheduled.*processing.*failed.*$')
  ) as v(table_name, index_name, is_unique, definition_regex)
)
select
  e.table_name,
  e.index_name,
  idx.indisunique,
  idx.indisvalid,
  idx.indisready,
  pg_get_indexdef(i.oid) as definition,
  case
    when i.oid is null then 'FAIL (missing)'
    when idx.indisunique is distinct from e.is_unique then 'FAIL (wrong uniqueness)'
    when not idx.indisvalid or not idx.indisready then 'FAIL (invalid/not ready)'
    when pg_get_indexdef(i.oid) !~* e.definition_regex then 'FAIL (wrong definition)'
    else 'PASS'
  end as status
from expected e
left join pg_namespace n on n.nspname = 'public'
left join pg_class t on t.relnamespace = n.oid and t.relname = e.table_name
left join pg_class i on i.relnamespace = n.oid and i.relname = e.index_name
left join pg_index idx on idx.indexrelid = i.oid and idx.indrelid = t.oid
order by e.table_name, e.index_name;

-- 4. RLS policies.
-- Expected: actual_policy_count = expected_policy_count = 7; seven expected
-- rows are PASS and no unexpected policy rows appear. Counts are independent
-- scalar aggregates, not counts over a policy join.
with expected as (
  select *
  from (values
    ('briefready_tasks', 'briefready_tasks_select_own', 'SELECT', 'user_id = auth.uid()', null::text),
    ('briefready_tasks', 'briefready_tasks_insert_own', 'INSERT', null::text, 'user_id = auth.uid()'),
    ('briefready_tasks', 'briefready_tasks_update_own', 'UPDATE', 'user_id = auth.uid()', 'user_id = auth.uid()'),
    ('briefready_tasks', 'briefready_tasks_delete_own', 'DELETE', 'user_id = auth.uid()', null::text),
    ('briefready_reminder_preferences', 'briefready_preferences_select_own', 'SELECT', 'user_id = auth.uid()', null::text),
    ('briefready_reminder_preferences', 'briefready_preferences_update_own', 'UPDATE', 'user_id = auth.uid()', 'user_id = auth.uid()'),
    ('briefready_deadline_reminders', 'briefready_reminders_select_own', 'SELECT', 'user_id = auth.uid()', null::text)
  ) as v(tablename, policyname, cmd, qual, with_check)
),
actual as (
  select tablename, policyname, cmd, roles, permissive, qual, with_check
  from pg_policies
  where schemaname = 'public'
    and tablename in (
      'briefready_tasks',
      'briefready_reminder_preferences',
      'briefready_deadline_reminders'
    )
),
policy_checks as (
  select
    e.tablename,
    e.policyname,
    case
      when a.policyname is null then 'FAIL (missing expected policy)'
      when a.cmd is distinct from e.cmd then 'FAIL (wrong command)'
      when a.roles is distinct from array['authenticated']::name[] then 'FAIL (wrong roles)'
      when a.permissive is distinct from 'PERMISSIVE' then 'FAIL (wrong policy mode)'
      when regexp_replace(lower(coalesce(a.qual, '')), '[()[:space:]]', '', 'g')
             is distinct from coalesce(regexp_replace(lower(e.qual), '[()[:space:]]', '', 'g'), '')
        then 'FAIL (wrong USING expression)'
      when regexp_replace(lower(coalesce(a.with_check, '')), '[()[:space:]]', '', 'g')
             is distinct from coalesce(regexp_replace(lower(e.with_check), '[()[:space:]]', '', 'g'), '')
        then 'FAIL (wrong WITH CHECK expression)'
      else 'PASS'
    end as status
  from expected e
  left join actual a
    on a.tablename = e.tablename and a.policyname = e.policyname

  union all

  select a.tablename, a.policyname, 'FAIL (unexpected policy)'
  from actual a
  where not exists (
    select 1 from expected e
    where e.tablename = a.tablename and e.policyname = a.policyname
  )
),
counts as (
  select
    (select count(*) from actual) as actual_policy_count,
    (select count(*) from expected) as expected_policy_count
)
select
  counts.actual_policy_count,
  counts.expected_policy_count,
  case when counts.expected_policy_count = 7 then 'PASS' else 'FAIL (expected list is not seven)' end
    as expected_count_status,
  case when counts.actual_policy_count = 7 then 'PASS' else 'FAIL (actual count is not seven)' end
    as actual_count_status,
  checks.tablename,
  checks.policyname,
  checks.status
from policy_checks checks
cross join counts
order by checks.tablename, checks.policyname;

-- 5. Triggers.
-- Expected: six rows, each PASS. Timing/event are also checked separately from
-- tgtype; enabled state O (origin) and A (always) are accepted.
with expected as (
  select *
  from (values
    ('profiles', 'trg_briefready_create_reminder_preference', 'briefready_ensure_reminder_preference', 5::smallint, 'AFTER', 'INSERT'),
    ('briefready_tasks', 'trg_briefready_touch_task_updated_at', 'briefready_touch_deadline_record_updated_at', 19::smallint, 'BEFORE', 'UPDATE'),
    ('briefready_tasks', 'trg_briefready_cancel_task_reminders', 'briefready_cancel_task_reminders', 17::smallint, 'AFTER', 'UPDATE'),
    ('briefready_reminder_preferences', 'trg_briefready_touch_preferences_updated_at', 'briefready_touch_deadline_record_updated_at', 19::smallint, 'BEFORE', 'UPDATE'),
    ('briefready_deadline_reminders', 'trg_briefready_touch_reminder_updated_at', 'briefready_touch_deadline_record_updated_at', 19::smallint, 'BEFORE', 'UPDATE'),
    ('briefs', 'trg_briefready_cancel_project_reminders', 'briefready_cancel_project_reminders', 17::smallint, 'AFTER', 'UPDATE')
  ) as v(table_name, trigger_name, function_name, expected_type, expected_timing, expected_event)
)
select
  e.table_name as expected_table,
  c.relname as actual_table,
  e.trigger_name,
  e.expected_timing,
  case
    when t.tgtype is null then null
    when (t.tgtype::integer & 2) = 2 then 'BEFORE'
    else 'AFTER'
  end as actual_timing,
  e.expected_event,
  case
    when t.tgtype is null then null
    when (t.tgtype::integer & 4) = 4 then 'INSERT'
    when (t.tgtype::integer & 8) = 8 then 'DELETE'
    when (t.tgtype::integer & 16) = 16 then 'UPDATE'
    when (t.tgtype::integer & 32) = 32 then 'TRUNCATE'
    else 'UNKNOWN'
  end as actual_event,
  e.function_name as expected_function,
  pn.nspname || '.' || p.proname || '(' ||
    pg_get_function_identity_arguments(p.oid) || ')' as actual_function,
  t.tgenabled as enabled_state,
  case
    when t.oid is null then 'FAIL (missing)'
    when t.tgtype is distinct from e.expected_type then 'FAIL (wrong timing/event)'
    when c.relname is distinct from e.table_name then 'FAIL (wrong table)'
    when p.proname is distinct from e.function_name or pn.nspname is distinct from 'public'
      then 'FAIL (wrong function)'
    when t.tgenabled not in ('O', 'A') then 'FAIL (disabled)'
    else 'PASS'
  end as status
from expected e
left join pg_namespace n on n.nspname = 'public'
left join pg_class c on c.relnamespace = n.oid and c.relname = e.table_name
left join pg_trigger t
  on t.tgrelid = c.oid
 and t.tgname = e.trigger_name
 and not t.tgisinternal
left join pg_proc p on p.oid = t.tgfoid
left join pg_namespace pn on pn.oid = p.pronamespace
order by e.table_name, e.trigger_name;

-- 6. Claim function permissions.
-- Expected: trigger functions have no client EXECUTE grants; claim and lease
-- functions have EXECUTE only for service_role.
with expected as (
  select * from (values
    ('briefready_ensure_reminder_preference()', array[]::text[]),
    ('briefready_touch_deadline_record_updated_at()', array[]::text[]),
    ('briefready_cancel_task_reminders()', array[]::text[]),
    ('briefready_cancel_project_reminders()', array[]::text[]),
    ('briefready_claim_due_reminders(p_limit integer)', array['service_role']::text[]),
    ('briefready_renew_reminder_lease(p_reminder_id uuid, p_processing_token uuid)', array['service_role']::text[])
  ) as v(signature, expected_grantees)
),
actual as (
  select
    p.oid,
    (p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')')::text as signature,
    coalesce(
      (
        select array_agg(grantee order by grantee)
        from (
          select distinct
            case when acl.grantee = 0 then 'PUBLIC'::text else r.rolname::text end as grantee
          from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
          left join pg_roles r on r.oid = acl.grantee
          where acl.privilege_type = 'EXECUTE'
            and (acl.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role'))
        ) grants
      ),
      '{}'::text[]
    ) as execute_grantees
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname in (
      'briefready_ensure_reminder_preference',
      'briefready_touch_deadline_record_updated_at',
      'briefready_cancel_task_reminders',
      'briefready_cancel_project_reminders',
      'briefready_claim_due_reminders',
      'briefready_renew_reminder_lease'
    )
)
select
  e.signature,
  a.execute_grantees,
  case
    when a.oid is null then 'FAIL (missing)'
    when a.execute_grantees is distinct from e.expected_grantees then 'FAIL (unexpected grants)'
    else 'PASS'
  end as status
from expected e
left join actual a on a.signature = e.signature
order by e.signature;

-- 7. Processing lease behavior (rollback-only integration test).
-- This test inserts only a temporary task/reminder and rolls back all changes.
-- It obtains NOWAIT locks on the participating tables so eligibility cannot
-- change and the global claim function cannot touch real reminders; the
-- 1-second lock timeout avoids waiting on workers. If a lock is busy or real
-- reminders are claimable now or within one minute, it reports NOT TESTED
-- without changing reminders.
-- A PASS describes execution under current_user. Run as service_role for a
-- service-role integration result; section 6 separately verifies catalog ACLs.
begin;
create temporary table briefready_lease_verification_results (
  check_name text not null,
  status text not null,
  details text
) on commit drop;

do $$
declare
  v_user_id uuid;
  v_project_id uuid;
  v_task_id uuid;
  v_reminder_id uuid;
  v_old_token uuid;
  v_new_token uuid;
  v_last_attempted_before timestamptz;
  v_lease_before timestamptz;
  v_lease_after timestamptz;
  v_claimed record;
  v_state record;
  v_claim_count integer;
begin
  if to_regclass('public.profiles') is null
     or to_regclass('public.briefs') is null
     or to_regclass('public.briefready_tasks') is null
     or to_regclass('public.briefready_reminder_preferences') is null
     or to_regclass('public.briefready_deadline_reminders') is null
     or to_regprocedure('public.briefready_claim_due_reminders(integer)') is null
     or to_regprocedure('public.briefready_renew_reminder_lease(uuid,uuid)') is null then
    insert into briefready_lease_verification_results
    values (
      'processing lease behavior',
      'NOT TESTED',
      'Required tables or functions are missing; see the catalog checks above.'
    );
  elsif not has_function_privilege(
       current_user, 'public.briefready_claim_due_reminders(integer)', 'EXECUTE'
     )
     or not has_function_privilege(
       current_user, 'public.briefready_renew_reminder_lease(uuid,uuid)', 'EXECUTE'
     ) then
    insert into briefready_lease_verification_results
    values (
      'processing lease behavior',
      'NOT TESTED',
      format('Current role %I cannot execute the service-role functions; use a service-role integration test. Catalog ACL results are reported separately.', current_user)
    );
  else
    begin
      perform set_config('lock_timeout', '1s', true);
      lock table public.profiles
        in share row exclusive mode nowait;
      lock table public.briefs
        in share row exclusive mode nowait;
      lock table public.briefready_tasks
        in share row exclusive mode nowait;
      lock table public.briefready_reminder_preferences
        in share row exclusive mode nowait;
      lock table public.briefready_deadline_reminders
        in share row exclusive mode nowait;

      select p.id, b.id
        into v_user_id, v_project_id
      from public.profiles p
      join public.briefs b on b.user_id = p.id
      where b.done = false and b.deleted_at is null
      order by b.id
      limit 1;

      if not found then
        insert into briefready_lease_verification_results
        values (
          'processing lease behavior',
          'NOT TESTED',
          'No profile with an active brief is available for isolated test rows.'
        );
      else
        insert into public.briefready_reminder_preferences (user_id, email_reminders_enabled)
        values (v_user_id, true)
        on conflict (user_id)
        do update set email_reminders_enabled = true;

        if exists (
          select 1
          from public.briefready_deadline_reminders r
          join public.briefready_tasks t
            on (t.id, t.project_id, t.user_id) = (r.task_id, r.project_id, r.user_id)
          join public.briefs b
            on (b.id, b.user_id) = (r.project_id, r.user_id)
          left join public.briefready_reminder_preferences pref
            on pref.user_id = r.user_id
          where (
              (r.status = 'scheduled' and r.reminder_at <= clock_timestamp() + interval '1 minute')
              or (
                r.status = 'failed'
                and r.next_attempt_at is not null
                and r.next_attempt_at <= clock_timestamp() + interval '1 minute'
              )
              or (
                r.status = 'processing'
                and (
                  (r.processing_lease_until is not null
                   and r.processing_lease_until <= clock_timestamp() + interval '1 minute')
                  or (
                    r.processing_lease_until is null
                    and coalesce(r.last_attempted_at, r.updated_at, r.created_at)
                          <= clock_timestamp() - interval '14 minutes'
                  )
                )
              )
            )
            and t.completed_at is null
            and t.deleted_at is null
            and b.done = false
            and b.deleted_at is null
            and coalesce(pref.email_reminders_enabled, false)
        ) then
          insert into briefready_lease_verification_results
          values (
            'processing lease behavior',
            'NOT TESTED',
            'A real reminder is claimable now or within one minute; test stopped before creating or claiming test records.'
          );
        else
          insert into public.briefready_tasks (project_id, user_id, title)
          values (v_project_id, v_user_id, 'Deadline lease verification')
          returning id into v_task_id;

          insert into public.briefready_deadline_reminders (
            task_id, project_id, user_id, original_deadline, deadline_at,
            timezone, reminder_at, reminder_policy
          )
          values (
            v_task_id, v_project_id, v_user_id, 'lease verification',
            clock_timestamp() + interval '1 day', 'UTC',
            clock_timestamp() - interval '1 second', 'other_24h'
          )
          returning id into v_reminder_id;

          select claimed.* into v_claimed
          from public.briefready_claim_due_reminders(1) claimed
          where claimed.id = v_reminder_id;
          if not found
             or v_claimed.status is distinct from 'processing'
             or v_claimed.email_delivery_status is distinct from 'pending'
             or v_claimed.attempt_count is distinct from 1
             or v_claimed.processing_token is null
             or v_claimed.last_attempted_at is null
             or v_claimed.processing_lease_until is null
             or v_claimed.processing_lease_until <= clock_timestamp() then
            raise exception 'Initial due scheduled reminder claim did not set processing status, token, lease, timestamps, and attempt count correctly.';
          end if;
          v_old_token := v_claimed.processing_token;
          insert into briefready_lease_verification_results
          values (
            'due scheduled reminder claim',
            'PASS',
            format('Claimed as processing with attempt_count=1, token and future lease; invoked as %I.', current_user)
          );

          select count(*) into v_claim_count
          from public.briefready_claim_due_reminders(20) claimed;
          select * into v_state
          from public.briefready_deadline_reminders
          where id = v_reminder_id;
          if v_claim_count <> 0
             or v_state.status is distinct from 'processing'
             or v_state.attempt_count is distinct from 1
             or v_state.processing_token is distinct from v_old_token
             or v_state.processing_lease_until is null
             or v_state.processing_lease_until <= clock_timestamp() then
            raise exception 'A valid unexpired lease was claimed again or changed unexpectedly.';
          end if;
          insert into briefready_lease_verification_results
          values (
            'unexpired lease is not claimed twice',
            'PASS',
            'A second claim returned no row for the reminder; status, token, and attempt count were unchanged.'
          );

          v_last_attempted_before := v_state.last_attempted_at;
          update public.briefready_deadline_reminders
             set processing_lease_until = clock_timestamp() - interval '1 second'
           where id = v_reminder_id;
          perform pg_sleep(0.01);

          select claimed.* into v_claimed
          from public.briefready_claim_due_reminders(1) claimed
          where claimed.id = v_reminder_id;
          if not found
             or v_claimed.status is distinct from 'processing'
             or v_claimed.attempt_count is distinct from 2
             or v_claimed.processing_token is null
             or v_claimed.processing_token is not distinct from v_old_token
             or v_claimed.processing_lease_until is null
             or v_claimed.processing_lease_until <= clock_timestamp()
             or v_claimed.last_attempted_at is null
             or v_claimed.last_attempted_at <= v_last_attempted_before then
            raise exception 'Expired processing reminder was not reclaimed with a new token, lease, attempt, and timestamp.';
          end if;
          v_new_token := v_claimed.processing_token;
          v_lease_before := v_claimed.processing_lease_until;
          insert into briefready_lease_verification_results
          values (
            'expired lease is reclaimed',
            'PASS',
            'Reclaim assigned a new token and future lease, incremented attempt_count to 2, and advanced last_attempted_at.'
          );

          if public.briefready_renew_reminder_lease(v_reminder_id, v_old_token) then
            raise exception 'The previous processing token renewed a reclaimed reminder.';
          end if;
          insert into briefready_lease_verification_results
          values (
            'previous token is fenced',
            'PASS',
            'The expired worker token could not renew the reclaimed reminder.'
          );

          perform pg_sleep(0.01);
          if not public.briefready_renew_reminder_lease(v_reminder_id, v_new_token) then
            raise exception 'The current token could not renew its unexpired lease.';
          end if;
          select processing_lease_until into v_lease_after
          from public.briefready_deadline_reminders
          where id = v_reminder_id;
          if v_lease_after is null
             or v_lease_before is null
             or v_lease_after <= v_lease_before
             or v_lease_after <= clock_timestamp() then
            raise exception 'Current-token renewal did not extend the future lease.';
          end if;
          select * into v_state
          from public.briefready_deadline_reminders
          where id = v_reminder_id;
          if v_state.status is distinct from 'processing'
             or v_state.attempt_count is distinct from 2
             or v_state.processing_token is distinct from v_new_token then
            raise exception 'Lease renewal changed reminder status, attempt count, or processing token.';
          end if;
          insert into briefready_lease_verification_results
          values (
            'current token renews lease',
            'PASS',
            'The current token extended its unexpired lease.'
          );
        end if;
      end if;
    exception
      when lock_not_available then
        insert into briefready_lease_verification_results
        values (
          'processing lease behavior',
          'NOT TESTED',
          'A required table lock is busy; NOWAIT failed, so no test records or claims were attempted.'
        );
      when insufficient_privilege then
        insert into briefready_lease_verification_results
        values (
          'processing lease behavior',
          'NOT TESTED',
          format('Current role %I cannot safely lock all test tables; use an authorized service-role integration environment.', current_user)
        );
      when others then
        insert into briefready_lease_verification_results
        values (
          'processing lease behavior',
          'FAIL',
          format('Test aborted under role %I: %s (%s)', current_user, sqlerrm, sqlstate)
        );
    end;
  end if;
end;
$$;

select check_name, status, details
from briefready_lease_verification_results
order by check_name;
rollback;

-- 8. Existing profile preference backfill.
-- Expected: missing_preferences = 0; preference_rows = profile_rows. The
-- migration uses ON CONFLICT DO NOTHING so existing preference choices remain.
select
  (select count(*) from public.profiles) as profile_rows,
  (select count(*) from public.briefready_reminder_preferences) as preference_rows,
  (
    select count(*)
    from public.profiles p
    left join public.briefready_reminder_preferences pref on pref.user_id = p.id
    where pref.user_id is null
  ) as missing_preferences,
  (
    select column_default = 'false'
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'briefready_reminder_preferences'
      and column_name = 'email_reminders_enabled'
  ) as email_preference_default_disabled;

-- 9. Check whether pg_cron exists.
-- If this returns one row, run the following query separately. If it returns
-- zero rows, skip the cron.job query below.
select extname, extversion
from pg_extension
where extname = 'pg_cron';

-- Run only when pg_cron is installed. Expected when Step 11 is deployed:
-- exactly one active briefready_purge_expired_trash job at 03:00 UTC.
-- Compare with the pre-migration snapshot; this migration does not change it
-- or create any cron job.
select jobname, schedule, command, active
from cron.job
where jobname = 'briefready_purge_expired_trash';
