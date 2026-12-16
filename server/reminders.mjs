/**
 * Server-only deadline reminder synchronization for BriefReady.
 *
 * `public.briefready_deadline_reminders` allows authenticated browser clients
 * SELECT-only access and reserves INSERT/UPDATE/DELETE for `service_role`.
 * This module verifies the caller's Supabase JWT via `/auth/v1/user`, derives
 * `user_id` exclusively from that verified identity, and reconciles active
 * reminders (`scheduled | processing | failed`) with the user's tasks,
 * owning briefs, and preferences without creating duplicates.
 */

const VALID_POLICIES = new Set(["today_or_tomorrow_2h", "other_24h"]);
const RESERVED_DEMO_USERNAMES = new Set(["demo_freelancer", "demo_studio"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REQUEST_TIMEOUT_MS = 15_000;

export class ReminderSyncError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function isValidTimeZone(tz) {
  if (typeof tz !== "string" || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

export function normalizePolicy(policy) {
  return VALID_POLICIES.has(policy) ? policy : null;
}

function validTiming(timing) {
  return timing === "auto" || VALID_POLICIES.has(timing);
}

function localDayKey(date, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function resolveBriefReminderPolicy(deadlineIso, timing, timezone, nowMs = Date.now()) {
  if (!validTiming(timing) || !isValidTimeZone(timezone)) return null;
  if (timing !== "auto") return timing;
  const deadlineMs = Date.parse(deadlineIso);
  if (!Number.isFinite(deadlineMs)) return null;

  const today = localDayKey(new Date(nowMs), timezone);
  const [year, month, day] = today.split("-").map(Number);
  const tomorrow = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
  const dueDay = localDayKey(new Date(deadlineMs), timezone);
  return dueDay <= tomorrow ? "today_or_tomorrow_2h" : "other_24h";
}

export function computeReminderAtIso(deadlineIso, policy, nowMs = Date.now()) {
  const validPolicy = normalizePolicy(policy);
  if (!validPolicy || typeof deadlineIso !== "string") return null;
  const deadlineMs = Date.parse(deadlineIso);
  if (!Number.isFinite(deadlineMs) || deadlineMs <= nowMs) return null;

  const offsetMs = validPolicy === "today_or_tomorrow_2h" ? 2 * 3_600_000 : 24 * 3_600_000;
  const scheduledMs = Math.max(nowMs, deadlineMs - offsetMs);
  return new Date(scheduledMs).toISOString();
}

function sameInstant(a, b) {
  const msA = Date.parse(a ?? "");
  const msB = Date.parse(b ?? "");
  return Number.isFinite(msA) && Number.isFinite(msB) && msA === msB;
}

export function desiredReminderForTask({ task, brief, preferences, nowMs = Date.now() }) {
  if (!preferences?.email_reminders_enabled) return null;
  if (!task || task.deleted_at !== null || task.completed_at !== null) return null;
  if (!brief || brief.done === true || brief.deleted_at !== null) return null;

  const policy = normalizePolicy(task.reminder_policy);
  if (!policy) return null;

  const timezone = typeof task.timezone === "string" && isValidTimeZone(task.timezone)
    ? task.timezone.trim()
    : isValidTimeZone(preferences.timezone)
      ? preferences.timezone.trim()
      : null;
  if (!timezone) return null;

  const deadlineMs = Date.parse(task.deadline_at ?? "");
  if (!Number.isFinite(deadlineMs) || deadlineMs <= nowMs) return null;

  const reminderAt = computeReminderAtIso(task.deadline_at, policy, nowMs);
  if (!reminderAt) return null;

  const originalDeadline = typeof task.original_deadline === "string" && task.original_deadline.trim()
    ? task.original_deadline.trim().slice(0, 120)
    : new Date(deadlineMs).toISOString();

  return {
    task_id: task.id,
    project_id: task.project_id,
    user_id: task.user_id,
    original_deadline: originalDeadline,
    deadline_at: new Date(deadlineMs).toISOString(),
    timezone,
    reminder_at: reminderAt,
    reminder_policy: policy,
  };
}

export function reminderMatchesTarget(row, target, nowMs = Date.now()) {
  if (!row || !target) return false;
  if (row.status !== "scheduled") return false;
  const rowReminderMs = Date.parse(row.reminder_at ?? "");
  const targetReminderMs = Date.parse(target.reminder_at ?? "");
  const bothImminent =
    Number.isFinite(rowReminderMs) &&
    Number.isFinite(targetReminderMs) &&
    rowReminderMs <= nowMs &&
    targetReminderMs <= nowMs;

  return (
    row.project_id === target.project_id &&
    row.original_deadline === target.original_deadline &&
    row.reminder_policy === target.reminder_policy &&
    row.timezone === target.timezone &&
    sameInstant(row.deadline_at, target.deadline_at) &&
    (bothImminent || sameInstant(row.reminder_at, target.reminder_at))
  );
}

export async function verifySupabaseUser(token, cfg, fetcher = fetch) {
  if (!cfg.supabaseUrl || !cfg.serviceRoleKey) {
    throw new ReminderSyncError(
      503,
      "reminders_not_configured",
      "Reminder scheduling requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY on the server.",
    );
  }
  const cleanToken = typeof token === "string" ? token.trim() : "";
  if (!cleanToken) {
    throw new ReminderSyncError(401, "unauthorized", "Authentication required.");
  }

  const base = cfg.supabaseUrl.replace(/\/+$/, "");
  let res;
  try {
    res = await fetcher(`${base}/auth/v1/user`, {
      method: "GET",
      headers: {
        apikey: cfg.serviceRoleKey,
        authorization: `Bearer ${cleanToken}`,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new ReminderSyncError(502, "auth_unavailable", "Could not verify your session.");
  }

  if (!res.ok) {
    throw new ReminderSyncError(401, "invalid_session", "Your session has expired. Please sign in again.");
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new ReminderSyncError(502, "auth_invalid_response", "Invalid response from authentication service.");
  }

  const user = data?.user ?? data;
  const uid = typeof user?.id === "string" ? user.id : "";
  if (!UUID_RE.test(uid)) {
    throw new ReminderSyncError(401, "invalid_session", "Your session could not be verified.");
  }

  const username = typeof user?.user_metadata?.username === "string"
    ? user.user_metadata.username.trim().toLowerCase()
    : "";
  if (RESERVED_DEMO_USERNAMES.has(username)) {
    throw new ReminderSyncError(403, "demo_not_allowed", "Demo accounts cannot schedule Supabase reminders.");
  }

  return uid;
}

export async function syncRemindersForUser({
  token,
  taskIds,
  cfg,
  fetch: fetcher = fetch,
  now = () => Date.now(),
}) {
  const uid = await verifySupabaseUser(token, cfg, fetcher);
  const base = cfg.supabaseUrl.replace(/\/+$/, "");
  const headers = {
    apikey: cfg.serviceRoleKey,
    authorization: `Bearer ${cfg.serviceRoleKey}`,
    "content-type": "application/json",
  };

  let filterIds = null;
  if (Array.isArray(taskIds)) {
    const clean = taskIds
      .filter((id) => typeof id === "string" && UUID_RE.test(id.trim()))
      .map((id) => id.trim());
    if (clean.length !== taskIds.length || clean.length > 50) {
      throw new ReminderSyncError(400, "invalid_request", "Invalid task ID filter.");
    }
    filterIds = [...new Set(clean)];
    if (filterIds.length === 0) {
      return { ok: true, scheduled: 0, cancelled: 0, reminders: [] };
    }
  }

  const requestJson = async (path, init = {}, label = "supabase") => {
    let response;
    try {
      response = await fetcher(`${base}${path}`, {
        ...init,
        headers: { ...headers, ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new ReminderSyncError(502, `${label}_unavailable`, "Could not reach database service.");
    }
    if (!response.ok) {
      const err = new ReminderSyncError(502, `${label}_http_${response.status}`, "Database synchronization failed.");
      err.httpStatus = response.status;
      throw err;
    }
    const text = await response.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new ReminderSyncError(502, `${label}_invalid_response`, "Invalid database response.");
    }
  };

  // 1. Read user preferences, tasks, owning briefs, and active reminders scoped strictly to verified uid.
  const prefQuery = new URLSearchParams({
    user_id: `eq.${uid}`,
    select: "user_id,email_reminders_enabled,timezone",
  });
  const prefRows = await requestJson(`/rest/v1/briefready_reminder_preferences?${prefQuery}`, {}, "preferences");
  const preferences = Array.isArray(prefRows) && prefRows[0]
    ? prefRows[0]
    : { user_id: uid, email_reminders_enabled: false, timezone: "UTC" };

  const taskQuery = new URLSearchParams({
    user_id: `eq.${uid}`,
    select: "id,project_id,user_id,title,original_deadline,deadline_at,timezone,reminder_policy,reminder_at,completed_at,deleted_at",
  });
  if (filterIds) {
    taskQuery.set("id", `in.(${filterIds.join(",")})`);
  }
  const tasks = (await requestJson(`/rest/v1/briefready_tasks?${taskQuery}`, {}, "tasks")) ?? [];

  const briefQuery = new URLSearchParams({
    user_id: `eq.${uid}`,
    select: "id,done,deleted_at",
  });
  const briefs = (await requestJson(`/rest/v1/briefs?${briefQuery}`, {}, "briefs")) ?? [];
  const briefById = new Map(briefs.map((b) => [b.id, b]));

  const activeQuery = new URLSearchParams({
    user_id: `eq.${uid}`,
    status: "in.(scheduled,processing,failed)",
    select: "id,task_id,project_id,original_deadline,deadline_at,timezone,reminder_at,reminder_policy,status",
  });
  if (filterIds) {
    activeQuery.set("task_id", `in.(${filterIds.join(",")})`);
  }
  const activeReminders = (await requestJson(`/rest/v1/briefready_deadline_reminders?${activeQuery}`, {}, "reminders")) ?? [];

  const activeByTask = new Map();
  for (const r of activeReminders) {
    const list = activeByTask.get(r.task_id) ?? [];
    list.push(r);
    activeByTask.set(r.task_id, list);
  }

  let scheduled = 0;
  let cancelled = 0;
  const nowMs = now();
  const taskSet = new Set(tasks.map((t) => t.id));

  const cancelRow = async (row, reason) => {
    const patchQuery = new URLSearchParams({
      id: `eq.${row.id}`,
      user_id: `eq.${uid}`,
      status: "in.(scheduled,processing,failed)",
    });
    const rows = await requestJson(
      `/rest/v1/briefready_deadline_reminders?${patchQuery}`,
      {
        method: "PATCH",
        headers: { prefer: "return=representation" },
        body: JSON.stringify({
          status: "cancelled",
          email_delivery_status: "cancelled",
          processing_token: null,
          processing_lease_until: null,
          cancellation_reason: reason,
        }),
      },
      "reminder_cancel",
    );
    if (Array.isArray(rows) && rows.length > 0) cancelled += rows.length;
  };

  // Cancel any orphaned active reminders whose task_id wasn't returned.
  for (const [taskId, list] of activeByTask.entries()) {
    if (!taskSet.has(taskId)) {
      for (const r of list) await cancelRow(r, "task_unavailable");
    }
  }

  // 2. Reconcile each task cleanly.
  for (const task of tasks) {
    const brief = briefById.get(task.project_id) ?? null;
    const target = desiredReminderForTask({ task, brief, preferences, nowMs });
    const existing = activeByTask.get(task.id) ?? [];

    if (!target) {
      const reason = task.deleted_at !== null
        ? "task_deleted"
        : task.completed_at !== null
          ? "task_completed"
          : !preferences.email_reminders_enabled
            ? "preferences_disabled"
            : brief?.deleted_at !== null
              ? "project_deleted"
              : brief?.done
                ? "project_completed"
                : "deadline_not_schedulable";
      for (const row of existing) {
        await cancelRow(row, reason);
      }
      continue;
    }

    const matching = existing.find((row) => reminderMatchesTarget(row, target, nowMs));
    if (matching) {
      for (const row of existing) {
        if (row.id !== matching.id) await cancelRow(row, "superseded");
      }
      continue;
    }

    for (const row of existing) {
      await cancelRow(row, "rescheduled");
    }

    try {
      await requestJson(
        "/rest/v1/briefready_deadline_reminders",
        {
          method: "POST",
          headers: { prefer: "return=representation" },
          body: JSON.stringify({
            ...target,
            status: "scheduled",
            email_delivery_status: "pending",
          }),
        },
        "reminder_insert",
      );
      scheduled += 1;
    } catch (err) {
      // Unique partial index protects against concurrent double-click races; ignore 409 conflict cleanly.
      if (err?.httpStatus !== 409) throw err;
    }
  }

  // 3. Return latest sanitized reminder rows for the user/tasks.
  const outQuery = new URLSearchParams({
    user_id: `eq.${uid}`,
    select: "id,task_id,project_id,original_deadline,deadline_at,timezone,reminder_at,reminder_policy,status,email_delivery_status,attempt_count,last_attempted_at,sent_at,next_attempt_at,cancellation_reason,created_at,updated_at",
    order: "created_at.desc",
  });
  if (filterIds) {
    outQuery.set("task_id", `in.(${filterIds.join(",")})`);
  }
  const reminders = (await requestJson(`/rest/v1/briefready_deadline_reminders?${outQuery}`, {}, "reminders_out")) ?? [];

  return { ok: true, scheduled, cancelled, reminders };
}

export async function syncBriefDeadlineRemindersForUser({
  token,
  briefIds,
  briefDeadlines,
  cfg,
  fetch: fetcher = fetch,
  now = () => Date.now(),
}) {
  const uid = await verifySupabaseUser(token, cfg, fetcher);
  if (
    !Array.isArray(briefIds) ||
    briefIds.length > 100 ||
    briefIds.some((id) => typeof id !== "string" || !UUID_RE.test(id))
  ) {
    throw new ReminderSyncError(400, "invalid_request", "Invalid brief ID list.");
  }
  if (!Array.isArray(briefDeadlines) || briefDeadlines.length > briefIds.length) {
    throw new ReminderSyncError(400, "invalid_request", "Invalid brief deadline list.");
  }
  const scopedIds = [...new Set(briefIds)];
  const scopedSet = new Set(scopedIds);
  const targets = new Map();
  for (const target of briefDeadlines) {
    const deadlineMs = Date.parse(target?.deadlineAt ?? "");
    if (
      typeof target?.briefId !== "string" ||
      !UUID_RE.test(target.briefId) ||
      !scopedSet.has(target.briefId) ||
      typeof target?.originalDeadline !== "string" ||
      !target.originalDeadline.trim() ||
      target.originalDeadline.length > 120 ||
      !Number.isFinite(deadlineMs)
    ) {
      throw new ReminderSyncError(400, "invalid_request", "Invalid brief deadline.");
    }
    if (targets.has(target.briefId)) {
      throw new ReminderSyncError(400, "invalid_request", "Duplicate brief deadline.");
    }
    targets.set(target.briefId, {
      brief_id: target.briefId,
      original_deadline: target.originalDeadline.trim(),
      deadline_at: new Date(deadlineMs).toISOString(),
    });
  }

  const base = cfg.supabaseUrl.replace(/\/+$/, "");
  const headers = {
    apikey: cfg.serviceRoleKey,
    authorization: `Bearer ${cfg.serviceRoleKey}`,
    "content-type": "application/json",
  };
  const requestJson = async (path, init = {}, label = "supabase") => {
    let response;
    try {
      response = await fetcher(`${base}${path}`, {
        ...init,
        headers: { ...headers, ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new ReminderSyncError(502, `${label}_unavailable`, "Could not reach database service.");
    }
    if (!response.ok) {
      const err = new ReminderSyncError(502, `${label}_http_${response.status}`, "Database synchronization failed.");
      err.httpStatus = response.status;
      throw err;
    }
    const text = await response.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new ReminderSyncError(502, `${label}_invalid_response`, "Invalid database response.");
    }
  };

  const prefQuery = new URLSearchParams({
    user_id: `eq.${uid}`,
    select: "user_id,email_reminders_enabled,timezone,default_timing",
  });
  const prefRows = await requestJson(`/rest/v1/briefready_reminder_preferences?${prefQuery}`, {}, "preferences");
  const preferences = Array.isArray(prefRows) && prefRows[0]
    ? prefRows[0]
    : { user_id: uid, email_reminders_enabled: false, timezone: "UTC", default_timing: "auto" };
  const timezone = isValidTimeZone(preferences.timezone) ? preferences.timezone.trim() : "UTC";

  if (scopedIds.length === 0) return { ok: true, scheduled: 0, cancelled: 0, reminders: [] };
  const ids = `in.(${scopedIds.join(",")})`;
  const briefsQuery = new URLSearchParams({
    user_id: `eq.${uid}`,
    id: ids,
    select: "id,title,done,deleted_at",
  });
  const briefs = (await requestJson(`/rest/v1/briefs?${briefsQuery}`, {}, "briefs")) ?? [];
  const briefById = new Map(briefs.map((brief) => [brief.id, brief]));

  const activeQuery = new URLSearchParams({
    user_id: `eq.${uid}`,
    brief_id: ids,
    status: "in.(scheduled,processing,failed)",
    select: "id,brief_id,brief_title,original_deadline,deadline_at,timezone,reminder_at,reminder_policy,status",
  });
  const activeRows = (await requestJson(
    `/rest/v1/briefready_brief_deadline_reminders?${activeQuery}`,
    {},
    "brief_reminders",
  )) ?? [];
  const activeByBrief = new Map();
  for (const row of activeRows) {
    const rows = activeByBrief.get(row.brief_id) ?? [];
    rows.push(row);
    activeByBrief.set(row.brief_id, rows);
  }

  let scheduled = 0;
  let cancelled = 0;
  const nowMs = now();
  const cancelRow = async (row, reason) => {
    const patchQuery = new URLSearchParams({
      id: `eq.${row.id}`,
      user_id: `eq.${uid}`,
      status: "in.(scheduled,processing,failed)",
    });
    const rows = await requestJson(
      `/rest/v1/briefready_brief_deadline_reminders?${patchQuery}`,
      {
        method: "PATCH",
        headers: { prefer: "return=representation" },
        body: JSON.stringify({
          status: "cancelled",
          email_delivery_status: "cancelled",
          processing_token: null,
          processing_lease_until: null,
          cancellation_reason: reason,
        }),
      },
      "brief_reminder_cancel",
    );
    if (Array.isArray(rows) && rows.length > 0) cancelled += rows.length;
  };

  for (const briefId of scopedIds) {
    const brief = briefById.get(briefId);
    const target = targets.get(briefId);
    const current = activeByBrief.get(briefId) ?? [];
    const deadlineMs = Date.parse(target?.deadline_at ?? "");
    const policy = target && preferences.email_reminders_enabled && brief && !brief.done && !brief.deleted_at &&
      Number.isFinite(deadlineMs) && deadlineMs > nowMs
      ? resolveBriefReminderPolicy(target.deadline_at, preferences.default_timing ?? "auto", timezone, nowMs)
      : null;
    const reminderAt = policy ? computeReminderAtIso(target.deadline_at, policy, nowMs) : null;
    const desired = reminderAt && brief
      ? {
          ...target,
          brief_id: briefId,
          brief_title: String(brief.title ?? "Your brief").slice(0, 120),
          user_id: uid,
          timezone,
          reminder_at: reminderAt,
          reminder_policy: policy,
        }
      : null;

    if (!desired) {
      const reason = !preferences.email_reminders_enabled
        ? "preferences_disabled"
        : !brief
          ? "brief_unavailable"
          : brief.done
            ? "brief_completed"
            : brief.deleted_at
              ? "brief_deleted"
              : "deadline_not_schedulable";
      for (const row of current) await cancelRow(row, reason);
      continue;
    }

    const matching = current.find((row) =>
      row.status === "scheduled" &&
      row.brief_title === desired.brief_title &&
      row.original_deadline === desired.original_deadline &&
      row.timezone === desired.timezone &&
      row.reminder_policy === desired.reminder_policy &&
      sameInstant(row.deadline_at, desired.deadline_at) &&
      ((Date.parse(row.reminder_at) <= nowMs && Date.parse(desired.reminder_at) <= nowMs) ||
        sameInstant(row.reminder_at, desired.reminder_at)),
    );
    if (matching) {
      for (const row of current) if (row.id !== matching.id) await cancelRow(row, "superseded");
      continue;
    }

    for (const row of current) await cancelRow(row, "rescheduled");
    try {
      await requestJson(
        "/rest/v1/briefready_brief_deadline_reminders",
        {
          method: "POST",
          headers: { prefer: "return=representation" },
          body: JSON.stringify({
            ...desired,
            status: "scheduled",
            email_delivery_status: "pending",
          }),
        },
        "brief_reminder_insert",
      );
      scheduled += 1;
    } catch (error) {
      if (error?.httpStatus !== 409) throw error;
    }
  }

  const outQuery = new URLSearchParams({
    user_id: `eq.${uid}`,
    brief_id: ids,
    select: "id,brief_id,brief_title,original_deadline,deadline_at,timezone,reminder_at,reminder_policy,status,email_delivery_status,attempt_count,last_attempted_at,sent_at,next_attempt_at,cancellation_reason,created_at,updated_at",
    order: "created_at.desc",
  });
  const reminders = (await requestJson(
    `/rest/v1/briefready_brief_deadline_reminders?${outQuery}`,
    {},
    "brief_reminders_out",
  )) ?? [];

  return { ok: true, scheduled, cancelled, reminders };
}
