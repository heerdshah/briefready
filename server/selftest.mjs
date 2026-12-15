import assert from "node:assert/strict";
import { createApp, hasPii, verbatim } from "./index.mjs";
import { createMock } from "./dev/mock-anthropic.mjs";

const listen = (srv) => new Promise((r) => srv.listen(0, () => r(srv.address().port)));
const post = (port, path, body, raw) => fetch(`http://localhost:${port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: raw ?? JSON.stringify(body) });
let n = 0;
const ok = (m) => console.log(`PASS ${++n} ${m}`);

// 1) unit: verbatim + PII helpers
assert.ok(verbatim('i want "best store" written', 'I want \u201cbest store\u201d  written on home page')); ok("quote check ignores case, curly quotes and spacing");
assert.ok(!verbatim("premium logo", "make it nice")); ok("invented quote is rejected");
assert.ok(hasPii("call 98765 43210") && hasPii("budget \u20b920,000") && hasPii("a@b.com") && !hasPii("Build a website with [PRICE_1]")); ok("PII guard catches phones, prices, emails; allows tokens");

// 2) the agent loop: round 1 contains one good and one invented finding; round 2 is corrected
const text = 'i want " best store" written on home page';
const good = { field_id: "wording", polarity: "want", value: "Home page: \u201cbest store\u201d", quote: 'i want " best store" written on home page' };
const bad = { field_id: "look", polarity: "want", value: "Premium", quote: "super premium look" };
const mock = createMock((body, call) => (call === 1 ? [good, bad, { field_id: "nope", polarity: "want", value: "x", quote: "written" }] : [good]));
const mport = await listen(mock.server);
const app = createApp({ key: "test-key", model: "m", base: `http://localhost:${mport}`, origin: "*" });
const port = await listen(app);

let r = await post(port, "/api/interpret", { kind: "reply", text, fields: [{ id: "look", label: "Look and feel", status: "tbc" }] });
let j = await r.json();
assert.equal(r.status, 200); assert.equal(j.rounds, 2); assert.equal(j.rejected, 2); assert.deepEqual(j.findings, [good]);
ok("agent loop: 2 unverifiable findings rejected, model corrected, only the verified one returned");
assert.equal(mock.seen.length, 2);
assert.equal(mock.seen[0].headers["x-api-key"], "test-key"); assert.equal(mock.seen[0].headers["anthropic-version"], "2023-06-01");
assert.deepEqual(mock.seen[0].body.tool_choice, { type: "tool", name: "record_findings" });
ok("API request: key, version header and forced tool call");
const fb = mock.seen[1].body.messages.at(-1).content[0];
assert.equal(fb.type, "tool_result"); assert.equal(fb.is_error, true); assert.match(fb.content, /not found verbatim/); assert.match(fb.content, /unknown field_id/);
ok("round 2 received the verification errors as a tool_result");
assert.match(mock.seen[0].body.messages[0].content, /<client_message>\n.*best store/s);
ok("client message is passed as delimited data");

// 3) giving up: model keeps inventing -> dropped, never returned
const stubborn = createMock(() => [bad]);
const sp = await listen(stubborn.server);
const app2 = createApp({ key: "k", model: "m", base: `http://localhost:${sp}`, origin: "*" });
const p2 = await listen(app2);
r = await post(p2, "/api/interpret", { kind: "original", text: "make it nice", fields: [] }); j = await r.json();
assert.equal(j.findings.length, 0); assert.equal(j.rounds, 3);
ok("a model that keeps inventing quotes ends with zero findings after 3 rounds");

// 4) request validation
r = await post(port, "/api/interpret", { kind: "reply", text: "mail me at a@b.com", fields: [] }); assert.equal(r.status, 422); ok("unmasked personal data is refused (422)");
r = await post(port, "/api/interpret", { kind: "reply", text: "fine", fields: [{ id: "budget", label: "Budget", status: "confirmed", value: "\u20b920,000" }] }); assert.equal(r.status, 422); ok("raw values hidden in the field context are refused too (422)");
r = await post(port, "/api/interpret", null, "{nope"); assert.equal(r.status, 400); ok("invalid JSON is refused (400)");
r = await post(port, "/api/interpret", { kind: "reply", text: "", fields: [] }); assert.equal(r.status, 400); ok("empty text is refused (400)");
r = await post(port, "/api/interpret", { kind: "reply", text: "x".repeat(70_000), fields: [] }); assert.equal(r.status, 413); ok("oversized body is refused (413)");
const nokey = createApp({ key: undefined, model: "m", base: "http://x", origin: "*" }); const kp = await listen(nokey);
r = await post(kp, "/api/interpret", { kind: "reply", text: "hello there", fields: [] }); assert.equal(r.status, 503); ok("no API key -> 503 so the app falls back to rules");
r = await fetch(`http://localhost:${port}/api/interpret`, { method: "OPTIONS" }); assert.equal(r.status, 204); ok("CORS preflight answered");
r = await fetch(`http://localhost:${port}/health`); assert.equal((await r.json()).ok, true); ok("health endpoint");

console.log(`\nAll ${n} checks passed.`);
process.exit(0);
