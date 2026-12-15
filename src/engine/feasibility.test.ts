/* Feasibility reasoning tests. Run with: npm run test:engine */
import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze } from "./analyze";
import { openFields } from "./compose";
import { semanticFeasibility } from "./feasibility";
import type { Alert } from "./types";

const risks = (text: string) => semanticFeasibility(text);
const timelineOrScope = (a: Alert[]) => a.filter((x) => x.risk && (x.risk.category === "Timeline" || x.risk.category === "Scope"));

test("mandatory regression: 5 paintings in 3 hours, budget is 10k", () => {
  const text = "I want 5 paintings in 3 hours, budget is 10k.";
  const s = analyze(text);
  const feas = s.alerts.filter((a) => a.kind === "feasibility");
  assert.ok(feas.length > 0, "must not report 'no feasibility risks'");
  const t = feas.find((a) => a.risk?.category === "Timeline");
  assert.ok(t, "timeline risk expected");
  assert.equal(t.risk!.level, "High");
  assert.equal(t.risk!.certainty, "potential", "a potential risk, not a confirmed impossibility");
  assert.ok(t.risk!.quote.includes("5 paintings in 3 hours"), t.risk!.quote);
  assert.match(t.risk!.reason, /36 minutes per painting/);
  assert.match(t.risk!.reason, /may be unrealistic/);
  assert.doesNotMatch(t.risk!.reason, /(?<!not confirmed )\bimpossible\b/);
  assert.ok(t.risk!.questions.some((q) => /size and level of detail/i.test(q)));
  assert.ok(t.risk!.questions.some((q) => /sketches or fully finished/i.test(q)));
  assert.ok(t.risk!.questions.some((q) => /3 hours deadline for completion or for an initial delivery/i.test(q)));
  // budget: no currency and no price assumed, never judged "too low"
  const b = feas.find((a) => a.risk?.category === "Budget");
  assert.ok(b, "budget clarity finding expected");
  assert.equal(b.risk!.level, "Low");
  assert.ok(b.risk!.quote.includes("10k"));
  assert.doesNotMatch(b.risk!.reason, /too low|insufficient|underpaid/i);
  // fed into Clarify
  const asks = openFields(s).map((f) => f.ask);
  assert.ok(asks.some((q) => /sketches or fully finished/i.test(q)), "painting questions must reach Clarify");
  // original wording preserved
  assert.equal(s.messages[0].text, text);
});

test("quantity vs deadline conflicts across kinds of work", () => {
  const cases: [string, string, RegExp][] = [
    ["I need a 20-page website in 1 day.", "High", /20-page website in 1 day/],
    ["Build me a complete mobile app in 2 days.", "High", /complete mobile app in 2 days/],
    ["Can you make 100 social media posts in 2 hours?", "High", /100 social media posts in 2 hours/],
    ["I need a 10-minute video edit in 15 minutes.", "High", /10-minute video edit in 15 minutes/],
    ["I need 50 products photographed in 1 hour.", "High", /50 products photographed in 1 hour/],
    ["Write 10 blog posts by tomorrow.", "Medium", /10 blog posts by tomorrow/],
    ["I need 4 logos within 1 day.", "Medium", /4 logos within 1 day/],
    ["I need 4 logos within 2 days.", "none", /x/],
  ];
  for (const [text, level, quote] of cases) {
    const found = timelineOrScope(risks(text));
    if (level === "none") { assert.equal(found.length, 0, `${text} (about 4 hours per logo is plausible)`); continue; }
    assert.ok(found.length >= 1, `no risk for: ${text}`);
    assert.equal(found[0].risk!.level, level, `${text} -> ${found[0].risk!.level}`);
    assert.match(found[0].risk!.quote, quote, text);
    assert.ok(found[0].risk!.questions.length > 0, text);
  }
});

test("reasonable deadlines do not trigger false warnings", () => {
  for (const text of [
    "I want 5 paintings in 3 weeks, budget is ₹50,000.",
    "Please design a logo within 1 week.",
    "Need a 5-page website in 3 weeks.",
    "10 social media posts in 5 days please.",
    "A 2-minute video edit within 2 days.",
    "Photograph 20 products in 2 days.",
    "Build an app in 2 months.",
    "I need a website for my bakery.",
    "Can you paint 3 portraits? No rush.",
  ]) {
    assert.deepEqual(timelineOrScope(risks(text)).map((a) => a.risk!.reason), [], text);
  }
});

test("negated time limits are not read as deadlines", () => {
  assert.deepEqual(timelineOrScope(risks("I don't need it in 3 hours, 5 paintings within 3 weeks is fine.")), []);
});

test("budget: contradictions are confirmed, unpaid work flagged, prices never invented", () => {
  const conflict = risks("My budget is ₹10,000 for the logo. Actually my budget is ₹5,000.").find((a) => a.id === "feas_budget_conflict");
  assert.ok(conflict);
  assert.equal(conflict.risk!.certainty, "confirmed");
  assert.match(conflict.risk!.reason, /₹10,000 and ₹5,000/);
  assert.equal(risks("Budget is ₹10,000 to ₹15,000 for 3 logos.").find((a) => a.id === "feas_budget_conflict"), undefined, "a range is not a contradiction");
  const unpaid = risks("Make 3 posters for free, it is great exposure.").find((a) => a.id === "feas_budget_unpaid");
  assert.ok(unpaid);
  // with a currency and no contradiction there is nothing to say about the budget
  assert.deepEqual(risks("Budget is ₹40,000 for a logo in 2 weeks.").filter((a) => a.risk?.category === "Budget"), []);
  // missing currency: the per-item split is arithmetic on the client's own figure, labelled as conditional
  const unclear = risks("5 paintings in 3 weeks, budget is 10k").find((a) => a.id === "feas_budget_unclear");
  assert.ok(unclear);
  assert.match(unclear.risk!.reason, /If it covers all 5 paintings, it works out to 2,000 each/);
  assert.match(unclear.risk!.reason, /no prices are assumed/);
});

