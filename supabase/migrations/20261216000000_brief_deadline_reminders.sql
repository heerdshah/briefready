begin;

alter table public.briefready_reminder_preferences
  add column if not exists default_timing text not null default 'auto';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.briefready_reminder_preferences'::regclass
      and conname = 'briefready_reminder_preferences_default_timing_check'
  ) then
    alter table public.briefready_reminder_preferences
      add constraint briefready_reminder_preferences_default_timing_check
      check (default_timing in ('auto', 'today_or_tomorrow_2h', 'other_24h'));
  end if;
end;
$$;

create table if not exists public.briefready_brief_deadline_reminders (
  id uuid primary key default gen_random_uuid(),
  brief_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  brief_title text not null,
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
  constraint briefready_brief_reminders_brief_user_fk
    foreign key (brief_id, user_id)
    references public.briefs (id, user_id) on delete cascade
);

comment on table public.briefready_brief_deadline_reminders is
  'Email reminders scheduled from deadline timestamps extracted from saved brief messages.';

create index if not exists briefready_brief_reminders_due_idx
  on public.briefready_brief_deadline_reminders (status, reminder_at, next_attempt_at);

create unique index if not exists briefready_brief_reminders_one_active_per_brief_uidx
  on public.briefready_brief_deadline_reminders (brief_id)
  where status in ('scheduled', 'processing', 'failed');

do $$
begin
  if not exists (
    select 1
    from pg_trigger
    where tgrelid = 'public.briefready_brief_deadline_reminders'::regclass
      and tgname = 'briefready_brief_reminders_touch_updated_at'
      and not tgisinternal
  ) then
    create trigger briefready_brief_reminders_touch_updated_at
      before update on public.briefready_brief_deadline_reminders
      for each row execute function public.briefready_touch_deadline_record_updated_at();
  end if;
end;
$$;

alter table public.briefready_brief_deadline_reminders enable row level security;
revoke all on public.briefready_brief_deadline_reminders from anon, authenticated;
grant select on public.briefready_brief_deadline_reminders to authenticated;
grant all on public.briefready_brief_deadline_reminders to service_role;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'briefready_brief_deadline_reminders'
      and policyname = 'briefready_brief_reminders_select_own'
  ) then
    create policy briefready_brief_reminders_select_own
      on public.briefready_brief_deadline_reminders
      for select to authenticated
      using (user_id = (select auth.uid()));
  end if;
end;
$$;

create or replace function public.briefready_cancel_brief_deadline_reminders()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.done or new.deleted_at is not null then
    update public.briefready_brief_deadline_reminders
       set status = 'cancelled',
           email_delivery_status = 'cancelled',
           processing_token = null,
           processing_lease_until = null,
           next_attempt_at = null,
           cancellation_reason = case
             when new.deleted_at is not null then 'brief_deleted'
             else 'brief_completed'
           end
     where brief_id = new.id
       and user_id = new.user_id
       and status in ('scheduled', 'processing', 'failed');
  end if;
  return new;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgrelid = 'public.briefs'::regclass
      and tgname = 'briefready_cancel_brief_deadline_reminders'
      and not tgisinternal
  ) then
    create trigger briefready_cancel_brief_deadline_reminders
      after update of done, deleted_at on public.briefs
      for each row execute function public.briefready_cancel_brief_deadline_reminders();
  end if;
end;
$$;

update public.briefready_deadline_reminders
   set status = 'cancelled',
       email_delivery_status = 'cancelled',
       processing_token = null,
       processing_lease_until = null,
       next_attempt_at = null,
       cancellation_reason = 'task_reminders_replaced_by_brief_deadlines'
 where status in ('scheduled', 'processing', 'failed');

create or replace function public.briefready_claim_due_brief_reminders(p_limit integer default 20)
returns setof public.briefready_brief_deadline_reminders
language sql
security definer
set search_path = public, pg_temp
as $$
  with candidates as (
    select r.id
    from public.briefready_brief_deadline_reminders r
    join public.briefs b
      on (b.id, b.user_id) = (r.brief_id, r.user_id)
    join public.briefready_reminder_preferences pref
      on pref.user_id = r.user_id
    where (
        (r.status = 'scheduled' and r.reminder_at <= clock_timestamp())
        or (r.status = 'failed' and r.next_attempt_at is not null and r.next_attempt_at <= clock_timestamp())
        or (
          r.status = 'processing'
          and r.processing_lease_until is not null
          and r.processing_lease_until <= clock_timestamp()
        )
      )
      and b.done = false
      and b.deleted_at is null
      and pref.email_reminders_enabled
    order by r.reminder_at, r.id
    for update of r skip locked
    limit greatest(coalesce(p_limit, 20), 1)
  ),
  claimed as (
    update public.briefready_brief_deadline_reminders r
       set status = 'processing',
           email_delivery_status = 'pending',
           attempt_count = r.attempt_count + 1,
           last_attempted_at = clock_timestamp(),
           processing_token = gen_random_uuid(),
           processing_lease_until = clock_timestamp() + interval '15 minutes',
           next_attempt_at = null,
           updated_at = clock_timestamp()
      from candidates c
     where r.id = c.id
    returning r.*
  )
  select * from claimed;
$$;

create or replace function public.briefready_renew_brief_reminder_lease(
  p_reminder_id uuid,
  p_processing_token uuid
)
returns boolean
language sql
security definer
set search_path = public, pg_temp
as $$
  with renewed as (
    update public.briefready_brief_deadline_reminders
       set processing_lease_until = clock_timestamp() + interval '15 minutes',
           updated_at = clock_timestamp()
     where id = p_reminder_id
       and status = 'processing'
       and processing_token = p_processing_token
       and processing_lease_until > clock_timestamp()
    returning id
  )
  select exists (select 1 from renewed);
$$;

revoke all on function public.briefready_claim_due_brief_reminders(integer) from public, anon, authenticated;
revoke all on function public.briefready_renew_brief_reminder_lease(uuid, uuid) from public, anon, authenticated;
revoke all on function public.briefready_cancel_brief_deadline_reminders() from public, anon, authenticated;
grant execute on function public.briefready_claim_due_brief_reminders(integer) to service_role;
grant execute on function public.briefready_renew_brief_reminder_lease(uuid, uuid) to service_role;

commit;
