-- BriefReady deadline-reminder schema (additive; requires verified Step 6 schema).
--
-- BriefReady projects are existing public.briefs rows. This migration adds
-- namespaced task, preference, and reminder tables; it does not create generic
-- public.projects/tasks tables, modify profiles/briefs, or change any cron job.
--
-- Preconditions:
--   1. Review and apply docs/supabase/step-6-schema.sql first.
--   2. Run its read-only preflight and confirm public.profiles/public.briefs,
--      their ownership constraints, and RLS match the documented schema.
--   3. This migration does not depend on Step 11, and never modifies its
--      trash-cleanup function, trigger, index, or pg_cron job.
--
-- Run as a reviewed, single transaction. Do not execute until the live
-- project's schema has been inspected and this migration approved.

begin;

-- Fail before DDL if Step 6's owning tables/RLS are absent or incompatible.
do $$
begin
  if to_regclass('public.profiles') is null or to_regclass('public.briefs') is null then
    raise exception 'Deadline reminders require public.profiles and public.briefs from the reviewed Step 6 schema.';
  end if;
  if not exists (
    select 1 from pg_class c
    where c.oid = 'public.profiles'::regclass
      and c.relkind = 'r'
      and c.relrowsecurity
  ) or not exists (
    select 1 from pg_class c
    where c.oid = 'public.briefs'::regclass
      and c.relkind = 'r'
      and c.relrowsecurity
  ) then
    raise exception 'Step 6 public.profiles and public.briefs must be ordinary tables with RLS enabled.';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name = 'id' and data_type = 'uuid'
      and is_nullable = 'NO' and column_default is null
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'briefs'
      and column_name = 'id' and data_type = 'uuid' and is_nullable = 'NO'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'briefs'
      and column_name = 'user_id' and data_type = 'uuid'
      and is_nullable = 'NO' and column_default is null
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'briefs'
      and column_name = 'title' and data_type = 'text'
      and is_nullable = 'NO' and column_default is null
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'briefs'
      and column_name = 'done' and data_type = 'boolean'
      and is_nullable = 'NO' and column_default = 'false'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'briefs'
      and column_name = 'deleted_at' and data_type = 'timestamp with time zone'
      and is_nullable = 'YES' and column_default is null
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'briefs'
      and column_name = 'id' and column_default ~* '^((public|extensions)\.)?gen_random_uuid\(\)$'
  ) then
    raise exception 'Step 6 public.profiles/public.briefs do not have the expected ownership and project columns.';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and conname = 'profiles_pkey' and contype = 'p' and convalidated
      and regexp_replace(lower(pg_get_constraintdef(oid, true)), '[()[:space:]]', '', 'g') = 'primarykeyid'
  ) or not exists (
    select 1 from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and conname = 'profiles_id_fkey' and contype = 'f' and convalidated
      and regexp_replace(lower(pg_get_constraintdef(oid, true)), '[()[:space:]]', '', 'g')
            = 'foreignkeyidreferencesauth.usersidondeletecascade'
  ) or not exists (
    select 1 from pg_constraint
    where conrelid = 'public.briefs'::regclass
      and conname = 'briefs_pkey' and contype = 'p' and convalidated
      and regexp_replace(lower(pg_get_constraintdef(oid, true)), '[()[:space:]]', '', 'g') = 'primarykeyid'
  ) or not exists (
    select 1 from pg_constraint
    where conrelid = 'public.briefs'::regclass
      and conname = 'briefs_user_id_fkey' and contype = 'f' and convalidated
      and regexp_replace(lower(pg_get_constraintdef(oid, true)), '[()[:space:]]', '', 'g')
            = 'foreignkeyuser_idreferencesprofilesidondeletecascade'
  ) then
    raise exception 'Step 6 profile/brief primary-key or ownership foreign-key constraints are missing or incompatible.';
  end if;
  if exists (
    select 1
    from auth.users u
    left join public.profiles p on p.id = u.id
    where p.id is null
  ) then
    raise exception 'Step 6 profile backfill is incomplete; every existing auth.users row must have a public.profiles row first.';
  end if;
