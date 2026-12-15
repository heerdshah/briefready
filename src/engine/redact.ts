import type { Masked } from "./types";

/** Local, browser-side PII scrubber. Nothing here leaves the device. */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?:\+\d{1,3}[\s-]?)?(?:[6-9]\d{4}[\s-]?\d{5}|\d{3,4}[\s-]\d{3}[\s-]\d{4})(?!\d)/g;
export const PRICE_SRC =
  "(?:₹|\\bRs\\.?|\\bINR|\\bUSD|\\$)\\s?\\d[\\d,]*(?:\\.\\d+)?\\s?(?:k|lakhs?|lacs?|cr|crore)?\\b|\\b\\d[\\d,]*(?:\\.\\d+)?\\s?(?:k|lakhs?|lacs?|rupees|rs|inr)\\b";
const PRICE = new RegExp(PRICE_SRC, "gi");

export function redact(text: string, existing: Masked[] = []): { text: string; masked: Masked[] } {
  const masked = [...existing];
  const count = (k: Masked["kind"]) => masked.filter((m) => m.kind === k).length;
  let out = text;
  const pass = (re: RegExp, kind: Masked["kind"]) => {
    out = out.replace(re, (hit) => {
      const token = `[${kind}_${count(kind) + 1}]`;
      masked.push({ token, kind, original: hit });
      return token;
    });
  };
  pass(EMAIL, "EMAIL");
  pass(PHONE, "PHONE");
  pass(PRICE, "PRICE");
  return { text: out, masked };
}
