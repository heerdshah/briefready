-- BriefReady: Add genuine completion timestamps (`completed_at`) to `public.briefs`.
-- Additive migration preserving existing data, RLS policies, and pre-migration rows.
-- Existing completed rows keep `completed_at = NULL` (never backfilled with migration time or `updated_at`).

begin;

alter table public.briefs
  add column if not exists completed_at timestamptz null;

comment on column public.briefs.completed_at is
  'ISO timestamp recorded when the brief is marked completed in History; NULL when incomplete or for legacy completed briefs without recorded completion timestamps.';

create index if not exists briefs_active_completed_at_idx
  on public.briefs (user_id, completed_at)
  where deleted_at is null and completed_at is not null;

-- Prevent inserting an incomplete brief with a stale `completed_at`, while allowing
-- legacy completed briefs (`done = true`, `completed_at = NULL`) to migrate untouched.
create or replace function public.handle_brief_before_insert()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if not new.done then
    new.completed_at := null;
  else
    new.completed_at := coalesce(new.completed_at, now());
  end if;
  return new;
end;
$$;

revoke all on function public.handle_brief_before_insert() from public, anon, authenticated;

drop trigger if exists trg_briefs_before_insert on public.briefs;
create trigger trg_briefs_before_insert
  before insert on public.briefs
  for each row
  execute function public.handle_brief_before_insert();

-- Enforce immutable columns, selective `updated_at`, and consistent `completed_at`
-- transitions whenever a brief is updated.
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

  if not new.done then
    new.completed_at := null;
  elsif not old.done and new.done then
    new.completed_at := coalesce(new.completed_at, now());
  else
    -- Already completed: preserve existing `completed_at` (including NULL for legacy rows).
    new.completed_at := old.completed_at;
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

commit;
