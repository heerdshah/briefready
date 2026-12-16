import type { HistoryItem } from "./storage";

export type WrappedPeriodMode = "custom" | "month" | "year";

export interface WrappedPeriod {
  mode: WrappedPeriodMode;
  startDate: string;
  endDate: string;
  label: string;
  year: number;
  monthIndex?: number;
}

export interface ProductivitySummary {
  totalBriefs: number;
  completedBriefs: number;
  inProgressBriefs: number;
  completionRate: number;
}

export interface DeadlineSummary {
  completedOnTime: number;
  completedLate: number;
  onTimeRate: number;
  /** Incomplete briefs with a detected deadline still in the future (`deadlineMs > nowMs`). */
  pending: number;
  /** Incomplete briefs whose detected deadline has passed (`deadlineMs <= nowMs`). */
  overdue: number;
  /** Completed briefs with a detected deadline that lack a stored completion timestamp. */
  missingCompletionTimestamp: number;
}

export type PersonalMessageTone = "quiet" | "celebrate" | "steady" | "forward";

export interface PersonalMessage {
  eyebrow: string;
  headlineLines: [string, string];
  supporting: string;
  tone: PersonalMessageTone;
}

export type WrappedBriefInput = Pick<HistoryItem, "id" | "createdAt" | "done"> & {
  deletedAt?: number | string | null;
  completedAt?: number | string | null;
  deadlineAt?: number | string | null;
  session?: HistoryItem["session"];
  times?: HistoryItem["times"];
};

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function getCurrentYear(now: Date = new Date()): number {
  return now.getFullYear();
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatIsoDate(year: number, monthIndex: number, day: number): string {
  return `${year}-${pad2(monthIndex + 1)}-${pad2(day)}`;
}

export function getMonthRange(monthIndex: number, year: number = getCurrentYear()): WrappedPeriod {
  const safeMonth = Math.min(11, Math.max(0, Math.trunc(monthIndex)));
  const lastDay = new Date(year, safeMonth + 1, 0).getDate();
  return {
    mode: "month",
    startDate: formatIsoDate(year, safeMonth, 1),
    endDate: formatIsoDate(year, safeMonth, lastDay),
    label: `${MONTH_NAMES[safeMonth]} ${year}`,
    year,
    monthIndex: safeMonth,
  };
}

export function getYearRange(year: number = getCurrentYear()): WrappedPeriod {
  return {
    mode: "year",
    startDate: formatIsoDate(year, 0, 1),
    endDate: formatIsoDate(year, 11, 31),
    label: `This year (${year})`,
    year,
  };
}

export function canGenerateWrapped(
  selectedPeriod: WrappedPeriod | null,
  loading: boolean = false,
): boolean {
  return Boolean(selectedPeriod) && !loading;
}

export function validateCustomRange(
  startDate: string,
  endDate: string,
): { valid: true; period: WrappedPeriod } | { valid: false; error: string | null } {
  const start = startDate.trim();
  const end = endDate.trim();
  if (!start || !end) {
    return { valid: false, error: null };
  }
  if (!ISO_DATE_RE.test(start) || !ISO_DATE_RE.test(end)) {
    return { valid: false, error: "Choose valid start and end dates." };
  }
  const startMs = Date.parse(`${start}T00:00:00Z`);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { valid: false, error: "Choose valid start and end dates." };
  }
  if (end < start) {
    return { valid: false, error: "End date cannot be before start date." };
  }
  return {
    valid: true,
    period: {
      mode: "custom",
      startDate: start,
      endDate: end,
      label: formatReadablePeriod(start, end),
      year: Number(start.slice(0, 4)),
    },
  };
}

export function formatReadablePeriod(startDate: string, endDate: string): string {
  if (!ISO_DATE_RE.test(startDate) || !ISO_DATE_RE.test(endDate)) return "";
  const s = new Date(`${startDate}T00:00:00`);
  const e = new Date(`${endDate}T00:00:00`);
  if (!Number.isFinite(s.getTime()) || !Number.isFinite(e.getTime())) return "";
  const sameYear = s.getFullYear() === e.getFullYear();
  const startStr = s.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  const endStr = e.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return startDate === endDate ? endStr : `${startStr} – ${endStr}`;
}

function parseTimestampMs(value: string | number | null | undefined): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function localCalendarDay(timestamp: string | number | null | undefined): string | null {
  const ms = parseTimestampMs(timestamp);
  if (ms === null) return null;
  const d = new Date(ms);
  return formatIsoDate(d.getFullYear(), d.getMonth(), d.getDate());
}

