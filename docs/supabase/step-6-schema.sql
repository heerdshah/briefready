-- ============================================================================
-- BriefReady – Step 6: Supabase PostgreSQL Schema & RLS Migration (PREPARATION)
-- ============================================================================
-- CHANGE SUMMARY (Revision 9 — Final Review Corrections):
--   1. Expanded Section 1 Preflight Checks (`1D`–`1F`) to inspect EVERY
--      trigger, function signature (`pg_get_function_identity_arguments`),
--      table, index (`pg_constraint.conindid`), RLS policy, and ALL existing
--      table constraints (name, type, definition, validation, deferrability,
--      initially deferred).
--   2. Strengthened Section 8E privilege verification (`8E.1` table-level,
--      `8E.2` column-level on `profiles`, `8E.3` per-signature `aclexplode`
--      function checks excluding owner's inherent privileges and never merging
--      overloads) to explicitly report PASS/FAIL across PUBLIC, anon, and
--      authenticated.
--   3. Strengthened Section 8D (`profiles_update_current_brief_own`) and
--      validated Section 8F (`8F.2` columns, `8F.3` constraints including
--      `convalidated` and anchored full-definition patterns).
--   4. Clarified DDL safety (`IF NOT EXISTS`, `DROP ... IF EXISTS`,
--      `CREATE OR REPLACE FUNCTION` do not prove ownership or compatibility)
--      and single-transaction `BEGIN; ... COMMIT;` guidance for Sections 2–7.
--
-- CHANGE SUMMARY (Revision 8):
--   1. Section 4 guard: Strengthened pre-drop check to verify both target
--      function (public.briefready_handle_new_user) and trigger event/timing
--      (tgtype = 5, AFTER INSERT FOR EACH ROW) before allowing a confirmed rerun.
--   2. Section 8B verification: Restructured using a CTE + LEFT JOIN so missing,
--      mis-targeted, wrongly timed/evented, or disabled triggers explicitly
--      report a diagnostic FAIL row instead of returning 0 rows.
--
-- CHANGE SUMMARY (Revision 7):
--   1. Section 4 safety: Added explicit stop-and-inspect instructions when
--      Preflight Query 1D shows an existing briefready_on_auth_user_created
--      trigger, plus a pre-drop guard preventing blind replacement if it
--      points to a foreign function while preserving safe confirmed reruns.
--   2. Section 8B: Added explicit tgenabled mode decoding (O, A, R, D) and a
--      computed PASS/FAIL status column (PASS only for O or A).
--   3. Section 8C: Verified pg_get_indexdef(i.oid) matches the unique btree
--      expression index on lower(username), with a clear PASS/FAIL status.
--
-- CHANGE SUMMARY (Revision 6):
--   1. Strengthened public.handle_brief_before_update() in Section 6B to reject
--      changes to id, user_id, local_id, and created_at (SQLSTATE 42501),
--      while preserving selective updated_at updates only on session changes.
--   2. Expanded Section 8 post-deployment verification queries (read-only, no
--      PII) to verify briefready_on_auth_user_created -> briefready_handle_new_user,
--      profiles_username_lower_uidx uniqueness/validity, exact 6 RLS policies,
--      table/column privileges, and RPC/trigger EXECUTE grants & revocations.
--
-- CHANGE SUMMARY (Revision 5 — Auth Gate & Privilege Revocation Polish):
--   1. Clarified that disabling only the React registration UI is NOT
--      sufficient: new signups must be disabled at the Supabase Auth project
--      configuration level (controlling whether new users can sign up) across
--      Sections 2–7 until Section 8 verification succeeds.
--   2. Broadened table revocations on public.profiles and public.briefs to
--      `from public, anon, authenticated`.
--   3. Broadened RPC revocations on public.is_username_available(text) and
--      public.change_my_username(text) to `from public, anon, authenticated`
--      before granting explicit EXECUTE privileges.
--
-- MANDATORY SAFE DEPLOYMENT PROCEDURE:
--   1. Complete Section 1 Preflight Checks (1A–1F), save the outputs of
--      1D–1F as your pre-deployment snapshot, and confirm 1B/1C return 0 rows.
--      NOTE: `IF NOT EXISTS`, `DROP ... IF EXISTS`, and `CREATE OR REPLACE`
--      do NOT establish ownership or structural compatibility. Every existing
--      named object in 1D–1F must be positively identified as BriefReady-owned
--      and compatible with Revision 9 before proceeding; otherwise STOP.
--   2. Disable new user signups in the Supabase Auth project configuration
--      (the Auth setting controlling whether new users can sign up). Disabling
--      only the React registration UI is NOT sufficient because direct calls to
--      Supabase Auth would still bypass the UI. Keep signups disabled throughout
--      Sections 2–7 and until Section 8 verification succeeds.
--   3. Execute Deployment Sections 2–7 in exact order inside ONE transaction
--      (`BEGIN; ... COMMIT;`) wherever supported by the SQL environment. (If a
--      single transaction cannot be used and any section fails, STOP at once,
--      keep signups disabled, inspect state with 1D–1F, and resolve or roll
--      back cleanly before retrying.)
--   4. Run Section 8 (8A–8F Post-Deployment Verification Queries) and confirm
--      all checks report PASS.
--   5. Re-enable new user signups in Supabase Auth only AFTER Section 8 passes.
--   6. Do NOT execute or schedule Section 9 (30-day trash purge) yet.
-- ============================================================================


-- ============================================================================
-- SECTION 1: PREFLIGHT CHECKS (RUN MANUALLY FIRST — READ-ONLY)
-- ============================================================================
--   Run Queries 1A, 1B, 1C, 1D, 1E, and 1F individually before running
--   Sections 2–7. Save the results of 1D–1F as your pre-deployment snapshot.
--   If ANY pre-existing object in 1D–1F cannot be positively identified as
--   BriefReady-owned, STOP deployment rather than replacing or dropping it.
-- Username rules (matching src/lib/auth.ts USERNAME_RE + reserved demo names):
--   ^[A-Za-z0-9_.]{3,20}$
--   Reserved demo usernames (case-insensitive): demo_freelancer, demo_studio

-- 1A. Inspect all existing Supabase Auth users and their username status
select
  id,
  email,
  raw_user_meta_data ->> 'username' as raw_username,
  case
    when nullif(btrim(coalesce(raw_user_meta_data ->> 'username', '')), '') is null
      then 'MISSING'
    when btrim(raw_user_meta_data ->> 'username') !~ '^[A-Za-z0-9_.]{3,20}$'
      then 'INVALID_FORMAT'
    when lower(btrim(raw_user_meta_data ->> 'username')) in ('demo_freelancer', 'demo_studio')
      then 'RESERVED_DEMO'
    else 'OK'
  end as username_status,
  created_at,
  email_confirmed_at
from auth.users
order by created_at asc;

-- 1B. Detect case-insensitive duplicate usernames in auth.users
--     Expected result before proceeding: 0 rows.
select
  lower(btrim(raw_user_meta_data ->> 'username')) as normalized_username,
  count(*) as user_count,
  array_agg(id order by created_at asc) as user_ids,
  array_agg(email order by created_at asc) as emails,
  array_agg(raw_user_meta_data ->> 'username' order by created_at asc) as raw_usernames
from auth.users
where nullif(btrim(coalesce(raw_user_meta_data ->> 'username', '')), '') is not null
group by lower(btrim(raw_user_meta_data ->> 'username'))
having count(*) > 1;

