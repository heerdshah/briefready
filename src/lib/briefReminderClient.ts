import type { BriefDeadlineTarget } from "./deadlines";
import type { HistoryItem } from "./storage";

export type ReminderTiming = "auto" | "today_or_tomorrow_2h" | "other_24h";

export interface EmailReminderPreference {
  emailRemindersEnabled: boolean;
  timezone: string;
  defaultTiming: ReminderTiming;
}

export type ReminderSyncResult =
  | {
      ok: true;
      skipped?: boolean;
      scheduled: number;
      cancelled: number;
      attempts: number;
    }
  | {
      ok: false;
      code: string;
      error: string;
      status?: number;
      attempts: number;
    };

export interface ReminderPreferenceRow {
  email_reminders_enabled?: boolean | null;
  timezone?: string | null;
  default_timing?: string | null;
}

export interface ReminderPreferencesQueryClient {
  from(table: "briefready_reminder_preferences"): {
    select(columns: string): {
      eq(col: string, val: string): {
        maybeSingle(): Promise<{
          data: ReminderPreferenceRow | null;
          error: { message?: string } | null;
        }>;
      };
    };
    update(values: Record<string, unknown>): {
      eq(col: string, val: string): {
        select(columns: string): {
          maybeSingle(): Promise<{
            data: ReminderPreferenceRow | null;
            error: { message?: string } | null;
          }>;
        };
      };
    };
  };
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const MAX_BRIEF_SYNC_BATCH = 100;
const DEFAULT_RETRY_DELAYS_MS = [400, 1200];
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export function isValidIanaTimeZone(tz: string | null | undefined): tz is string {
  if (typeof tz !== "string" || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

export function detectBrowserTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidIanaTimeZone(tz) ? tz.trim() : "UTC";
  } catch {
    return "UTC";
  }
}

function normalizeTiming(value: unknown): ReminderTiming {
  if (value === "today_or_tomorrow_2h" || value === "other_24h") return value;
  return "auto";
}

function normalizePreference(row: ReminderPreferenceRow | null | undefined): EmailReminderPreference {
  const tz = typeof row?.timezone === "string" && isValidIanaTimeZone(row.timezone)
    ? row.timezone.trim()
    : "UTC";
  return {
    emailRemindersEnabled: Boolean(row?.email_reminders_enabled),
    timezone: tz,
    defaultTiming: normalizeTiming(row?.default_timing),
  };
}

function readablePreferenceError(message?: string): string {
  const lower = (message ?? "").toLowerCase();
  if (lower.includes("failed to fetch") || lower.includes("network") || lower.includes("timeout")) {
    return "Network error while accessing reminder preferences. Please try again.";
  }
  return "Could not update email deadline reminder preference. Please try again.";
}

export async function fetchEmailReminderPreference(
  client: ReminderPreferencesQueryClient,
  uid: string,
): Promise<{ ok: true; data: EmailReminderPreference } | { ok: false; error: string }> {
  try {
    const { data, error } = await client
      .from("briefready_reminder_preferences")
      .select("email_reminders_enabled, timezone, default_timing")
      .eq("user_id", uid)
      .maybeSingle();

    if (error) {
      return { ok: false, error: "Could not load email deadline reminder preference." };
    }
    return { ok: true, data: normalizePreference(data) };
  } catch {
    return { ok: false, error: "Could not load email deadline reminder preference." };
  }
}

export async function updateEmailReminderPreference(
  client: ReminderPreferencesQueryClient,
  uid: string,
  emailRemindersEnabled: boolean,
  options?: {
    currentTimezone?: string;
    detectTimeZone?: () => string;
  },
): Promise<{ ok: true; data: EmailReminderPreference } | { ok: false; error: string }> {
  try {
    const values: Record<string, unknown> = {
      email_reminders_enabled: Boolean(emailRemindersEnabled),
    };
    const detectedTz = (options?.detectTimeZone ?? detectBrowserTimeZone)();
    if (
      emailRemindersEnabled &&
      options?.currentTimezone === "UTC" &&
      isValidIanaTimeZone(detectedTz) &&
      detectedTz.trim() !== "UTC"
    ) {
      values.timezone = detectedTz.trim();
    }

    const { data, error } = await client
      .from("briefready_reminder_preferences")
      .update(values)
      .eq("user_id", uid)
      .select("email_reminders_enabled, timezone, default_timing")
      .maybeSingle();

    if (error) {
      return { ok: false, error: readablePreferenceError(error.message) };
    }
    if (!data) {
      return { ok: false, error: "Email reminder preference record is not initialized for this account." };
    }
    return { ok: true, data: normalizePreference(data) };
  } catch {
    return { ok: false, error: "Network error while saving email deadline reminder preference." };
  }
}

export type SessionLookupFn = () => Promise<{
  data?: { session?: { user?: { id?: string | null } | null } | null } | null;
  error?: { message?: string } | null;
}>;

export async function fetchEmailReminderPreferenceFromSession(
  getSession: SessionLookupFn,
  client: ReminderPreferencesQueryClient,
): Promise<{ ok: true; data: EmailReminderPreference } | { ok: false; error: string }> {
  try {
    const { data: sessionData, error: sessionErr } = await getSession();
    const uid = sessionData?.session?.user?.id;
    if (sessionErr || !uid) {
      return { ok: false, error: "Your session has expired. Please sign in again." };
    }
    return await fetchEmailReminderPreference(client, uid);
  } catch {
    return { ok: false, error: "Could not load email deadline reminder preference." };
  }
}

export async function updateEmailReminderPreferenceFromSession(
  getSession: SessionLookupFn,
  client: ReminderPreferencesQueryClient,
  emailRemindersEnabled: boolean,
  options?: {
    currentTimezone?: string;
    detectTimeZone?: () => string;
  },
): Promise<{ ok: true; data: EmailReminderPreference } | { ok: false; error: string }> {
  try {
    const { data: sessionData, error: sessionErr } = await getSession();
    const uid = sessionData?.session?.user?.id;
    if (sessionErr || !uid) {
      return { ok: false, error: "Your session has expired. Please sign in again." };
    }
    return await updateEmailReminderPreference(client, uid, emailRemindersEnabled, options);
  } catch {
    return { ok: false, error: "Could not update email deadline reminder preference. Please try again." };
  }
}

export type DeadlineTargetExtractor = (item: HistoryItem) => BriefDeadlineTarget | null;

export interface BriefSyncBatch {
  briefIds: string[];
  briefDeadlines: BriefDeadlineTarget[];
  items: HistoryItem[];
}

export function buildBriefSyncBatches(
  items: readonly HistoryItem[],
  extractDeadline: DeadlineTargetExtractor,
): BriefSyncBatch[] {
  const uniqueItems: HistoryItem[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item || typeof item.id !== "string" || !UUID_RE.test(item.id) || seen.has(item.id)) {
      continue;
    }
    seen.add(item.id);
    uniqueItems.push(item);
  }
  if (!uniqueItems.length) return [];