end;
$$;

-- Namespaced table names avoid the generic public.projects/public.tasks names.
-- Existing relations with these names must carry this migration's marker;
-- otherwise stop instead of silently adopting an unrelated table.
do $$
declare
  v_name text;
  v_marker text;
  v_relation oid;
  v_relation_kind "char";
begin
  for v_name, v_marker in
    select * from (values
      ('briefready_tasks', 'BriefReady deadline-reminder tasks v1'),
      ('briefready_reminder_preferences', 'BriefReady reminder preferences v1'),
      ('briefready_deadline_reminders', 'BriefReady deadline reminders v1')
    ) as expected(name, marker)
  loop
    v_relation := to_regclass(format('public.%I', v_name));
    if v_relation is not null then
      select c.relkind into v_relation_kind
      from pg_class c
      where c.oid = v_relation;

      if v_relation_kind is distinct from 'r' then
        raise exception 'Existing public.% is incompatible: expected an ordinary table (relkind r), found relation kind %.',
          v_name, v_relation_kind;
      end if;

      if obj_description(v_relation, 'pg_class') is distinct from v_marker then
        raise exception 'Existing public.% is an ordinary table but does not have the expected migration marker comment; inspect it before proceeding.',
          v_name;
      end if;
    end if;
  end loop;
end;
$$;

-- A migration marker alone is not proof that a relation has the expected
-- schema. Validate every existing marked table before creating indexes/tables.
do $$
declare
  v_problem text;
