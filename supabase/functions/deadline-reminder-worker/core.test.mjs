import assert from "node:assert/strict";
import test from "node:test";
import { createReminderWorker } from "./core.mjs";

const config = {
  supabaseUrl: "https://briefready-test.supabase.co",
  serviceRoleKey: "test-service-role-key",
  resendApiKey: "test-resend-key",
  resendFromEmail: "BriefReady <reminders@example.test>",
  workerSecret: "a-worker-secret-long-enough-for-tests-123456",
  appUrl: "https://briefready.example.test",
};

const reminder = {
  id: "00000000-0000-4000-8000-000000000001",
  task_id: "00000000-0000-4000-8000-000000000002",
  project_id: "00000000-0000-4000-8000-000000000003",
  user_id: "00000000-0000-4000-8000-000000000004",
  processing_token: "00000000-0000-4000-8000-000000000005",
  attempt_count: 1,
  deadline_at: "2026-06-01T18:00:00.000Z",
  timezone: "UTC",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function request(secret = config.workerSecret) {
  return new Request("https://worker.example.test", {
    method: "POST",
    headers: { "x-worker-secret": secret },
    body: "{}",
  });
}

test("unauthorized requests are rejected before claiming reminders", async () => {
  let fetchCount = 0;
  const handler = createReminderWorker(config, {
    fetch: async () => {
      fetchCount += 1;
      return jsonResponse([]);
    },
  });

  const response = await handler(request("wrong-secret"));
  assert.equal(response.status, 401);
  assert.equal(fetchCount, 0);
});

test("a claimed reminder is sent and finalized with the matching token", async () => {
  const calls = [];
  const handler = createReminderWorker(config, {
    fetch: async (url, init) => {
      const target = new URL(url);
      calls.push({ target, init, body: init.body ? JSON.parse(init.body) : null });

      if (target.pathname.endsWith("/rpc/briefready_claim_due_reminders")) {
        return jsonResponse([reminder]);
      }
      if (target.pathname.endsWith("/rpc/briefready_renew_reminder_lease")) {
        return jsonResponse(true);
      }
      if (target.pathname.startsWith("/auth/v1/admin/users/")) {
        return jsonResponse({ id: reminder.user_id, email: "owner@example.test" });
      }
      if (target.pathname.endsWith("/rest/v1/briefready_tasks")) {
        return jsonResponse([{ title: "Finish the site" }]);
      }
      if (target.hostname === "api.resend.com") {
        return jsonResponse({ id: "resend-message-id" });
      }
      if (init.method === "PATCH") return jsonResponse([{ id: reminder.id }]);
      throw new Error(`Unexpected request: ${init.method} ${target.href}`);
    },
    now: () => Date.parse("2026-05-01T00:00:00.000Z"),
  });

  const response = await handler(request());
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(body.counts, {
    claimed: 1,
    sent: 1,
    skipped: 0,
    failed: 0,
    lease_lost: 0,
    errors: 0,
  });

  const resendCall = calls.find(({ target }) => target.hostname === "api.resend.com");
  assert.ok(resendCall);
  assert.deepEqual(resendCall.body.to, ["owner@example.test"]);
  assert.equal(resendCall.init.headers["idempotency-key"], `briefready-deadline-${reminder.id}`);
  assert.match(resendCall.body.html, /Finish the site/);
  assert.match(resendCall.body.html, /2026/);

  const patchCall = calls.find(({ init }) => init.method === "PATCH");
  assert.ok(patchCall);
  assert.equal(patchCall.target.searchParams.get("processing_token"), `eq.${reminder.processing_token}`);
  assert.deepEqual(patchCall.body, {
    status: "sent",
    email_delivery_status: "sent",
    sent_at: "2026-05-01T00:00:00.000Z",
    error_details: null,
    next_attempt_at: null,
    processing_token: null,
    processing_lease_until: null,
  });
});

test("a lost lease before delivery prevents the email side effect", async () => {
  let renewalCount = 0;
  let resendCount = 0;
  const handler = createReminderWorker(config, {
    fetch: async (url) => {
      const target = new URL(url);
      if (target.pathname.endsWith("/rpc/briefready_claim_due_reminders")) {
        return jsonResponse([reminder]);
      }
      if (target.pathname.endsWith("/rpc/briefready_renew_reminder_lease")) {
        renewalCount += 1;
        return jsonResponse(renewalCount === 1);
      }
      if (target.pathname.startsWith("/auth/v1/admin/users/")) {
        return jsonResponse({ user: { email: "owner@example.test" } });
      }
      if (target.pathname.endsWith("/rest/v1/briefready_tasks")) {
        return jsonResponse([{ title: "Finish the site" }]);
      }
      if (target.hostname === "api.resend.com") resendCount += 1;
      throw new Error(`Unexpected request: ${target.href}`);
    },
  });

  const response = await handler(request());
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.results[0].status, "lease_lost");
  assert.equal(renewalCount, 2);
  assert.equal(resendCount, 0);
});

