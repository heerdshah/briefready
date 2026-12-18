import type { HistoryItem } from "./storage";

/** How far either side of a deadline a notification is shown (in days). */
export const NOTICE_DAYS = 1;

const DAY = 86_400_000;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const NUMBER_WORDS: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const CLOCK_TIME = /\b(?:at\s*)?(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?|o['’]?clock)\b/i;

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59);

/**
 * Turns the deadline phrase the client used into a real date, counted from
 * when they said it. Dates without a time count as the end of that day.
 */
export function parseDeadline(phrase: string, saidAt: number): Date | null {
  const t = phrase.toLowerCase().replace(/\s+/g, " ").trim();
  const base = new Date(saidAt);
  const today = startOfDay(base);

  const clock = t.match(CLOCK_TIME);
  if (clock) {
    const rawHour = Number(clock[1]);
    const minute = Number(clock[2] ?? "0");
    const marker = clock[3].replace(/\./g, "").toLowerCase();
    if (rawHour < 1 || rawHour > 12) return null;
    let hour = rawHour;
    if (marker === "pm") hour = rawHour % 12 + 12;
    else if (marker === "am") hour = rawHour % 12;
    else if (rawHour < 12) hour = rawHour + 12;

    const datePhrase = t.replace(CLOCK_TIME, " ").replace(/\b(?:deadline|due|by|before|on|at)\b/g, " ").trim();
    const hasDate = datePhrase.length > 0;
    const date = hasDate ? parseDeadline(datePhrase, saidAt) : today;
    if (!date) return null;
    let due = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute, 0, 0);
    if (!hasDate && due.getTime() <= saidAt) due = addDays(due, 1);
    return due;
  }

  // "in 2 hours", "within 3 days", "2 weeks"
  const rel = t.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|a)\s*(hours?|days?|weeks?|months?|fortnight)\b/);
  if (rel) {
    const n = /^\d+$/.test(rel[1]) ? Number(rel[1]) : NUMBER_WORDS[rel[1]];
    const unit = rel[2];
    if (unit.startsWith("hour")) return new Date(saidAt + n * 3_600_000);
    if (unit.startsWith("day")) return endOfDay(addDays(today, n));
    if (unit.startsWith("week")) return endOfDay(addDays(today, n * 7));
    if (unit.startsWith("fortnight")) return endOfDay(addDays(today, 14));
    return endOfDay(new Date(today.getFullYear(), today.getMonth() + n, today.getDate()));
  }

  // "20 dec", "dec 20", "20th december 2026"
  const mIdx = (s: string) => MONTHS.findIndex((m) => s.startsWith(m));
  const dm = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})(?:,?\s+(\d{4}))?\b/);
  const md = t.match(/\b([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/);
  const parts = dm && mIdx(dm[2]) >= 0 ? { d: +dm[1], m: mIdx(dm[2]), y: dm[3] } : md && mIdx(md[1]) >= 0 ? { d: +md[2], m: mIdx(md[1]), y: md[3] } : null;
  if (parts) {
    let date = new Date(parts.y ? +parts.y : today.getFullYear(), parts.m, parts.d);
    // a date without a year that has already gone by more than ~2 months back means next year
    if (!parts.y && date.getTime() < today.getTime() - 60 * DAY) date = new Date(today.getFullYear() + 1, parts.m, parts.d);
    return endOfDay(date);
  }

  if (/\bend of (?:the )?month\b/.test(t)) return endOfDay(new Date(today.getFullYear(), today.getMonth() + 1, 0));
  if (/\bend of (?:the )?week\b/.test(t)) return endOfDay(addDays(today, (7 - today.getDay()) % 7));
  if (/\bnext week\b/.test(t)) return endOfDay(addDays(today, 7));
  if (/\bthis week\b/.test(t)) return endOfDay(addDays(today, (7 - today.getDay()) % 7));
  if (/\bnext month\b/.test(t)) return endOfDay(new Date(today.getFullYear(), today.getMonth() + 1, today.getDate()));
  if (/\bthis month\b/.test(t)) return endOfDay(new Date(today.getFullYear(), today.getMonth() + 1, 0));
  if (/\bweekend\b/.test(t)) return endOfDay(addDays(today, (6 - today.getDay() + 7) % 7));
  if (/\btomorrow\b/.test(t)) return endOfDay(addDays(today, 1));
  if (/\b(?:today|tonight|eod|end of day|evening|noon|midnight)\b/.test(t)) return endOfDay(today);

  const wd = WEEKDAYS.findIndex((w) => new RegExp(`\\b${w}\\b`).test(t));
  if (wd >= 0) {
    let ahead = (wd - today.getDay() + 7) % 7;
    if (/\bnext\s/.test(t) && ahead < 7) ahead += ahead === 0 ? 7 : 0;
    return endOfDay(addDays(today, ahead));
  }
  return null;
}

export type NoticeKind = "upcoming" | "urgent" | "overdue";

export interface Notice {
  id: string;
  item: HistoryItem;
  kind: NoticeKind;
  /** Calendar days from today: 1 = tomorrow, 0 = today, -1 = yesterday. */
  days: number;
  due: Date;
  /** What the client said, e.g. "by Friday". */
  phrase: string;
  /** Whole hours left, when the client gave the deadline in hours ("in 2 hours"). */
  hoursLeft?: number;
}

export interface BriefDeadlineTarget {
  briefId: string;
  briefTitle: string;
  originalDeadline: string;
  deadlineAt: string;
}

export function briefDeadlineFor(item: HistoryItem): BriefDeadlineTarget | null {
  if (item.done) return null;
  const field = item.session.fields.find((f) => f.key === "deadline" && f.value);
  if (!field?.value) return null;
  const saidAt = (field.span && item.times?.[field.span.msgId]) || item.createdAt;
  const due = parseDeadline(field.value, saidAt);
  if (!due || !Number.isFinite(due.getTime())) return null;
  return {
    briefId: item.id,
    briefTitle: item.title,
    originalDeadline: field.value.trim().slice(0, 120),
    deadlineAt: due.toISOString(),
  };
}

export function briefDeadlinesFor(items: HistoryItem[]): BriefDeadlineTarget[] {
  return items.flatMap((item) => {
    const target = briefDeadlineFor(item);
    return target ? [target] : [];
  });
}

/**
 * Briefs whose flagged deadline falls due within a day, or went overdue within the last day.
 * Briefs already ticked as complete are left out. Most urgent first.
 */
export function noticesFor(items: HistoryItem[], now: number = Date.now()): Notice[] {
  const today = startOfDay(new Date(now)).getTime();
  const out: Notice[] = [];
  for (const item of items) {
    const target = briefDeadlineFor(item);
    if (!target) continue;
    const field = item.session.fields.find((f) => f.key === "deadline" && f.value);
    if (!field?.value) continue;
    const due = new Date(target.deadlineAt);
    const days = Math.round((startOfDay(due).getTime() - today) / DAY);
    if (days > NOTICE_DAYS || days < -NOTICE_DAYS) continue;
    // A deadline given in hours is exact, so it can pass (or be minutes away) within the same day.
    const exact = /\bhours?\b/i.test(field.value) || CLOCK_TIME.test(field.value);
    const msLeft = due.getTime() - now;
    const hoursLeft = exact && msLeft > 0 && msLeft < DAY ? Math.max(1, Math.ceil(msLeft / 3_600_000)) : undefined;
    const kind: NoticeKind = exact && msLeft <= 0 ? "overdue" : hoursLeft ? "urgent" : days < 0 ? "overdue" : days === 0 ? "urgent" : "upcoming";
    out.push({ id: item.id, item, kind, days, due, phrase: field.value, hoursLeft });
  }
  const rank = { urgent: 0, overdue: 1, upcoming: 2 } as const;
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || a.due.getTime() - b.due.getTime());
}
