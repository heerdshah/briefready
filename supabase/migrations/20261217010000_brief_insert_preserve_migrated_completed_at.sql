-- BriefReady: Preserve unknown completion timestamps (`completed_at = NULL`) when
-- migrating legacy localStorage briefs (`local_id IS NOT NULL`), while still ensuring
-- normal cloud inserts (`local_id IS NULL`) with `done = true` receive a timestamp.
--
-- Strictly additive migration: does NOT modify 20261217000000_brief_completed_at.sql,
-- does NOT alter `handle_brief_before_update()`, reminder triggers, RLS policies, or grants.

begin;

do $$
begin
  if to_regclass('public.briefs') is null then
    raise exception 'Requires public.briefs from Step 6 / 20261217000000 schema.';
  end if;
end;
$$;

create or replace function public.handle_brief_before_insert()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if not new.done then
    new.completed_at := null;
  elsif new.local_id is null then
    new.completed_at := coalesce(new.completed_at, now());
  end if;
  return new;
end;
$$;

revoke all on function public.handle_brief_before_insert() from public, anon, authenticated;

do $$
begin
  if not exists (
    select 1
    from pg_trigger
    where tgrelid = 'public.briefs'::regclass
      and tgname = 'trg_briefs_before_insert'
      and not tgisinternal
  ) then
    create trigger trg_briefs_before_insert
      before insert on public.briefs
      for each row
      execute function public.handle_brief_before_insert();
  end if;
end;
$$;

commit;
