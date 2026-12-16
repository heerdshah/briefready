import type { AuthSource } from "./auth";
import { createCloudBriefId, flushCloudSaves } from "./cloudStorage";
import {
  computeReminderAt,
  detectBrowserTimeZone,
  formatDeadlineInZone,
  isValidTimeZone,
  localDateTimeToUtcIso,
  resolveReminderPolicy,
  type DefaultReminderTiming,
  type DeliveryStatus,
  type ReminderPolicy,
  type ReminderStatus,
} from "./reminderMath";
import { supabase } from "./supabase";

const RESERVED_DEMO_USERNAMES = new Set(["demo_freelancer", "demo_studio"]);
const TIMING_PREF_PREFIX = "briefready:reminder_timing:v1";
const DEMO_TASKS_PREFIX = "briefready:demo_tasks:v1";
const DEMO_PREFS_PREFIX = "briefready:demo_prefs:v1";

const API_BASE: string = ((import.meta as unknown as { env?: { VITE_API_URL?: string } }).env?.VITE_API_URL ?? "")
  .trim()
  .replace(/\/+$/, "");

export type ReminderResult<T = void> = T extends void
  ? { ok: true } | { ok: false; error: string }
  : { ok: true; data: T } | { ok: false; error: string };

export interface BriefTask {
  id: string;
  projectId: string;
  title: string;
  originalDeadline: string | null;
  deadlineAt: string | null;
  timezone: string | null;
  reminderPolicy: ReminderPolicy | null;
  reminderAt: string | null;
  completedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskReminder {
  id: string;
  taskId: string;
  projectId: string;
  originalDeadline: string;
  deadlineAt: string;
  timezone: string;
  reminderAt: string;
  reminderPolicy: ReminderPolicy;
  status: ReminderStatus;
  emailDeliveryStatus: DeliveryStatus;
  attemptCount: number;
  lastAttemptedAt: string | null;
  sentAt: string | null;
  nextAttemptAt: string | null;
  cancellationReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReminderPreferences {
  emailRemindersEnabled: boolean;
  timezone: string;
  defaultTiming: DefaultReminderTiming;
  updatedAt: string | null;
}

export interface ReminderWorkspaceData {
  tasks: BriefTask[];
  preferences: ReminderPreferences;
  remindersByTask: Record<string, TaskReminder>;
}

export interface TaskInput {
  projectId: string;
  title: string;
  deadlineDate: string;
  deadlineTime: string;
  originalDeadline?: string;
  timezone: string;
  timingChoice: DefaultReminderTiming;
}

interface TaskRow {
  id: string;
  project_id: string;
  user_id: string;
  title: string;
  original_deadline: string | null;
  deadline_at: string | null;
  timezone: string | null;
  reminder_policy: ReminderPolicy | null;
  reminder_at: string | null;
  completed_at: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

interface PreferenceRow {
  user_id: string;
  email_reminders_enabled: boolean;
  timezone: string;
  updated_at: string;
}

interface ReminderRow {
  id: string;
  task_id: string;
  project_id: string;
  original_deadline: string;
  deadline_at: string;
  timezone: string;
  reminder_at: string;
  reminder_policy: ReminderPolicy;
  status: ReminderStatus;
  email_delivery_status: DeliveryStatus;
  attempt_count: number;
  last_attempted_at: string | null;
  sent_at: string | null;
  next_attempt_at: string | null;
  cancellation_reason: string | null;
  created_at: string;
  updated_at: string;
}

function rowToTask(r: TaskRow): BriefTask {
  return {
    id: r.id,
    projectId: r.project_id,
    title: r.title,
    originalDeadline: r.original_deadline,
    deadlineAt: r.deadline_at,
    timezone: r.timezone,
    reminderPolicy: r.reminder_policy,
    reminderAt: r.reminder_at,
    completedAt: r.completed_at,
    deletedAt: r.deleted_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function rowToReminder(r: ReminderRow): TaskReminder {
  return {
    id: r.id,
    taskId: r.task_id,
    projectId: r.project_id,
    originalDeadline: r.original_deadline,
    deadlineAt: r.deadline_at,
    timezone: r.timezone,
    reminderAt: r.reminder_at,
    reminderPolicy: r.reminder_policy,
    status: r.status,
    emailDeliveryStatus: r.email_delivery_status,
    attemptCount: r.attempt_count,
    lastAttemptedAt: r.last_attempted_at,
    sentAt: r.sent_at,
    nextAttemptAt: r.next_attempt_at,
    cancellationReason: r.cancellation_reason,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapRemindersByTask(rows: ReminderRow[]): Record<string, TaskReminder> {
  const out: Record<string, TaskReminder> = {};
  for (const row of rows) {
    if (!out[row.task_id]) out[row.task_id] = rowToReminder(row);
  }
  return out;
}

function readTimingPref(scopeKey: string): DefaultReminderTiming {
  try {
    const raw = localStorage.getItem(`${TIMING_PREF_PREFIX}:${scopeKey}`);
    if (raw === "today_or_tomorrow_2h" || raw === "other_24h" || raw === "auto") return raw;
  } catch {
    /* storage unavailable */
  }
  return "auto";
}

function writeTimingPref(scopeKey: string, value: DefaultReminderTiming): void {
  try {
    localStorage.setItem(`${TIMING_PREF_PREFIX}:${scopeKey}`, value);
  } catch {
    /* ignore */
  }
}

function readableDbError(message?: string): string {
  const lower = (message ?? "").toLowerCase();
  if (lower.includes("jwt") || lower.includes("not authenticated") || lower.includes("session")) {
    return "Your session expired. Please sign in again.";
  }
  if (lower.includes("briefready_tasks_project_owner_fk") || lower.includes("foreign key")) {
    return "Selected brief could not be found in your saved history.";
  }
  if (lower.includes("permission denied") || lower.includes("row-level security")) {
    return "You do not have permission to modify this task or reminder.";
  }
  if (lower.includes("network") || lower.includes("fetch")) {
    return "Could not reach Supabase. Check your connection and try again.";
  }
  return message || "Could not update tasks or reminders. Please try again.";
}

async function getVerifiedSession(): Promise<ReminderResult<{ uid: string; token: string }>> {
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) return { ok: false, error: readableDbError(error.message) };
    const session = data.session;
    const uid = session?.user?.id;
    const token = session?.access_token;
    if (!uid || !token) {
      return { ok: false, error: "Please sign in again to manage tasks and reminders." };
    }
    return { ok: true, data: { uid, token } };
  } catch {
    return { ok: false, error: "Could not verify your session. Check your connection and try again." };
  }
}

function assertNotDemoUsername(username: string): boolean {
  return !RESERVED_DEMO_USERNAMES.has(username.trim().toLowerCase());
}

function buildTaskFields(input: TaskInput, fallbackTimezone: string): ReminderResult<{
  title: string;
  original_deadline: string | null;
  deadline_at: string | null;
  timezone: string | null;
  reminder_policy: ReminderPolicy | null;
  reminder_at: string | null;
}> {
  const title = input.title.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!title) return { ok: false, error: "Enter a task title." };

  const tz = isValidTimeZone(input.timezone)
    ? input.timezone.trim()
    : isValidTimeZone(fallbackTimezone)
      ? fallbackTimezone
      : detectBrowserTimeZone();

  if (!input.deadlineDate.trim()) {
    return {
      ok: true,
      data: {
        title,
        original_deadline: null,
        deadline_at: null,
        timezone: null,
        reminder_policy: null,
        reminder_at: null,
      },
    };
  }

  const deadlineAt = localDateTimeToUtcIso(input.deadlineDate, input.deadlineTime || "18:00", tz);
  if (!deadlineAt) {
    return { ok: false, error: "Enter a valid deadline date, time, and timezone." };
  }

  const policy = resolveReminderPolicy(deadlineAt, tz, input.timingChoice);
  const reminderAt = computeReminderAt(deadlineAt, policy);
  const label = input.originalDeadline?.trim()
    ? input.originalDeadline.trim().slice(0, 120)
    : formatDeadlineInZone(deadlineAt, tz);

  return {
    ok: true,
    data: {
      title,
      original_deadline: label,
      deadline_at: deadlineAt,
      timezone: tz,
      reminder_policy: policy,
      reminder_at: reminderAt,
    },
  };
}

async function fetchLatestTaskReminder(uid: string, taskId: string): Promise<TaskReminder | undefined> {
  const { data } = await supabase
    .from("briefready_deadline_reminders")
    .select("*")
    .eq("user_id", uid)
    .eq("task_id", taskId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ? rowToReminder(data as ReminderRow) : undefined;
}

async function shouldWarnSyncForTask(uid: string, task: BriefTask): Promise<boolean> {
  if (task.completedAt || task.deletedAt || !task.deadlineAt) return false;
  if (Date.parse(task.deadlineAt) <= Date.now()) return false;
  const { data } = await supabase
    .from("briefready_reminder_preferences")
    .select("email_reminders_enabled")
    .eq("user_id", uid)
    .maybeSingle();
  return Boolean((data as { email_reminders_enabled?: boolean } | null)?.email_reminders_enabled);
}

async function syncRemindersViaServer(
  token: string,
  taskIds?: string[],
): Promise<{ reminders: TaskReminder[]; warning?: string }> {
  if (!API_BASE) {
    return {
      reminders: [],
      warning: "Reminder scheduling server (VITE_API_URL) is not configured; email delivery will not be queued until it is running.",
    };
  }
  try {
    const res = await fetch(`${API_BASE}/api/reminders/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(taskIds ? { taskIds } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      reminders?: ReminderRow[];
    };
    if (!res.ok || !body.ok) {
      return {
        reminders: [],
        warning: body.message || "Could not synchronize reminder schedule with the server.",
      };
    }
    return {
      reminders: (body.reminders ?? []).map(rowToReminder),
    };
  } catch {
    return {
      reminders: [],
      warning: "Could not reach the reminder sync server. Pending email reminders may be out of date.",
    };
  }
}

/* ---------- Demo localStorage fallback (never touches Supabase) ---------- */

function readDemoTasks(user: string): BriefTask[] {
  try {
    const raw = localStorage.getItem(`${DEMO_TASKS_PREFIX}:${user.toLowerCase()}`);
    return raw ? (JSON.parse(raw) as BriefTask[]) : [];
  } catch {
    return [];
  }
}

function writeDemoTasks(user: string, tasks: BriefTask[]) {
  try {
    localStorage.setItem(`${DEMO_TASKS_PREFIX}:${user.toLowerCase()}`, JSON.stringify(tasks));
  } catch {
    /* ignore */
  }
}

function readDemoPrefs(user: string): ReminderPreferences {
  try {
    const raw = localStorage.getItem(`${DEMO_PREFS_PREFIX}:${user.toLowerCase()}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ReminderPreferences>;
      return {
        emailRemindersEnabled: !!parsed.emailRemindersEnabled,
        timezone: parsed.timezone && isValidTimeZone(parsed.timezone) ? parsed.timezone : detectBrowserTimeZone(),
        defaultTiming: parsed.defaultTiming === "today_or_tomorrow_2h" || parsed.defaultTiming === "other_24h"
          ? parsed.defaultTiming
          : "auto",
        updatedAt: parsed.updatedAt ?? null,
      };
    }
  } catch {
    /* ignore */
  }
  return {
    emailRemindersEnabled: false,
    timezone: detectBrowserTimeZone(),
    defaultTiming: "auto",
    updatedAt: null,
  };
}

function writeDemoPrefs(user: string, prefs: ReminderPreferences) {
  try {
    localStorage.setItem(`${DEMO_PREFS_PREFIX}:${user.toLowerCase()}`, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
}

/* ---------- Unified API (Supabase for authSource === "supabase", local for "demo") ---------- */

export async function loadReminderData(
  user: string,
  authSource: AuthSource,
  projectId?: string,
): Promise<ReminderResult<ReminderWorkspaceData>> {
  if (authSource === "demo") {
    const allTasks = readDemoTasks(user).filter((t) => !t.deletedAt);
    const tasks = projectId ? allTasks.filter((t) => t.projectId === projectId) : allTasks;
    const preferences = readDemoPrefs(user);
    return { ok: true, data: { tasks, preferences, remindersByTask: {} } };
  }

  if (!assertNotDemoUsername(user)) {
    return { ok: false, error: "Demo accounts cannot query Supabase tasks." };
  }
  const auth = await getVerifiedSession();
  if (!auth.ok) return auth;
  const { uid } = auth.data;

  let taskQuery = supabase
    .from("briefready_tasks")
    .select("*")
    .eq("user_id", uid)
    .is("deleted_at", null)
    .order("completed_at", { ascending: true, nullsFirst: true })
    .order("deadline_at", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: false });
  if (projectId) taskQuery = taskQuery.eq("project_id", projectId);

  let remQuery = supabase
    .from("briefready_deadline_reminders")
    .select("*")
    .eq("user_id", uid)
    .order("created_at", { ascending: false });
  if (projectId) remQuery = remQuery.eq("project_id", projectId);

  const [tasksRes, prefRes, remRes] = await Promise.all([
    taskQuery,
    supabase.from("briefready_reminder_preferences").select("*").eq("user_id", uid).maybeSingle(),
    remQuery,
  ]);

  if (tasksRes.error) return { ok: false, error: readableDbError(tasksRes.error.message) };
  if (prefRes.error) return { ok: false, error: readableDbError(prefRes.error.message) };
  if (remRes.error) return { ok: false, error: readableDbError(remRes.error.message) };

  const prefRow = prefRes.data as PreferenceRow | null;
  const tz = prefRow?.timezone && isValidTimeZone(prefRow.timezone) ? prefRow.timezone : detectBrowserTimeZone();
  const preferences: ReminderPreferences = {
    emailRemindersEnabled: prefRow?.email_reminders_enabled ?? false,
    timezone: tz,
    defaultTiming: readTimingPref(uid),
    updatedAt: prefRow?.updated_at ?? null,
  };

  return {
    ok: true,
    data: {
      tasks: ((tasksRes.data ?? []) as TaskRow[]).map(rowToTask),
      preferences,
      remindersByTask: mapRemindersByTask((remRes.data ?? []) as ReminderRow[]),
    },
  };
}

export async function saveReminderPreferences(
  user: string,
  authSource: AuthSource,
  next: { emailRemindersEnabled: boolean; timezone: string; defaultTiming: DefaultReminderTiming },
): Promise<ReminderResult<{ preferences: ReminderPreferences; remindersByTask?: Record<string, TaskReminder>; warning?: string }>> {
  const cleanTz = next.timezone.trim();
  if (!isValidTimeZone(cleanTz)) {
    return { ok: false, error: "Choose a valid timezone." };
  }

  if (authSource === "demo") {
    const saved: ReminderPreferences = {
      emailRemindersEnabled: next.emailRemindersEnabled,
      timezone: cleanTz,
      defaultTiming: next.defaultTiming,
      updatedAt: new Date().toISOString(),
    };
    writeDemoPrefs(user, saved);
    return { ok: true, data: { preferences: saved } };
  }

  if (!assertNotDemoUsername(user)) {
    return { ok: false, error: "Demo accounts cannot modify Supabase preferences." };
  }
  const auth = await getVerifiedSession();
  if (!auth.ok) return auth;
  const { uid, token } = auth.data;

  const { data, error } = await supabase
    .from("briefready_reminder_preferences")
    .update({
      email_reminders_enabled: next.emailRemindersEnabled,
      timezone: cleanTz,
    })
    .eq("user_id", uid)
    .select("*")
    .single();
  if (error) return { ok: false, error: readableDbError(error.message) };

  writeTimingPref(uid, next.defaultTiming);
  const row = data as PreferenceRow;
  const preferences: ReminderPreferences = {
    emailRemindersEnabled: row.email_reminders_enabled,
    timezone: row.timezone,
    defaultTiming: next.defaultTiming,
    updatedAt: row.updated_at,
  };

  const sync = await syncRemindersViaServer(token);
  const remindersByTask: Record<string, TaskReminder> = {};
  for (const r of sync.reminders) {
    if (!remindersByTask[r.taskId]) remindersByTask[r.taskId] = r;
  }

  return {
    ok: true,
    data: {
      preferences,
      remindersByTask: sync.warning ? undefined : remindersByTask,
      warning: sync.warning,
    },
  };
}

export async function createTask(
  user: string,
  authSource: AuthSource,
  input: TaskInput,
  fallbackTimezone: string,
): Promise<ReminderResult<{ task: BriefTask; reminder?: TaskReminder; warning?: string }>> {
  const parsed = buildTaskFields(input, fallbackTimezone);
  if (!parsed.ok) return parsed;
  if (!input.projectId) return { ok: false, error: "Choose a brief to attach this task to." };

  if (authSource === "demo") {
    const nowIso = new Date().toISOString();
    const task: BriefTask = {
      id: createCloudBriefId(),
      projectId: input.projectId,
      title: parsed.data.title,
      originalDeadline: parsed.data.original_deadline,
      deadlineAt: parsed.data.deadline_at,
      timezone: parsed.data.timezone,
      reminderPolicy: parsed.data.reminder_policy,
      reminderAt: parsed.data.reminder_at,
      completedAt: null,
      deletedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    writeDemoTasks(user, [task, ...readDemoTasks(user)]);
    return { ok: true, data: { task } };
  }

  if (!assertNotDemoUsername(user)) {
    return { ok: false, error: "Demo accounts cannot create Supabase tasks." };
  }

  // Ensure a freshly created cloud brief is flushed to public.briefs before referencing project_id FK.
  await flushCloudSaves();

  const auth = await getVerifiedSession();
  if (!auth.ok) return auth;
  const { uid, token } = auth.data;

  const { data, error } = await supabase
    .from("briefready_tasks")
    .insert({
      project_id: input.projectId,
      user_id: uid,
      ...parsed.data,
    })
    .select("*")
    .single();
  if (error) return { ok: false, error: readableDbError(error.message) };

  const task = rowToTask(data as TaskRow);
  const needsReminder = await shouldWarnSyncForTask(uid, task);
  if (!needsReminder) return { ok: true, data: { task } };

  const sync = await syncRemindersViaServer(token, [task.id]);
  return {
    ok: true,
    data: {
      task,
      reminder: sync.reminders.find((r) => r.taskId === task.id) ?? (await fetchLatestTaskReminder(uid, task.id)),
      warning: sync.warning,
    },
  };
}

export async function updateTask(
  user: string,
  authSource: AuthSource,
  taskId: string,
  input: TaskInput,
  fallbackTimezone: string,
): Promise<ReminderResult<{ task: BriefTask; reminder?: TaskReminder; warning?: string }>> {
  const parsed = buildTaskFields(input, fallbackTimezone);
  if (!parsed.ok) return parsed;

  if (authSource === "demo") {
    const list = readDemoTasks(user);
    const cur = list.find((t) => t.id === taskId && !t.deletedAt);
    if (!cur) return { ok: false, error: "Task not found." };
    const updated: BriefTask = {
      ...cur,
      title: parsed.data.title,
      originalDeadline: parsed.data.original_deadline,
      deadlineAt: parsed.data.deadline_at,
      timezone: parsed.data.timezone,
      reminderPolicy: parsed.data.reminder_policy,
      reminderAt: parsed.data.reminder_at,
      updatedAt: new Date().toISOString(),
    };
    writeDemoTasks(user, list.map((t) => (t.id === taskId ? updated : t)));
    return { ok: true, data: { task: updated } };
  }

  if (!assertNotDemoUsername(user)) {
    return { ok: false, error: "Demo accounts cannot edit Supabase tasks." };
  }
  const auth = await getVerifiedSession();
  if (!auth.ok) return auth;
  const { uid, token } = auth.data;

  // Trigger trg_briefready_cancel_task_reminders cancels obsolete reminders automatically when deadline/policy changes.
  const { data, error } = await supabase
    .from("briefready_tasks")
    .update(parsed.data)
    .eq("id", taskId)
    .eq("user_id", uid)
    .is("deleted_at", null)
    .select("*")
    .single();
  if (error) return { ok: false, error: readableDbError(error.message) };

  const task = rowToTask(data as TaskRow);
  const needsReminder = await shouldWarnSyncForTask(uid, task);
  if (!needsReminder) {
    // Postgres trigger trg_briefready_cancel_task_reminders already cancelled obsolete reminders.
    const latest = await fetchLatestTaskReminder(uid, task.id);
    return { ok: true, data: { task, reminder: latest } };
  }

  const sync = await syncRemindersViaServer(token, [task.id]);
  return {
    ok: true,
    data: {
      task,
      reminder: sync.reminders.find((r) => r.taskId === task.id) ?? (await fetchLatestTaskReminder(uid, task.id)),
      warning: sync.warning,
    },
  };
}

export async function toggleTaskComplete(
  user: string,
  authSource: AuthSource,
  taskId: string,
  completed: boolean,
): Promise<ReminderResult<{ task: BriefTask; reminder?: TaskReminder; warning?: string }>> {
  const completedAt = completed ? new Date().toISOString() : null;

  if (authSource === "demo") {
    const list = readDemoTasks(user);
    const cur = list.find((t) => t.id === taskId && !t.deletedAt);
    if (!cur) return { ok: false, error: "Task not found." };
    const updated: BriefTask = { ...cur, completedAt, updatedAt: new Date().toISOString() };
    writeDemoTasks(user, list.map((t) => (t.id === taskId ? updated : t)));
    return { ok: true, data: { task: updated } };
  }

  if (!assertNotDemoUsername(user)) {
    return { ok: false, error: "Demo accounts cannot update Supabase tasks." };
  }
  const auth = await getVerifiedSession();
  if (!auth.ok) return auth;
  const { uid, token } = auth.data;

  const { data, error } = await supabase
    .from("briefready_tasks")
    .update({ completed_at: completedAt })
    .eq("id", taskId)
    .eq("user_id", uid)
    .is("deleted_at", null)
    .select("*")
    .single();
  if (error) return { ok: false, error: readableDbError(error.message) };

  const task = rowToTask(data as TaskRow);
  const needsReminder = await shouldWarnSyncForTask(uid, task);
  if (!needsReminder) {
    const latest = await fetchLatestTaskReminder(uid, task.id);
    return { ok: true, data: { task, reminder: latest } };
  }

  const sync = await syncRemindersViaServer(token, [task.id]);
  return {
    ok: true,
    data: {
      task,
      reminder: sync.reminders.find((r) => r.taskId === task.id) ?? (await fetchLatestTaskReminder(uid, task.id)),
      warning: sync.warning,
    },
  };
}

export async function deleteTask(
  user: string,
  authSource: AuthSource,
  taskId: string,
): Promise<ReminderResult> {
  if (authSource === "demo") {
    const nowIso = new Date().toISOString();
    writeDemoTasks(
      user,
      readDemoTasks(user).map((t) => (t.id === taskId ? { ...t, deletedAt: nowIso, updatedAt: nowIso } : t)),
    );
    return { ok: true };
  }

  if (!assertNotDemoUsername(user)) {
    return { ok: false, error: "Demo accounts cannot delete Supabase tasks." };
  }
  const auth = await getVerifiedSession();
  if (!auth.ok) return auth;
  const { uid } = auth.data;

  // Soft delete fires trg_briefready_cancel_task_reminders (cancellation_reason = 'task_deleted').
  const { error } = await supabase
    .from("briefready_tasks")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", taskId)
    .eq("user_id", uid)
    .is("deleted_at", null);
  if (error) return { ok: false, error: readableDbError(error.message) };
  return { ok: true };
}

export async function syncAllRemindersIfCloud(authSource: AuthSource): Promise<void> {
  if (authSource !== "supabase" || !API_BASE) return;
  const auth = await getVerifiedSession();
  if (!auth.ok) return;
  await syncRemindersViaServer(auth.data.token);
}

/** Clears only the deleted user's local reminder timing preference key. */
export function clearUserReminderTimingPref(uid: string): void {
  const cleanUid = uid.trim();
  if (!cleanUid) return;
  try {
    localStorage.removeItem(`${TIMING_PREF_PREFIX}:${cleanUid}`);
  } catch {
    /* ignore */
  }
}
