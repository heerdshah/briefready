import assert from "node:assert/strict";
import test from "node:test";
import {
  briefRowToHistoryItem,
  buildCloudDonePayload,
  persistBriefDoneCloud,
  toMigratedBriefRow,
} from "../src/lib/briefCompletion.ts";
import { parseDeadline } from "../src/lib/deadlines.ts";
import {
  duplicateHistory,
  listHistory,
  toggleDone,
  upsertHistory,
} from "../src/lib/storage.ts";
import {
  buildPersonalMessage,
  calculateDeadlineSummary,
  calculateProductivitySummary,
  canGenerateWrapped,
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

const makeSessionWithDeadline = (phrase) => ({
  messages: [{ id: "m1", kind: "original", text: `Project brief ${phrase}` }],
  fields: phrase ? [{ key: "deadline", value: phrase, span: { msgId: "m1" } }] : [],
  alerts: [],
  suggestions: [],
  masked: [],
});

test("calculateProductivitySummary handles empty periods, historical completed briefs, exclusions, and deduplication", () => {
  const period = { startDate: "2026-03-01", endDate: "2026-03-31" };
  assert.deepEqual(calculateProductivitySummary([], period), {
    totalBriefs: 0,
    completedBriefs: 0,
    inProgressBriefs: 0,
    completionRate: 0,
  });

  const briefs = [
    // Historical completed brief WITHOUT completedAt remains completed on Page 1
    { id: "legacy-done", createdAt: localMs(2026, 2, 1, 0, 1), done: true },
    // Duplicate ID counted once
    { id: "legacy-done", createdAt: localMs(2026, 2, 1, 0, 1), done: true },
    { id: "with-ts-done", createdAt: localMs(2026, 2, 14), done: true, completedAt: "2026-03-16T10:00:00.000Z" },
    { id: "open-brief", createdAt: localMs(2026, 2, 31, 23, 59), done: false },
    // Deleted / trashed excluded
    { id: "trashed", createdAt: localMs(2026, 2, 10), done: true, deletedAt: localMs(2026, 2, 11) },
    // Out-of-period excluded
    { id: "before", createdAt: localMs(2026, 1, 28, 23, 59), done: true },
    { id: "after", createdAt: localMs(2026, 3, 1, 0, 1), done: false },
  ];

  assert.deepEqual(calculateProductivitySummary(briefs, period), {
    totalBriefs: 3,
    completedBriefs: 2,
    inProgressBriefs: 1,
    completionRate: 67,
  });
});

test("calculateDeadlineSummary classifies before/at/after deadline and incomplete pending/overdue briefs", () => {
  const period = { startDate: "2026-04-01", endDate: "2026-04-30" };
  const nowMs = Date.parse("2026-04-15T12:00:00.000Z");
  const apr5Created = localMs(2026, 3, 5, 10, 0);
  // "tomorrow" from April 5 local resolves to end of April 6 (23:59:59)
  const expectedTomorrowMs = new Date(2026, 3, 6, 23, 59, 59).getTime();

  assert.equal(
    resolveBriefDeadlineMs(
      {
        id: "extracted",
        createdAt: apr5Created,
        done: true,
        session: makeSessionWithDeadline("tomorrow"),
        times: { m1: apr5Created },
      },
      parseDeadline,
    ),
    expectedTomorrowMs,
  );

  const briefs = [
    // 1. Completed before extracted deadline -> on time
    {
      id: "on-time-before",
      createdAt: apr5Created,
      done: true,
      completedAt: new Date(2026, 3, 6, 18, 0, 0).toISOString(),
      session: makeSessionWithDeadline("tomorrow"),
      times: { m1: apr5Created },
    },
    // 2. Completed exactly at deadline -> on time
    {
      id: "on-time-exact",
      createdAt: localMs(2026, 3, 10),
      done: true,
      deadlineAt: "2026-04-12T18:00:00.000Z",
      completedAt: "2026-04-12T18:00:00.000Z",
    },
    // 3. Completed after deadline (even if completedAt is in May, createdAt in April keeps it in period!)
    {
      id: "late-cross-month",
      createdAt: localMs(2026, 3, 29),
      done: true,
      deadlineAt: "2026-04-30T18:00:00.000Z",
      completedAt: "2026-05-01T09:00:00.000Z",
    },
    // 4. Incomplete with future deadline -> pending (excluded from completed rate/bars)
    {
      id: "pending-future",
      createdAt: localMs(2026, 3, 12),
      done: false,
      deadlineAt: "2026-04-20T18:00:00.000Z",
    },
    // 5. Incomplete with past deadline -> overdue (excluded from completed rate/bars)
    {
      id: "overdue-past",
      createdAt: localMs(2026, 3, 8),
      done: false,
      session: makeSessionWithDeadline("tomorrow"), // April 9 23:59:59 < April 15 nowMs
      times: { m1: localMs(2026, 3, 8, 9, 0) },
    },
  ];

  assert.deepEqual(calculateDeadlineSummary(briefs, period, parseDeadline, nowMs), {
    completedOnTime: 2,
    completedLate: 1,
    onTimeRate: 67,
    pending: 1,
    overdue: 1,
    missingCompletionTimestamp: 0,
  });
});

test("calculateDeadlineSummary excludes missing/invalid deadlines, missing completedAt, deleted/trashed, and out-of-range briefs", () => {
  const period = { startDate: "2026-04-01", endDate: "2026-04-30" };
  const nowMs = Date.parse("2026-04-20T12:00:00.000Z");
  const created = localMs(2026, 3, 4, 9, 0);

  const briefs = [
    // Missing deadline -> excluded from all deadline stats
    {
      id: "no-deadline",
      createdAt: created,
      done: true,
      completedAt: "2026-04-05T10:00:00.000Z",
      session: makeSessionWithDeadline(null),
    },
    // Unparseable / invalid deadline -> excluded
    {
      id: "invalid-deadline",
      createdAt: created,
      done: true,
      completedAt: "2026-04-05T10:00:00.000Z",
      deadlineAt: "not-a-timestamp",
      session: makeSessionWithDeadline("whenever works"),
    },
    // Historical completed brief without completedAt (even with updatedAt!) -> excluded from completed performance
    {
      id: "legacy-no-completedAt",
      createdAt: created,
      updatedAt: localMs(2026, 3, 25),
      done: true,
      completedAt: null,
      session: makeSessionWithDeadline("tomorrow"),
      times: { m1: created },
    },
    // Incomplete brief with valid future deadline -> still counted as pending in empty completed state
    {
      id: "pending-only",
      createdAt: created,
      done: false,
      deadlineAt: "2026-04-25T18:00:00.000Z",
    },
    // Incomplete brief with valid past deadline -> counted as overdue
    {
      id: "overdue-only",
      createdAt: created,
      done: false,
      deadlineAt: "2026-04-10T18:00:00.000Z",
    },
    // Trashed / deleted brief excluded
    {
      id: "deleted-brief",
      createdAt: created,
      done: true,
      deadlineAt: "2026-04-06T10:00:00.000Z",
      completedAt: "2026-04-05T10:00:00.000Z",
      deletedAt: "2026-04-07T00:00:00.000Z",
    },
    // Outside period excluded even if completed inside April
    {
      id: "before-period",
      createdAt: localMs(2026, 2, 30, 12, 0),
      done: true,
      deadlineAt: "2026-04-05T10:00:00.000Z",
      completedAt: "2026-04-04T10:00:00.000Z",
    },
  ];

  assert.deepEqual(calculateDeadlineSummary(briefs, period, parseDeadline, nowMs), {
    completedOnTime: 0,
    completedLate: 0,
    onTimeRate: 0,
    pending: 1,
    overdue: 1,
    missingCompletionTimestamp: 1,
  });
});

test("LocalStorage/demo toggleDone records completedAt on complete, clears on undo, records new timestamp on re-complete, and resets on duplicate", () => {
  const prevStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;
  const store = new Map();

  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
    key: (i) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size; },
  };
  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  };

  try {
    const user = "demo_freelancer";
    const id = "b_test_local";
    const t0 = Date.parse("2026-04-02T09:00:00.000Z");
    const session = makeSessionWithDeadline("by Friday");

    upsertHistory(user, id, session, t0);
    let item = listHistory(user).find((x) => x.id === id);
    assert.equal(item.done, false);
    assert.equal(item.completedAt, null);

    // Mark completed -> timestamp recorded
    const t1 = Date.parse("2026-04-03T11:30:00.000Z");
    toggleDone(user, id, t1);
    item = listHistory(user).find((x) => x.id === id);
    assert.equal(item.done, true);
    assert.equal(item.completedAt, "2026-04-03T11:30:00.000Z");

    // Duplicate while completed -> copy starts incomplete with cleared completedAt
    const dupId = duplicateHistory(user, id);
    const dup = listHistory(user).find((x) => x.id === dupId);
    assert.equal(dup.done, false);
    assert.equal(dup.completedAt, null);

    // Undo completion -> timestamp cleared
    toggleDone(user, id, Date.parse("2026-04-03T12:00:00.000Z"));
    item = listHistory(user).find((x) => x.id === id);
    assert.equal(item.done, false);
    assert.equal(item.completedAt, null);

    // Mark completed again later -> new timestamp recorded
    const t2 = Date.parse("2026-04-04T15:45:00.000Z");
    toggleDone(user, id, t2);
    item = listHistory(user).find((x) => x.id === id);
    assert.equal(item.done, true);
    assert.equal(item.completedAt, "2026-04-04T15:45:00.000Z");
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.window = prevWindow;
  }
});

