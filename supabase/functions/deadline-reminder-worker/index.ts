import { createReminderWorker } from "./core.mjs";

Deno.serve(createReminderWorker({
  supabaseUrl: Deno.env.get("SUPABASE_URL") ?? "",
  serviceRoleKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  resendApiKey: Deno.env.get("RESEND_API_KEY") ?? "",
  resendFromEmail: Deno.env.get("RESEND_FROM_EMAIL") ?? "",
  workerSecret: Deno.env.get("DEADLINE_REMINDER_WORKER_SECRET") ?? "",
  appUrl: Deno.env.get("APP_URL") ?? "",
}));
