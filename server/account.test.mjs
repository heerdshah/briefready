import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "./index.mjs";

const VERIFIED_UID = "11111111-1111-4111-8111-111111111111";
const SPOOFED_UID = "99999999-9999-4999-8999-999999999999";

const baseCfg = {
  supabaseUrl: "https://briefready-test.supabase.co",
  serviceRoleKey: "service-role-test-key",
  origin: "https://briefready.example.test",
  model: "test-model",
};

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function withServer(cfg, run) {
  const app = createApp(cfg);
  const port = await new Promise((resolve) => app.listen(0, () => resolve(app.address().port)));
  try {
    await run(`http://localhost:${port}`);
  } finally {
    await new Promise((resolve) => app.close(resolve));
  }
}

test("DELETE /api/account rejects missing Authorization header with 401", async () => {
  let called = 0;
  await withServer(
    {
      ...baseCfg,
      fetch: async () => {
        called += 1;
        return jsonRes({});
      },
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/account`, { method: "DELETE" });
      assert.equal(res.status, 401);
      assert.equal(called, 0);
    },
  );
});

test("DELETE /api/account rejects invalid or expired token with 401 without calling Admin delete", async () => {
  const seen = [];
  await withServer(
    {
      ...baseCfg,
      fetch: async (url) => {
        seen.push(String(url));
        return jsonRes({ error: "invalid_jwt" }, 401);
      },
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/account`, {
        method: "DELETE",
        headers: { authorization: "Bearer expired-token" },
      });
      assert.equal(res.status, 401);
      assert.equal(seen.length, 1);
      assert.ok(seen[0].endsWith("/auth/v1/user"));
    },
  );
});

test("DELETE /api/account returns 503 when server Supabase credentials are missing", async () => {
  await withServer({ origin: "*", model: "test-model" }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/account`, {
      method: "DELETE",
      headers: { authorization: "Bearer some-token" },
    });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error, "account_deletion_not_configured");
  });
});

test("DELETE /api/account verifies token, ignores spoofed user_id, and deletes verified user via Admin API", async () => {
  const calls = [];
  await withServer(
    {
      ...baseCfg,
      fetch: async (url, init = {}) => {
        calls.push({ url: String(url), method: init.method ?? "GET", headers: init.headers });
        if (String(url).endsWith("/auth/v1/user")) {
          assert.equal(init.headers.authorization, "Bearer valid-user-jwt");
          assert.equal(init.headers.apikey, baseCfg.serviceRoleKey);
          return jsonRes({ user: { id: VERIFIED_UID, user_metadata: { username: "real_user" } } });
        }
        if (String(url).endsWith(`/auth/v1/admin/users/${VERIFIED_UID}`)) {
          assert.equal(init.method, "DELETE");
          assert.equal(init.headers.authorization, `Bearer ${baseCfg.serviceRoleKey}`);
          assert.equal(init.headers.apikey, baseCfg.serviceRoleKey);
          return jsonRes({ ok: true });
        }
        throw new Error(`Unexpected upstream call: ${url}`);
      },
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/account?userId=${SPOOFED_UID}`, {
        method: "DELETE",
        headers: {
          authorization: "Bearer valid-user-jwt",
          "content-type": "application/json",
        },
        body: JSON.stringify({ user_id: SPOOFED_UID, id: SPOOFED_UID }),
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(body, { ok: true });
      assert.equal(calls.length, 2);
      assert.equal(calls.some((c) => c.url.includes(SPOOFED_UID)), false);
    },
  );
});

test("DELETE /api/account blocks demo accounts with 403 and never invokes Admin delete", async () => {
  const calls = [];
  await withServer(
    {
      ...baseCfg,
      fetch: async (url) => {
        calls.push(String(url));
        return jsonRes({ user: { id: VERIFIED_UID, user_metadata: { username: "demo_freelancer" } } });
      },
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/account`, {
        method: "DELETE",
        headers: { authorization: "Bearer demo-jwt" },
      });
      assert.equal(res.status, 403);
      assert.equal(calls.length, 1);
    },
  );
});

test("DELETE /api/account returns safe 502 error if Supabase Admin API fails", async () => {
  await withServer(
    {
      ...baseCfg,
      fetch: async (url) => {
        if (String(url).endsWith("/auth/v1/user")) {
          return jsonRes({ user: { id: VERIFIED_UID, user_metadata: { username: "real_user" } } });
        }
        return jsonRes({ message: "internal upstream stack secret" }, 500);
      },
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/account`, {
        method: "DELETE",
        headers: { authorization: "Bearer valid-user-jwt" },
      });
      assert.equal(res.status, 502);
      const body = await res.json();
      assert.equal(body.error, "account_deletion_failed");
      assert.equal(JSON.stringify(body).includes("secret"), false);
    },
  );
});

test("CORS preflight allows DELETE and Authorization header", async () => {
  await withServer(baseCfg, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/account`, { method: "OPTIONS" });
    assert.equal(res.status, 204);
    assert.match(res.headers.get("access-control-allow-methods") ?? "", /\bDELETE\b/);
    assert.match(res.headers.get("access-control-allow-headers") ?? "", /\bauthorization\b/i);
  });
});
