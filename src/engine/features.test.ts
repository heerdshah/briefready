/* Named functional features (booking, slots, payment...) and deferred features. Run with: npm run test:engine */
import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze } from "./analyze";

const field = (text: string, key: string) => analyze(text).fields.find((f) => f.key === key);

test("Hinglish change request: booking with slots in, payment deferred, budget 'same' is unclear", () => {
  // English produced by the translator for:
  // "Ek chhota sa change hai, website mein ek booking system bhi add kar dena jahan customers apna slot select kar sakein.
  //  Payment abhi mat add karna, woh next phase mein karenge. Budget same hi rahega."
  const text = "There is a small change, add a booking system in the website so that customers can select their slot. Don't add payment now, it will be done in the next phase. Budget will remain the same.";
  const features = field(text, "features");
  assert.equal(features?.status, "confirmed");
  assert.equal(features?.value, "Booking system, Slot selection; not online payment (later phase)");
  assert.equal(field(text, "budget")?.status, "unclear");
});

test("feature words do not fire on meetings or payment terms", () => {
  const s = analyze("Let's fix an appointment to discuss the website. 50% payment upfront.");
  assert.equal(s.fields.find((f) => f.key === "features")?.status, "tbc");
});

test("a permanent 'no' stays a plain exclusion", () => {
  assert.equal(field("Website with a booking system and a cart. No admin panel.", "features")?.value, "Booking system, Cart and checkout; not admin panel");
});

test("revision feedback on an existing logo keeps every requested edit", () => {
  // translator output for "Logo almost final hai. Bas font thoda sophisticated kar do aur icon ka size reduce karna. ..."
  const s = analyze("The logo is almost final. Just make the font a little sophisticated and reduce the size of the icon. Actually, try completely changing the color palette once, maybe try something fresh.");
  assert.equal(s.fields.find((f) => f.key === "deliverable")?.value, "Logo");
  const other = String(s.fields.find((f) => f.key === "other")?.value ?? "");
  for (const edit of ["make the font a little sophisticated", "reduce the size of the icon", "changing the color palette"]) assert.ok(other.includes(edit), edit);
});