begin
  with expected(table_name, column_name, data_type, is_nullable, default_regex) as (
    values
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
  ),
  mismatches as (
    select format('%I.%I', e.table_name, e.column_name) as object_name
    from expected e
    left join information_schema.columns c
      on c.table_schema = 'public'
     and c.table_name = e.table_name
     and c.column_name = e.column_name
    where to_regclass(format('public.%I', e.table_name)) is not null
      and (
        c.column_name is null
        or c.data_type is distinct from e.data_type
        or c.is_nullable is distinct from e.is_nullable
        or (e.default_regex is null and c.column_default is not null)
        or (e.default_regex is not null and coalesce(c.column_default, '') !~* e.default_regex)
      )
  )
  select string_agg(object_name, ', ') into v_problem from mismatches;

  if v_problem is not null then
    raise exception 'Existing marked reminder table has missing or incompatible columns/defaults: %.', v_problem;
  end if;

  -- Tasks have six constraints, preferences two, and reminders eight.
  with expected(table_name, constraint_name, constraint_type, normalized_definition) as (
    values
      ('briefready_tasks', 'briefready_tasks_pkey', 'p', 'primarykeyid'),
      ('briefready_tasks', 'briefready_tasks_title_check', 'c', 'checkchar_lengthbtrimtitle>=1andchar_lengthbtrimtitle<=200'),
      ('briefready_tasks', 'briefready_tasks_reminder_policy_check', 'c', 'checkreminder_policy=anyarray[''today_or_tomorrow_2h''::text,''other_24h''::text]'),
      ('briefready_tasks', 'briefready_tasks_user_id_fkey', 'f', 'foreignkeyuser_idreferencesprofilesidondeletecascade'),
      ('briefready_tasks', 'briefready_tasks_project_owner_fk', 'f', 'foreignkeyproject_id,user_idreferencesbriefsid,user_idondeletecascade'),
      ('briefready_tasks', 'briefready_tasks_id_project_owner_key', 'u', 'uniqueid,project_id,user_id'),
      ('briefready_reminder_preferences', 'briefready_reminder_preferences_pkey', 'p', 'primarykeyuser_id'),
      ('briefready_reminder_preferences', 'briefready_reminder_preferences_user_id_fkey', 'f', 'foreignkeyuser_idreferencesprofilesidondeletecascade'),
      ('briefready_deadline_reminders', 'briefready_deadline_reminders_pkey', 'p', 'primarykeyid'),
      ('briefready_deadline_reminders', 'briefready_deadline_reminders_reminder_policy_check', 'c', 'checkreminder_policy=anyarray[''today_or_tomorrow_2h''::text,''other_24h''::text]'),
      ('briefready_deadline_reminders', 'briefready_deadline_reminders_status_check', 'c', 'checkstatus=anyarray[''scheduled''::text,''processing''::text,''sent''::text,''failed''::text,''cancelled''::text,''skipped''::text]'),
      ('briefready_deadline_reminders', 'briefready_deadline_reminders_email_delivery_status_check', 'c', 'checkemail_delivery_status=anyarray[''pending''::text,''sent''::text,''failed''::text,''skipped''::text,''cancelled''::text]'),
      ('briefready_deadline_reminders', 'briefready_deadline_reminders_attempt_count_check', 'c', 'checkattempt_count>=0'),
      ('briefready_deadline_reminders', 'briefready_reminders_task_project_user_fk', 'f', 'foreignkeytask_id,project_id,user_idreferencesbriefready_tasksid,project_id,user_idondeletecascade'),
      ('briefready_deadline_reminders', 'briefready_reminders_project_user_fk', 'f', 'foreignkeyproject_id,user_idreferencesbriefsid,user_idondeletecascade'),
      ('briefready_deadline_reminders', 'briefready_reminders_user_fk', 'f', 'foreignkeyuser_idreferencesprofilesidondeletecascade')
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
    where n.nspname = 'public'
      and c.relname in (
        'briefready_tasks',
        'briefready_reminder_preferences',
        'briefready_deadline_reminders'
      )
  ),
  mismatches as (
    select format('%I.%I', e.table_name, e.constraint_name) as object_name
    from expected e
    left join actual a
      on a.table_name = e.table_name
     and a.constraint_name = e.constraint_name
    where to_regclass(format('public.%I', e.table_name)) is not null
      and (
        a.constraint_name is null
        or a.constraint_type is distinct from e.constraint_type
        or not a.convalidated
        or a.normalized_definition is distinct from e.normalized_definition
      )
  )
  select string_agg(object_name, ', ') into v_problem from mismatches;

  if v_problem is not null then
    raise exception 'Existing marked reminder table has missing or incompatible constraints: %.', v_problem;
  end if;

  if exists (
    select 1
    from (values
      ('briefready_tasks', 6),
      ('briefready_reminder_preferences', 2),
      ('briefready_deadline_reminders', 8)
    ) expected(table_name, expected_count)
    join pg_class c on c.oid = to_regclass(format('public.%I', expected.table_name))
    left join pg_constraint con on con.conrelid = c.oid
    group by expected.table_name, expected.expected_count
    having count(con.oid) <> expected.expected_count
  ) then
    raise exception 'Existing marked reminder table has unexpected extra or missing constraints.';
  end if;
end;
$$;

-- Composite parent key permits a database-enforced project/user ownership FK.
-- The existing brief id is already unique, so this is a compatible additive key.
do $$
begin
  if to_regclass('public.briefready_briefs_id_user_uidx') is not null
     and (
       pg_get_indexdef(to_regclass('public.briefready_briefs_id_user_uidx'))
         !~* '^CREATE UNIQUE INDEX briefready_briefs_id_user_uidx ON (public\.)?briefs USING btree \(id, user_id\)$'
       or not exists (
         select 1 from pg_index
         where indexrelid = 'public.briefready_briefs_id_user_uidx'::regclass
           and indisunique and indisvalid and indisready
       )
     ) then
    raise exception 'Index briefready_briefs_id_user_uidx exists with an unexpected definition.';
  end if;
end;
$$;

create unique index if not exists briefready_briefs_id_user_uidx
  on public.briefs (id, user_id);

do $$
declare
  v_index record;
