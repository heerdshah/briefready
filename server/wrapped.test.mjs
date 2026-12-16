import assert from "node:assert/strict";
import test from "node:test";
import { parseDeadline } from "../src/lib/deadlines.ts";
import {
  buildPersonalMessage,
  calculateDeadlineSummary,
  calculateProductivitySummary,
  computeDeadlineAxisScale,
  formatReadablePeriod,
  getCurrentYear,
  getMonthRange,
  getYearRange,
  MONTH_NAMES,
  resolveBriefDeadlineMs,
  validateCustomRange,
} from "../src/lib/wrapped.ts";

test("getCurrentYear derives the calendar year dynamically from Date", () => {
  assert.equal(getCurrentYear(new Date("2025-07-10T12:00:00Z")), 2025);
  assert.equal(getCurrentYear(new Date("2028-02-01T12:00:00Z")), 2028);
  assert.equal(getCurrentYear(), new Date().getFullYear());
});

test("getMonthRange returns exact month bounds including leap years", () => {
  assert.equal(MONTH_NAMES.length, 12);
  const march = getMonthRange(2, 2027);
  assert.deepEqual(
    { mode: march.mode, startDate: march.startDate, endDate: march.endDate, year: march.year },
    { mode: "month", startDate: "2027-03-01", endDate: "2027-03-31", year: 2027 },
  );

  const febLeap = getMonthRange(1, 2024);
  assert.equal(febLeap.endDate, "2024-02-29");

  const febNonLeap = getMonthRange(1, 2025);
  assert.equal(febNonLeap.endDate, "2025-02-28");
});

test("getYearRange covers 1 January to 31 December of the supplied year", () => {
  const y = getYearRange(2029);
  assert.equal(y.mode, "year");
  assert.equal(y.startDate, "2029-01-01");
  assert.equal(y.endDate, "2029-12-31");
  assert.equal(y.label, "This year (2029)");
});

test("validateCustomRange requires both dates and rejects endDate < startDate", () => {
  assert.deepEqual(validateCustomRange("", ""), { valid: false, error: null });
  assert.deepEqual(validateCustomRange("2026-05-01", ""), { valid: false, error: null });
  assert.deepEqual(validateCustomRange("", "2026-05-10"), { valid: false, error: null });

  const reversed = validateCustomRange("2026-05-10", "2026-05-02");
  assert.equal(reversed.valid, false);
  assert.equal(reversed.error, "End date cannot be before start date.");

  const sameDay = validateCustomRange("2026-05-10", "2026-05-10");
  assert.equal(sameDay.valid, true);

  const valid = validateCustomRange("2026-05-01", "2026-05-15");
  assert.equal(valid.valid, true);
  if (valid.valid) {
    assert.equal(valid.period.mode, "custom");
    assert.equal(valid.period.startDate, "2026-05-01");
    assert.equal(valid.period.endDate, "2026-05-15");
  }
});

test("formatReadablePeriod handles invalid dates cleanly", () => {
  assert.equal(formatReadablePeriod("bad", "2026-05-10"), "");
  assert.notEqual(formatReadablePeriod("2026-03-01", "2026-03-31"), "");
});

const localMs = (year, monthIndex, day, hour = 12, minute = 0) =>
  new Date(year, monthIndex, day, hour, minute, 0, 0).getTime();

test("calculateProductivitySummary returns zeroes when there are no briefs in the selected period", () => {
  const period = getMonthRange(2, 2026);
  assert.deepEqual(calculateProductivitySummary([], period), {
    totalBriefs: 0,
    completedBriefs: 0,
    inProgressBriefs: 0,
    completionRate: 0,
  });
});

test("calculateProductivitySummary counts 2 completed briefs as 2 total, 2 completed, 100%", () => {
  const period = { startDate: "2026-03-01", endDate: "2026-03-31" };
  const briefs = [
    { id: "b1", createdAt: localMs(2026, 2, 1, 0, 1), done: true },
    { id: "b2", createdAt: localMs(2026, 2, 31, 23, 59), done: true },
  ];

  assert.deepEqual(calculateProductivitySummary(briefs, period), {
    totalBriefs: 2,
    completedBriefs: 2,
    inProgressBriefs: 0,
    completionRate: 100,
  });
});

test("calculateProductivitySummary counts 2 completed and 1 incomplete brief as 3 total, 2 completed", () => {
  const period = { startDate: "2026-03-01", endDate: "2026-03-31" };
  const briefs = [
    { id: "b1", createdAt: localMs(2026, 2, 5), done: true },
    { id: "b2", createdAt: localMs(2026, 2, 12), done: true },
    { id: "b3", createdAt: localMs(2026, 2, 20), done: false },
  ];

  assert.deepEqual(calculateProductivitySummary(briefs, period), {
    totalBriefs: 3,
    completedBriefs: 2,
    inProgressBriefs: 1,
    completionRate: 67,
  });
});