-- 1C. List any auth.users rows with missing, invalid, or reserved demo usernames
--     Expected result before proceeding: 0 rows.
select
  id,
  email,
  raw_user_meta_data ->> 'username' as raw_username,
  created_at
from auth.users
where nullif(btrim(coalesce(raw_user_meta_data ->> 'username', '')), '') is null
   or btrim(raw_user_meta_data ->> 'username') !~ '^[A-Za-z0-9_.]{3,20}$'
   or lower(btrim(raw_user_meta_data ->> 'username')) in ('demo_freelancer', 'demo_studio')
order by created_at asc;

-- If 1B or 1C returns ANY rows:
--   Do NOT automatically rename users inside the migration.
--   Manually resolve each affected user (e.g., via Supabase Auth Dashboard or an
--   explicit one-off update to auth.users.raw_user_meta_data after verifying
--   with the account owner), then re-run 1B and 1C until both return 0 rows.

-- 1D. Inspect ALL existing non-internal triggers on auth.users, public.profiles,
--     and public.briefs (Read-Only — Save Snapshot)
--     IMPORTANT:
--       - Do NOT drop, replace, or modify any unrelated triggers or functions
--         returned below (e.g., other app triggers or Supabase managed hooks).
--       - If any of `briefready_on_auth_user_created`, `trg_profiles_updated_at`,
--         `trg_briefs_before_update`, or `trg_briefs_clear_current_on_delete`
--         ALREADY appear here before initial deployment, STOP deployment until
--         you inspect their trigger definitions and target functions and confirm
--         BriefReady ownership.
select
  n.nspname as schema_name,
  c.relname as table_name,
  t.tgname as trigger_name,
  t.tgtype,
  t.tgenabled,
  pn.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as target_function_signature,
  pg_get_triggerdef(t.oid, true) as trigger_definition
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
join pg_proc p on p.oid = t.tgfoid
join pg_namespace pn on pn.oid = p.pronamespace
where not t.tgisinternal
  and (
    (n.nspname = 'auth' and c.relname = 'users')
    or (n.nspname = 'public' and c.relname in ('profiles', 'briefs'))
  )
order by n.nspname, c.relname, t.tgname;

-- 1E. Inspect ALL existing functions in public matching any BriefReady function
--     name across ANY argument signature (Read-Only — Save Snapshot)
--     IMPORTANT: Sections 4, 6B, and 7 use `CREATE OR REPLACE FUNCTION`.
--     If any row appears here before initial deployment (or with unexpected
--     owner/config/body), STOP deployment rather than replacing it unless you
--     positively confirm it belongs to this BriefReady migration.
select
  n.nspname as schema_name,
  p.proname as function_name,
  pg_get_function_identity_arguments(p.oid) as identity_arguments,
  pg_get_userbyid(p.proowner) as owner,
  p.prosecdef as security_definer,
  p.proconfig as config_settings,
  pg_get_functiondef(p.oid) as function_definition
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'briefready_handle_new_user',
    'set_profile_updated_at',
    'handle_brief_before_update',
    'clear_current_brief_on_soft_delete',
    'is_username_available',
    'change_my_username'
  )
order by p.proname, identity_arguments;