  const batches: BriefSyncBatch[] = [];
  for (let i = 0; i < uniqueItems.length; i += MAX_BRIEF_SYNC_BATCH) {
    const chunk = uniqueItems.slice(i, i + MAX_BRIEF_SYNC_BATCH);
    const briefIds = chunk.map((item) => item.id);
    const briefDeadlines: BriefDeadlineTarget[] = [];
    for (const item of chunk) {
      const target = extractDeadline(item);
      if (target && target.briefId === item.id) {
        briefDeadlines.push(target);
      }
    }
    batches.push({ briefIds, briefDeadlines, items: chunk });
  }
  return batches;
}

const isRetryableHttpStatus = (status: number) => status === 429 || (status >= 500 && status <= 599);
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function postBriefReminderSync({
  apiBase,
  accessToken,
  briefIds,
  briefDeadlines,
  fetch: fetcher = fetch,
  sleep = defaultSleep,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  maxAttempts = 3,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
}: {
  apiBase: string;
  accessToken: string;
  briefIds: string[];
  briefDeadlines: BriefDeadlineTarget[];
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retryDelaysMs?: number[];
  maxAttempts?: number;
  timeoutMs?: number;
}): Promise<ReminderSyncResult> {
  const cleanBase = apiBase.trim().replace(/\/+$/, "");
  if (!cleanBase) {
    return {
      ok: false,
      code: "api_not_configured",
      error: "Email reminder sync requires VITE_API_URL to be configured.",
      attempts: 0,
    };
  }
  const token = accessToken.trim();
  if (!token) {
    return {
      ok: false,
      code: "unauthorized",
      error: "Sign in to synchronize deadline reminders.",
      status: 401,
      attempts: 0,
    };
  }
  if (!briefIds.length) {
    return { ok: true, skipped: true, scheduled: 0, cancelled: 0, attempts: 0 };
  }

  const totalAttempts = Math.max(1, Math.trunc(maxAttempts));
  let lastError: { code: string; error: string; status?: number } = {
    code: "reminder_sync_failed",
    error: "Could not synchronize deadline reminders.",
  };

  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    let response: Response;
    try {
      response = await fetcher(`${cleanBase}/api/reminders/sync`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ briefIds, briefDeadlines }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      lastError = {
        code: "network_error",
        error: "Could not reach the reminder sync server.",
      };
      if (attempt < totalAttempts) {
        const delay = retryDelaysMs[Math.min(attempt - 1, retryDelaysMs.length - 1)] ?? 0;
        if (delay > 0) await sleep(delay);
        continue;
      }
      return { ok: false, ...lastError, attempts: attempt };
    }

    if (response.ok) {
      const data = (await response.json().catch(() => ({}))) as {
        scheduled?: number;
        cancelled?: number;
      };
      return {
        ok: true,
        scheduled: Number.isFinite(data?.scheduled) ? Number(data.scheduled) : 0,
        cancelled: Number.isFinite(data?.cancelled) ? Number(data.cancelled) : 0,
        attempts: attempt,
      };
    }

    const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
    lastError = {
      code: body.error || `http_${response.status}`,
      error: body.message || "Could not synchronize deadline reminders.",
      status: response.status,
    };

    if (isRetryableHttpStatus(response.status) && attempt < totalAttempts) {
      const delay = retryDelaysMs[Math.min(attempt - 1, retryDelaysMs.length - 1)] ?? 0;
      if (delay > 0) await sleep(delay);
      continue;
    }

    return { ok: false, ...lastError, attempts: attempt };
  }

  return { ok: false, ...lastError, attempts: totalAttempts };
}