test("dependencies and missing inputs", () => {
  const dep = risks("I need 3 banners by tomorrow. I'll send the photos later.").find((a) => a.risk?.category === "Dependency");
  assert.ok(dep);
  assert.equal(dep.risk!.level, "High");
  assert.match(dep.risk!.quote, /I'll send the photos later/);
  const phys = risks("I need 2 paintings framed and delivered to my office in 2 days.").find((a) => a.id === "feas_dependency_physical");
  assert.ok(phys);
});

test("Hinglish and translated inputs", () => {
  const hinglish = timelineOrScope(risks("Mujhe 5 paintings 3 ghante mein chahiye, budget 10k hai."));
  assert.equal(hinglish[0]?.risk?.level, "High");
  assert.match(hinglish[0].risk!.quote, /5 paintings 3 ghante mein/);
  // what the translation pipeline produces for a Hindi / Marathi / Tamil message
  const translated = timelineOrScope(risks("I want five paintings in three hours."));
  assert.equal(translated[0]?.risk?.level, "High");
  assert.match(translated[0].risk!.reason, /five paintings/);
  assert.match(translated[0].risk!.quote, /five paintings in three hours/);
});

test("numbers, negations and commitments are preserved, not rewritten", () => {
  const text = "Do not use red. I want 12 illustrations in 6 hours, not 24.";
  const s = analyze(text);
  const t = s.alerts.find((a) => a.risk?.category === "Timeline");
  assert.ok(t);
  assert.match(t.risk!.quote, /12 illustrations in 6 hours/);
  assert.match(t.risk!.reason, /12 paintings|12 illustrations/);
  assert.match(t.risk!.reason, /30 minutes/);
  // the feasibility pass never confirms a field or changes a confirmed value
  const before = analyze(text).fields.map((f) => [f.key, f.status, f.value]);
  assert.deepEqual(s.fields.map((f) => [f.key, f.status, f.value]), before);
  assert.equal(s.fields.some((f) => f.key === "feasibility"), false, "questions live in Clarify, not in the brief's confirmed fields");
  assert.equal(s.messages[0].text, text);
});

test("dismissed findings stay dismissed", async () => {
  const { feasibility } = await import("./analyze");
  const s = analyze("I want 5 paintings in 3 hours.");
  const id = s.alerts.find((a) => a.risk?.category === "Timeline")!.id;
  assert.equal(feasibility(s.fields, "I want 5 paintings in 3 hours.", [id]).some((a) => a.id === id), false);
});

test("artwork is a recognised deliverable: 'What to build' is filled from the client's words", () => {
  const s = analyze("I want 5 paintings in 3 hours, budget is 10k.");
  const del = s.fields.find((f) => f.key === "deliverable")!;
  assert.equal(del.status, "confirmed");
  assert.equal(del.value, "5 paintings");
  assert.equal(del.quote, "5 paintings");
  assert.equal(s.fields.some((f) => f.key === "features" || f.key === "pages"), false, "no web questions for artwork");
  assert.ok(s.fields.some((f) => f.key === "art_medium"));
  // Clarify asks each artwork question once, even though the feasibility finding raises the same ones
  const asks = openFields(s).map((f) => f.ask.toLowerCase());
  assert.equal(asks.filter((q) => q === "are these quick sketches or fully finished pieces?").length, 1);
  assert.equal(asks.filter((q) => q === "what size and level of detail are expected for each piece?").length, 1);
  assert.ok(asks.some((q) => /3 hours deadline for completion/.test(q)), "the deadline-specific feasibility question is still asked");
  assert.equal(asks.some((q) => /website|web app|launch date/.test(q)), false);
});

test("artwork details the client gave are confirmed with their own wording", () => {
  const s = analyze("I need 3 large oil portraits of my family by next month, framed.");
  const v = (k: string) => s.fields.find((f) => f.key === k);
  assert.equal(v("deliverable")?.value, "3 large oil portraits");
  assert.equal(v("art_medium")?.value, "Oil");
  assert.equal(v("art_subject")?.value, "portraits of my family");
  assert.equal(v("art_delivery")?.value, "framed");
  assert.equal(v("deadline")?.value, "by next month");
  assert.equal(analyze("Can you paint a mural for my cafe within 2 weeks?").fields.find((f) => f.key === "deliverable")?.value, "1 mural");
  assert.equal(analyze("Mujhe 2 paintings chahiye 3 din mein.").fields.find((f) => f.key === "deliverable")?.value, "2 paintings");
});

test("non-art briefs keep their existing plans", () => {
  const web = analyze("I need a 5-page website for my bakery.");
  assert.equal(web.fields.find((f) => f.key === "deliverable")?.value, "Website");
  assert.ok(web.fields.some((f) => f.key === "pages"));
  const photo = analyze("I need a portrait photographer website.");
  assert.equal(photo.fields.some((f) => f.key.startsWith("art_")), false);
  const illus = analyze("I need 15 digital illustrations for a children's book.");
  assert.equal(illus.fields.find((f) => f.key === "deliverable")?.value, "15 digital illustrations");
});
