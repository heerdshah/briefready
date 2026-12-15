-- ============================================================================
-- BriefReady — Step 11: Automatic 30-Day Trash Cleanup (Additive Migration)
-- ============================================================================
-- Run AFTER docs/supabase/step-6-schema.sql has been applied and verified.
-- This file is strictly additive and does NOT modify or re-run Step 6 DDL.
--
-- Features added:
--   1. Partial index on public.briefs (deleted_at asc) for global daily sweeps.
--   2. Database-side trigger preventing restoration of expired trash entries
--      (> 30 days) between the exact expiry timestamp and the daily purge run.
--   3. SECURITY DEFINER cleanup function public.purge_expired_trash() with
--      all client EXECUTE privileges revoked (PUBLIC, anon, authenticated).
--   4. Daily pg_cron schedule ('briefready_purge_expired_trash' at 03:00 UTC)
--      with idempotent unschedule-before-schedule deduplication.
--   5. Read-only post-deployment verification queries.
-- ============================================================================


-- ============================================================================
-- SECTION 1: PREFLIGHT CHECKS (READ-ONLY — INSPECT BEFORE DEPLOYING)
-- ============================================================================

-- 1A. Confirm pg_cron availability and installation status
select
  a.name,
  a.default_version,
  e.extversion as installed_version,
  n.nspname as installed_schema
from pg_available_extensions a
left join pg_extension e on e.extname = a.name
left join pg_namespace n on n.oid = e.extnamespace
where a.name = 'pg_cron';

-- 1B. Check how many expired trashed rows currently await cleanup (no PII)
select
  count(*) as expired_trash_rows
from public.briefs
where deleted_at is not null
  and deleted_at <= now() - interval '30 days';


-- ============================================================================
-- SECTION 2: ADDITIVE INDEX FOR GLOBAL TRASH EXPIRY SWEEPS
-- ============================================================================

create index if not exists briefs_trash_deleted_at_idx
  on public.briefs (deleted_at asc)
  where deleted_at is not null;


-- ============================================================================
-- SECTION 3: BLOCK RESTORING EXPIRED TRASH (> 30 DAYS) AT DATABASE LEVEL
-- ============================================================================
-- Even if an expired trashed row has not yet been swept by the daily cron run,
-- clients must not be able to restore it by setting deleted_at = null.

create or replace function public.prevent_expired_brief_restore()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if old.deleted_at is not null
     and new.deleted_at is null
     and old.deleted_at <= now() - interval '30 days' then
    raise exception 'Expired trash briefs older than 30 days cannot be restored.'
      using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function public.prevent_expired_brief_restore() from public, anon, authenticated;

drop trigger if exists trg_briefs_prevent_expired_restore on public.briefs;
create trigger trg_briefs_prevent_expired_restore
  before update of deleted_at on public.briefs
  for each row
  execute function public.prevent_expired_brief_restore();


-- ============================================================================
-- SECTION 4: DATABASE-SIDE CLEANUP FUNCTION (NO CLIENT ACCESS)
-- ============================================================================
-- Deletes ONLY soft-deleted rows whose deleted_at timestamp is at least 30 days
-- old across all users. Active rows (deleted_at IS NULL) are never touched.
-- SECURITY DEFINER lets pg_cron run the sweep across all users while revoking
-- EXECUTE from PUBLIC, anon, and authenticated ensures no frontend caller can run it.

create or replace function public.purge_expired_trash()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted_count integer;
begin
  delete from public.briefs
  where deleted_at is not null
    and deleted_at <= now() - interval '30 days';

  get diagnostics v_deleted_count = row_count;
  return v_deleted_count;
end;
$$;

revoke all on function public.purge_expired_trash() from public, anon, authenticated;


-- ============================================================================
-- SECTION 5: ENABLE pg_cron AND SCHEDULE DAILY CLEANUP IDEMPOTENTLY
-- ============================================================================
-- Aborts clearly if pg_cron is unavailable on this PostgreSQL instance.
-- When pg_cron is available, removes any prior 'briefready_purge_expired_trash'
-- job first so repeated runs never create duplicate cron schedules.

