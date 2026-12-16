import assert from "node:assert/strict";
import test from "node:test";
import {
  createBriefReminderSyncer,
  fetchEmailReminderPreference,
  fetchEmailReminderPreferenceFromSession,
  postBriefReminderSync,
  updateEmailReminderPreference,
  updateEmailReminderPreferenceFromSession,
} from "../src/lib/briefReminderClient.ts";
import { briefDeadlineFor } from "../src/lib/deadlines.ts";
import { createApp } from "./index.mjs";
import {
  computeReminderAtIso,
  desiredReminderForTask,
  isValidTimeZone,
  resolveBriefReminderPolicy,
  syncBriefDeadlineRemindersForUser,
  syncRemindersForUser,
} from "./reminders.mjs";

const UID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const TASK_ID = "33333333-3333-4333-8333-333333333333";
const REMINDER_ID = "44444444-4444-4444-8444-444444444444";

const NOW = Date.parse("2026-12-15T10:00:00.000Z");

const baseCfg = {
  supabaseUrl: "https://briefready-test.supabase.co",
  serviceRoleKey: "service-role-test-key",
  origin: "*",
  model: "test-model",
  now: () => NOW,
};

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("computeReminderAtIso calculates 2h and 24h offsets and skips past deadlines", () => {
  const twoHoursBefore = computeReminderAtIso("2026-12-15T18:00:00.000Z", "today_or_tomorrow_2h", NOW);
  assert.equal(twoHoursBefore, "2026-12-15T16:00:00.000Z");

  const oneDayBefore = computeReminderAtIso("2026-12-17T18:00:00.000Z", "other_24h", NOW);
  assert.equal(oneDayBefore, "2026-12-16T18:00:00.000Z");

  // Past deadlines must never schedule an email reminder.
  assert.equal(computeReminderAtIso("2026-12-15T09:59:00.000Z", "today_or_tomorrow_2h", NOW), null);

  // Upcoming deadline closer than 24h clamps reminder_at to now so the next worker sweep delivers it.
  assert.equal(computeReminderAtIso("2026-12-15T15:00:00.000Z", "other_24h", NOW), new Date(NOW).toISOString());
});

test("isValidTimeZone accepts IANA zones and rejects invalid values", () => {
  assert.equal(isValidTimeZone("Asia/Kolkata"), true);
  assert.equal(isValidTimeZone("America/New_York"), true);
  assert.equal(isValidTimeZone("Mars/Olympus_Mons"), false);
});

test("brief deadline automatic timing is timezone-aware and uses the selected timing", () => {
  assert.equal(
    resolveBriefReminderPolicy("2026-12-15T11:00:00.000Z", "auto", "Asia/Kolkata", NOW),
    "today_or_tomorrow_2h",
  );
  assert.equal(
    resolveBriefReminderPolicy("2026-12-17T18:00:00.000Z", "auto", "Asia/Kolkata", NOW),
    "other_24h",
  );
  assert.equal(
    resolveBriefReminderPolicy("2026-12-17T18:00:00.000Z", "today_or_tomorrow_2h", "Asia/Kolkata", NOW),
    "today_or_tomorrow_2h",
  );
});

