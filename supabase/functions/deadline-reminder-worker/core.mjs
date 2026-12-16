const BATCH_SIZE = 5;
const MAX_ATTEMPTS = 5;
const RETRY_MINUTES = [5, 15, 60, 180];
const REQUEST_TIMEOUT_MS = 15_000;

class WorkerOperationError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function constantTimeEqual(left, right) {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return difference === 0;
}

function operationError(code) {
  return new WorkerOperationError(code);
}

function requiredConfig(config) {
  const required = [
    "supabaseUrl",
    "serviceRoleKey",
    "resendApiKey",
    "resendFromEmail",
    "workerSecret",
    "appUrl",
  ];
  return required.filter((key) => typeof config[key] !== "string" || !config[key].trim());
}

function validateAppUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw operationError("invalid_app_url");
  }
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))
  ) {
    throw operationError("invalid_app_url");
  }
  return url.origin;
}

function safeTitle(value) {
  return String(value).replace(/[\r\n\t]+/g, " ").trim().slice(0, 160) || "Your task";
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function formatDeadline(reminder) {
  const date = new Date(reminder.deadline_at);
  if (!Number.isFinite(date.getTime())) throw operationError("invalid_deadline");
  try {
    return new Intl.DateTimeFormat("en", {
      dateStyle: "long",
      timeStyle: "short",
      timeZone: reminder.timezone,
    }).format(date);
  } catch {
    throw operationError("invalid_timezone");
  }
}

function retryAt(attemptCount, now) {
  if (attemptCount >= MAX_ATTEMPTS) return null;
  const delayMinutes = RETRY_MINUTES[Math.min(attemptCount - 1, RETRY_MINUTES.length - 1)];
  return new Date(now() + delayMinutes * 60_000).toISOString();
}

export function createReminderWorker(config, dependencies = {}) {
  const fetcher = dependencies.fetch ?? fetch;
  const now = dependencies.now ?? (() => Date.now());
  const logger = dependencies.logger ?? console;

  const supabaseBase = typeof config.supabaseUrl === "string"
    ? config.supabaseUrl.replace(/\/+$/, "")
    : "";
  const serviceHeaders = () => ({
    apikey: config.serviceRoleKey,
    authorization: `Bearer ${config.serviceRoleKey}`,
    "content-type": "application/json",
  });
  const request = async (url, init, failureCode) => {
    let response;
    try {
      response = await fetcher(url, {
        ...init,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw operationError(`${failureCode}_unavailable`);
    }
    return response;
  };
  const requestJson = async (url, init, failureCode) => {
    const response = await request(url, init, failureCode);
    if (!response.ok) throw operationError(`${failureCode}_http_${response.status}`);
    try {
      return await response.json();
    } catch {
      throw operationError(`${failureCode}_invalid_response`);
    }
  };
  const callRpc = async (name, body) => requestJson(
    `${supabaseBase}/rest/v1/rpc/${name}`,
    { method: "POST", headers: serviceHeaders(), body: JSON.stringify(body) },
    name,
  );
  const renewLease = async (reminder) => {
    const result = await callRpc("briefready_renew_reminder_lease", {
      p_reminder_id: reminder.id,
      p_processing_token: reminder.processing_token,
    });
    return result === true;
  };
  const updateReminder = async (reminder, values) => {
    const query = new URLSearchParams({
      id: `eq.${reminder.id}`,
      status: "eq.processing",
      processing_token: `eq.${reminder.processing_token}`,
    });
    const response = await request(
      `${supabaseBase}/rest/v1/briefready_deadline_reminders?${query}`,
      {
        method: "PATCH",
        headers: {
          ...serviceHeaders(),
          prefer: "return=representation",
        },
        body: JSON.stringify(values),
      },
      "reminder_update",
    );
    if (!response.ok) {
      throw operationError(`reminder_update_http_${response.status}`);
    }
    let rows;
    try {
      rows = await response.json();
    } catch {
      throw operationError("reminder_update_invalid_response");
    }
    return Array.isArray(rows) && rows.length === 1;
  };
  const getRecipientEmail = async (userId) => {
    const response = await request(
      `${supabaseBase}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
      { method: "GET", headers: serviceHeaders() },
      "auth_user_lookup",
    );
    if (response.status === 404) return null;
    if (!response.ok) throw operationError(`auth_user_lookup_http_${response.status}`);
    let data;
    try {
      data = await response.json();
    } catch {
      throw operationError("auth_user_lookup_invalid_response");
    }
    const email = data?.email ?? data?.user?.email;
    return typeof email === "string" && email.trim() ? email.trim() : null;
  };
  const getTaskTitle = async (taskId) => {
    const query = new URLSearchParams({ id: `eq.${taskId}`, select: "title" });
    const rows = await requestJson(
      `${supabaseBase}/rest/v1/briefready_tasks?${query}`,
      { method: "GET", headers: serviceHeaders() },
      "task_lookup",
    );
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0]?.title !== "string") {
      throw operationError("task_lookup_invalid_response");
    }
    return safeTitle(rows[0].title);
  };
  const sendEmail = async (reminder, recipient, taskTitle) => {
    const deadline = formatDeadline(reminder);
    const appUrl = validateAppUrl(config.appUrl);
    const workspaceUrl = `${appUrl}/#/workspace`;
    const subject = "BriefReady deadline reminder";
    const text = [
      `A deadline is coming up for ${taskTitle}.`,
      `Deadline: ${deadline} (${reminder.timezone}).`,
      `Open BriefReady: ${workspaceUrl}`,
    ].join("\n\n");
    const html = [
      `<p>A deadline is coming up for <strong>${escapeHtml(taskTitle)}</strong>.</p>`,
      `<p>Deadline: ${escapeHtml(deadline)} (${escapeHtml(reminder.timezone)}).</p>`,
      `<p><a href="${escapeHtml(workspaceUrl)}">Open BriefReady</a></p>`,
    ].join("");
    const response = await request("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.resendApiKey}`,
        "content-type": "application/json",
        "idempotency-key": `briefready-deadline-${reminder.id}`,
      },
      body: JSON.stringify({
        from: config.resendFromEmail,
        to: [recipient],
        subject,
        text,
        html,
      }),
    }, "resend");
    if (!response.ok) throw operationError(`resend_http_${response.status}`);
  };
  const markFailed = async (reminder, code) => {
    const retry = retryAt(reminder.attempt_count, now);
    const updated = await updateReminder(reminder, {
      status: "failed",
      email_delivery_status: "failed",
      error_details: { code, attempt_count: reminder.attempt_count },
      next_attempt_at: retry,
      processing_token: null,
      processing_lease_until: null,
    });
    return updated
      ? { id: reminder.id, status: "failed", code, retry_at: retry }
      : { id: reminder.id, status: "lease_lost" };
  };
  const markSkipped = async (reminder, code) => {
    const updated = await updateReminder(reminder, {
      status: "skipped",
      email_delivery_status: "skipped",
      error_details: { code },
      next_attempt_at: null,
      processing_token: null,
      processing_lease_until: null,
    });
    return updated
      ? { id: reminder.id, status: "skipped", code }
      : { id: reminder.id, status: "lease_lost" };
  };
  const processReminder = async (reminder) => {
    if (
      typeof reminder?.id !== "string" ||
      typeof reminder?.user_id !== "string" ||
      typeof reminder?.task_id !== "string" ||
      typeof reminder?.processing_token !== "string" ||
      !Number.isInteger(reminder?.attempt_count) ||
      reminder.attempt_count < 1
    ) {
      return { id: typeof reminder?.id === "string" ? reminder.id : null, status: "error", code: "invalid_claim" };
    }

    if (!(await renewLease(reminder))) {
      return { id: reminder.id, status: "lease_lost" };
    }

    let recipient;
    let taskTitle;
    try {
      recipient = await getRecipientEmail(reminder.user_id);
      if (recipient) taskTitle = await getTaskTitle(reminder.task_id);
    } catch (error) {
      const code = error instanceof WorkerOperationError ? error.code : "recipient_lookup_failed";
      return await markFailed(reminder, code);
    }
    if (!recipient) return await markSkipped(reminder, "recipient_email_unavailable");

    if (!(await renewLease(reminder))) {
      return { id: reminder.id, status: "lease_lost" };
    }

    try {
      await sendEmail(reminder, recipient, taskTitle);
    } catch (error) {
      const code = error instanceof WorkerOperationError ? error.code : "email_delivery_failed";
      return await markFailed(reminder, code);
    }

    const updated = await updateReminder(reminder, {
      status: "sent",
      email_delivery_status: "sent",
      sent_at: new Date(now()).toISOString(),
      error_details: null,
      next_attempt_at: null,
      processing_token: null,
      processing_lease_until: null,
    });
    return updated
      ? { id: reminder.id, status: "sent" }
      : { id: reminder.id, status: "lease_lost_after_delivery" };
  };

  return async (requestObject) => {
    if (requestObject.method !== "POST") {
      return jsonResponse(405, { error: "method_not_allowed" });
    }

    const missing = requiredConfig(config);
    if (missing.length || config.workerSecret.length < 32) {
      logger.error?.("deadline reminder worker is not configured");
      return jsonResponse(503, { error: "worker_not_configured" });
    }

    if (!constantTimeEqual(requestObject.headers.get("x-worker-secret") ?? "", config.workerSecret)) {
      return jsonResponse(401, { error: "unauthorized" });
    }

    try {
      validateAppUrl(config.appUrl);
      let supabaseUrl;
      try {
        supabaseUrl = new URL(config.supabaseUrl);
      } catch {
        throw operationError("invalid_supabase_url");
      }
      if (supabaseUrl.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(supabaseUrl.hostname)) {
        throw operationError("invalid_supabase_url");
      }
      if (!config.resendFromEmail.trim() || /[\r\n]/.test(config.resendFromEmail)) {
        throw operationError("invalid_sender");
      }

      const claimed = await callRpc("briefready_claim_due_reminders", { p_limit: BATCH_SIZE });
      if (!Array.isArray(claimed)) throw operationError("claim_invalid_response");

      const results = [];
      for (const reminder of claimed) {
        try {
          results.push(await processReminder(reminder));
        } catch (error) {
          const code = error instanceof WorkerOperationError ? error.code : "worker_operation_failed";
          logger.error?.("deadline reminder processing failed", {
            reminder_id: typeof reminder?.id === "string" ? reminder.id : null,
            code,
          });
          results.push({
            id: typeof reminder?.id === "string" ? reminder.id : null,
            status: "error",
            code,
          });
        }
      }

      const counts = {
        claimed: claimed.length,
        sent: results.filter((result) => result.status === "sent").length,
        skipped: results.filter((result) => result.status === "skipped").length,
        failed: results.filter((result) => result.status === "failed").length,
        lease_lost: results.filter((result) => result.status.startsWith("lease_lost")).length,
        errors: results.filter((result) => result.status === "error").length,
      };
      return jsonResponse(counts.errors ? 500 : 200, { counts, results });
    } catch (error) {
      const code = error instanceof WorkerOperationError ? error.code : "worker_failed";
      logger.error?.("deadline reminder worker request failed", { code });
      return jsonResponse(502, { error: code });
    }
  };
}
