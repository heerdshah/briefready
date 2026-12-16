/**
 * Server-only Supabase account deletion handler for BriefReady.
 *
 * Verifies the caller's Supabase access token via `/auth/v1/user`, derives
 * the user ID strictly from that verified response, and deletes the user via
 * `/auth/v1/admin/users/{id}` using `SUPABASE_SERVICE_ROLE_KEY`.
 */

import { ReminderSyncError, verifySupabaseUser } from "./reminders.mjs";

const REQUEST_TIMEOUT_MS = 15_000;

export class AccountDeleteError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function deleteSupabaseAccountByToken({ token, cfg, fetch: fetcher = fetch }) {
  if (!cfg.supabaseUrl || !cfg.serviceRoleKey) {
    throw new AccountDeleteError(
      503,
      "account_deletion_not_configured",
      "Account deletion requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY on the server.",
    );
  }

  let uid;
  try {
    uid = await verifySupabaseUser(token, cfg, fetcher);
  } catch (err) {
    if (err instanceof ReminderSyncError) {
      if (err.code === "demo_not_allowed") {
        throw new AccountDeleteError(403, "demo_not_allowed", "Demo accounts cannot delete a Supabase account.");
      }
      throw new AccountDeleteError(err.status, err.code, err.message);
    }
    throw new AccountDeleteError(502, "auth_unavailable", "Could not verify your session.");
  }

  const base = cfg.supabaseUrl.replace(/\/+$/, "");
  let res;
  try {
    res = await fetcher(`${base}/auth/v1/admin/users/${encodeURIComponent(uid)}`, {
      method: "DELETE",
      headers: {
        apikey: cfg.serviceRoleKey,
        authorization: `Bearer ${cfg.serviceRoleKey}`,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new AccountDeleteError(
      502,
      "account_deletion_unavailable",
      "Could not reach the authentication service to delete your account.",
    );
  }

  if (!res.ok) {
    throw new AccountDeleteError(
      502,
      "account_deletion_failed",
      "Could not delete your account. Your account and saved briefs are unchanged.",
    );
  }

  return { ok: true };
}