test("sync schedules brief-derived deadlines immediately inside the two-hour window", async () => {
  const state = {
    preferences: [{
      user_id: UID,
      email_reminders_enabled: true,
      timezone: "Asia/Kolkata",
      default_timing: "auto",
    }],
    briefs: [{ id: PROJECT_ID, title: "Agency landing page", done: false, deleted_at: null }],
    reminders: [],
  };
  let sequence = 0;
  const mockFetch = async (url, init = {}) => {
    const parsed = new URL(url);
    const method = (init.method ?? "GET").toUpperCase();
    if (parsed.pathname === "/auth/v1/user") {
      return jsonRes({ user: { id: UID, user_metadata: { username: "najuk" } } });
    }
    if (parsed.pathname === "/rest/v1/briefready_reminder_preferences") return jsonRes(state.preferences);
    if (parsed.pathname === "/rest/v1/briefs") return jsonRes(state.briefs);
    if (parsed.pathname === "/rest/v1/briefready_brief_deadline_reminders") {
      if (method === "GET") {
        const status = parsed.searchParams.get("status");
        if (status === "in.(scheduled,processing,failed)") {
          return jsonRes(state.reminders.filter((row) => ["scheduled", "processing", "failed"].includes(row.status)));
        }
        return jsonRes(state.reminders);
      }
      if (method === "POST") {
        const row = { id: `brief-rem-${++sequence}`, attempt_count: 0, ...JSON.parse(init.body) };
        state.reminders.unshift(row);
        return jsonRes([row], 201);
      }
      throw new Error(`Unexpected request: ${method} ${parsed.pathname}`);
    }
    throw new Error(`Unexpected request: ${method} ${parsed.pathname}`);
  };

  const result = await syncBriefDeadlineRemindersForUser({
    token: "valid-jwt",
    briefIds: [PROJECT_ID],
    briefDeadlines: [{
      briefId: PROJECT_ID,
      originalDeadline: "in 1 hour",
      deadlineAt: "2026-12-15T11:00:00.000Z",
    }],
    cfg: baseCfg,
    fetch: mockFetch,
    now: () => NOW,
  });

  assert.equal(result.scheduled, 1);
  assert.equal(result.reminders[0].brief_title, "Agency landing page");
  assert.equal(result.reminders[0].reminder_policy, "today_or_tomorrow_2h");
  assert.equal(result.reminders[0].reminder_at, new Date(NOW).toISOString());
});

test("desiredReminderForTask respects enabled preferences, task status, and brief status", () => {
  const task = {
    id: TASK_ID,
    project_id: PROJECT_ID,
    user_id: UID,
    title: "Send final homepage copy",
    original_deadline: "17 Dec, 6:00 pm",
    deadline_at: "2026-12-17T18:00:00.000Z",
    timezone: "Asia/Kolkata",
    reminder_policy: "other_24h",
    completed_at: null,
    deleted_at: null,
  };
  const brief = { id: PROJECT_ID, done: false, deleted_at: null };
  const prefs = { user_id: UID, email_reminders_enabled: true, timezone: "Asia/Kolkata" };

  const ok = desiredReminderForTask({ task, brief, preferences: prefs, nowMs: NOW });
  assert.equal(ok?.reminder_at, "2026-12-16T18:00:00.000Z");
  assert.equal(ok?.timezone, "Asia/Kolkata");

  assert.equal(desiredReminderForTask({ task, brief, preferences: { ...prefs, email_reminders_enabled: false }, nowMs: NOW }), null);
  assert.equal(desiredReminderForTask({ task: { ...task, completed_at: "2026-12-15T10:00:00.000Z" }, brief, preferences: prefs, nowMs: NOW }), null);
  assert.equal(desiredReminderForTask({ task: { ...task, deleted_at: "2026-12-15T10:00:00.000Z" }, brief, preferences: prefs, nowMs: NOW }), null);
  assert.equal(desiredReminderForTask({ task, brief: { ...brief, done: true }, preferences: prefs, nowMs: NOW }), null);
  assert.equal(desiredReminderForTask({ task, brief: { ...brief, deleted_at: "2026-12-15T10:00:00.000Z" }, preferences: prefs, nowMs: NOW }), null);
});