begin
  for v_index in
    select * from (values
      ('briefready_tasks_owner_project_idx', 'briefready_tasks', '^CREATE INDEX briefready_tasks_owner_project_idx ON (public\.)?briefready_tasks USING btree \(user_id, project_id\)$'),
      ('briefready_reminders_due_idx', 'briefready_deadline_reminders', '^CREATE INDEX briefready_reminders_due_idx ON (public\.)?briefready_deadline_reminders USING btree \(status, reminder_at, next_attempt_at\)$'),
      ('briefready_reminders_one_active_per_task_uidx', 'briefready_deadline_reminders', '^CREATE UNIQUE INDEX briefready_reminders_one_active_per_task_uidx ON (public\.)?briefready_deadline_reminders USING btree \(task_id\) WHERE .*status.*scheduled.*processing.*failed.*$')
    ) as expected(index_name, table_name, definition_regex)
  loop
    if to_regclass('public.' || v_index.index_name) is not null
       and not exists (
         select 1
         from pg_class i
         join pg_index idx on idx.indexrelid = i.oid
         join pg_class t on t.oid = idx.indrelid
         join pg_namespace n on n.oid = i.relnamespace
         where n.nspname = 'public'
           and i.relname = v_index.index_name
           and t.relname = v_index.table_name
           and idx.indisvalid
           and idx.indisready
           and pg_get_indexdef(i.oid) ~* v_index.definition_regex
       ) then
      raise exception 'Existing index public.% has an unexpected definition.', v_index.index_name;
    end if;
  end loop;
end;
$$;

create table if not exists public.briefready_tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  original_deadline text,
  deadline_at timestamptz,
  timezone text,
  reminder_policy text
    check (reminder_policy in ('today_or_tomorrow_2h', 'other_24h')),
  reminder_at timestamptz,
  completed_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint briefready_tasks_project_owner_fk
    foreign key (project_id, user_id)
    references public.briefs (id, user_id) on delete cascade,
  constraint briefready_tasks_id_project_owner_key
    unique (id, project_id, user_id)
);

create table if not exists public.briefready_reminder_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  email_reminders_enabled boolean not null default false,
  timezone text not null default 'UTC',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.briefready_deadline_reminders (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null,
  project_id uuid not null,
  user_id uuid not null,
  original_deadline text not null,
  deadline_at timestamptz not null,
  timezone text not null,
  reminder_at timestamptz not null,
  reminder_policy text not null
    check (reminder_policy in ('today_or_tomorrow_2h', 'other_24h')),
  status text not null default 'scheduled'
    check (status in ('scheduled', 'processing', 'sent', 'failed', 'cancelled', 'skipped')),
  email_delivery_status text not null default 'pending'
    check (email_delivery_status in ('pending', 'sent', 'failed', 'skipped', 'cancelled')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  last_attempted_at timestamptz,
  processing_token uuid,
  processing_lease_until timestamptz,
  sent_at timestamptz,
  next_attempt_at timestamptz,
  error_details jsonb,
  cancellation_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint briefready_reminders_task_project_user_fk
    foreign key (task_id, project_id, user_id)
    references public.briefready_tasks (id, project_id, user_id) on delete cascade,
  constraint briefready_reminders_project_user_fk
    foreign key (project_id, user_id)
    references public.briefs (id, user_id) on delete cascade,
  constraint briefready_reminders_user_fk
    foreign key (user_id)
    references public.profiles (id) on delete cascade
);

comment on table public.briefready_tasks is 'BriefReady deadline-reminder tasks v1';
comment on table public.briefready_reminder_preferences is 'BriefReady reminder preferences v1';
comment on table public.briefready_deadline_reminders is 'BriefReady deadline reminders v1';

create index if not exists briefready_tasks_owner_project_idx
  on public.briefready_tasks (user_id, project_id);
create index if not exists briefready_reminders_due_idx
  on public.briefready_deadline_reminders (status, reminder_at, next_attempt_at);
create unique index if not exists briefready_reminders_one_active_per_task_uidx
  on public.briefready_deadline_reminders (task_id)
  where status in ('scheduled', 'processing', 'failed');

-- Assert that same-named tables already present on a rerun have the expected
-- key columns and validated ownership constraints.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.briefready_tasks'::regclass
      and conname = 'briefready_tasks_project_owner_fk'
      and contype = 'f' and convalidated
  ) or not exists (
    select 1 from pg_constraint
    where conrelid = 'public.briefready_tasks'::regclass
      and conname = 'briefready_tasks_id_project_owner_key'
      and contype = 'u' and convalidated
  ) then
    raise exception 'briefready_tasks is missing the required validated project-owner constraints.';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.briefready_deadline_reminders'::regclass
      and conname = 'briefready_reminders_task_project_user_fk'
      and contype = 'f' and convalidated
  ) or not exists (
    select 1 from pg_constraint
    where conrelid = 'public.briefready_deadline_reminders'::regclass
      and conname = 'briefready_reminders_project_user_fk'
      and contype = 'f' and convalidated
  ) then
    raise exception 'briefready_deadline_reminders is missing required validated ownership constraints.';
  end if;
