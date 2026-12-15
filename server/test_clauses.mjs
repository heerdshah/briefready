/**
 * Clause- and role-aware semantic extraction unit tests for BriefReady.
 * Verifies server/index.mjs (analyzeClauses & POST /api/analyze-clauses) and
 * confirms origin/main's src/engine/analyze.ts bundles cleanly.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { analyzeClauses, createApp } from "./index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const require = createRequire(path.join(rootDir, "package.json"));
const esbuild = require("esbuild");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "briefready-test-"));
const engineBundlePath = path.join(tmpDir, "analyze.mjs");
await esbuild.build({
  entryPoints: [path.join(rootDir, "src/engine/analyze.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: engineBundlePath,
});
const { analyze } = await import(pathToFileURL(engineBundlePath).href);

try {
  // 1) Communication/call timing MUST NOT become the project deadline in server/index.mjs
  const callVsDeadlineText =
    "let's talk about it on the call tonight. I'll want the work done by December end";

  const srvCall = analyzeClauses(callVsDeadlineText);
  assert.equal(srvCall.project_deadline?.value, "December end");
  assert.equal(srvCall.meeting_or_call_schedule?.value.toLowerCase(), "tonight");

  // 2) Instagram posts + brand colors + pending copy
  const srvPosts = analyzeClauses(
    "I want 10 posts designed for my Instagram business page, should match the brand colors, I will provide the content",
  );
  assert.ok(srvPosts.deliverables.some((d) => /10 posts designed for my Instagram business page/i.test(d.value)));
  assert.ok(srvPosts.ambiguous_items.some((a) => /brand colors/i.test(a.value)));
  assert.ok(srvPosts.client_inputs.some((c) => c.field_id === "copy" && c.status === "pending"));

  // 3) Spanish coffee-brand brief: deliverable, pending logo + photos, negated animations & logins, pricing question
  const spanishTranslated =
    "I need a simple landing page for my coffee brand. I'll send the logo and the photos, but I don't want heavy animations or user logins. How much would you charge?";
  const srvEs = analyzeClauses(spanishTranslated);
  assert.ok(srvEs.deliverables.some((d) => /simple landing page for my coffee brand/i.test(d.value)));
  assert.ok(srvEs.client_inputs.some((c) => c.field_id === "logo" && c.status === "pending"));
  assert.ok(srvEs.client_inputs.some((c) => c.field_id === "images" && c.status === "pending"));
  assert.ok(srvEs.constraints_and_exclusions.some((e) => /animations/i.test(e.value)));
  assert.ok(srvEs.constraints_and_exclusions.some((e) => /user logins/i.test(e.value)));
  assert.ok(srvEs.pricing_inquiries.some((p) => /how much would you charge/i.test(p.value)));

  // Roman Hinglish is translated to clean English before semantic clause extraction.
  const hinglishTranslated =
    "The Instagram posts you sent are generally good. They just feel a little too formal. Our brand is fun and relatable. Keep the colours the same.";
  const srvHinglish = analyzeClauses(hinglishTranslated);
  assert.ok(srvHinglish.constraints_and_exclusions.some((item) => /formal/i.test(item.value)));
  assert.ok(srvHinglish.style_preferences.some((item) => /fun/i.test(item.value)));
  assert.ok(srvHinglish.style_preferences.some((item) => /relatable/i.test(item.value)));
  assert.ok(srvHinglish.findings.some((item) => /colours/i.test(item.value)));

  // 4) Event occasion vs delivery feasibility target + positive style & negative constraint + pending multi-inputs
  const posterBrief =
    "Hey, this is slightly urgent work. I need a promotional poster for tomorrow's event. I will send the details and images. The design should be eye-catching, but not too flashy. Can it be done by tonight?";
  const srvPoster = analyzeClauses(posterBrief);
  assert.ok(srvPoster.deliverables.some((d) => /promotional poster for tomorrow's event/i.test(d.value)));
  assert.ok(srvPoster.event_occasions.some((e) => /tomorrow's event/i.test(e.value)));
  assert.equal(srvPoster.project_deadline?.value?.toLowerCase(), "tonight");
  assert.equal(srvPoster.project_deadline?.role, "delivery_target_feasibility");
  assert.ok(srvPoster.client_inputs.some((c) => c.field_id === "copy" && c.status === "pending"));
  assert.ok(srvPoster.client_inputs.some((c) => c.field_id === "images" && c.status === "pending"));
  assert.ok(srvPoster.style_preferences.some((s) => /eye-catching/i.test(s.value)));
  assert.ok(srvPoster.constraints_and_exclusions.some((e) => /flashy/i.test(e.value)));

  // 5) Hindi logo brief: deliverable + simple/premium + tight budget ambiguity + revisions
  const logoBrief =
    "Look, I need a logo for my new business. The budget is a bit tight right now, so don't quote something too expensive. I want a design that looks simple and premium. And yes, if I don't like something on the first try, can small changes be made? I don't need a brand-new design repeatedly—just minor adjustments might be needed.";
  const srvLogo = analyzeClauses(logoBrief);
  assert.ok(srvLogo.deliverables.some((d) => /logo for my new business/i.test(d.value)));
  assert.ok(srvLogo.style_preferences.some((s) => /simple and premium/i.test(s.value)));
  assert.ok(srvLogo.ambiguous_items.some((a) => /tight/i.test(a.value)));
  assert.ok(srvLogo.ambiguous_items.some((a) => /small changes|minor adjustments/i.test(a.value)));

  // 6) YouTube raw footage pending + pricing inquiry
  const srvYt = analyzeClauses(
    "I want to get videos edited for my YouTube channel. I will provide the raw footage. How much will you charge per video?",
  );
  assert.ok(srvYt.client_inputs.some((c) => c.field_id === "footage" && c.status === "pending"));
  assert.ok(srvYt.pricing_inquiries.length > 0);

  // 7) Smoke test pulled origin/main frontend engine (src/engine/analyze.ts)
  const engSmoke = analyze(
    "I need an online store for my 3 products, under 4 pages, Razorpay please. My logo is ready. Budget ₹20,000 by Friday.",
  );
  assert.ok(Array.isArray(engSmoke.fields) && engSmoke.fields.length > 0);
  assert.equal(engSmoke.fields.find((f) => f.key === "pages")?.status, "confirmed");
  assert.equal(engSmoke.fields.find((f) => f.key === "budget")?.status, "confirmed");
  assert.equal(engSmoke.fields.find((f) => f.key === "deadline")?.status, "confirmed");

  // 8) HTTP endpoint /api/analyze-clauses
  const srv = createApp({ key: undefined, model: "claude", base: "http://127.0.0.1:9999", origin: "*" });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const port = srv.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/analyze-clauses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: callVsDeadlineText }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.project_deadline?.value, "December end");
    assert.equal(body.meeting_or_call_schedule?.value, "tonight");
  } finally {
    await new Promise((r) => srv.close(r));
  }

  console.log("ALL CLAUSE SEMANTIC TESTS PASSED");
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