function signatureForTarget(target: BriefDeadlineTarget | null): string {
  if (!target) return "";
  return `${target.briefTitle}|${target.originalDeadline}|${target.deadlineAt}`;
}

export function createBriefReminderSyncer({
  extractDeadline,
  getApiBase,
  getAccessToken,
  fetch: fetcher = fetch,
  sleep = defaultSleep,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  maxAttempts = 3,
}: {
  extractDeadline: DeadlineTargetExtractor;
  getApiBase: () => string;
  getAccessToken: () => Promise<string | null>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retryDelaysMs?: number[];
  maxAttempts?: number;
}) {
  const syncedSignatures = new Map<string, string>();
  const knownWithDeadline = new Set<string>();
  const inFlight = new Map<string, Promise<ReminderSyncResult>>();

  const runDeduplicated = async (
    briefIds: string[],
    briefDeadlines: BriefDeadlineTarget[],
  ): Promise<ReminderSyncResult> => {
    const dedupKey = JSON.stringify({ briefIds, briefDeadlines });
    const existing = inFlight.get(dedupKey);
    if (existing) return existing;

    const task = (async (): Promise<ReminderSyncResult> => {
      const accessToken = await getAccessToken();
      if (!accessToken) {
        return {
          ok: false,
          code: "unauthorized",
          error: "Your session has expired. Please sign in again.",
          status: 401,
          attempts: 0,
        };
      }
      return postBriefReminderSync({
        apiBase: getApiBase(),
        accessToken,
        briefIds,
        briefDeadlines,
        fetch: fetcher,
        sleep,
        retryDelaysMs,
        maxAttempts,
      });
    })();

    inFlight.set(dedupKey, task);
    try {
      return await task;
    } finally {
      if (inFlight.get(dedupKey) === task) {
        inFlight.delete(dedupKey);
      }
    }
  };

  return {
    noteLoadedBriefs(items: readonly HistoryItem[]): void {
      for (const item of items) {
        if (!item || typeof item.id !== "string" || !UUID_RE.test(item.id)) continue;
        if (extractDeadline(item) !== null) {
          knownWithDeadline.add(item.id);
        }
      }
    },

    clearBriefState(briefId: string): void {
      syncedSignatures.delete(briefId);
      knownWithDeadline.delete(briefId);
    },

    reset(): void {
      syncedSignatures.clear();
      knownWithDeadline.clear();
    },

    async syncBrief(
      item: HistoryItem,
      options?: { force?: boolean },
    ): Promise<ReminderSyncResult> {
      if (!item || typeof item.id !== "string" || !UUID_RE.test(item.id)) {
        return { ok: true, skipped: true, scheduled: 0, cancelled: 0, attempts: 0 };
      }

      const target = extractDeadline(item);
      const nextSig = signatureForTarget(target);
      const prevSig = syncedSignatures.get(item.id);

      if (!options?.force) {
        if (prevSig !== undefined && prevSig === nextSig) {
          return { ok: true, skipped: true, scheduled: 0, cancelled: 0, attempts: 0 };
        }
        if (prevSig === undefined && !target && !knownWithDeadline.has(item.id)) {
          return { ok: true, skipped: true, scheduled: 0, cancelled: 0, attempts: 0 };
        }
      }

      const res = await runDeduplicated([item.id], target ? [target] : []);
      if (res.ok) {
        syncedSignatures.set(item.id, nextSig);
        if (target) knownWithDeadline.add(item.id);
        else knownWithDeadline.delete(item.id);
      }
      return res;
    },

    async syncBriefs(
      items: readonly HistoryItem[],
      options?: { force?: boolean },
    ): Promise<ReminderSyncResult> {
      const batches = buildBriefSyncBatches(items, extractDeadline);
      if (!batches.length) {
        return { ok: true, skipped: true, scheduled: 0, cancelled: 0, attempts: 0 };
      }

      let scheduled = 0;
      let cancelled = 0;
      let attempts = 0;

      for (const batch of batches) {
        const targetsById = new Map(batch.briefDeadlines.map((t) => [t.briefId, t]));
        const needsSync =
          options?.force ||
          batch.items.some((item) => {
            const target = targetsById.get(item.id) ?? null;
            const nextSig = signatureForTarget(target);
            const prevSig = syncedSignatures.get(item.id);
            if (prevSig !== undefined && prevSig === nextSig) return false;
            if (prevSig === undefined && !target && !knownWithDeadline.has(item.id)) return false;
            return true;
          });

        if (!needsSync) continue;

        const res = await runDeduplicated(batch.briefIds, batch.briefDeadlines);
        attempts += res.attempts;
        if (!res.ok) {
          return { ...res, attempts };
        }
        scheduled += res.scheduled;
        cancelled += res.cancelled;
        for (const item of batch.items) {
          const target = targetsById.get(item.id) ?? null;
          syncedSignatures.set(item.id, signatureForTarget(target));
          if (target) knownWithDeadline.add(item.id);
          else knownWithDeadline.delete(item.id);
        }
      }

      return { ok: true, scheduled, cancelled, attempts };
    },
  };
}