end;
$$;

alter table public.briefready_tasks enable row level security;
alter table public.briefready_reminder_preferences enable row level security;
alter table public.briefready_deadline_reminders enable row level security;

revoke all on public.briefready_tasks from public, anon, authenticated;
revoke all on public.briefready_reminder_preferences from public, anon, authenticated;
revoke all on public.briefready_deadline_reminders from public, anon, authenticated;
grant select, insert, update, delete on public.briefready_tasks to authenticated;
grant select, update on public.briefready_reminder_preferences to authenticated;
grant select on public.briefready_deadline_reminders to authenticated;
grant all on public.briefready_tasks to service_role;
grant all on public.briefready_reminder_preferences to service_role;
grant all on public.briefready_deadline_reminders to service_role;

-- Add each policy only when absent. Existing same-name policies are checked,
-- never dropped or replaced; a mismatch aborts for manual review.
do $$
declare
  p record;
  v_qual text;
  v_check text;
begin
  for p in
    select * from (values
      ('briefready_tasks', 'briefready_tasks_select_own', 'SELECT', 'user_id = auth.uid()', null::text),
      ('briefready_tasks', 'briefready_tasks_insert_own', 'INSERT', null::text, 'user_id = auth.uid()'),
      ('briefready_tasks', 'briefready_tasks_update_own', 'UPDATE', 'user_id = auth.uid()', 'user_id = auth.uid()'),
      ('briefready_tasks', 'briefready_tasks_delete_own', 'DELETE', 'user_id = auth.uid()', null::text),
      ('briefready_reminder_preferences', 'briefready_preferences_select_own', 'SELECT', 'user_id = auth.uid()', null::text),
      ('briefready_reminder_preferences', 'briefready_preferences_update_own', 'UPDATE', 'user_id = auth.uid()', 'user_id = auth.uid()'),
      ('briefready_deadline_reminders', 'briefready_reminders_select_own', 'SELECT', 'user_id = auth.uid()', null::text)
    ) as expected(table_name, policy_name, command, using_expr, check_expr)
  loop
    select
      regexp_replace(lower(coalesce(pp.qual, '')), '[()[:space:]]', '', 'g'),
      regexp_replace(lower(coalesce(pp.with_check, '')), '[()[:space:]]', '', 'g')
    into v_qual, v_check
    from pg_policies pp
    where pp.schemaname = 'public'
      and pp.tablename = p.table_name
      and pp.policyname = p.policy_name;

    if not found then
      if p.command = 'SELECT' then
        execute format(
          'create policy %I on public.%I for select to authenticated using (user_id = auth.uid())',
          p.policy_name, p.table_name
        );
      elsif p.command = 'INSERT' then
        execute format(
          'create policy %I on public.%I for insert to authenticated with check (user_id = auth.uid())',
          p.policy_name, p.table_name
        );
      elsif p.command = 'UPDATE' then
        execute format(
          'create policy %I on public.%I for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())',
          p.policy_name, p.table_name
        );
      else
        execute format(
          'create policy %I on public.%I for delete to authenticated using (user_id = auth.uid())',
          p.policy_name, p.table_name
        );
      end if;
    elsif not exists (
      select 1
      from pg_policies pp
      where pp.schemaname = 'public'
        and pp.tablename = p.table_name
        and pp.policyname = p.policy_name
        and pp.cmd = p.command
        and pp.roles = array['authenticated']::name[]
        and pp.permissive = 'PERMISSIVE'
        and regexp_replace(lower(coalesce(pp.qual, '')), '[()[:space:]]', '', 'g')
              = coalesce(regexp_replace(lower(p.using_expr), '[()[:space:]]', '', 'g'), '')
        and regexp_replace(lower(coalesce(pp.with_check, '')), '[()[:space:]]', '', 'g')
              = coalesce(regexp_replace(lower(p.check_expr), '[()[:space:]]', '', 'g'), '')
    ) then
      raise exception 'Existing policy public.%.% differs from the expected definition; it was not changed.',
        p.table_name, p.policy_name;
    end if;
  end loop;