do $$
begin
  if not exists (
    select 1
    from pg_available_extensions
    where name = 'pg_cron'
  ) then
    raise exception
      'pg_cron is unavailable on this PostgreSQL instance. Keep Sections 2-4 deployed and schedule public.purge_expired_trash() daily from a trusted backend cron or Supabase Scheduled Edge Function using a server-only credential.';
  end if;
end;
$$;

create extension if not exists pg_cron;

do $$
declare
  v_job_id bigint;
begin
  for v_job_id in
    select jobid
    from cron.job
    where jobname = 'briefready_purge_expired_trash'
  loop
    perform cron.unschedule(v_job_id);
  end loop;

  perform cron.schedule(
    'briefready_purge_expired_trash',
    '0 3 * * *',
    'select public.purge_expired_trash();'
  );
end;
$$;


-- ============================================================================
-- SECTION 6: POST-DEPLOYMENT VERIFICATION QUERIES (READ-ONLY — NO PII)
-- ============================================================================

-- 6A. Verify index existence, uniqueness, validity, and readiness
select
  c.relname as index_name,
  i.indisvalid,
  i.indisready,
  pg_get_indexdef(i.indexrelid) as index_def,
  case
    when c.relname = 'briefs_trash_deleted_at_idx'
     and i.indisvalid
     and i.indisready
     and pg_get_indexdef(i.indexrelid) ~ '^CREATE INDEX briefs_trash_deleted_at_idx ON (public\.)?briefs USING btree \(deleted_at\) WHERE \(deleted_at IS NOT NULL\)$'
    then 'PASS'
    else 'FAIL'
  end as status
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
join pg_index i on i.indexrelid = c.oid
where n.nspname = 'public'
  and c.relname = 'briefs_trash_deleted_at_idx';

-- 6B. Verify functions exist, search_path is pinned, and client roles have ZERO EXECUTE grants
with expected(signature, want_secdef) as (
  values
    ('purge_expired_trash()', true),
    ('prevent_expired_brief_restore()', false)
)
select
  e.signature,
  p.prosecdef as actual_security_definer,
  p.proconfig as actual_config,
  array_remove(array_agg(
    case
      when a.grantee = 0 then 'PUBLIC'
      else r.rolname
    end
  ) filter (where a.privilege_type = 'EXECUTE' and (a.grantee = 0 or r.rolname in ('anon', 'authenticated'))), null) as client_execute_grantees,
  case
    when p.oid is not null
     and p.prosecdef = e.want_secdef
     and coalesce(array_to_string(p.proconfig, ','), '') like '%search_path=public, pg_temp%'
     and coalesce(cardinality(array_remove(array_agg(a.grantee) filter (
       where a.privilege_type = 'EXECUTE' and (a.grantee = 0 or r.rolname in ('anon', 'authenticated'))
     ), null)), 0) = 0
    then 'PASS'
    else 'FAIL'
  end as status
from expected e
left join pg_proc p
  join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
  on format('%s(%s)', p.proname, pg_get_function_identity_arguments(p.oid)) = e.signature
left join lateral aclexplode(p.proacl) a on true
left join pg_roles r on r.oid = a.grantee
group by e.signature, e.want_secdef, p.oid, p.prosecdef, p.proconfig
order by e.signature;

-- 6C. Verify restore-expiry guard trigger on public.briefs
select
  t.tgname as trigger_name,
  t.tgenabled,
  pg_get_triggerdef(t.oid) as trigger_def,
  case
    when t.tgname = 'trg_briefs_prevent_expired_restore'
     and t.tgenabled in ('O', 'A')
    then 'PASS'
    else 'FAIL'
  end as status
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname = 'briefs'
  and not t.tgisinternal
  and t.tgname = 'trg_briefs_prevent_expired_restore';

-- 6D. Verify scheduled pg_cron job exists uniquely (expected count = 1)
select
  count(*) as matching_jobs,
  min(jobid) as jobid,
  min(schedule) as schedule,
  min(command) as command,
  bool_and(active) as all_active,
  case
    when count(*) = 1
     and min(schedule) = '0 3 * * *'
     and min(command) = 'select public.purge_expired_trash();'
     and bool_and(active)
    then 'PASS'
    else 'FAIL'
  end as status
from cron.job
where jobname = 'briefready_purge_expired_trash';