test("syncRemindersForUser prevents duplicates and cancels obsolete reminders on reschedule", async () => {
  let state = {
    preferences: [{ user_id: UID, email_reminders_enabled: true, timezone: "UTC" }],
    tasks: [
      {
        id: TASK_ID,
        project_id: PROJECT_ID,
        user_id: UID,
        title: "Deliver mockups",
        original_deadline: "18 Dec, 12:00",
        deadline_at: "2026-12-18T12:00:00.000Z",
        timezone: "UTC",
        reminder_policy: "other_24h",
        reminder_at: "2026-12-17T12:00:00.000Z",
        completed_at: null,
        deleted_at: null,
      },
    ],
    briefs: [{ id: PROJECT_ID, done: false, deleted_at: null }],
    reminders: [],
  };

  let seq = 0;
  const mockFetch = async (url, init = {}) => {
    const parsed = new URL(url);
    const method = (init.method ?? "GET").toUpperCase();

    if (parsed.pathname === "/auth/v1/user") {
      return jsonRes({ user: { id: UID, user_metadata: { username: "najuk" } } });
    }
    if (parsed.pathname === "/rest/v1/briefready_reminder_preferences") {
      assert.equal(parsed.searchParams.get("user_id"), `eq.${UID}`);
      return jsonRes(state.preferences);
    }
    if (parsed.pathname === "/rest/v1/briefready_tasks") {
      assert.equal(parsed.searchParams.get("user_id"), `eq.${UID}`);
      return jsonRes(state.tasks);
    }
    if (parsed.pathname === "/rest/v1/briefs") {
      assert.equal(parsed.searchParams.get("user_id"), `eq.${UID}`);
      return jsonRes(state.briefs);
    }
    if (parsed.pathname === "/rest/v1/briefready_deadline_reminders") {
      if (method === "GET") {
        assert.equal(parsed.searchParams.get("user_id"), `eq.${UID}`);
        const statusFilter = parsed.searchParams.get("status");
        if (statusFilter === "in.(scheduled,processing,failed)") {
          return jsonRes(state.reminders.filter((r) => ["scheduled", "processing", "failed"].includes(r.status)));
        }
        return jsonRes(state.reminders);
      }
      if (method === "POST") {
        const payload = JSON.parse(init.body);
        assert.equal(payload.user_id, UID);
        const created = { id: `rem-${++seq}`, attempt_count: 0, ...payload };
        state.reminders.unshift(created);
        return jsonRes([created], 201);
      }
      if (method === "PATCH") {
        const idEq = parsed.searchParams.get("id")?.replace(/^eq\./, "");
        const patch = JSON.parse(init.body);
        const updated = [];
        state.reminders = state.reminders.map((r) => {
          if (r.id === idEq && ["scheduled", "processing", "failed"].includes(r.status)) {
            const next = { ...r, ...patch };
            updated.push(next);
            return next;
          }
          return r;
        });
        return jsonRes(updated);
      }
    }
    throw new Error(`Unexpected call: ${method} ${parsed.pathname}`);
  };

  // First sync schedules 1 reminder.
  const first = await syncRemindersForUser({ token: "valid-jwt", cfg: baseCfg, fetch: mockFetch });
  assert.equal(first.scheduled, 1);
  assert.equal(first.cancelled, 0);
  assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 1);

  // Repeated sync with same deadline/prefs inserts ZERO duplicates.
  const repeat = await syncRemindersForUser({ token: "valid-jwt", cfg: baseCfg, fetch: mockFetch });
  assert.equal(repeat.scheduled, 0);
  assert.equal(repeat.cancelled, 0);
  assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 1);

  // Deadline edit cancels old reminder and creates a replacement.
  state.tasks[0].deadline_at = "2026-12-19T12:00:00.000Z";
  state.tasks[0].original_deadline = "19 Dec, 12:00";
  const edited = await syncRemindersForUser({ token: "valid-jwt", cfg: baseCfg, fetch: mockFetch });
  assert.equal(edited.cancelled, 1);
  assert.equal(edited.scheduled, 1);
  assert.equal(state.reminders.filter((r) => r.status === "cancelled").length, 1);
  assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 1);
  assert.equal(state.reminders.find((r) => r.status === "scheduled")?.reminder_at, "2026-12-18T12:00:00.000Z");

  // Disabling email reminders cancels the pending reminder.
  state.preferences[0].email_reminders_enabled = false;
  const disabled = await syncRemindersForUser({ token: "valid-jwt", cfg: baseCfg, fetch: mockFetch });
  assert.equal(disabled.cancelled, 1);
  assert.equal(disabled.scheduled, 0);
  assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 0);

  // Re-enable, schedule, then verify task completion cancels active reminder.
  state.preferences[0].email_reminders_enabled = true;
  await syncRemindersForUser({ token: "valid-jwt", cfg: baseCfg, fetch: mockFetch });
  assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 1);

  state.tasks[0].completed_at = "2026-12-15T10:30:00.000Z";
  const completed = await syncRemindersForUser({ token: "valid-jwt", cfg: baseCfg, fetch: mockFetch });
  assert.equal(completed.cancelled, 1);
  assert.equal(completed.scheduled, 0);
  assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 0);
});

