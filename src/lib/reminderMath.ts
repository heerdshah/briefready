export type ReminderPolicy = "today_or_tomorrow_2h" | "other_24h";
export type DefaultReminderTiming = "auto" | ReminderPolicy;
export type ReminderStatus = "scheduled" | "processing" | "sent" | "failed" | "cancelled" | "skipped";
export type DeliveryStatus = "pending" | "sent" | "failed" | "skipped" | "cancelled";

export const POLICY_LABELS: Record<ReminderPolicy, string> = {
  today_or_tomorrow_2h: "2 hours before deadline",
  other_24h: "24 hours before deadline",
};

export const TIMING_LABELS: Record<DefaultReminderTiming, string> = {
  auto: "Automatic (2h if due today/tomorrow, otherwise 24h)",
  today_or_tomorrow_2h: "2 hours before deadline",
  other_24h: "24 hours before deadline",
};

const BASE_TIMEZONES = [
  "UTC",
  "Asia/Kolkata",
  "Asia/Dubai",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Australia/Sydney",
];

export function isValidTimeZone(tz: string): boolean {
  if (!tz || typeof tz !== "string" || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

export function detectBrowserTimeZone(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (resolved && isValidTimeZone(resolved)) return resolved;
  } catch {
    /* ignore */
  }
  return "UTC";
}

export function timezoneOptions(current?: string): string[] {
  const list = new Set<string>();
  const detected = detectBrowserTimeZone();
  list.add(detected);
  if (current && isValidTimeZone(current)) list.add(current.trim());
  for (const tz of BASE_TIMEZONES) list.add(tz);
  return Array.from(list);
}

function partsInZone(ms: number, timeZone: string) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const map: Record<string, string> = {};
  for (const part of fmt.formatToParts(new Date(ms))) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour === "24" ? "0" : map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

/** Converts a YYYY-MM-DD + HH:MM wall-clock time in `timeZone` into a UTC ISO string. */
export function localDateTimeToUtcIso(dateStr: string, timeStr: string, timeZone: string): string | null {
  const cleanDate = dateStr.trim();
  const cleanTime = (timeStr || "18:00").trim();
  const dm = cleanDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const tm = cleanTime.match(/^(\d{2}):(\d{2})$/);
  if (!dm || !tm || !isValidTimeZone(timeZone)) return null;

  const year = Number(dm[1]);
  const month = Number(dm[2]);
  const day = Number(dm[3]);
  const hour = Number(tm[1]);
  const minute = Number(tm[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;

  const wallUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  // Two-pass iterative offset solver handles IANA offsets and DST boundaries.
  let guess = wallUtc;
  for (let i = 0; i < 2; i += 1) {
    const p = partsInZone(guess, timeZone);
    const zoneAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
    guess = wallUtc - (zoneAsUtc - guess);
  }
  const check = partsInZone(guess, timeZone);
  if (check.year !== year || check.month !== month || check.day !== day) {
    return null;
  }
  return new Date(guess).toISOString();
}

/** Extracts YYYY-MM-DD and HH:MM wall-clock values in `timeZone` from a UTC ISO string. */
export function utcIsoToLocalParts(iso: string | null | undefined, timeZone: string): { date: string; time: string } | null {
  if (!iso || !isValidTimeZone(timeZone)) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const p = partsInZone(ms, timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${p.year}-${pad(p.month)}-${pad(p.day)}`,
    time: `${pad(p.hour)}:${pad(p.minute)}`,
  };
}

function dayKeyInZone(ms: number, timeZone: string): string {
  const p = partsInZone(ms, timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function resolveReminderPolicy(
  deadlineUtcIso: string,
  timeZone: string,
  choice: DefaultReminderTiming,
  nowMs: number = Date.now(),
): ReminderPolicy {
  if (choice !== "auto") return choice;
  const deadlineMs = Date.parse(deadlineUtcIso);
  if (!Number.isFinite(deadlineMs) || !isValidTimeZone(timeZone)) return "other_24h";

  const today = partsInZone(nowMs, timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  const todayKey = `${today.year}-${pad(today.month)}-${pad(today.day)}`;
  const tomorrowUtc = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
  const tomorrowKey = `${tomorrowUtc.getUTCFullYear()}-${pad(tomorrowUtc.getUTCMonth() + 1)}-${pad(tomorrowUtc.getUTCDate())}`;
  const dueKey = dayKeyInZone(deadlineMs, timeZone);

  return dueKey <= tomorrowKey && dueKey >= todayKey ? "today_or_tomorrow_2h" : "other_24h";
}

export function computeReminderAt(
  deadlineUtcIso: string | null,
  policy: ReminderPolicy | null,
  nowMs: number = Date.now(),
): string | null {
  if (!deadlineUtcIso || !policy) return null;
  const deadlineMs = Date.parse(deadlineUtcIso);
  if (!Number.isFinite(deadlineMs) || deadlineMs <= nowMs) return null;
  const offsetMs = policy === "today_or_tomorrow_2h" ? 2 * 3_600_000 : 24 * 3_600_000;
  return new Date(Math.max(nowMs, deadlineMs - offsetMs)).toISOString();
}

export function formatDeadlineInZone(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "No deadline";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "No deadline";
  const zone = isValidTimeZone(timeZone) ? timeZone : "UTC";
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: zone,
  }).format(new Date(ms));
}

export type TaskUrgency = "completed" | "overdue" | "due_soon" | "upcoming" | "no_deadline";

export function classifyTaskDeadline(
  task: { deadlineAt: string | null; completedAt: string | null },
  nowMs: number = Date.now(),
): TaskUrgency {
  if (task.completedAt) return "completed";
  if (!task.deadlineAt) return "no_deadline";
  const ms = Date.parse(task.deadlineAt);
  if (!Number.isFinite(ms)) return "no_deadline";
  if (ms <= nowMs) return "overdue";
  if (ms - nowMs <= 24 * 3_600_000) return "due_soon";
  return "upcoming";
}