test("calculateProductivitySummary excludes out-of-range, deleted/trashed, and duplicate briefs", () => {
  const period = { startDate: "2026-03-01", endDate: "2026-03-31" };
  const briefs = [
    { id: "b-done", createdAt: localMs(2026, 2, 3), done: true },
    // Duplicate brief ID (e.g. appearing in multiple views) counted once
    { id: "b-done", createdAt: localMs(2026, 2, 3), done: true },
    { id: "b-open", createdAt: localMs(2026, 2, 18), done: false },
    // Trashed / soft-deleted briefs excluded
    { id: "b-trashed-num", createdAt: localMs(2026, 2, 10), done: true, deletedAt: localMs(2026, 2, 11) },
    { id: "b-trashed-iso", createdAt: localMs(2026, 2, 12), done: false, deletedAt: "2026-03-13T10:00:00.000Z" },
    // Outside selected date range
    { id: "b-before", createdAt: localMs(2026, 1, 28, 23, 59), done: true },
    { id: "b-after", createdAt: localMs(2026, 3, 1, 0, 1), done: false },
  ];

  assert.deepEqual(calculateProductivitySummary(briefs, period), {
    totalBriefs: 2,
    completedBriefs: 1,
    inProgressBriefs: 1,
    completionRate: 50,
  });
});

test("calculateDeadlineSummary classifies briefs accurately when both valid deadline and completion timestamp exist", () => {
  const period = { startDate: "2026-04-01", endDate: "2026-04-30" };
  const briefCreated = localMs(2026, 3, 5, 10, 0);
  // "tomorrow" from April 5 local resolves to end of April 6 (23:59:59)
  const expectedTomorrowMs = new Date(2026, 3, 6, 23, 59, 59).getTime();

  const sessionWithDeadline = {
    messages: [{ id: "m1", kind: "original", text: "Need this tomorrow" }],
    fields: [{ key: "deadline", value: "tomorrow", span: { msgId: "m1" } }],
    alerts: [],
    suggestions: [],
    masked: [],
  };

  assert.equal(
    resolveBriefDeadlineMs({
      id: "extracted",
      createdAt: briefCreated,
      done: true,
      session: sessionWithDeadline,
      times: { m1: briefCreated },
    }, parseDeadline),
    expectedTomorrowMs,
  );

  const briefs = [
    // Completed on time using extracted session deadline
    {
      id: "b-on-time-extracted",
      createdAt: briefCreated,
      done: true,
      completedAt: new Date(2026, 3, 6, 18, 0, 0).getTime(),
      session: sessionWithDeadline,
      times: { m1: briefCreated },
    },
    // Completed right on exact deadline boundary
    {
      id: "b-boundary",
      createdAt: localMs(2026, 3, 10),
      done: true,
      deadlineAt: "2026-04-12T18:00:00.000Z",
      completedAt: "2026-04-12T18:00:00.000Z",
    },
    // Completed late (timezone offset resolved to UTC ms)
    {
      id: "b-late",
      createdAt: localMs(2026, 3, 15),
      done: true,
      deadlineAt: "2026-04-17T12:00:00.000Z",
      completedAt: "2026-04-17T18:00:00+05:30", // 12:30Z > 12:00Z
    },
    // Duplicate ID counted once
    {
      id: "b-late",
      createdAt: localMs(2026, 3, 15),
      done: true,
      deadlineAt: "2026-04-17T12:00:00.000Z",
      completedAt: "2026-04-17T18:00:00+05:30",
    },
  ];

  assert.deepEqual(calculateDeadlineSummary(briefs, period, parseDeadline), {
    completedOnTime: 2,
    completedLate: 1,
    onTimeRate: 67,
    missingCompletionTimestamp: 0,
  });
});