end;
$$;

-- Prevent function-name collisions. The marker permits safe reruns of this
-- migration's own functions; an unmarked function with a target signature
-- causes a stop instead of being overwritten.
do $$
declare
  v_signature regprocedure;
begin
  foreach v_signature in array array[
    to_regprocedure('public.briefready_ensure_reminder_preference()'),
    to_regprocedure('public.briefready_touch_deadline_record_updated_at()'),
    to_regprocedure('public.briefready_cancel_task_reminders()'),
    to_regprocedure('public.briefready_cancel_project_reminders()'),
    to_regprocedure('public.briefready_claim_due_reminders(integer)'),
    to_regprocedure('public.briefready_renew_reminder_lease(uuid,uuid)')
  ] loop
    if v_signature is not null
       and obj_description(v_signature::oid, 'pg_proc')
             is distinct from 'BriefReady deadline reminders migration v1' then
      raise exception 'Existing function % is not marked as this migration; inspect before proceeding.', v_signature;
    end if;
  end loop;
end;
$$;

create or replace function public.briefready_touch_deadline_record_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.briefready_ensure_reminder_preference()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.briefready_reminder_preferences (user_id)
  values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

create or replace function public.briefready_cancel_task_reminders()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.completed_at is not null
     or new.deleted_at is not null
     or new.deadline_at is distinct from old.deadline_at
     or new.original_deadline is distinct from old.original_deadline
     or new.reminder_at is distinct from old.reminder_at
     or new.timezone is distinct from old.timezone
     or new.reminder_policy is distinct from old.reminder_policy then
    update public.briefready_deadline_reminders
       set status = 'cancelled',
           email_delivery_status = 'cancelled',
           processing_token = null,
           processing_lease_until = null,
           cancellation_reason = case
             when new.deleted_at is not null then 'task_deleted'
             when new.completed_at is not null then 'task_completed'
             else 'deadline_or_task_changed'
           end
     where task_id = new.id
       and status in ('scheduled', 'processing', 'failed');
  end if;
  return new;
end;
$$;

create or replace function public.briefready_cancel_project_reminders()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.done or new.deleted_at is not null then
    update public.briefready_deadline_reminders
       set status = 'cancelled',
           email_delivery_status = 'cancelled',
           processing_token = null,
           processing_lease_until = null,
           cancellation_reason = case
             when new.deleted_at is not null then 'project_deleted'
             else 'project_completed'
           end
     where project_id = new.id
       and status in ('scheduled', 'processing', 'failed');
  end if;
  return new;
end;
$$;