function isDeletedRecord(deletedAt: string | number | null | undefined): boolean {
  if (deletedAt === null || deletedAt === undefined) return false;
  if (typeof deletedAt === "number") return Number.isFinite(deletedAt);
  return deletedAt.trim().length > 0;
}

function filterBriefsInPeriod<T extends WrappedBriefInput>(
  briefs: readonly T[],
  period: Pick<WrappedPeriod, "startDate" | "endDate">,
): T[] {
  const seen = new Set<string>();
  const filtered: T[] = [];

  for (const brief of briefs) {
    if (!brief || !brief.id || isDeletedRecord(brief.deletedAt)) continue;
    if (seen.has(brief.id)) continue;

    const createdDay = localCalendarDay(brief.createdAt);
    if (!createdDay || createdDay < period.startDate || createdDay > period.endDate) {
      continue;
    }

    seen.add(brief.id);
    filtered.push(brief);
  }

  return filtered;
}

export type DeadlinePhraseParser = (phrase: string, saidAt: number) => Date | null;

/**
 * Resolves the brief's detected deadline in epoch milliseconds from an explicit
 * `deadlineAt` value or from the extracted `deadline` field in `brief.session`.
 */
export function resolveBriefDeadlineMs(
  brief: WrappedBriefInput,
  parsePhrase?: DeadlinePhraseParser,
): number | null {
  const explicitMs = parseTimestampMs(brief.deadlineAt);
  if (explicitMs !== null) return explicitMs;
  if (!parsePhrase) return null;

  const field = brief.session?.fields?.find((f) => f.key === "deadline" && f.value);
  if (!field?.value) return null;

  const createdMs = parseTimestampMs(brief.createdAt);
  const saidAt =
    field.span && typeof brief.times?.[field.span.msgId] === "number" && Number.isFinite(brief.times[field.span.msgId])
      ? brief.times[field.span.msgId]
      : createdMs;
  if (saidAt === null) return null;

  const due = parsePhrase(field.value, saidAt);
  return due && Number.isFinite(due.getTime()) ? due.getTime() : null;
}

/**
 * Computes the Page-1 brief productivity metrics for active, non-deleted
 * briefs whose local `createdAt` date falls inclusively inside `period`.
 */
export function calculateProductivitySummary(
  briefs: readonly WrappedBriefInput[],
  period: Pick<WrappedPeriod, "startDate" | "endDate">,
): ProductivitySummary {
  const inPeriod = filterBriefsInPeriod(briefs, period);
  const totalBriefs = inPeriod.length;
  let completedBriefs = 0;

  for (const brief of inPeriod) {
    if (brief.done) {
      completedBriefs += 1;
    }
  }

  const inProgressBriefs = totalBriefs - completedBriefs;
  const completionRate = totalBriefs === 0 ? 0 : Math.round((completedBriefs / totalBriefs) * 100);

  return {
    totalBriefs,
    completedBriefs,
    inProgressBriefs,
    completionRate,
  };
}

/**
 * Computes the Page-2 deadline metrics for briefs created in `period`:
 * - Completed on-time / late & on-time rate require both a valid detected deadline and genuine `completedAt`.
 * - Incomplete briefs with a valid detected deadline are classified into `pending` (future) or `overdue` (past),
 *   without affecting the completed bar counts or `onTimeRate`.
 */
export function calculateDeadlineSummary(
  briefs: readonly WrappedBriefInput[],
  period: Pick<WrappedPeriod, "startDate" | "endDate">,
  parsePhrase?: DeadlinePhraseParser,
  nowMs: number = Date.now(),
): DeadlineSummary {
  const inPeriod = filterBriefsInPeriod(briefs, period);
  let completedOnTime = 0;
  let completedLate = 0;
  let pending = 0;
  let overdue = 0;
  let missingCompletionTimestamp = 0;

  for (const brief of inPeriod) {
    const deadlineMs = resolveBriefDeadlineMs(brief, parsePhrase);
    if (deadlineMs === null) continue;

    if (!brief.done) {
      if (deadlineMs > nowMs) {
        pending += 1;
      } else {
        overdue += 1;
      }
      continue;
    }

    const completedMs = parseTimestampMs(brief.completedAt);
    if (completedMs === null) {
      missingCompletionTimestamp += 1;
      continue;
    }

    if (completedMs <= deadlineMs) {
      completedOnTime += 1;
    } else {
      completedLate += 1;
    }
  }

  const eligible = completedOnTime + completedLate;
  const onTimeRate = eligible === 0 ? 0 : Math.round((completedOnTime / eligible) * 100);

  return {
    completedOnTime,
    completedLate,
    onTimeRate,
    pending,
    overdue,
    missingCompletionTimestamp,
  };
}