test("calculateDeadlineSummary excludes briefs missing deadline or genuine completion timestamp and ignores updatedAt", () => {
  const period = { startDate: "2026-04-01", endDate: "2026-04-30" };
  const created = localMs(2026, 3, 4, 9, 0);

  const briefs = [
    // Current HistoryItem shape: done=true + extracted deadline, NO completedAt (only updatedAt)
    {
      id: "missing-completedAt",
      createdAt: created,
      updatedAt: localMs(2026, 3, 25),
      done: true,
      session: {
        messages: [{ id: "m1", kind: "original", text: "Need logo by Friday" }],
        fields: [{ key: "deadline", value: "tomorrow", span: { msgId: "m1" } }],
        alerts: [],
        suggestions: [],
        masked: [],
      },
      times: { m1: created },
    },
    // Missing deadline (done=true, completedAt provided, no deadline field)
    {
      id: "missing-deadline",
      createdAt: created,
      done: true,
      completedAt: "2026-04-05T10:00:00.000Z",
      deadlineAt: null,
    },
    // Invalid deadline / completion timestamps
    {
      id: "invalid-deadline",
      createdAt: created,
      done: true,
      completedAt: "2026-04-05T10:00:00.000Z",
      deadlineAt: "not-a-date",
    },
    {
      id: "invalid-completedAt",
      createdAt: created,
      done: true,
      completedAt: "invalid",
      deadlineAt: "2026-04-06T10:00:00.000Z",
    },
    // Incomplete brief (done=false) excluded even if timestamps exist
    {
      id: "incomplete-brief",
      createdAt: created,
      done: false,
      deadlineAt: "2026-04-01T10:00:00.000Z",
      completedAt: "2026-04-02T10:00:00.000Z",
    },
    // Deleted brief excluded
    {
      id: "deleted-brief",
      createdAt: created,
      done: true,
      deadlineAt: "2026-04-06T10:00:00.000Z",
      completedAt: "2026-04-05T10:00:00.000Z",
      deletedAt: localMs(2026, 3, 7),
    },
  ];

  assert.deepEqual(calculateDeadlineSummary(briefs, period, parseDeadline), {
    completedOnTime: 0,
    completedLate: 0,
    onTimeRate: 0,
    missingCompletionTimestamp: 2, // missing-completedAt & invalid-completedAt had detected deadlines
  });
});

test("computeDeadlineAxisScale produces clean integer ticks and exact proportions", () => {
  assert.deepEqual(computeDeadlineAxisScale(0, 0), { axisMax: 4, ticks: [0, 1, 2, 3, 4] });
  assert.deepEqual(computeDeadlineAxisScale(1, 0), { axisMax: 2, ticks: [0, 1, 2] });
  assert.deepEqual(computeDeadlineAxisScale(3, 2), { axisMax: 3, ticks: [0, 1, 2, 3] });
  assert.deepEqual(computeDeadlineAxisScale(7, 1), { axisMax: 8, ticks: [0, 2, 4, 6, 8] });
  assert.deepEqual(computeDeadlineAxisScale(18, 4), { axisMax: 20, ticks: [0, 5, 10, 15, 20] });
});

test("buildPersonalMessage generates brief-only messages across zero, 100%, mixed, low, and deadline outcomes", () => {
  const zeroMsg = buildPersonalMessage(
    { totalBriefs: 0, completedBriefs: 0, inProgressBriefs: 0, completionRate: 0 },
    { completedOnTime: 0, completedLate: 0, onTimeRate: 0, missingCompletionTimestamp: 0 },
  );
  assert.equal(zeroMsg.tone, "quiet");
  assert.match(zeroMsg.supporting, /no briefs were submitted/i);
  assert.doesNotMatch(zeroMsg.supporting, /\btask/i);

  const noneDone = buildPersonalMessage(
    { totalBriefs: 4, completedBriefs: 0, inProgressBriefs: 4, completionRate: 0 },
    { completedOnTime: 0, completedLate: 0, onTimeRate: 0, missingCompletionTimestamp: 0 },
  );
  assert.equal(noneDone.tone, "forward");
  assert.match(noneDone.supporting, /4 briefs/i);

  const allDoneHistoryOnly = buildPersonalMessage(
    { totalBriefs: 2, completedBriefs: 2, inProgressBriefs: 0, completionRate: 100 },
    { completedOnTime: 0, completedLate: 0, onTimeRate: 0, missingCompletionTimestamp: 2 },
  );
  assert.equal(allDoneHistoryOnly.tone, "celebrate");
  assert.match(allDoneHistoryOnly.supporting, /2 briefs/i);
  assert.doesNotMatch(allDoneHistoryOnly.supporting, /\btask/i);

  const highWithStrongDeadlines = buildPersonalMessage(
    { totalBriefs: 10, completedBriefs: 8, inProgressBriefs: 2, completionRate: 80 },
    { completedOnTime: 7, completedLate: 1, onTimeRate: 88, missingCompletionTimestamp: 0 },
  );
  assert.equal(highWithStrongDeadlines.tone, "celebrate");
  assert.match(highWithStrongDeadlines.supporting, /8 of 10 briefs/i);
  assert.match(highWithStrongDeadlines.supporting, /88%/);
  assert.doesNotMatch(highWithStrongDeadlines.supporting, /\btask/i);

  const lowFewBriefs = buildPersonalMessage(
    { totalBriefs: 4, completedBriefs: 1, inProgressBriefs: 3, completionRate: 25 },
    { completedOnTime: 0, completedLate: 0, onTimeRate: 0, missingCompletionTimestamp: 0 },
  );
  assert.equal(lowFewBriefs.tone, "forward");
  assert.match(lowFewBriefs.headlineLines.join(" "), /every finished brief counts/i);
  assert.doesNotMatch(lowFewBriefs.supporting, /\btask/i);
});