create or replace function public.briefready_claim_due_reminders(p_limit integer default 20)
returns setof public.briefready_deadline_reminders
language sql
security definer
set search_path = public, pg_temp
as $$
  with candidates as (
    select r.id
    from public.briefready_deadline_reminders r
    join public.briefready_tasks t
      on (t.id, t.project_id, t.user_id) = (r.task_id, r.project_id, r.user_id)
    join public.briefs b
      on (b.id, b.user_id) = (r.project_id, r.user_id)
    left join public.briefready_reminder_preferences pref
      on pref.user_id = r.user_id
    where (
        (r.status = 'scheduled' and r.reminder_at <= clock_timestamp())
        or (r.status = 'failed' and r.next_attempt_at is not null and r.next_attempt_at <= clock_timestamp())
        or (
          r.status = 'processing'
          and (
            (r.processing_lease_until is not null and r.processing_lease_until <= clock_timestamp())
            or (
              r.processing_lease_until is null
              and coalesce(r.last_attempted_at, r.updated_at, r.created_at)
                    <= clock_timestamp() - interval '15 minutes'
            )
          )
        )
      )
      and t.completed_at is null
      and t.deleted_at is null
      and b.done = false
      and b.deleted_at is null
      and coalesce(pref.email_reminders_enabled, false)
    order by r.reminder_at, r.id
    for update of r skip locked
    limit greatest(coalesce(p_limit, 20), 1)
  ),
  claimed as (
    update public.briefready_deadline_reminders r
       set status = 'processing',
           email_delivery_status = 'pending',
           attempt_count = r.attempt_count + 1,
           last_attempted_at = clock_timestamp(),
           processing_token = gen_random_uuid(),
           processing_lease_until = clock_timestamp() + interval '15 minutes',
           next_attempt_at = null,
           updated_at = now()
      from candidates c
     where r.id = c.id
    returning r.*
  )
  select * from claimed;
$$;

-- Workers must renew before lease expiry and stop processing if this returns
-- false; the token fences an expired worker from renewing a reclaimed reminder.
create or replace function public.briefready_renew_reminder_lease(
  p_reminder_id uuid,
  p_processing_token uuid
)
returns boolean
language sql
security definer
set search_path = public, pg_temp
as $$
  with renewed as (
    update public.briefready_deadline_reminders
       set processing_lease_until = clock_timestamp() + interval '15 minutes',
           updated_at = now()
     where id = p_reminder_id
       and status = 'processing'
       and processing_token = p_processing_token
       and processing_lease_until > clock_timestamp()
    returning 1
  )
  select exists (select 1 from renewed);
$$;

comment on function public.briefready_ensure_reminder_preference() is 'BriefReady deadline reminders migration v1';
comment on function public.briefready_touch_deadline_record_updated_at() is 'BriefReady deadline reminders migration v1';
comment on function public.briefready_cancel_task_reminders() is 'BriefReady deadline reminders migration v1';
comment on function public.briefready_cancel_project_reminders() is 'BriefReady deadline reminders migration v1';
comment on function public.briefready_claim_due_reminders(integer) is 'BriefReady deadline reminders migration v1';
comment on function public.briefready_renew_reminder_lease(uuid, uuid) is 'BriefReady deadline reminders migration v1';

revoke all on function public.briefready_ensure_reminder_preference() from public, anon, authenticated;
revoke all on function public.briefready_touch_deadline_record_updated_at() from public, anon, authenticated;
revoke all on function public.briefready_cancel_task_reminders() from public, anon, authenticated;
revoke all on function public.briefready_cancel_project_reminders() from public, anon, authenticated;
revoke all on function public.briefready_claim_due_reminders(integer) from public, anon, authenticated;
revoke all on function public.briefready_renew_reminder_lease(uuid, uuid) from public, anon, authenticated;
grant execute on function public.briefready_claim_due_reminders(integer) to service_role;
grant execute on function public.briefready_renew_reminder_lease(uuid, uuid) to service_role;

-- Add triggers only if absent; an existing trigger must match this migration's
-- function and timing/event. No existing trigger is dropped or replaced.
do $$
declare
  v_trigger record;
