# Deadline reminder worker

The `deadline-reminder-worker` Supabase Edge Function claims due rows from
`public.briefready_brief_deadline_reminders`, looks up each owner's Auth email,
sends through Resend, and writes the result back using the processing token.
Reminders are derived from deadline fields in saved briefs, not from a separate
manual task list. The authenticated `/api/reminders/sync` route in
`server/index.mjs` verifies the user and synchronizes parsed brief deadlines.

Signed-in users can enable or disable email reminders in Account >
Notifications. The preference, timezone, and timing rule are stored per user;
email reminders default to disabled. Automatic timing is two hours before
deadlines today or tomorrow, and 24 hours before later deadlines. If that
reminder time has already passed but the deadline is still in the future, the
reminder is queued immediately. Past deadlines and completed or deleted briefs
are not emailed.

## Reminder synchronization server

The app's `VITE_API_URL` must point to the running BriefReady server, which
handles `/api/reminders/sync`. That server needs `SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` in its server-only environment to synchronize
reminder rows. Never expose the service-role key through a `VITE_*` variable.
The synchronization route does not send email; the scheduled worker above
handles delivery.

## Required secrets

Deploy the function, then configure these Edge Function secrets in Supabase:

| Secret | Purpose |
|---|---|
| `RESEND_API_KEY` | Resend API credential. |
| `RESEND_FROM_EMAIL` | Verified sender, for example `BriefReady <reminders@example.com>`. |
| `DEADLINE_REMINDER_WORKER_SECRET` | Random secret of at least 32 characters, also stored in Vault for the cron request header. |
| `APP_URL` | HTTPS application origin used for the "Open BriefReady" link. |

Supabase provides `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to deployed
Edge Functions. Keep those and the worker secret server-side; never add them to
a `VITE_*` variable or browser code. The function also checks
`x-worker-secret`; scheduled requests must send this header in addition to the
service-role bearer token accepted by the Edge Function gateway.

## Deploy and schedule

Apply the pending Supabase migrations before deploying the updated function.
The app and Render server must also be deployed with the same commit:

```text
supabase link --project-ref <your-project-ref>
supabase db push
supabase functions deploy deadline-reminder-worker
```

For automatic runs, use the existing `pg_cron` installation and enable
`pg_net` if it is not already enabled. Store these three values in Supabase
Vault using the Dashboard: the project URL (`briefready_project_url`), the
service-role key (`briefready_service_role_key`), and the same worker secret
(`deadline_reminder_worker_secret`). Do not paste credentials into a committed
SQL file.

Run the following scheduling SQL only after deploying the function and storing
the Vault values. It creates a separate five-minute job and only replaces a job
with its own name; it does not change `briefready_purge_expired_trash`.

```sql
do $$
declare
  v_job_id bigint;
begin
  for v_job_id in
    select jobid
    from cron.job
    where jobname = 'briefready_deadline_reminder_worker'
  loop
    perform cron.unschedule(v_job_id);
  end loop;
end;
$$;

select cron.schedule(
  'briefready_deadline_reminder_worker',
  '*/5 * * * *',
  $job$
    select net.http_post(
      url := (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'briefready_project_url'
      ) || '/functions/v1/deadline-reminder-worker',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'briefready_service_role_key'
        ),
        'x-worker-secret', (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'deadline_reminder_worker_secret'
        )
      ),
      body := '{}'::jsonb
    );
  $job$
);
```

Verify that only one job with this name is active:

```sql
select jobname, schedule, active
from cron.job
where jobname = 'briefready_deadline_reminder_worker';
```

## Processing and recovery

- The worker claims at most five reminders per invocation. PostgreSQL's
  `FOR UPDATE SKIP LOCKED` claim function handles concurrent invocations.
- Each claimed row has a 15-minute lease and a processing token. The worker
  renews the lease before sending and does not send if renewal fails.
- Database updates match the reminder ID, `processing` status, and token. A
  stale worker therefore cannot finalize a reminder reclaimed by another run.
- Resend receives a stable per-reminder idempotency key to reduce duplicate
  delivery if a send succeeds but the database writeback is interrupted.
- Delivery failures are retried after 5, 15, 60, and 180 minutes. After five
  attempts the reminder remains failed without another retry time. Missing Auth
  email is recorded as skipped.
- The worker returns per-reminder statuses and logs only IDs and safe error
  codes, not recipient addresses, email contents, or credentials.

The worker does not create its own cron job during deployment. Its schedule is
the separate additive job above. The existing Step 11 trash-cleanup job is
left untouched.

The new migration cancels pending reminders from the retired manual-task
feature. It leaves the old task data and table in place; the worker no longer
claims those rows.

## Local checks

Run the dependency-free reminder tests from the repository root:

```text
node --test supabase/functions/deadline-reminder-worker/core.test.mjs server/reminders.test.mjs
```

These mock Supabase and Resend HTTP calls. They do not prove live Supabase
permissions, server deployment, Resend sender verification, or scheduled
invocation; verify those in a controlled project after configuring its secrets.