test("HTTP endpoint /api/reminders/sync handles missing server credentials and demo rejections cleanly", async () => {
  const appUnconfigured = createApp({ origin: "*", model: "test-model" });
  const port1 = await new Promise((resolve) => appUnconfigured.listen(0, () => resolve(appUnconfigured.address().port)));
  try {
    const res = await fetch(`http://localhost:${port1}/api/reminders/sync`, {
      method: "POST",
      headers: { authorization: "Bearer some-token" },
    });
    assert.equal(res.status, 503);
  } finally {
    await new Promise((resolve) => appUnconfigured.close(resolve));
  }

  const appDemo = createApp({
    ...baseCfg,
    fetch: async () => jsonRes({ user: { id: UID, user_metadata: { username: "demo_freelancer" } } }),
  });
  const port2 = await new Promise((resolve) => appDemo.listen(0, () => resolve(appDemo.address().port)));
  try {
    const res = await fetch(`http://localhost:${port2}/api/reminders/sync`, {
      method: "POST",
      headers: { authorization: "Bearer demo-token" },
    });
    assert.equal(res.status, 403);
  } finally {
    await new Promise((resolve) => appDemo.close(resolve));
  }
});

test("HTTP endpoint /api/reminders/sync enforces auth and never trusts client user_id", async () => {
  const seenUrls = [];
  const app = createApp({
    ...baseCfg,
    fetch: async (url) => {
      seenUrls.push(String(url));
      const u = new URL(url);
      if (u.pathname === "/auth/v1/user") {
        if (seenUrls.length === 1) return jsonRes({ error: "bad_jwt" }, 401);
        return jsonRes({ user: { id: UID, user_metadata: { username: "najuk" } } });
      }
      if (u.pathname === "/rest/v1/briefready_reminder_preferences") {
        return jsonRes([{ user_id: UID, email_reminders_enabled: false, timezone: "UTC", default_timing: "auto" }]);
      }
      return jsonRes([]);
    },
  });

  const port = await new Promise((resolve) => app.listen(0, () => resolve(app.address().port)));
  try {
    // Missing auth header -> 401
    const unauth = await fetch(`http://localhost:${port}/api/reminders/sync`, { method: "POST" });
    assert.equal(unauth.status, 401);

    // Invalid JWT -> 401
    const badJwt = await fetch(`http://localhost:${port}/api/reminders/sync`, {
      method: "POST",
      headers: { authorization: "Bearer bad", "content-type": "application/json" },
      body: JSON.stringify({ user_id: "99999999-9999-4999-8999-999999999999" }),
    });
    assert.equal(badJwt.status, 401);

    // Valid JWT ignores any spoofed user_id in request body and queries verified UID.
    const ok = await fetch(`http://localhost:${port}/api/reminders/sync`, {
      method: "POST",
      headers: { authorization: "Bearer good-jwt", "content-type": "application/json" },
      body: JSON.stringify({
        user_id: "99999999-9999-4999-8999-999999999999",
        briefIds: [],
        briefDeadlines: [],
      }),
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.equal(seenUrls.some((u) => u.includes("99999999-9999-4999-8999-999999999999")), false);
  } finally {
    await new Promise((resolve) => app.close(resolve));
  }
});

function makeBriefItem({
  id = PROJECT_ID,
  title = "Agency landing page",
  done = false,
  deadlinePhrase = "in 1 hour",
  createdAt = NOW,
} = {}) {
  return {
    id,
    title,
    createdAt,
    updatedAt: createdAt,
    done,
    session: {
      messages: [{ id: "m0", kind: "original", text: `Build landing page ${deadlinePhrase ?? ""}`.trim() }],
      fields: deadlinePhrase
        ? [
            {
              id: "f-deadline",
              key: "deadline",
              label: "Deadline",
              status: "confirmed",
              value: deadlinePhrase,
              quote: deadlinePhrase,
              span: { msgId: "m0", start: 0, end: deadlinePhrase.length },
              ask: "When do you need this?",
            },
          ]
        : [],
      alerts: [],
      suggestions: [],
      masked: [],
    },
    times: { m0: createdAt },
  };
}

test("email reminder preference client defaults to OFF, persists toggles, and handles errors", async () => {
  let row = {
    email_reminders_enabled: false,
    timezone: "UTC",
    default_timing: "auto",
  };
  let shouldError = false;

  const mockPrefsClient = {
    from() {
      return {
        select() {
          return {
            eq(col, val) {
              assert.equal(col, "user_id");
              assert.equal(val, UID);
              return {
                async maybeSingle() {
                  if (shouldError) return { data: null, error: { message: "db failure" } };
                  return { data: row, error: null };
                },
              };
            },
          };
        },
        update(values) {
          return {
            eq(col, val) {
              assert.equal(col, "user_id");
              assert.equal(val, UID);
              return {
                select() {
                  return {
                    async maybeSingle() {
                      if (shouldError) return { data: null, error: { message: "Failed to fetch" } };
                      row = { ...row, ...values };
                      return { data: row, error: null };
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

  const initial = await fetchEmailReminderPreference(mockPrefsClient, UID);
  assert.equal(initial.ok, true);
  assert.equal(initial.data.emailRemindersEnabled, false);
  assert.equal(initial.data.defaultTiming, "auto");

  const enabled = await updateEmailReminderPreference(mockPrefsClient, UID, true, {
    currentTimezone: initial.data.timezone,
    detectTimeZone: () => "Asia/Kolkata",
  });
  assert.equal(enabled.ok, true);
  assert.equal(enabled.data.emailRemindersEnabled, true);
  assert.equal(enabled.data.timezone, "Asia/Kolkata");

  const reloaded = await fetchEmailReminderPreference(mockPrefsClient, UID);
  assert.equal(reloaded.ok, true);
  assert.equal(reloaded.data.emailRemindersEnabled, true);

  const disabled = await updateEmailReminderPreference(mockPrefsClient, UID, false, {
    currentTimezone: reloaded.data.timezone,
  });
  assert.equal(disabled.ok, true);
  assert.equal(disabled.data.emailRemindersEnabled, false);
  assert.equal(disabled.data.timezone, "Asia/Kolkata");

  shouldError = true;
  const errRead = await fetchEmailReminderPreference(mockPrefsClient, UID);
  assert.equal(errRead.ok, false);
  const errWrite = await updateEmailReminderPreference(mockPrefsClient, UID, true);
  assert.equal(errWrite.ok, false);
  assert.match(errWrite.error, /Network error/i);
});

test("brief lifecycle reminder sync: new brief, deadline change, completion/reopen, no-deadline, and dedupe", async () => {
  const state = {
    preferences: [{
      user_id: UID,
      email_reminders_enabled: true,
      timezone: "UTC",
      default_timing: "auto",
    }],
    briefs: [{ id: PROJECT_ID, title: "Agency landing page", done: false, deleted_at: null }],
    reminders: [],
  };
  let seq = 0;
  let httpCalls = 0;

  const backendFetch = async (url, init = {}) => {
    const parsed = new URL(url);
    const method = (init.method ?? "GET").toUpperCase();
    if (parsed.pathname === "/auth/v1/user") {
      return jsonRes({ user: { id: UID, user_metadata: { username: "najuk" } } });
    }
    if (parsed.pathname === "/rest/v1/briefready_reminder_preferences") return jsonRes(state.preferences);
    if (parsed.pathname === "/rest/v1/briefs") return jsonRes(state.briefs);
    if (parsed.pathname === "/rest/v1/briefready_brief_deadline_reminders") {
      if (method === "GET") {
        const status = parsed.searchParams.get("status");
        if (status === "in.(scheduled,processing,failed)") {
          return jsonRes(state.reminders.filter((r) => ["scheduled", "processing", "failed"].includes(r.status)));
        }
        return jsonRes(state.reminders);
      }
      if (method === "POST") {
        const row = { id: `brem-${++seq}`, attempt_count: 0, ...JSON.parse(init.body) };
        state.reminders.unshift(row);
        return jsonRes([row], 201);
      }
      if (method === "PATCH") {
        const idEq = parsed.searchParams.get("id")?.replace(/^eq\./, "");
        const patch = JSON.parse(init.body);
        const updated = [];
        state.reminders = state.reminders.map((r) => {
          if (r.id === idEq && ["scheduled", "processing", "failed"].includes(r.status)) {
            const next = { ...r, ...patch };
            updated.push(next);
            return next;
          }
          return r;
        });
        return jsonRes(updated);
      }
    }
    throw new Error(`Unexpected backend fetch: ${method} ${parsed.pathname}`);
  };

  const app = createApp({ ...baseCfg, fetch: backendFetch });
  const port = await new Promise((resolve) => app.listen(0, () => resolve(app.address().port)));

  try {
    const wrappedFetch = async (url, init) => {
      httpCalls += 1;
      return fetch(url, init);
    };
    const syncer = createBriefReminderSyncer({
      extractDeadline: briefDeadlineFor,
      getApiBase: () => `http://localhost:${port}`,
      getAccessToken: async () => "valid-jwt",
      fetch: wrappedFetch,
      sleep: async () => {},
    });

    // 1. New brief with NO deadline detected makes 0 sync requests.
    const noDeadlineBrief = makeBriefItem({
      id: "55555555-5555-4555-8555-555555555555",
      deadlinePhrase: null,
    });
    const noDlRes = await syncer.syncBrief(noDeadlineBrief);
    assert.equal(noDlRes.ok, true);
    assert.equal(noDlRes.skipped, true);
    assert.equal(httpCalls, 0);

    // 2. New brief WITH detected deadline schedules a reminder.
    const brief1 = makeBriefItem({ deadlinePhrase: "in 1 hour" });
    const createdRes = await syncer.syncBrief(brief1);
    assert.equal(createdRes.ok, true);
    assert.equal(createdRes.scheduled, 1);
    assert.equal(httpCalls, 1);
    assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 1);

    // 3. Duplicate sync with identical brief deadline is skipped client-side.
    const dupRes = await syncer.syncBrief(brief1);
    assert.equal(dupRes.ok, true);
    assert.equal(dupRes.skipped, true);
    assert.equal(httpCalls, 1);

    // 4. Concurrent duplicate forced syncs coalesce into a single HTTP request.
    const [concA, concB] = await Promise.all([
      syncer.syncBrief(brief1, { force: true }),
      syncer.syncBrief(brief1, { force: true }),
    ]);
    assert.equal(concA.ok, true);
    assert.equal(concB.ok, true);
    assert.equal(httpCalls, 2);
    assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 1);

    // 5. Deadline changed cancels the old reminder and schedules replacement.
    const briefEdited = makeBriefItem({ deadlinePhrase: "in 3 days" });
    const editedRes = await syncer.syncBrief(briefEdited);
    assert.equal(editedRes.ok, true);
    assert.equal(editedRes.cancelled, 1);
    assert.equal(editedRes.scheduled, 1);
    assert.equal(httpCalls, 3);
    assert.equal(state.reminders.filter((r) => r.status === "cancelled").length, 1);
    assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 1);
    assert.equal(
      state.reminders.find((r) => r.status === "scheduled")?.reminder_policy,
      "other_24h",
    );

    // 6. Brief completed cancels active reminder (simulating DB trigger), then reopening reschedules it.
    state.briefs[0].done = true;
    state.reminders = state.reminders.map((r) => (
      r.status === "scheduled"
        ? { ...r, status: "cancelled", cancellation_reason: "brief_completed" }
        : r
    ));
    syncer.clearBriefState(briefEdited.id);

    state.briefs[0].done = false;
    const reopenedRes = await syncer.syncBrief({ ...briefEdited, done: false }, { force: true });
    assert.equal(reopenedRes.ok, true);
    assert.equal(reopenedRes.scheduled, 1);
    assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 1);

    // 7. Removing a deadline from an existing brief cancels the scheduled reminder.
    const clearedRes = await syncer.syncBrief(makeBriefItem({ deadlinePhrase: null }));
    assert.equal(clearedRes.ok, true);
    assert.equal(clearedRes.cancelled, 1);
    assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 0);

    // 8. Loaded brief that had a deadline in DB still cancels if deadline is cleared on first edit.
    const freshSyncer = createBriefReminderSyncer({
      extractDeadline: briefDeadlineFor,
      getApiBase: () => `http://localhost:${port}`,
      getAccessToken: async () => "valid-jwt",
      fetch: wrappedFetch,
      sleep: async () => {},
    });
    const prevCalls = httpCalls;
    await freshSyncer.syncBrief(brief1); // re-schedule
    assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 1);
    const secondTabSyncer = createBriefReminderSyncer({
      extractDeadline: briefDeadlineFor,
      getApiBase: () => `http://localhost:${port}`,
      getAccessToken: async () => "valid-jwt",
      fetch: wrappedFetch,
      sleep: async () => {},
    });
    secondTabSyncer.noteLoadedBriefs([brief1]);
    const removedOnSecondTab = await secondTabSyncer.syncBrief(makeBriefItem({ deadlinePhrase: null }));
    assert.equal(removedOnSecondTab.ok, true);
    assert.equal(removedOnSecondTab.cancelled, 1);
    assert.equal(httpCalls > prevCalls, true);
    assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 0);

    // 9. Toggling preferences disabled cancels active reminders for all synced briefs.
    await syncer.syncBrief(brief1, { force: true });
    assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 1);
    state.preferences[0].email_reminders_enabled = false;
    const disabledSync = await syncer.syncBriefs([brief1], { force: true });
    assert.equal(disabledSync.ok, true);
    assert.equal(disabledSync.cancelled, 1);
    assert.equal(state.reminders.filter((r) => r.status === "scheduled").length, 0);
  } finally {
    await new Promise((resolve) => app.close(resolve));
  }
});

test("postBriefReminderSync retries transient failures, avoids retrying 401, and does not cache failed syncs", async () => {
  const sleepCalls = [];
  let attempt = 0;

  const transientSuccessFetch = async () => {
    attempt += 1;
    if (attempt === 1) throw new Error("ECONNRESET");
    if (attempt === 2) return jsonRes({ error: "temporary_error" }, 502);
    return jsonRes({ ok: true, scheduled: 1, cancelled: 0 }, 200);
  };

  const recovered = await postBriefReminderSync({
    apiBase: "https://api.example.test",
    accessToken: "jwt",
    briefIds: [PROJECT_ID],
    briefDeadlines: [{
      briefId: PROJECT_ID,
      originalDeadline: "in 1 hour",
      deadlineAt: "2026-12-15T11:00:00.000Z",
    }],
    fetch: transientSuccessFetch,
    sleep: async (ms) => { sleepCalls.push(ms); },
    retryDelaysMs: [10, 20],
    maxAttempts: 3,
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.attempts, 3);
  assert.deepEqual(sleepCalls, [10, 20]);

  let unauthAttempts = 0;
  const unauthRes = await postBriefReminderSync({
    apiBase: "https://api.example.test",
    accessToken: "bad-jwt",
    briefIds: [PROJECT_ID],
    briefDeadlines: [],
    fetch: async () => {
      unauthAttempts += 1;
      return jsonRes({ error: "invalid_session", message: "Expired" }, 401);
    },
    sleep: async () => {},
    maxAttempts: 3,
  });
  assert.equal(unauthRes.ok, false);
  assert.equal(unauthRes.attempts, 1);
  assert.equal(unauthAttempts, 1);

  // Syncer must allow retrying after a failed attempt rather than marking the brief as synced.
  let failOnce = true;
  let calls = 0;
  const syncer = createBriefReminderSyncer({
    extractDeadline: briefDeadlineFor,
    getApiBase: () => "https://api.example.test",
    getAccessToken: async () => "jwt",
    fetch: async () => {
      calls += 1;
      if (failOnce) {
        failOnce = false;
        return jsonRes({ error: "bad_gateway" }, 503);
      }
      return jsonRes({ ok: true, scheduled: 1, cancelled: 0 }, 200);
    },
    sleep: async () => {},
    maxAttempts: 1,
  });

  const item = makeBriefItem();
  const firstFail = await syncer.syncBrief(item);
  assert.equal(firstFail.ok, false);
  assert.equal(calls, 1);

  const retryPass = await syncer.syncBrief(item);
  assert.equal(retryPass.ok, true);
  assert.equal(retryPass.scheduled, 1);
  assert.equal(calls, 2);
});

test("session-scoped preference helpers catch rejected getSession lookups and unexpected query errors", async () => {
  const dummyClient = {
    from() {
      throw new Error("Unexpected client crash");
    },
  };

  // 1. Rejected auth.getSession() must never escape as an unhandled rejection.
  const rejectedSession = async () => {
    throw new Error("Web lock acquisition failed");
  };
  const loadRejected = await fetchEmailReminderPreferenceFromSession(rejectedSession, dummyClient);
  assert.equal(loadRejected.ok, false);
  assert.match(loadRejected.error, /Could not load email deadline reminder preference/i);

  const saveRejected = await updateEmailReminderPreferenceFromSession(rejectedSession, dummyClient, true);
  assert.equal(saveRejected.ok, false);
  assert.match(saveRejected.error, /Could not update email deadline reminder preference/i);

  // 2. Missing/expired session returns readable session-expired error.
  const emptySession = async () => ({ data: { session: null }, error: null });
  const loadExpired = await fetchEmailReminderPreferenceFromSession(emptySession, dummyClient);
  assert.equal(loadExpired.ok, false);
  assert.match(loadExpired.error, /session has expired/i);

  const erroredSession = async () => ({ data: { session: null }, error: { message: "Auth error" } });
  const saveExpired = await updateEmailReminderPreferenceFromSession(erroredSession, dummyClient, false);
  assert.equal(saveExpired.ok, false);
  assert.match(saveExpired.error, /session has expired/i);

  // 3. Valid session with unexpectedly throwing Supabase client resolves safely to { ok: false }.
  const validSession = async () => ({ data: { session: { user: { id: UID } } }, error: null });
  const loadCrash = await fetchEmailReminderPreferenceFromSession(validSession, dummyClient);
  assert.equal(loadCrash.ok, false);
  assert.match(loadCrash.error, /Could not load email deadline reminder preference/i);

  const saveCrash = await updateEmailReminderPreferenceFromSession(validSession, dummyClient, true);
  assert.equal(saveCrash.ok, false);
  assert.match(saveCrash.error, /Network error/i);

  // 4. Valid session + working client preserves persistence and timezone upgrade.
  let stored = { email_reminders_enabled: false, timezone: "UTC", default_timing: "auto" };
  const okClient = {
    from() {
      return {
        select() {
          return {
            eq() {
              return {
                async maybeSingle() {
                  return { data: stored, error: null };
                },
              };
            },
          };
        },
        update(values) {
          return {
            eq() {
              return {
                select() {
                  return {
                    async maybeSingle() {
                      stored = { ...stored, ...values };
                      return { data: stored, error: null };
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
  const loaded = await fetchEmailReminderPreferenceFromSession(validSession, okClient);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.data.emailRemindersEnabled, false);

  const saved = await updateEmailReminderPreferenceFromSession(validSession, okClient, true, {
    currentTimezone: loaded.data.timezone,
    detectTimeZone: () => "Asia/Kolkata",
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.data.emailRemindersEnabled, true);
  assert.equal(saved.data.timezone, "Asia/Kolkata");
});
