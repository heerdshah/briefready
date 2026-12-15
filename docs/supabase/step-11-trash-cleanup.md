# BriefReady — Step 11: Automatic 30-Day Trash Cleanup

This guide covers deploying database-side automatic cleanup for soft-deleted briefs whose `deleted_at` timestamp has passed the 30-day retention window.

It uses an **additive SQL migration** ([step-11-trash-cleanup.sql](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/docs/supabase/step-11-trash-cleanup.sql)) and never modifies or re-runs [step-6-schema.sql](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/docs/supabase/step-6-schema.sql).

---

## 1. Design Summary

| Component | Behavior |
|---|---|
| **Index** | `public.briefs_trash_deleted_at_idx` — partial B-tree index on `public.briefs (deleted_at asc) WHERE deleted_at IS NOT NULL` for efficient cross-user sweeps. |
| **Expiry Restore Guard** | Trigger `trg_briefs_prevent_expired_restore` (`public.prevent_expired_brief_restore()`) rejects `deleted_at -> null` updates on rows where `deleted_at <= now() - interval '30 days'`, blocking direct API restores during the window before the next daily sweep. |
| **Cleanup Function** | `public.purge_expired_trash()` permanently deletes rows where `deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days'` (`SECURITY DEFINER`, `search_path = public, pg_temp`). Never deletes active rows (`deleted_at IS NULL`). |
| **Privileges** | `EXECUTE` is explicitly revoked from `PUBLIC`, `anon`, and `authenticated` on both `purge_expired_trash()` and `prevent_expired_brief_restore()`. No `service_role` secret is placed in frontend code. |
| **Schedule** | Daily `pg_cron` job `briefready_purge_expired_trash` running at `03:00 UTC` (`'0 3 * * *'`) invoking `select public.purge_expired_trash();`. Unschedules any same-named job before re-creating it to avoid duplicates. |
| **Foreign Key Safety** | `profiles.current_brief_id` already clears on soft-delete (`trg_briefs_clear_current_on_delete`) and has `ON DELETE SET NULL`, so hard deletion never breaks profile references. |

---

## 2. Exact Execution Instructions (Supabase SQL Editor)

1. Open your Supabase project -> **SQL Editor**.
2. Run **Section 1 (Preflight Checks)** in [step-11-trash-cleanup.sql](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/docs/supabase/step-11-trash-cleanup.sql) first to verify `pg_cron` is listed in `pg_available_extensions` and check the current expired row count.
3. Run **Sections 2 through 5** in order.
   - Safe to re-run: uses `IF NOT EXISTS`, `CREATE OR REPLACE FUNCTION`, `DROP TRIGGER IF EXISTS`, `CREATE EXTENSION IF NOT EXISTS pg_cron`, and removes any pre-existing `briefready_purge_expired_trash` `pg_cron` entry before scheduling.
4. Run **Section 6 (Post-Deployment Verification Queries)** and confirm all four checks report `PASS` (`status = 'PASS'`, `matching_jobs = 1`, zero `client_execute_grantees`).
5. *(Optional manual smoke test after deployment)*: Run `select public.purge_expired_trash();` once as the SQL Editor role (`postgres`) and inspect `cron.job_run_details` after the next `03:00 UTC` run:
   ```sql
   select jobid, runid, status, return_message, start_time, end_time
   from cron.job_run_details
   where jobid = (select jobid from cron.job where jobname = 'briefready_purge_expired_trash')
   order by start_time desc
   limit 10;
   ```

---

## 3. Fallback If `pg_cron` Is Unavailable

If **Section 5** raises `'pg_cron is unavailable on this PostgreSQL instance'`:
1. Keep **Sections 2–4** deployed (`briefs_trash_deleted_at_idx`, `trg_briefs_prevent_expired_restore`, `purge_expired_trash()`).
2. Do **not** grant `EXECUTE` on `public.purge_expired_trash()` to `anon` or `authenticated`, and do **not** treat client-side query filtering as deletion.
3. Schedule a daily HTTP trigger (`0 3 * * *`) using either:
   - A **Supabase Scheduled Edge Function** (or external cron invoking our **FastAPI backend** endpoint) authenticated server-side with `SUPABASE_SERVICE_ROLE_KEY` (stored strictly in server environment secrets, never in `VITE_*` / React code), calling `public.purge_expired_trash()` or executing the `DELETE ... WHERE deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days'` query.

---

## 4. Rollback SQL (Only If Reverting Step 11)

```sql
begin;

do $$
declare
  v_job_id bigint;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    for v_job_id in
      select jobid from cron.job where jobname = 'briefready_purge_expired_trash'
    loop
      perform cron.unschedule(v_job_id);
    end loop;
  end if;
end;
$$;

drop trigger if exists trg_briefs_prevent_expired_restore on public.briefs;
drop function if exists public.prevent_expired_brief_restore();
drop function if exists public.purge_expired_trash();
drop index if exists public.briefs_trash_deleted_at_idx;

commit;
```