begin
  for v_trigger in
    select * from (values
      ('public', 'profiles', 'trg_briefready_create_reminder_preference', 'briefready_ensure_reminder_preference', 5::smallint, 'after insert'),
      ('public', 'briefready_tasks', 'trg_briefready_touch_task_updated_at', 'briefready_touch_deadline_record_updated_at', 19::smallint, 'before update'),
      ('public', 'briefready_tasks', 'trg_briefready_cancel_task_reminders', 'briefready_cancel_task_reminders', 17::smallint, 'after update'),
      ('public', 'briefready_reminder_preferences', 'trg_briefready_touch_preferences_updated_at', 'briefready_touch_deadline_record_updated_at', 19::smallint, 'before update'),
      ('public', 'briefready_deadline_reminders', 'trg_briefready_touch_reminder_updated_at', 'briefready_touch_deadline_record_updated_at', 19::smallint, 'before update'),
      ('public', 'briefs', 'trg_briefready_cancel_project_reminders', 'briefready_cancel_project_reminders', 17::smallint, 'after update')
    ) as expected(schema_name, table_name, trigger_name, function_name, expected_type, trigger_timing)
  loop
    if exists (
      select 1
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = v_trigger.schema_name
        and c.relname = v_trigger.table_name
        and t.tgname = v_trigger.trigger_name
        and not t.tgisinternal
        and (
          t.tgtype is distinct from v_trigger.expected_type
          or t.tgenabled not in ('O', 'A')
          or (select p.proname from pg_proc p where p.oid = t.tgfoid) is distinct from v_trigger.function_name
          or (select pn.nspname from pg_proc p join pg_namespace pn on pn.oid = p.pronamespace where p.oid = t.tgfoid) is distinct from 'public'
        )
    ) then
      raise exception 'Existing trigger %.% on %.% has an unexpected definition.',
        v_trigger.schema_name, v_trigger.trigger_name, v_trigger.schema_name, v_trigger.table_name;
    end if;

    if not exists (
      select 1
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
      join pg_proc p on p.oid = t.tgfoid
      join pg_namespace pn on pn.oid = p.pronamespace
      where n.nspname = v_trigger.schema_name
        and c.relname = v_trigger.table_name
        and t.tgname = v_trigger.trigger_name
        and not t.tgisinternal
        and t.tgtype = v_trigger.expected_type
        and t.tgenabled in ('O', 'A')
        and p.proname = v_trigger.function_name
        and pn.nspname = 'public'
    ) then
      execute format(
        'create trigger %I %s on %I.%I for each row execute function public.%I()',
        v_trigger.trigger_name,
        v_trigger.trigger_timing,
        v_trigger.schema_name,
        v_trigger.table_name,
        v_trigger.function_name
      );
    end if;
  end loop;
end;
$$;

-- Backfill every existing Step 6 profile. The profiles trigger above creates
-- a default-disabled row for new Auth users via the existing profile hook.
insert into public.briefready_reminder_preferences (user_id)
select u.id
from auth.users u
join public.profiles p on p.id = u.id
on conflict (user_id) do nothing;

do $$
begin
  if (
    select count(*)
    from pg_policies
    where schemaname = 'public'
      and tablename in (
        'briefready_tasks',
        'briefready_reminder_preferences',
        'briefready_deadline_reminders'
      )
  ) <> 7 then
    raise exception 'Unexpected or missing RLS policies on deadline-reminder tables; inspect policies before committing.';
  end if;
end;
$$;

-- Function ACL is intentionally repeated after creation for easy audit.
revoke all on function public.briefready_claim_due_reminders(integer) from public, anon, authenticated;
grant execute on function public.briefready_claim_due_reminders(integer) to service_role;
revoke all on function public.briefready_renew_reminder_lease(uuid, uuid) from public, anon, authenticated;
grant execute on function public.briefready_renew_reminder_lease(uuid, uuid) to service_role;

commit;