/**
 * Computes clean integer Y-axis ticks and upper bound for the Page-2 vertical bar chart
 * so both bars maintain exact proportional heights regardless of count magnitude.
 */
export function computeDeadlineAxisScale(
  completedOnTime: number,
  completedLate: number,
): { axisMax: number; ticks: number[] } {
  const maxValue = Math.max(0, Math.trunc(completedOnTime), Math.trunc(completedLate));
  if (maxValue === 0) {
    return { axisMax: 4, ticks: [0, 1, 2, 3, 4] };
  }
  if (maxValue <= 4) {
    const axisMax = Math.max(2, maxValue);
    const ticks: number[] = [];
    for (let v = 0; v <= axisMax; v += 1) ticks.push(v);
    return { axisMax, ticks };
  }

  const rawStep = maxValue / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / magnitude;
  const multipliers = magnitude === 1 ? [1, 2, 3, 5, 10] : [1, 2, 2.5, 5, 10];
  const chosen = multipliers.find((m) => m >= norm) ?? 10;
  const step = Math.max(1, Math.round(chosen * magnitude));

  const ticks: number[] = [0];
  let current = step;
  while (current < maxValue) {
    ticks.push(current);
    current += step;
  }
  ticks.push(current);

  return { axisMax: current, ticks };
}

function pluralBriefs(count: number): string {
  return count === 1 ? "brief" : "briefs";
}

/**
 * Selects a personalised, non-judgemental Page-3 closing message grounded
 * strictly in the user's brief-only Page-1 and Page-2 statistics.
 */