test("a recipient without an Auth email is marked skipped", async () => {
  const calls = [];
  const handler = createReminderWorker(config, {
    fetch: async (url, init) => {
      const target = new URL(url);
      calls.push({ target, init, body: init.body ? JSON.parse(init.body) : null });
      if (target.pathname.endsWith("/rpc/briefready_claim_due_reminders")) return jsonResponse([reminder]);
      if (target.pathname.endsWith("/rpc/briefready_renew_reminder_lease")) return jsonResponse(true);
      if (target.pathname.startsWith("/auth/v1/admin/users/")) return jsonResponse({ id: reminder.user_id });
      if (init.method === "PATCH") return jsonResponse([{ id: reminder.id }]);
      throw new Error(`Unexpected request: ${target.href}`);
    },
  });

  const response = await handler(request());
  const body = await response.json();
  assert.equal(body.results[0].status, "skipped");
  assert.equal(calls.some(({ target }) => target.hostname === "api.resend.com"), false);
  const patch = calls.find(({ init }) => init.method === "PATCH");
  assert.equal(patch.body.status, "skipped");
  assert.equal(patch.body.email_delivery_status, "skipped");
  assert.deepEqual(patch.body.error_details, { code: "recipient_email_unavailable" });
});

test("Resend failures persist a bounded retry without storing provider response text", async () => {
  const calls = [];
  const handler = createReminderWorker(config, {
    fetch: async (url, init) => {
      const target = new URL(url);
      calls.push({ target, init, body: init.body ? JSON.parse(init.body) : null });
      if (target.pathname.endsWith("/rpc/briefready_claim_due_reminders")) return jsonResponse([reminder]);
      if (target.pathname.endsWith("/rpc/briefready_renew_reminder_lease")) return jsonResponse(true);
      if (target.pathname.startsWith("/auth/v1/admin/users/")) {
        return jsonResponse({ id: reminder.user_id, email: "owner@example.test" });
      }
      if (target.pathname.endsWith("/rest/v1/briefready_tasks")) return jsonResponse([{ title: "Finish the site" }]);
      if (target.hostname === "api.resend.com") {
        return jsonResponse({ message: "provider response must not be stored" }, 429);
      }
      if (init.method === "PATCH") return jsonResponse([{ id: reminder.id }]);
      throw new Error(`Unexpected request: ${target.href}`);
    },
    now: () => Date.parse("2026-05-01T00:00:00.000Z"),
  });

  const response = await handler(request());
  const body = await response.json();
  assert.equal(body.results[0].status, "failed");
  assert.equal(body.results[0].code, "resend_http_429");
  assert.equal(body.results[0].retry_at, "2026-05-01T00:05:00.000Z");
  const patch = calls.find(({ init }) => init.method === "PATCH");
  assert.equal(patch.body.status, "failed");
  assert.equal(patch.body.next_attempt_at, "2026-05-01T00:05:00.000Z");
  assert.deepEqual(patch.body.error_details, {
    code: "resend_http_429",
    attempt_count: 1,
  });
  assert.doesNotMatch(JSON.stringify(patch.body), /provider response must not be stored/);
});