-- 1F. Inspect existing tables, constraints, indexes, and RLS policies that
--     Sections 2–6 may create, replace, or drop (Read-Only — Save Snapshot)
--     IMPORTANT:
--       - `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, and
--         `DROP ... IF EXISTS` do NOT verify ownership or compatibility.
--       - Save ALL outputs below (tables, constraints, indexes, policies) and
--         compare against the pre-deployment snapshot before modifying any
--         existing object. If any pre-existing relation, constraint, index, or
--         policy cannot be positively identified as BriefReady-owned and
--         compatible with this exact revision, STOP immediately.
select
  n.nspname as schema_name,
  c.relname as object_name,
  case c.relkind
    when 'r' then 'ordinary table'
    when 'p' then 'partitioned table'
    when 'v' then 'view'
    when 'm' then 'materialized view'
    when 'f' then 'foreign table'
    else c.relkind::text
  end as relation_type,
  pg_get_userbyid(c.relowner) as owner,
  c.relrowsecurity as rls_enabled,
  obj_description(c.oid, 'pg_class') as table_comment
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('profiles', 'briefs')
order by c.relname;

-- Existing constraints on public.profiles and public.briefs
select
  c.relname as table_name,
  con.conname as constraint_name,
  case con.contype
    when 'p' then 'PRIMARY KEY'
    when 'f' then 'FOREIGN KEY'
    when 'u' then 'UNIQUE'
    when 'c' then 'CHECK'
    when 'x' then 'EXCLUSION'
    else con.contype::text
  end as constraint_type,
  pg_get_constraintdef(con.oid, true) as constraint_definition,
  con.convalidated as is_validated,
  con.condeferrable as is_deferrable,
  con.condeferred as is_initially_deferred
from pg_constraint con
join pg_class c on c.oid = con.conrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('profiles', 'briefs')
order by c.relname, con.contype, con.conname;

select
  t.relname as table_name,
  i.relname as index_name,
  (con.oid is not null) as is_constraint_backed,
  con.conname as backing_constraint_name,
  pg_get_indexdef(i.oid) as index_definition
from pg_index idx
join pg_class i on i.oid = idx.indexrelid
join pg_class t on t.oid = idx.indrelid
join pg_namespace n on n.oid = t.relnamespace
left join pg_constraint con
  on con.conindid = i.oid
 and con.conrelid = t.oid
where n.nspname = 'public'
  and (
    t.relname in ('profiles', 'briefs')
    or i.relname in (
      'profiles_username_lower_uidx',
      'briefs_user_local_id_uidx',
      'briefs_active_user_updated_idx',
      'briefs_active_user_created_idx',
      'briefs_active_user_starred_idx',
      'briefs_trash_user_deleted_idx',
      'briefs_title_trgm_idx'
    )
  )
order by t.relname, i.relname;

select
  tablename,
  policyname,
  cmd,
  roles,
  permissive,
  qual,
  with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('profiles', 'briefs')
order by tablename, policyname;


-- ============================================================================
-- SECTION 2: EXTENSIONS & TABLES (DEPLOYMENT ORDER: 1 OF 6)
-- ============================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;

-- 2A. User profiles (1:1 with auth.users; username is canonical here)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  current_brief_id uuid null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_username_format check (username ~ '^[A-Za-z0-9_.]{3,20}$'),
  constraint profiles_username_not_reserved check (lower(username) not in ('demo_freelancer', 'demo_studio'))
);

comment on table public.profiles is
  'One canonical profile per Supabase Auth user. Stores globally unique username and active brief pointer.';

-- 2B. Unified briefs table (History + Recently Deleted via soft-delete deleted_at)
create table if not exists public.briefs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  local_id text null,
  title text not null,
  done boolean not null default false,
  starred boolean not null default false,
  renamed boolean not null default false,
  session jsonb not null,
  message_times jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  constraint briefs_title_length check (char_length(title) between 1 and 120),
  constraint briefs_session_is_object check (jsonb_typeof(session) = 'object'),
  constraint briefs_message_times_is_object check (jsonb_typeof(message_times) = 'object'),
  constraint briefs_local_id_nonempty check (local_id is null or char_length(btrim(local_id)) > 0)
);

comment on table public.briefs is
  'Unified storage for active brief history (deleted_at is null) and recently deleted trash (deleted_at is not null).';

comment on column public.briefs.message_times is
  'Preserved Msg.id -> epoch-ms timestamps from HistoryItem.times; defaults to {} without fabricating migration-time timestamps.';

-- Link profiles.current_brief_id -> briefs.id safely
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'profiles_current_brief_fk'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_current_brief_fk
      foreign key (current_brief_id)
      references public.briefs(id)
      on delete set null;
  end if;
end;
$$;


-- ============================================================================
-- SECTION 3: UNIQUE USERNAME INDEX (DEPLOYMENT ORDER: 2 OF 6)
-- ============================================================================
-- Must exist before installing briefready_on_auth_user_created (Section 4)
-- and before running the backfill (Section 5).
-- NOTE: profiles_username_lower_uidx enforces uniqueness only against rows
-- already present in public.profiles; it CANNOT detect usernames belonging to
-- existing auth.users rows until Section 5 backfill finishes. Disabling new
-- user signups at the Supabase Auth project configuration level throughout
-- deployment is therefore mandatory (disabling only the React UI is NOT
-- sufficient).

create unique index if not exists profiles_username_lower_uidx
  on public.profiles (lower(username));


-- ============================================================================
-- SECTION 4: SIGNUP TRIGGER (DEPLOYMENT ORDER: 3 OF 6)
-- ============================================================================
-- Installed before backfilling auth.users (Section 5). Because the unique index
-- on public.profiles cannot detect unbackfilled auth.users rows on its own,
-- installing this trigger before backfill does NOT alone prevent collisions if
-- signups stay open: disabling new user signups in the Supabase Auth project
-- configuration for the entire deployment (rather than only hiding the React
-- registration UI, unless a separately verified locking strategy guarantees
-- safety) is mandatory.
--
-- PRE-DROP SAFETY CHECK:
--   If Preflight Query 1D already showed a trigger named
--   `briefready_on_auth_user_created` on `auth.users`, STOP deployment until
--   that trigger and its function have been inspected and confirmed to belong to
--   this BriefReady migration. Do NOT blindly drop or replace an unverified
--   trigger with that name. The guard block below aborts if that trigger
--   already exists with any function other than
--   `public.briefready_handle_new_user` OR any trigger configuration other than
--   row-level AFTER INSERT (`tgtype = 5`), while preserving safe idempotent
--   reruns when confirmed to be BriefReady-owned.

do $$
declare
  existing_fn text;
  existing_tgtype smallint;
begin
  select
    pn.nspname || '.' || p.proname,
    t.tgtype
  into existing_fn, existing_tgtype
  from pg_trigger t
  join pg_class c on c.oid = t.tgrelid
  join pg_namespace n on n.oid = c.relnamespace
  join pg_proc p on p.oid = t.tgfoid
  join pg_namespace pn on pn.oid = p.pronamespace
  where n.nspname = 'auth'
    and c.relname = 'users'
    and not t.tgisinternal
    and t.tgname = 'briefready_on_auth_user_created'
  limit 1;

  if existing_fn is not null and (
    existing_fn <> 'public.briefready_handle_new_user'
    or existing_tgtype is distinct from 5
  ) then
    raise exception
      'Deployment aborted: briefready_on_auth_user_created already exists on auth.users with unexpected configuration (function=%, tgtype=%). Expected public.briefready_handle_new_user and tgtype=5 (AFTER INSERT FOR EACH ROW). Inspect Query 1D and verify ownership before proceeding.',
      existing_fn, existing_tgtype;
  end if;
end;
$$;

create or replace function public.briefready_handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  raw_name text := btrim(coalesce(new.raw_user_meta_data ->> 'username', ''));
begin
  if raw_name = '' or raw_name !~ '^[A-Za-z0-9_.]{3,20}$' then
    raise exception 'Invalid or missing username metadata'
      using errcode = '22023';
  end if;

  if lower(raw_name) in ('demo_freelancer', 'demo_studio') then
    raise exception 'Reserved demo username cannot be used'
      using errcode = '22023';
  end if;

  insert into public.profiles (id, username, created_at, updated_at)
  values (new.id, raw_name, coalesce(new.created_at, now()), now());

  return new;
end;
$$;

revoke all on function public.briefready_handle_new_user() from public, anon, authenticated;

drop trigger if exists briefready_on_auth_user_created on auth.users;
create trigger briefready_on_auth_user_created
  after insert on auth.users
  for each row
  execute function public.briefready_handle_new_user();


-- ============================================================================
-- SECTION 5: SAFE BACKFILL FOR EXISTING AUTH USERS (DEPLOYMENT ORDER: 4 OF 6)
-- ============================================================================
-- Run immediately after Section 4 while new signups remain disabled in Supabase
-- Auth project configuration (preferably in the same transaction as Sections
-- 2–7). Validates existing auth.users rows BEFORE inserting profiles, aborting
-- cleanly if any missing, invalid, reserved, or duplicate usernames exist. Uses
-- ON CONFLICT (id) DO NOTHING for idempotent safety.

do $$
declare
  bad_count integer;
  dup_count integer;
  dup_sample text;
begin
  select count(*) into bad_count
  from auth.users u
  where not exists (select 1 from public.profiles p where p.id = u.id)
    and (
      nullif(btrim(coalesce(u.raw_user_meta_data ->> 'username', '')), '') is null
      or btrim(u.raw_user_meta_data ->> 'username') !~ '^[A-Za-z0-9_.]{3,20}$'
      or lower(btrim(u.raw_user_meta_data ->> 'username')) in ('demo_freelancer', 'demo_studio')
    );

  if bad_count > 0 then
    raise exception
      'Backfill aborted: % auth.users row(s) have a missing, invalid, or reserved demo username. Run Preflight Query 1C and resolve them first.',
      bad_count;
  end if;

  select
    count(*),
    string_agg(normalized_username, ', ')
  into dup_count, dup_sample
  from (
    select lower(btrim(u.raw_user_meta_data ->> 'username')) as normalized_username
    from auth.users u
    where nullif(btrim(coalesce(u.raw_user_meta_data ->> 'username', '')), '') is not null
    group by lower(btrim(u.raw_user_meta_data ->> 'username'))
    having count(*) > 1
  ) d;

  if dup_count > 0 then
    raise exception
      'Backfill aborted: % duplicate case-insensitive username(s) found in auth.users (%). Run Preflight Query 1B and resolve them first.',
      dup_count, dup_sample;
  end if;

  insert into public.profiles (id, username, created_at, updated_at)
  select
    u.id,
    btrim(u.raw_user_meta_data ->> 'username'),
    coalesce(u.created_at, now()),
    now()
  from auth.users u
  on conflict (id) do nothing;
end;
$$;


-- ============================================================================
-- SECTION 6: REMAINING INDEXES, TRIGGERS, GRANTS & RLS (DEPLOYMENT ORDER: 5 OF 6)
-- ============================================================================

-- 6A. Remaining briefs indexes

-- Idempotency key for localStorage -> Supabase migration.
-- Non-partial index so PostgREST/supabase-js `onConflict: 'user_id,local_id'`
-- (ON CONFLICT (user_id, local_id) DO NOTHING) matches directly; PostgreSQL
-- treats NULL local_id values as distinct so multiple cloud-created briefs
-- with local_id IS NULL are still permitted per user.
create unique index if not exists briefs_user_local_id_uidx
  on public.briefs (user_id, local_id);

-- Active history queries (matching AccountPage sort/filter modes)
create index if not exists briefs_active_user_updated_idx
  on public.briefs (user_id, updated_at desc)
  where deleted_at is null;

create index if not exists briefs_active_user_created_idx
  on public.briefs (user_id, created_at desc)
  where deleted_at is null;

create index if not exists briefs_active_user_starred_idx
  on public.briefs (user_id, updated_at desc)
  where deleted_at is null and starred = true;

-- Recently deleted queries & 30-day expiry filtering
create index if not exists briefs_trash_user_deleted_idx
  on public.briefs (user_id, deleted_at desc)
  where deleted_at is not null;

-- Title search support
create index if not exists briefs_title_trgm_idx
  on public.briefs using gin (title gin_trgm_ops);

-- 6B. Remaining trigger functions & triggers

-- Update profiles.updated_at on profile modifications
create or replace function public.set_profile_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.username is distinct from old.username
     or new.current_brief_id is distinct from old.current_brief_id then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

revoke all on function public.set_profile_updated_at() from public, anon, authenticated;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row
  execute function public.set_profile_updated_at();

-- Selective briefs.updated_at & immutable-column guard (id, user_id, local_id,
-- created_at cannot be modified; SQLSTATE 42501).
-- Matches src/lib/storage.ts: starring, completing, renaming,
-- soft-deleting, and restoring NEVER change updated_at. Only actual
-- session changes do.
create or replace function public.handle_brief_before_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.id is distinct from old.id then
    raise exception 'briefs.id cannot be changed'
      using errcode = '42501';
  end if;

  if new.user_id is distinct from old.user_id then
    raise exception 'briefs.user_id cannot be reassigned'
      using errcode = '42501';
  end if;

  if new.local_id is distinct from old.local_id then
    raise exception 'briefs.local_id cannot be changed'
      using errcode = '42501';
  end if;

  if new.created_at is distinct from old.created_at then
    raise exception 'briefs.created_at cannot be modified'
      using errcode = '42501';
  end if;

  if new.session is distinct from old.session then
    new.updated_at := now();
  else
    new.updated_at := old.updated_at;
  end if;

  return new;
end;
$$;

revoke all on function public.handle_brief_before_update() from public, anon, authenticated;

drop trigger if exists trg_briefs_before_update on public.briefs;
create trigger trg_briefs_before_update
  before update on public.briefs
  for each row
  execute function public.handle_brief_before_update();

-- Clear profiles.current_brief_id if that brief is soft-deleted
-- Matches src/lib/storage.ts deleteHistory(): never reopen a deleted brief.
-- Restoring a brief (deleted_at -> null) intentionally does NOT set
-- profiles.current_brief_id back to it. Hard deletes clear the pointer
-- via profiles_current_brief_fk (ON DELETE SET NULL).
create or replace function public.clear_current_brief_on_soft_delete()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.deleted_at is null and new.deleted_at is not null then
    update public.profiles
       set current_brief_id = null
     where id = new.user_id
       and current_brief_id = new.id;
  end if;
  return new;
end;
$$;

revoke all on function public.clear_current_brief_on_soft_delete() from public, anon, authenticated;

drop trigger if exists trg_briefs_clear_current_on_delete on public.briefs;
create trigger trg_briefs_clear_current_on_delete
  after update of deleted_at on public.briefs
  for each row
  execute function public.clear_current_brief_on_soft_delete();

-- 6C. Least-privilege table/column grants & Row Level Security
-- Clients can read their own profile and update ONLY current_brief_id directly.
-- Clients CANNOT insert/delete profiles or update profiles.username directly;
-- canonical username updates must go through public.change_my_username().
revoke all on public.profiles from public, anon, authenticated;
grant select on public.profiles to authenticated;
grant update (current_brief_id) on public.profiles to authenticated;

revoke all on public.briefs from public, anon, authenticated;
grant select, insert, update, delete on public.briefs to authenticated;

-- Enable RLS
alter table public.profiles enable row level security;
alter table public.briefs enable row level security;

-- Profiles RLS (non-recursive: queries briefs, whose RLS only checks auth.uid())
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
  on public.profiles
  for select
  to authenticated
  using (id = auth.uid());

drop policy if exists "profiles_update_current_brief_own" on public.profiles;
create policy "profiles_update_current_brief_own"
  on public.profiles
  for update
  to authenticated
  using (id = auth.uid())
  with check (
    id = auth.uid()
    and (
      current_brief_id is null
      or exists (
        select 1
        from public.briefs b
        where b.id = current_brief_id
          and b.user_id = auth.uid()
          and b.deleted_at is null
      )
    )
  );

-- Briefs RLS (direct ownership check via auth.uid(); no cross-table lookups)
drop policy if exists "briefs_select_own" on public.briefs;
create policy "briefs_select_own"
  on public.briefs
  for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "briefs_insert_own" on public.briefs;
create policy "briefs_insert_own"
  on public.briefs
  for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "briefs_update_own" on public.briefs;
create policy "briefs_update_own"
  on public.briefs
  for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "briefs_delete_own" on public.briefs;
create policy "briefs_delete_own"
  on public.briefs
  for delete
  to authenticated
  using (user_id = auth.uid());


-- ============================================================================
-- SECTION 7: USERNAME AVAILABILITY & ATOMIC RENAME RPC (DEPLOYMENT ORDER: 6 OF 6)
-- ============================================================================

-- 7A. Frontend availability check (returns boolean only; never exposes rows)
create or replace function public.is_username_available(candidate text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  cleaned text := btrim(coalesce(candidate, ''));
begin
  if cleaned !~ '^[A-Za-z0-9_.]{3,20}$' then
    return false;
  end if;

  if lower(cleaned) in ('demo_freelancer', 'demo_studio') then
    return false;
  end if;

  return not exists (
    select 1
    from public.profiles p
    where lower(p.username) = lower(cleaned)
      and (auth.uid() is null or p.id <> auth.uid())
  );
end;
$$;

revoke all on function public.is_username_available(text) from public, anon, authenticated;
grant execute on function public.is_username_available(text) to anon, authenticated;

-- 7B. Atomic canonical username update (profiles + auth.users metadata)
create or replace function public.change_my_username(new_username text)
returns text
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_next text := btrim(coalesce(new_username, ''));
  v_old text;
begin
  if v_uid is null then
    raise exception 'Not authenticated'
      using errcode = '42501';
  end if;

  if v_next !~ '^[A-Za-z0-9_.]{3,20}$' then
    raise exception 'Username must be 3 to 20 characters: letters, numbers, dot or underscore.'
      using errcode = '22023';
  end if;

  if lower(v_next) in ('demo_freelancer', 'demo_studio') then
    raise exception 'That username is reserved for demo mode. Choose another one.'
      using errcode = '22023';
  end if;

  select p.username into v_old
  from public.profiles p
  where p.id = v_uid
  for update;

  if v_old is null then
    raise exception 'Profile not found'
      using errcode = 'P0002';
  end if;

  if v_next = v_old then
    raise exception 'That is already your username.'
      using errcode = '22023';
  end if;

  -- Enforces profiles_username_lower_uidx and profiles_username_not_reserved atomically
  update public.profiles
     set username = v_next,
         updated_at = now()
   where id = v_uid;

  -- Synchronize Supabase Auth metadata in the same transaction
  update auth.users
     set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb)
                              || jsonb_build_object('username', v_next),
         updated_at = now()
   where id = v_uid;

  return v_next;
end;
$$;

revoke all on function public.change_my_username(text) from public, anon, authenticated;
grant execute on function public.change_my_username(text) to authenticated;


-- ============================================================================
-- SECTION 8: POST-DEPLOYMENT VERIFICATION QUERIES (READ-ONLY — NO PII)
-- ============================================================================
-- Run all checks below after Sections 2–7 and BEFORE re-enabling signups in
-- Supabase Auth project configuration. None of these queries output emails,
-- raw user metadata, or brief session contents.

-- 8A. Verify every auth user now has a profile (Expected: 0)
select count(*) as auth_users_without_profile
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id);

-- 8B. Verify all BriefReady triggers exist with exact event/timing/level,
--     target function, and active status.
--     PostgreSQL tgenabled values:
--       O = enabled for normal operations
--       A = enabled always
--       R = replica only
--       D = disabled

-- 8B.1 Signup trigger on auth.users (LEFT JOIN reports FAIL if missing)
--     Expected: 1 row with status = 'PASS' (tgtype = 5: AFTER INSERT FOR EACH ROW)
with expected as (
  select
    'auth'::text as schema_name,
    'users'::text as table_name,
    'briefready_on_auth_user_created'::text as expected_trigger_name,
    'public.briefready_handle_new_user()'::text as expected_function_sig,
    5::smallint as expected_tgtype
)
select
  e.expected_trigger_name as trigger_name,
  pn.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as actual_function_sig,
  t.tgtype as actual_tgtype,
  t.tgenabled,
  case t.tgenabled
    when 'O' then 'O = enabled for normal operations'
    when 'A' then 'A = enabled always'
    when 'R' then 'R = replica only'
    when 'D' then 'D = disabled'
    else coalesce(t.tgenabled::text, 'MISSING')
  end as trigger_mode,
  case
    when t.oid is null then 'FAIL (missing)'
    when pn.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' is distinct from e.expected_function_sig then 'FAIL (wrong function)'
    when t.tgtype is distinct from e.expected_tgtype then 'FAIL (wrong event/timing/level)'
    when t.tgenabled not in ('O', 'A') then 'FAIL (not enabled for normal operations)'
    else 'PASS'
  end as status,
  pg_get_triggerdef(t.oid, true) as trigger_definition
from expected e
left join pg_namespace n
  on n.nspname = e.schema_name
left join pg_class c
  on c.relnamespace = n.oid
 and c.relname = e.table_name
left join pg_trigger t
  on t.tgrelid = c.oid
 and t.tgname = e.expected_trigger_name
 and not t.tgisinternal
left join pg_proc p
  on p.oid = t.tgfoid
left join pg_namespace pn
  on pn.oid = p.pronamespace;

-- 8B.2 All 3 BriefReady table triggers on public.profiles and public.briefs
--     Expected: 3 rows, all with status = 'PASS'
with expected as (
  select *
  from (values
    ('profiles', 'trg_profiles_updated_at', 'public.set_profile_updated_at()', 19::smallint, null::text),
    ('briefs', 'trg_briefs_before_update', 'public.handle_brief_before_update()', 19::smallint, null::text),
    ('briefs', 'trg_briefs_clear_current_on_delete', 'public.clear_current_brief_on_soft_delete()', 17::smallint, 'UPDATE OF deleted_at')
  ) as v(table_name, expected_trigger_name, expected_function_sig, expected_tgtype, expected_event_clause)
)
select
  e.table_name,
  e.expected_trigger_name as trigger_name,
  pn.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as actual_function_sig,
  t.tgtype as actual_tgtype,
  t.tgenabled,
  case t.tgenabled
    when 'O' then 'O = enabled for normal operations'
    when 'A' then 'A = enabled always'
    when 'R' then 'R = replica only'
    when 'D' then 'D = disabled'
    else coalesce(t.tgenabled::text, 'MISSING')
  end as trigger_mode,
  pg_get_triggerdef(t.oid, true) as trigger_definition,
  case
    when t.oid is null then 'FAIL (missing)'
    when pn.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' is distinct from e.expected_function_sig then 'FAIL (wrong function)'
    when t.tgtype is distinct from e.expected_tgtype then 'FAIL (wrong event/timing/level)'
    when e.expected_event_clause is not null and pg_get_triggerdef(t.oid, true) !~* e.expected_event_clause then 'FAIL (wrong column update trigger clause)'
    when t.tgenabled not in ('O', 'A') then 'FAIL (not enabled for normal operations)'
    else 'PASS'
  end as status
from expected e
left join pg_namespace n
  on n.nspname = 'public'
left join pg_class c
  on c.relnamespace = n.oid
 and c.relname = e.table_name
left join pg_trigger t
  on t.tgrelid = c.oid
 and t.tgname = e.expected_trigger_name
 and not t.tgisinternal
left join pg_proc p
  on p.oid = t.tgfoid
left join pg_namespace pn
  on pn.oid = p.pronamespace
order by e.table_name, e.expected_trigger_name;

-- 8C. Verify all 7 standalone BriefReady indexes (definitions, uniqueness,
--     validity, readiness, and non-constraint-backed status)

-- 8C.1 Standalone unique username index: profiles_username_lower_uidx
--     Note: This is a standalone unique index (is_constraint_backed = false),
--     NOT a constraint-backed index.
--     Expected: 1 row with indisunique = true, indisvalid = true,
--     indisready = true, is_constraint_backed = false, status = 'PASS'.
with expected as (
  select 'profiles'::text as table_name, 'profiles_username_lower_uidx'::text as index_name
)
select
  e.index_name,
  idx.indisunique,
  idx.indisvalid,
  idx.indisready,
  (con.oid is not null) as is_constraint_backed,
  pg_get_indexdef(i.oid) as index_definition,
  case
    when pg_get_indexdef(i.oid) ~* '^CREATE UNIQUE INDEX profiles_username_lower_uidx ON (public\.)?profiles USING btree \(lower\(username\)\)$'
      then 'PASS'
    else 'FAIL'
  end as definition_status,
  case
    when i.oid is not null
     and idx.indisunique
     and idx.indisvalid
     and idx.indisready
     and con.oid is null
     and pg_get_indexdef(i.oid) ~* '^CREATE UNIQUE INDEX profiles_username_lower_uidx ON (public\.)?profiles USING btree \(lower\(username\)\)$'
      then 'PASS'
    else 'FAIL'
  end as status
from expected e
left join pg_namespace n on n.nspname = 'public'
left join pg_class t on t.relnamespace = n.oid and t.relname = e.table_name
left join pg_class i on i.relnamespace = n.oid and i.relname = e.index_name
left join pg_index idx on idx.indexrelid = i.oid and idx.indrelid = t.oid
left join pg_constraint con on con.conindid = i.oid and con.conrelid = t.oid;

-- 8C.2 Complete set of all 7 expected standalone BriefReady indexes
--     Expected: 7 rows, all with is_constraint_backed = false, indisvalid = true,
--     indisready = true, and status = 'PASS'.
with expected as (
  select *
  from (values
    ('profiles', 'profiles_username_lower_uidx', true, '^CREATE UNIQUE INDEX profiles_username_lower_uidx ON (public\.)?profiles USING btree \(lower\(username\)\)$'),
    ('briefs', 'briefs_user_local_id_uidx', true, '^CREATE UNIQUE INDEX briefs_user_local_id_uidx ON (public\.)?briefs USING btree \(user_id, local_id\)$'),
    ('briefs', 'briefs_active_user_updated_idx', false, '^CREATE INDEX briefs_active_user_updated_idx ON (public\.)?briefs USING btree \(user_id, updated_at DESC\) WHERE \(deleted_at IS NULL\)$'),
    ('briefs', 'briefs_active_user_created_idx', false, '^CREATE INDEX briefs_active_user_created_idx ON (public\.)?briefs USING btree \(user_id, created_at DESC\) WHERE \(deleted_at IS NULL\)$'),
    ('briefs', 'briefs_active_user_starred_idx', false, '^CREATE INDEX briefs_active_user_starred_idx ON (public\.)?briefs USING btree \(user_id, updated_at DESC\) WHERE \(\(deleted_at IS NULL\) AND \(*starred(\s*=\s*true)?\)*\)$'),
    ('briefs', 'briefs_trash_user_deleted_idx', false, '^CREATE INDEX briefs_trash_user_deleted_idx ON (public\.)?briefs USING btree \(user_id, deleted_at DESC\) WHERE \(deleted_at IS NOT NULL\)$'),
    ('briefs', 'briefs_title_trgm_idx', false, '^CREATE INDEX briefs_title_trgm_idx ON (public\.)?briefs USING gin \(title (public\.)?gin_trgm_ops\)$')
  ) as v(table_name, index_name, expected_unique, def_regex)
)
select
  e.table_name,
  e.index_name,
  idx.indisunique,
  idx.indisvalid,
  idx.indisready,
  (con.oid is not null) as is_constraint_backed,
  pg_get_indexdef(i.oid) as index_definition,
  case
    when i.oid is null or idx.indexrelid is null then 'FAIL (missing)'
    when idx.indisunique is distinct from e.expected_unique then 'FAIL (wrong uniqueness)'
    when not idx.indisvalid or not idx.indisready then 'FAIL (invalid/not ready)'
    when con.oid is not null then 'FAIL (unexpected constraint backing)'
    when pg_get_indexdef(i.oid) !~* e.def_regex then 'FAIL (unexpected definition)'
    else 'PASS'
  end as status
from expected e
left join pg_namespace n on n.nspname = 'public'
left join pg_class t on t.relnamespace = n.oid and t.relname = e.table_name
left join pg_class i on i.relnamespace = n.oid and i.relname = e.index_name
left join pg_index idx on idx.indexrelid = i.oid and idx.indrelid = t.oid
left join pg_constraint con on con.conindid = i.oid and con.conrelid = t.oid
order by e.table_name, e.index_name;

-- 8D. Verify RLS is enabled, exactly the 6 expected policies exist, and each
--     policy definition matches expected command, role, permissiveness, USING,
--     and WITH CHECK rules.
--     Expected:
--       - 8D.1: rowsecurity = true for both profiles and briefs.
--       - 8D.2: total_policies = 6, expected_policies_present = 6.
--       - 8D.3: exactly 6 rows, all showing status = 'PASS' (FULL OUTER JOIN
--               surfaces missing policies, extra unexpected policies, and any
--               mismatch in cmd, roles, permissive, USING, or WITH CHECK).
select tablename, rowsecurity
from pg_tables
where schemaname = 'public'
  and tablename in ('profiles', 'briefs')
order by tablename;

select
  count(*) as total_policies,
  count(*) filter (
    where (tablename = 'profiles' and policyname in ('profiles_select_own', 'profiles_update_current_brief_own'))
       or (tablename = 'briefs' and policyname in ('briefs_select_own', 'briefs_insert_own', 'briefs_update_own', 'briefs_delete_own'))
  ) as expected_policies_present
from pg_policies
where schemaname = 'public'
  and tablename in ('profiles', 'briefs');

with expected as (
  select *
  from (values
    ('profiles', 'profiles_select_own', 'SELECT', array['authenticated']::text[], 'PERMISSIVE', 'id = auth.uid()', null),
    ('profiles', 'profiles_update_current_brief_own', 'UPDATE', array['authenticated']::text[], 'PERMISSIVE', 'id = auth.uid()', 'id = auth.uid() AND (current_brief_id IS NULL OR undeleted own brief)'),
    ('briefs', 'briefs_select_own', 'SELECT', array['authenticated']::text[], 'PERMISSIVE', 'user_id = auth.uid()', null),
    ('briefs', 'briefs_insert_own', 'INSERT', array['authenticated']::text[], 'PERMISSIVE', null, 'user_id = auth.uid()'),
    ('briefs', 'briefs_update_own', 'UPDATE', array['authenticated']::text[], 'PERMISSIVE', 'user_id = auth.uid()', 'user_id = auth.uid()'),
    ('briefs', 'briefs_delete_own', 'DELETE', array['authenticated']::text[], 'PERMISSIVE', 'user_id = auth.uid()', null)
  ) as t(tablename, policyname, expected_cmd, expected_roles, expected_permissive, expected_using, expected_with_check)
),
actual as (
  select
    tablename::text as tablename,
    policyname::text as policyname,
    cmd::text as cmd,
    roles::text[] as roles,
    upper(permissive::text) as permissive,
    qual,
    with_check
  from pg_policies
  where schemaname = 'public'
    and tablename in ('profiles', 'briefs')
)
select
  coalesce(e.tablename, a.tablename) as tablename,
  coalesce(e.policyname, a.policyname) as policyname,
  a.cmd,
  a.roles,
  a.permissive,
  a.qual as using_expr,
  a.with_check as with_check_expr,
  e.expected_using,
  e.expected_with_check,
  case
    when e.policyname is null then 'FAIL (unexpected policy)'
    when a.policyname is null then 'FAIL (missing policy)'
    when a.cmd is distinct from e.expected_cmd then 'FAIL (wrong cmd)'
    when a.roles is distinct from e.expected_roles then 'FAIL (wrong roles)'
    when a.permissive is distinct from e.expected_permissive then 'FAIL (not permissive)'
    when e.policyname = 'profiles_select_own' and (
      a.qual is null
      or a.qual !~* '^\(*id\s*=\s*auth\.uid\(\)\)*$'
      or a.with_check is not null
    ) then 'FAIL (unexpected USING/WITH CHECK)'
    when e.policyname = 'profiles_update_current_brief_own' and (
      a.qual is null
      or a.qual !~* '^\(*id\s*=\s*auth\.uid\(\)\)*$'
      or a.with_check is null
      or regexp_replace(btrim(a.with_check), '\s+', ' ', 'g') !~*
         '^\(*\(*(profiles\.)?id\s*=\s*auth\.uid\(\)\)*\s+AND\s+\(*\(*(profiles\.)?current_brief_id\s+IS\s+NULL\)*\s+OR\s+\(*EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+(public\.)?briefs(\s+b)?\s+WHERE\s+\(*\(*(b\.)?id\s*=\s*(profiles\.)?current_brief_id\)*\s+AND\s+\(*(b\.)?user_id\s*=\s*auth\.uid\(\)\)*\s+AND\s+\(*(b\.)?deleted_at\s+IS\s+NULL\)*\)*\s*\)\)*\)*$'
    ) then 'FAIL (unexpected USING/WITH CHECK)'
    when e.policyname = 'briefs_select_own' and (
      a.qual is null
      or a.qual !~* '^\(*user_id\s*=\s*auth\.uid\(\)\)*$'
      or a.with_check is not null
    ) then 'FAIL (unexpected USING/WITH CHECK)'
    when e.policyname = 'briefs_insert_own' and (
      a.qual is not null
      or a.with_check is null
      or a.with_check !~* '^\(*user_id\s*=\s*auth\.uid\(\)\)*$'
    ) then 'FAIL (unexpected USING/WITH CHECK)'
    when e.policyname = 'briefs_update_own' and (
      a.qual is null
      or a.qual !~* '^\(*user_id\s*=\s*auth\.uid\(\)\)*$'
      or a.with_check is null
      or a.with_check !~* '^\(*user_id\s*=\s*auth\.uid\(\)\)*$'
    ) then 'FAIL (unexpected USING/WITH CHECK)'
    when e.policyname = 'briefs_delete_own' and (
      a.qual is null
      or a.qual !~* '^\(*user_id\s*=\s*auth\.uid\(\)\)*$'
      or a.with_check is not null
    ) then 'FAIL (unexpected USING/WITH CHECK)'
    else 'PASS'
  end as status
from expected e
full outer join actual a
  on a.tablename = e.tablename
 and a.policyname = e.policyname
order by coalesce(e.tablename, a.tablename), coalesce(e.policyname, a.policyname);

-- 8E. Verify table/column privileges and RPC/trigger EXECUTE grants & revocations
--     using explicit PASS/FAIL checks across PUBLIC, anon, and authenticated.

-- 8E.1 Table-level privileges on public.profiles and public.briefs
--      Expected: 5 rows, all status = 'PASS'
--        - profiles: authenticated -> SELECT only
--        - briefs:   authenticated -> SELECT, INSERT, UPDATE, DELETE
--        - PUBLIC & anon -> 0 grants on both tables
with expected as (
  select *
  from (values
    ('profiles', 'authenticated', 'SELECT'),
    ('briefs', 'authenticated', 'SELECT'),
    ('briefs', 'authenticated', 'INSERT'),
    ('briefs', 'authenticated', 'UPDATE'),
    ('briefs', 'authenticated', 'DELETE')
  ) as v(table_name, grantee, privilege_type)
),
actual as (
  select
    table_name::text as table_name,
    grantee::text as grantee,
    privilege_type::text as privilege_type
  from information_schema.table_privileges
  where table_schema = 'public'
    and table_name in ('profiles', 'briefs')
    and grantee in ('PUBLIC', 'anon', 'authenticated')
)
select
  coalesce(e.table_name, a.table_name) as table_name,
  coalesce(e.grantee, a.grantee) as grantee,
  coalesce(e.privilege_type, a.privilege_type) as privilege_type,
  case
    when e.privilege_type is null then 'FAIL (unexpected table grant)'
    when a.privilege_type is null then 'FAIL (missing expected table grant)'
    else 'PASS'
  end as status
from expected e
full outer join actual a
  on a.table_name = e.table_name
 and a.grantee = e.grantee
 and a.privilege_type = e.privilege_type
order by table_name, grantee, privilege_type;

-- 8E.2 Column-level privileges on public.profiles
--      (In PostgreSQL, table-level SELECT on profiles reflects across all 5
--      columns in column_privileges, while UPDATE must appear ONLY on
--      current_brief_id for authenticated.)
--      Expected: 6 rows, all status = 'PASS'
with expected as (
  select *
  from (values
    ('profiles', 'id', 'authenticated', 'SELECT'),
    ('profiles', 'username', 'authenticated', 'SELECT'),
    ('profiles', 'current_brief_id', 'authenticated', 'SELECT'),
    ('profiles', 'created_at', 'authenticated', 'SELECT'),
    ('profiles', 'updated_at', 'authenticated', 'SELECT'),
    ('profiles', 'current_brief_id', 'authenticated', 'UPDATE')
  ) as v(table_name, column_name, grantee, privilege_type)
),
actual as (
  select
    table_name::text as table_name,
    column_name::text as column_name,
    grantee::text as grantee,
    privilege_type::text as privilege_type
  from information_schema.column_privileges
  where table_schema = 'public'
    and table_name = 'profiles'
    and grantee in ('PUBLIC', 'anon', 'authenticated')
)
select
  coalesce(e.table_name, a.table_name) as table_name,
  coalesce(e.column_name, a.column_name) as column_name,
  coalesce(e.grantee, a.grantee) as grantee,
  coalesce(e.privilege_type, a.privilege_type) as privilege_type,
  case
    when e.privilege_type is null then 'FAIL (unexpected column grant)'
    when a.privilege_type is null then 'FAIL (missing expected column grant)'
    else 'PASS'
  end as status
from expected e
full outer join actual a
  on a.table_name = e.table_name
 and a.column_name = e.column_name
 and a.grantee = e.grantee
 and a.privilege_type = e.privilege_type
order by column_name, grantee, privilege_type;

-- 8E.3 RPC and trigger function EXECUTE grants/revocations by exact identity
--      signature (never merging overloads, and excluding the function owner's
--      inherent EXECUTE privilege from unexpected client grants).
--      Expected: 6 rows, all status = 'PASS':
--        briefready_handle_new_user()        -> {}
--        set_profile_updated_at()            -> {}
--        handle_brief_before_update()        -> {}
--        clear_current_brief_on_soft_delete()-> {}
--        change_my_username(text)            -> {authenticated}
--        is_username_available(text)         -> {anon,authenticated}
with expected as (
  select *
  from (values
    ('briefready_handle_new_user()', array[]::text[]),
    ('set_profile_updated_at()', array[]::text[]),
    ('handle_brief_before_update()', array[]::text[]),
    ('clear_current_brief_on_soft_delete()', array[]::text[]),
    ('change_my_username(text)', array['authenticated']::text[]),
    ('is_username_available(text)', array['anon', 'authenticated']::text[])
  ) as v(function_sig, expected_grants)
),
actual as (
  select
    p.oid,
    (p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')')::text as function_sig,
    pg_get_userbyid(p.proowner)::text as owner,
    (p.proacl is not null) as has_explicit_acl,
    coalesce(
      array_agg(distinct
        case
          when acl.grantee = 0 then 'PUBLIC'
          else r.rolname::text
        end
        order by
          case
            when acl.grantee = 0 then 'PUBLIC'
            else r.rolname::text
          end
      ) filter (
        where acl.privilege_type = 'EXECUTE'
          and (acl.grantee = 0 or r.rolname in ('anon', 'authenticated'))
      ),
      '{}'::text[]
    ) as granted_to_public_anon_authenticated
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  left join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) as acl on true
  left join pg_roles r on r.oid = acl.grantee
  where n.nspname = 'public'
    and p.proname in (
      'is_username_available',
      'change_my_username',
      'briefready_handle_new_user',
      'set_profile_updated_at',
      'handle_brief_before_update',
      'clear_current_brief_on_soft_delete'
    )
  group by p.oid, p.proname, p.proowner, p.proacl
)
select
  coalesce(e.function_sig, a.function_sig) as function_sig,
  a.owner,
  a.has_explicit_acl,
  a.granted_to_public_anon_authenticated,
  e.expected_grants,
  case
    when e.function_sig is null then 'FAIL (unexpected function overload)'
    when a.oid is null then 'FAIL (missing function)'
    when not a.has_explicit_acl then 'FAIL (default PUBLIC proacl is NULL)'
    when a.granted_to_public_anon_authenticated is distinct from e.expected_grants then 'FAIL (unexpected or missing EXECUTE grant)'
    else 'PASS'
  end as status
from expected e
full outer join actual a
  on a.function_sig = e.function_sig
order by coalesce(e.function_sig, a.function_sig);

-- 8F. Verify complete schema structure: tables, columns, and constraints

-- 8F.1 Verify profiles and briefs exist as ordinary tables with RLS enabled
--      Expected: 2 rows, both status = 'PASS'
with expected as (
  select 'profiles'::text as table_name
  union all
  select 'briefs'::text as table_name
)
select
  e.table_name,
  case c.relkind
    when 'r' then 'ordinary table'
    else coalesce(c.relkind::text, 'MISSING')
  end as relation_type,
  c.relrowsecurity as rls_enabled,
  case
    when c.oid is null then 'FAIL (missing table)'
    when c.relkind <> 'r' then 'FAIL (wrong relation type)'
    when not c.relrowsecurity then 'FAIL (RLS disabled)'
    else 'PASS'
  end as status
from expected e
left join pg_namespace n on n.nspname = 'public'
left join pg_class c on c.relnamespace = n.oid and c.relname = e.table_name
order by e.table_name;

-- 8F.2 Verify all 17 expected columns, data types, nullability, and defaults
--      Expected: 17 rows, all with status = 'PASS'
with expected as (
  select *
  from (values
    ('profiles', 1, 'id', 'uuid', true, null),
    ('profiles', 2, 'username', 'text', true, null),
    ('profiles', 3, 'current_brief_id', 'uuid', false, null),
    ('profiles', 4, 'created_at', 'timestamp with time zone', true, '^now\(\)$'),
    ('profiles', 5, 'updated_at', 'timestamp with time zone', true, '^now\(\)$'),
    ('briefs', 1, 'id', 'uuid', true, '^(public\.|extensions\.)?gen_random_uuid\(\)$'),
    ('briefs', 2, 'user_id', 'uuid', true, null),
    ('briefs', 3, 'local_id', 'text', false, null),
    ('briefs', 4, 'title', 'text', true, null),
    ('briefs', 5, 'done', 'boolean', true, '^false$'),
    ('briefs', 6, 'starred', 'boolean', true, '^false$'),
    ('briefs', 7, 'renamed', 'boolean', true, '^false$'),
    ('briefs', 8, 'session', 'jsonb', true, null),
    ('briefs', 9, 'message_times', 'jsonb', true, '^''\{\}''::jsonb$'),
    ('briefs', 10, 'created_at', 'timestamp with time zone', true, '^now\(\)$'),
    ('briefs', 11, 'updated_at', 'timestamp with time zone', true, '^now\(\)$'),
    ('briefs', 12, 'deleted_at', 'timestamp with time zone', false, null)
  ) as v(table_name, expected_pos, column_name, expected_type, expected_not_null, expected_default_regex)
),
actual as (
  select
    c.relname::text as table_name,
    a.attname::text as column_name,
    pg_catalog.format_type(a.atttypid, a.atttypmod) as data_type,
    a.attnotnull as not_null,
    pg_get_expr(ad.adbin, ad.adrelid) as default_expr
  from pg_attribute a
  join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
  left join pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
  where n.nspname = 'public'
    and c.relname in ('profiles', 'briefs')
    and a.attnum > 0
    and not a.attisdropped
)
select
  coalesce(e.table_name, a.table_name) as table_name,
  coalesce(e.column_name, a.column_name) as column_name,
  a.data_type,
  a.not_null,
  a.default_expr,
  case
    when e.column_name is null then 'FAIL (unexpected column)'
    when a.column_name is null then 'FAIL (missing column)'
    when a.data_type is distinct from e.expected_type then 'FAIL (wrong data type)'
    when a.not_null is distinct from e.expected_not_null then 'FAIL (wrong nullability)'
    when e.expected_default_regex is null and a.default_expr is not null then 'FAIL (unexpected default)'
    when e.expected_default_regex is not null and (a.default_expr is null or a.default_expr !~* e.expected_default_regex) then 'FAIL (wrong default)'
    else 'PASS'
  end as status
from expected e
full outer join actual a
  on a.table_name = e.table_name
 and a.column_name = e.column_name
order by coalesce(e.table_name, a.table_name), coalesce(e.expected_pos, 999), coalesce(e.column_name, a.column_name);

-- 8F.3 Verify all 11 expected constraints (types, definitions, and validation status)
--      Expected: 11 rows, all with is_validated = true and status = 'PASS'
with expected as (
  select *
  from (values
    ('profiles', 'profiles_pkey', 'PRIMARY KEY', '^PRIMARY KEY \(id\)$'),
    ('profiles', 'profiles_id_fkey', 'FOREIGN KEY', '^FOREIGN KEY \(id\) REFERENCES auth\.users\(id\) ON DELETE CASCADE$'),
    ('profiles', 'profiles_current_brief_fk', 'FOREIGN KEY', '^FOREIGN KEY \(current_brief_id\) REFERENCES (public\.)?briefs\(id\) ON DELETE SET NULL$'),
    ('profiles', 'profiles_username_format', 'CHECK', '^CHECK \(\(*username\s*~\s*''\^\[A-Za-z0-9_\.\]\{3,20\}\$''(::text)?\)*\)$'),
    ('profiles', 'profiles_username_not_reserved', 'CHECK', '^CHECK \(\(*lower\(username\)\s*<>\s*ALL\s*\((ARRAY\[''demo_freelancer''(::text)?,\s*''demo_studio''(::text)?\]|''\{demo_freelancer,demo_studio\}''::text\[\])\)\)*\)$'),
    ('briefs', 'briefs_pkey', 'PRIMARY KEY', '^PRIMARY KEY \(id\)$'),
    ('briefs', 'briefs_user_id_fkey', 'FOREIGN KEY', '^FOREIGN KEY \(user_id\) REFERENCES (public\.)?profiles\(id\) ON DELETE CASCADE$'),
    ('briefs', 'briefs_title_length', 'CHECK', '^CHECK \(\(*\(*char_length\(title\)\s*>=\s*1\)*\s+AND\s+\(*char_length\(title\)\s*<=\s*120\)*\)*\)$'),
    ('briefs', 'briefs_session_is_object', 'CHECK', '^CHECK \(\(*jsonb_typeof\(session\)\s*=\s*''object''(::text)?\)*\)$'),
    ('briefs', 'briefs_message_times_is_object', 'CHECK', '^CHECK \(\(*jsonb_typeof\(message_times\)\s*=\s*''object''(::text)?\)*\)$'),
    ('briefs', 'briefs_local_id_nonempty', 'CHECK', '^CHECK \(\(*\(*local_id IS NULL\)*\s+OR\s+\(*char_length\(btrim\(local_id\)\)\s*>\s*0\)*\)*\)$')
  ) as v(table_name, constraint_name, expected_type, def_regex)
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
      when 'x' then 'EXCLUSION'
      else con.contype::text
    end as constraint_type,
    pg_get_constraintdef(con.oid, true) as constraint_definition,
    con.convalidated as is_validated
  from pg_constraint con
  join pg_class c on c.oid = con.conrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relname in ('profiles', 'briefs')
)
select
  coalesce(e.table_name, a.table_name) as table_name,
  coalesce(e.constraint_name, a.constraint_name) as constraint_name,
  a.constraint_type,
  a.is_validated,
  a.constraint_definition,
  case
    when e.constraint_name is null then 'FAIL (unexpected constraint)'
    when a.constraint_name is null then 'FAIL (missing constraint)'
    when a.constraint_type is distinct from e.expected_type then 'FAIL (wrong constraint type)'
    when not a.is_validated then 'FAIL (constraint not validated)'
    when a.constraint_definition !~* e.def_regex then 'FAIL (unexpected constraint definition)'
    else 'PASS'
  end as status
from expected e
full outer join actual a
  on a.table_name = e.table_name
 and a.constraint_name = e.constraint_name
order by coalesce(e.table_name, a.table_name), coalesce(e.constraint_name, a.constraint_name);


-- ============================================================================
-- SECTION 9: FUTURE 30-DAY TRASH RETENTION STRATEGY (DO NOT RUN OR SCHEDULE YET)
-- ============================================================================
-- Client queries for Recently Deleted should filter:
--   deleted_at is not null and deleted_at > now() - interval '30 days'
--
-- Once retention cleanup is ready to be enabled later (e.g., via pg_cron):
--
-- delete from public.briefs
-- where deleted_at is not null
--   and deleted_at <= now() - interval '30 days';
