import assert from "node:assert/strict";
import test from "node:test";
import { analyze } from "./analyze";
import { detectHinglish } from "./hinglish";
import type { Field } from "./types";

const get = (text: string, key: string): Field | undefined => analyze(text).fields.find((f) => f.key === key);
const SITE = "Mujhe ek website chahiye.";

/* ---------- deadlines ---------- */
const DEADLINES: [string, number][] = [
  ["kal tak", 1],
  ["Kal tak chahiye", 1],
  ["parso tak", 2],
  ["parson tak", 2],
  ["3 din mein", 3],
  ["teen din mein", 3],
  ["10 din ke andar", 10],
  ["2 haftay mein", 14],
  ["do hafte mein", 14],
  ["haftay mein", 7],
  ["ek hafte me", 7],
  ["2 mahine mein", 60],
  ["agle hafte tak", 7],
  ["agle mahine tak", 30],
  ["aaj raat tak", 0],
  ["aaj hi", 0],
  ["tmrw", 1],
  ["tomorow", 1],
  ["tommorow", 1],
  ["tmr", 1],
  ["by tmrw", 1],
  ["within 3 din", 3],
];
for (const [phrase, days] of DEADLINES) {
  test(`deadline: "${phrase}" -> ${days} day(s)`, () => {
    const f = get(`${SITE} ${phrase}.`, "deadline");
    assert.equal(f?.status, "confirmed", `status was ${f?.status}`);
    assert.equal(f?.meta?.days, days);
  });
}

test("deadline: Hindi weekday names resolve to a real day count", () => {
  const f = get(`${SITE} Somvar tak chahiye.`, "deadline");
  assert.equal(f?.status, "confirmed");
  assert.ok((f?.meta?.days ?? 0) >= 1 && (f?.meta?.days ?? 99) <= 7);
});

test("deadline: English still works", () => {
  assert.equal(get("I need a website by Friday.", "deadline")?.status, "confirmed");
  assert.equal(get("I need a website within 2 weeks.", "deadline")?.meta?.days, 14);
  assert.equal(get("I need a website tomorrow.", "deadline")?.meta?.days, 1);
});

/* ---------- who provides what ---------- */
const WHO: [string, string, "Client" | "Builder"][] = [
  ["Photos main provide karungi.", "images", "Client"],
  ["Photos main de dungi.", "images", "Client"],
  ["Images hum denge.", "images", "Client"],
  ["Content main bhej dunga.", "copy", "Client"],
  ["Text mere paas ready hai.", "copy", "Client"],
  ["Brand kit mere paas hai.", "logo", "Client"],
  ["Domain mere paas already hai.", "domain", "Client"],
  ["Brand kit aap bana dena.", "logo", "Builder"],
  ["Brand kit aap design kar do.", "logo", "Builder"],
  ["Content aap likh do.", "copy", "Builder"],
  ["Hosting aap dekh lena.", "hosting", "Builder"],
  ["Photos aap arrange karo.", "images", "Builder"],
  ["Domain tum kharid lo.", "domain", "Builder"],
  ["Photos aapki taraf se.", "images", "Builder"],
  ["Photos meri taraf se.", "images", "Client"],
];
for (const [phrase, key, who] of WHO) {
  test(`provides: "${phrase}" -> ${key} = ${who}`, () => {
    const f = get(`${SITE} ${phrase}`, key);
    assert.equal(f?.status, "confirmed", `status was ${f?.status}`);
    assert.equal(f?.value, who);
  });
}

test("provides: 'nahi hai' does not invent an owner", () => {
  const f = get(`${SITE} Brand kit mere paas nahi hai.`, "logo");
  assert.notEqual(f?.value, "Client");
  assert.notEqual(f?.status, "confirmed");
});

test("provides: 'main page' is not the client saying 'I'", () => {
  const f = get("I need a website. Main page par photos dikhani hain.", "images");
  assert.notEqual(f?.value, "Client");
});

test("provides: English still works", () => {
  assert.equal(get("I need a website. I will provide the photos.", "images")?.value, "Client");
  assert.equal(get("I need a website. You handle the hosting.", "hosting")?.value, "Builder");
});

/* ---------- hedged wording stays unconfirmed ---------- */
const HEDGED: [string, string][] = [
  ["Shayad kal tak chahiye.", "deadline"],
  ["Kal tak chahiye, shayad.", "deadline"],
  ["Maybe parso tak.", "deadline"],
  ["Shayad 3 din mein ho jayega?", "deadline"],
  ["Pata nahi, shayad 2 haftay mein.", "deadline"],
  ["Photos shayad main de dungi.", "images"],
  ["Brand kit shayad aap bana dena.", "logo"],
  ["Budget shayad 20000 hai.", "budget"],
  ["Shayad 5 pages.", "pages"],
  ["Kuch simple sa design chahiye.", "look"],
];
for (const [phrase, key] of HEDGED) {
  test(`hedged: "${phrase}" -> ${key} is not confirmed`, () => {
    const f = get(`${SITE} ${phrase}`, key);
    assert.notEqual(f?.status, "confirmed", `value was ${f?.value}`);
  });
}

test("hedged: deadline stays visible as unclear, with the client's own words", () => {
  const f = get(`${SITE} Shayad kal tak chahiye.`, "deadline");
  assert.equal(f?.status, "unclear");
  assert.match(f?.quote ?? "", /kal tak/i);
  assert.equal(f?.meta?.days, undefined);
});

test("hedged: a hedge in another sentence does not weaken a firm fact", () => {
  const f = get(`${SITE} Shayad logo bhi lagega. Kal tak chahiye.`, "deadline");
  assert.equal(f?.status, "confirmed");
  assert.equal(f?.meta?.days, 1);
});

test("hedged: a hedge in another clause does not weaken a firm fact", () => {
  const f = get(`${SITE} Kal tak chahiye, lekin shayad photos nahi honge.`, "deadline");
  assert.equal(f?.status, "confirmed");
});

/* ---------- detector ---------- */
test("detectHinglish: flags Hinglish queries", () => {
  for (const t of [
    "Mujhe website chahiye kal tak",
    "photos main provide karungi",
    "budget kitna lagega?",
    "kya aap logo bana sakte ho",
    "mera business ke liye ek simple sa site banao",
  ]) assert.equal(detectHinglish(t).isHinglish, true, t);
});

test("detectHinglish: leaves plain English alone", () => {
  for (const t of [
    "I need a website by Friday for my main page and a logo.",
    "Please do the design and make sure the main menu is simple.",
    "Can you build a store with 5 pages? I will provide the photos.",
  ]) assert.equal(detectHinglish(t).isHinglish, false, t);
});

/* ---------- replies (reconcile) ---------- */
import { reconcile } from "./reconcile";
const field = (s: ReturnType<typeof analyze>, key: string) => s.fields.find((f) => f.key === key);

test("reply: a firm Hinglish answer confirms the field", () => {
  const { session } = reconcile(analyze("Mujhe ek website chahiye. Photos bhi lagenge."), "Kal tak chahiye. Photos main dungi.");
  assert.equal(field(session, "deadline")?.status, "confirmed");
  assert.equal(field(session, "deadline")?.meta?.days, 1);
  assert.equal(field(session, "images")?.value, "Client");
});

test("reply: a hedged answer does not promote the field", () => {
  const { session } = reconcile(analyze("Mujhe ek website chahiye. Photos bhi lagenge."), "Shayad kal tak. Photos shayad main de dungi.");
  assert.notEqual(field(session, "deadline")?.status, "confirmed");
  assert.notEqual(field(session, "images")?.status, "confirmed");
});