export function buildPersonalMessage(
  summary: ProductivitySummary,
  deadlineSummary: DeadlineSummary,
): PersonalMessage {
  const eyebrow = "And that\u2019s your story";
  const { totalBriefs, completedBriefs, inProgressBriefs, completionRate } = summary;
  const { completedOnTime, completedLate, onTimeRate } = deadlineSummary;
  const eligibleDeadlines = completedOnTime + completedLate;

  if (totalBriefs === 0) {
    return {
      eyebrow,
      headlineLines: ["A clean slate,", "waiting for its next chapter."],
      supporting:
        "No briefs were submitted during this period. Whenever your next client project arrives, your story starts fresh.",
      tone: "quiet",
    };
  }

  if (completedBriefs === totalBriefs) {
    if (eligibleDeadlines > 0 && completedLate === 0) {
      return {
        eyebrow,
        headlineLines: ["You didn\u2019t just make plans.", "You delivered every one on time."],
        supporting: `All ${completedBriefs} ${pluralBriefs(completedBriefs)} reached completion (${completionRate}%), with ${completedOnTime} of ${eligibleDeadlines} deadline-tracked ${pluralBriefs(eligibleDeadlines)} finished on or before schedule.`,
        tone: "celebrate",
      };
    }
    if (eligibleDeadlines > 0 && onTimeRate < 50) {
      return {
        eyebrow,
        headlineLines: ["You didn\u2019t just make plans.", "You saw every brief across the line."],
        supporting: `All ${completedBriefs} ${pluralBriefs(completedBriefs)} finished (${completionRate}%), including ${completedOnTime} on time and ${completedLate} wrapped up after the deadline.`,
        tone: "celebrate",
      };
    }
    return {
      eyebrow,
      headlineLines: ["You didn\u2019t just make plans.", "You followed through on every one of them."],
      supporting:
        eligibleDeadlines === 0
          ? `All ${completedBriefs} ${pluralBriefs(completedBriefs)} submitted in this period were marked completed in History (${completionRate}%).`
          : `All ${completedBriefs} ${pluralBriefs(completedBriefs)} finished (${completionRate}%), with ${completedOnTime} completed on time and ${completedLate} late.`,
      tone: "celebrate",
    };
  }

  if (completedBriefs === 0) {
    return {
      eyebrow,
      headlineLines: ["Your story isn\u2019t finished yet.", "The groundwork is already in place."],
      supporting: `You submitted ${totalBriefs} ${pluralBriefs(totalBriefs)} during this period, and ${
        inProgressBriefs === 1 ? "it remains" : `all ${inProgressBriefs} remain`
      } in progress.`,
      tone: "forward",
    };
  }

  if (completionRate >= 70) {
    if (eligibleDeadlines > 0 && onTimeRate >= 75) {
      return {
        eyebrow,
        headlineLines: ["Deadlines tried to catch you.", "You stayed ahead and kept moving."],
        supporting: `You completed ${completedBriefs} of ${totalBriefs} ${pluralBriefs(totalBriefs)} (${completionRate}%) and delivered ${completedOnTime} of ${eligibleDeadlines} deadline-tracked ${pluralBriefs(eligibleDeadlines)} on time (${onTimeRate}%).`,
        tone: "celebrate",
      };
    }
    if (eligibleDeadlines > 0 && onTimeRate < 50) {
      return {
        eyebrow,
        headlineLines: ["You kept the momentum going,", "and cleared most of your list."],
        supporting: `${completedBriefs} of ${totalBriefs} ${pluralBriefs(totalBriefs)} finished (${completionRate}%), while ${completedLate} of ${eligibleDeadlines} deadline-tracked ${pluralBriefs(eligibleDeadlines)} landed past due (${onTimeRate}% on time).`,
        tone: "steady",
      };
    }
    return {
      eyebrow,
      headlineLines: ["You kept the momentum going.", "Look at everything you got done."],
      supporting:
        eligibleDeadlines === 0
          ? `${completedBriefs} of ${totalBriefs} ${pluralBriefs(totalBriefs)} are complete (${completionRate}%), with ${inProgressBriefs} still in progress.`
          : `You completed ${completedBriefs} of ${totalBriefs} ${pluralBriefs(totalBriefs)} (${completionRate}%), hitting ${onTimeRate}% on time across ${eligibleDeadlines} deadline-tracked ${pluralBriefs(eligibleDeadlines)}.`,
      tone: "celebrate",
    };
  }

  if (completionRate >= 40) {
    if (eligibleDeadlines > 0 && onTimeRate >= 75) {
      return {
        eyebrow,
        headlineLines: ["Deadlines tried to catch you.", "You kept your timing steady."],
        supporting: `You finished ${completedBriefs} of ${totalBriefs} ${pluralBriefs(totalBriefs)} (${completionRate}%) and met ${completedOnTime} of ${eligibleDeadlines} deadlines on time (${onTimeRate}%), with ${inProgressBriefs} still in progress.`,
        tone: "steady",
      };
    }
    if (eligibleDeadlines > 0 && onTimeRate < 50) {
      return {
        eyebrow,
        headlineLines: ["Your story is still unfolding,", "one brief at a time."],
        supporting: `${completedBriefs} of ${totalBriefs} ${pluralBriefs(totalBriefs)} wrapped up (${completionRate}%) while ${inProgressBriefs} stay in progress, with ${completedOnTime} on time and ${completedLate} late.`,
        tone: "forward",
      };
    }
    return {
      eyebrow,
      headlineLines: ["Steady progress across the board,", "with room left to close the loop."],
      supporting:
        eligibleDeadlines === 0
          ? `${completedBriefs} of ${totalBriefs} ${pluralBriefs(totalBriefs)} finished (${completionRate}%), leaving ${inProgressBriefs} still in progress.`
          : `You finished ${completedBriefs} of ${totalBriefs} ${pluralBriefs(totalBriefs)} (${completionRate}%), with ${onTimeRate}% on time and ${inProgressBriefs} still in progress.`,
      tone: "steady",
    };
  }

  const headlineLines: [string, string] =
    completedBriefs <= 2 && inProgressBriefs <= 3
      ? ["Every finished brief counts.", "Keep building, one step at a time."]
      : ["Your story isn\u2019t finished yet.", "There\u2019s more ahead, and you\u2019re on your way."];

  if (eligibleDeadlines === 0) {
    return {
      eyebrow,
      headlineLines,
      supporting: `You wrapped up ${completedBriefs} of ${totalBriefs} ${pluralBriefs(totalBriefs)} (${completionRate}%), with ${inProgressBriefs} still moving forward.`,
      tone: "forward",
    };
  }

  if (onTimeRate >= 75) {
    return {
      eyebrow,
      headlineLines,
      supporting: `You finished ${completedBriefs} of ${totalBriefs} ${pluralBriefs(totalBriefs)} (${completionRate}%) and hit ${onTimeRate}% on time across ${eligibleDeadlines} deadline-tracked ${pluralBriefs(eligibleDeadlines)}, with ${inProgressBriefs} still in progress.`,
      tone: "forward",
    };
  }

  return {
    eyebrow,
    headlineLines,
    supporting: `${completedBriefs} of ${totalBriefs} ${pluralBriefs(totalBriefs)} reached completion (${completionRate}%) \u2014 ${completedOnTime} on time and ${completedLate} late \u2014 while ${inProgressBriefs} stay in progress.`,
    tone: "forward",
  };
}