test("Supabase persistence helpers record/clear completed_at and preserve legacy rows without inventing timestamps", async () => {
  const t1 = Date.parse("2026-04-05T14:20:00.000Z");
  assert.deepEqual(buildCloudDonePayload(true, t1), {
    done: true,
    completed_at: "2026-04-05T14:20:00.000Z",
  });
  assert.deepEqual(buildCloudDonePayload(false, t1), {
    done: false,
    completed_at: null,
  });

  // Legacy cloud row: done=true, completed_at=null -> preserves completedAt=null without using updated_at
  const legacyMapped = briefRowToHistoryItem({
    id: "cloud-legacy",
    user_id: "uid-1",
    local_id: null,
    title: "Legacy brief",
    done: true,
    completed_at: null,
    starred: false,
    renamed: false,
    session: makeSessionWithDeadline("tomorrow"),
    message_times: null,
    created_at: "2026-03-01T10:00:00.000Z",
    updated_at: "2026-03-05T10:00:00.000Z",
    deleted_at: null,
  });
  assert.equal(legacyMapped.done, true);
  assert.equal(legacyMapped.completedAt, null);

  // Stale completed_at on an incomplete cloud row is never surfaced
  const staleMapped = briefRowToHistoryItem({
    id: "cloud-stale",
    user_id: "uid-1",
    local_id: null,
    title: "Open brief",
    done: false,
    completed_at: "2026-04-01T10:00:00.000Z",
    starred: false,
    renamed: false,
    session: makeSessionWithDeadline(null),
    message_times: null,
    created_at: "2026-04-01T08:00:00.000Z",
    updated_at: "2026-04-01T08:00:00.000Z",
    deleted_at: null,
  });
  assert.equal(staleMapped.done, false);
  assert.equal(staleMapped.completedAt, null);

  // Full Supabase update flow: complete -> undo -> re-complete
  const updates = [];
  const fakeClient = {
    from(table) {
      assert.equal(table, "briefs");
      return {
        update(values) {
          updates.push(values);
          return {
            eq(col, val) {
              assert.equal(col, "id");
              assert.equal(val, "b-cloud-1");
              return {
                eq(uCol, uVal) {
                  assert.equal(uCol, "user_id");
                  assert.equal(uVal, "uid-1");
                  return {
                    is(dCol, dVal) {
                      assert.equal(dCol, "deleted_at");
                      assert.equal(dVal, null);
                      return {
                        select(cols) {
                          assert.equal(cols, "*");
                          return {
                            async single() {
                              return {
                                data: {
                                  id: "b-cloud-1",
                                  user_id: "uid-1",
                                  local_id: null,
                                  title: "Client landing page",
                                  done: values.done,
                                  completed_at: values.completed_at,
                                  starred: false,
                                  renamed: false,
                                  session: makeSessionWithDeadline("tomorrow"),
                                  message_times: null,
                                  created_at: "2026-04-01T08:00:00.000Z",
                                  updated_at: "2026-04-01T08:00:00.000Z",
                                  deleted_at: null,
                                },
                                error: null,
                              };
                            },
                          };
                        },
                      };
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };

  const r1 = await persistBriefDoneCloud(fakeClient, "uid-1", "b-cloud-1", true, Date.parse("2026-04-02T10:00:00Z"));
  assert.equal(r1.ok, true);
  if (r1.ok) {
    assert.equal(r1.data.done, true);
    assert.equal(r1.data.completedAt, "2026-04-02T10:00:00.000Z");
  }

  const r2 = await persistBriefDoneCloud(fakeClient, "uid-1", "b-cloud-1", false, Date.parse("2026-04-02T11:00:00Z"));
  assert.equal(r2.ok, true);
  if (r2.ok) {
    assert.equal(r2.data.done, false);
    assert.equal(r2.data.completedAt, null);
  }

  const r3 = await persistBriefDoneCloud(fakeClient, "uid-1", "b-cloud-1", true, Date.parse("2026-04-03T16:45:00Z"));
  assert.equal(r3.ok, true);
  if (r3.ok) {
    assert.equal(r3.data.done, true);
    assert.equal(r3.data.completedAt, "2026-04-03T16:45:00.000Z");
  }

  assert.deepEqual(updates, [
    { done: true, completed_at: "2026-04-02T10:00:00.000Z" },
    { done: false, completed_at: null },
    { done: true, completed_at: "2026-04-03T16:45:00.000Z" },
  ]);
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
    { completedOnTime: 0, completedLate: 0, onTimeRate: 0, pending: 0, overdue: 0, missingCompletionTimestamp: 0 },
  );
  assert.equal(zeroMsg.tone, "quiet");
  assert.match(zeroMsg.supporting, /no briefs were submitted/i);
  assert.doesNotMatch(zeroMsg.supporting, /\btask/i);

  const noneDone = buildPersonalMessage(
    { totalBriefs: 4, completedBriefs: 0, inProgressBriefs: 4, completionRate: 0 },
    { completedOnTime: 0, completedLate: 0, onTimeRate: 0, pending: 2, overdue: 1, missingCompletionTimestamp: 0 },
  );
  assert.equal(noneDone.tone, "forward");
  assert.match(noneDone.supporting, /4 briefs/i);

  const allDoneHistoryOnly = buildPersonalMessage(
    { totalBriefs: 2, completedBriefs: 2, inProgressBriefs: 0, completionRate: 100 },
    { completedOnTime: 0, completedLate: 0, onTimeRate: 0, pending: 0, overdue: 0, missingCompletionTimestamp: 2 },
  );
  assert.equal(allDoneHistoryOnly.tone, "celebrate");
  assert.match(allDoneHistoryOnly.supporting, /2 briefs/i);
  assert.doesNotMatch(allDoneHistoryOnly.supporting, /\btask/i);

  const highWithStrongDeadlines = buildPersonalMessage(
    { totalBriefs: 10, completedBriefs: 8, inProgressBriefs: 2, completionRate: 80 },
    { completedOnTime: 7, completedLate: 1, onTimeRate: 88, pending: 1, overdue: 1, missingCompletionTimestamp: 0 },
  );
  assert.equal(highWithStrongDeadlines.tone, "celebrate");
  assert.match(highWithStrongDeadlines.supporting, /8 of 10 briefs/i);
  assert.match(highWithStrongDeadlines.supporting, /88%/);
  assert.doesNotMatch(highWithStrongDeadlines.supporting, /\btask/i);

  const lowFewBriefs = buildPersonalMessage(
    { totalBriefs: 4, completedBriefs: 1, inProgressBriefs: 3, completionRate: 25 },
    { completedOnTime: 0, completedLate: 0, onTimeRate: 0, pending: 0, overdue: 0, missingCompletionTimestamp: 0 },
  );
  assert.equal(lowFewBriefs.tone, "forward");
  assert.match(lowFewBriefs.headlineLines.join(" "), /every finished brief counts/i);
  assert.doesNotMatch(lowFewBriefs.supporting, /\btask/i);
});

test("canGenerateWrapped gates generation while cloud history is loading", () => {
  const period = getMonthRange(2, 2026);
  assert.equal(canGenerateWrapped(null, false), false);
  assert.equal(canGenerateWrapped(null, true), false);
  assert.equal(canGenerateWrapped(period, true), false);
  assert.equal(canGenerateWrapped(period, false), true);
});

test("toMigratedBriefRow preserves legacy completed briefs without invented completed_at and clears undone timestamps", () => {
  const session = makeSessionWithDeadline("by Friday");
  const t0 = Date.parse("2026-03-01T10:00:00.000Z");

  // Legacy completed brief with unknown historical completedAt keeps done: true and completed_at: null
  const legacyRow = toMigratedBriefRow(
    "uid-1",
    {
      id: "legacy-1",
      done: true,
      completedAt: undefined,
      starred: false,
      renamed: false,
      session,
      times: { m1: t0 },
      createdAt: t0,
      updatedAt: Date.parse("2026-03-05T10:00:00.000Z"),
    },
    "Legacy brief",
    null,
  );
  assert.equal(legacyRow.done, true);
  assert.equal(legacyRow.completed_at, null);
  assert.equal(legacyRow.local_id, "legacy-1");

  // Recorded ISO completedAt is preserved cleanly
  const recordedRow = toMigratedBriefRow(
    "uid-1",
    {
      id: "recorded-1",
      done: true,
      completedAt: "2026-03-03T14:30:00.000Z",
      starred: true,
      renamed: true,
      session,
      times: { m1: t0 },
      createdAt: t0,
      updatedAt: t0,
    },
    "Recorded brief",
    null,
  );
  assert.equal(recordedRow.done, true);
  assert.equal(recordedRow.completed_at, "2026-03-03T14:30:00.000Z");

  // Incomplete brief clears any stale completedAt
  const undoneRow = toMigratedBriefRow(
    "uid-1",
    {
      id: "undone-1",
      done: false,
      completedAt: "2026-03-03T14:30:00.000Z",
      starred: false,
      renamed: false,
      session,
      times: { m1: t0 },
      createdAt: t0,
      updatedAt: t0,
    },
    "Undone brief",
    null,
  );
  assert.equal(undoneRow.done, false);
  assert.equal(undoneRow.completed_at, null);

  // Legacy trashed brief completed without timestamp preserves completed_at: null + non-null local_id
  const deletedAtMs = Date.parse("2026-03-06T09:00:00.000Z");
  const trashedLegacyRow = toMigratedBriefRow(
    "uid-1",
    {
      id: "trashed-legacy-1",
      done: true,
      completedAt: null,
      starred: false,
      renamed: false,
      session,
      times: { m1: t0 },
      createdAt: t0,
      updatedAt: t0,
    },
    "Trashed legacy brief",
    deletedAtMs,
  );
  assert.equal(trashedLegacyRow.done, true);
  assert.equal(trashedLegacyRow.completed_at, null);
  assert.equal(trashedLegacyRow.local_id, "trashed-legacy-1");
  assert.equal(trashedLegacyRow.deleted_at, "2026-03-06T09:00:00.000Z");
});
