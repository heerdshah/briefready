/*
 * Semantic feasibility reasoning: compares what the client asked for (quantities and kinds of work) with the time,
 * money and inputs available, and reports risks with the client's exact words.
 *
 * Rules of the road:
 * - Nothing is declared impossible. Workload findings are "potential" risks built from plain arithmetic
 *   (time available per item); only contradictions inside the client's own message are "confirmed".
 * - No prices, rates or currencies are invented. Budgets are never judged too low; only contradictions, unpaid work
 *   and a missing currency are flagged.
 * - Effort classes are broad lower bounds per kind of work, used only to decide whether the arithmetic deserves a
 *   question. They are never shown to the client as a rate or a quote.
 */
import type { Alert, Risk, RiskLevel } from "./types";

/* ---------- numbers ---------- */
const WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
  "a dozen": 12, dozen: 12, "a couple of": 2, "a hundred": 100, half: 0.5, "half an": 0.5, "half a": 0.5,
};
const NUM = String.raw`\d+(?:\.\d+)?|a dozen|a couple of|a hundred|half an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|hundred|an?`;
const toNum = (s: string): number => {
  const t = s.trim().toLowerCase();
  return /^\d/.test(t) ? parseFloat(t) : WORDS[t] ?? NaN;
};

/* ---------- time available ---------- */
interface TimeSpan { hours: number; text: string; start: number; end: number; calendar: boolean }

const WORKDAY_HOURS = 8;
const UNIT_HOURS: Record<string, number> = { minute: 1 / 60, hour: 1, day: WORKDAY_HOURS, week: 5 * WORKDAY_HOURS, month: 20 * WORKDAY_HOURS };
const unitOf = (u: string): keyof typeof UNIT_HOURS | undefined => {
  const t = u.toLowerCase();
  if (/^(?:minutes?|mins?|minute)$/.test(t)) return "minute";
  if (/^(?:hours?|hrs?|ghante|ghanta|ghanton)$/.test(t)) return "hour";
  if (/^(?:days?|din)$/.test(t)) return "day";
  if (/^(?:weeks?|hafte|hafta)$/.test(t)) return "week";
  if (/^(?:months?|mahine|mahina)$/.test(t)) return "month";
  return undefined;
};

const DURATION_RE = new RegExp(
  String.raw`\b(?:(?:in|within|under|inside|over|by|before|in the next|within the next|next)\s+(?:the\s+)?(?:next\s+)?)` +
    String.raw`(${NUM})\s*-?\s*(minutes?|mins?|hours?|hrs?|days?|weeks?|months?)\b` +
    // Hinglish: "3 ghante mein", "2 din tak"
    String.raw`|\b(${NUM})\s*(ghante|ghanta|ghanton|minute|mins?|din|hafte|hafta|mahine|mahina)\s*(?:mein|me|main|tak|ke andar)\b`,
  "gi",
);
const SAME_DAY_RE = /\b(?:by\s+|before\s+)?(?:today|tonight|eod|end of (?:the )?day|aaj(?: hi)?)\b/gi;
const NEXT_DAY_RE = /\b(?:by\s+|before\s+)?(?:tomorrow|kal tak|kal subah tak)\b/gi;

export function timeSpans(text: string): TimeSpan[] {
  const out: TimeSpan[] = [];
  const negated = (i: number) => /\b(?:not|no need|don'?t need|isn'?t|nahi|nahin)\s+(?:\w+\s+){0,2}$/i.test(text.slice(Math.max(0, i - 30), i));
  for (const m of text.matchAll(DURATION_RE)) {
    const n = toNum(m[1] ?? m[3]);
    const unit = unitOf(m[2] ?? m[4]);
    if (!unit || !Number.isFinite(n) || n <= 0 || negated(m.index ?? 0)) continue;
    out.push({ hours: n * UNIT_HOURS[unit], text: m[0].trim(), start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, calendar: unit !== "minute" && unit !== "hour" });
  }
  for (const [re, hours] of [[SAME_DAY_RE, WORKDAY_HOURS], [NEXT_DAY_RE, WORKDAY_HOURS]] as const) {
    for (const m of text.matchAll(re)) {
      if (negated(m.index ?? 0) || out.some((t) => (m.index ?? 0) >= t.start && (m.index ?? 0) < t.end)) continue;
      out.push({ hours, text: m[0].trim(), start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, calendar: true });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/* ---------- kinds of work ---------- */
interface WorkKind {
  id: string;
  one: string;
  many: string;
  /** noun pattern that follows the quantity (up to two words may sit in between: "5 large oil paintings") */
  noun: RegExp;
  /** minutes per item below which the arithmetic is a high / medium risk */
  high: number;
  medium: number;
  dependsOn: string;
  needed: string[];
  questions: (q: string, time: string) => string[];
}

const KINDS: WorkKind[] = [
  {
    id: "artwork", one: "painting", many: "paintings",
    noun: /^(?:paintings?|portraits?|murals?|canvas(?:es)?|artworks?|illustrations?|sculptures?)\b/i,
    high: 120, medium: 480,
    dependsOn: "their size, artistic complexity and medium, plus preparation and drying time",
    needed: ["Size of each piece", "Level of detail (quick sketch or fully finished)", "Medium (for example acrylic, oil, watercolour, digital)", "Whether the deadline is for completion or a first delivery"],
    questions: (q, time) => ["What size and level of detail are expected for each piece?", `Are these quick sketches or fully finished pieces?`, `Is the ${time} deadline for completion or for an initial delivery?`],
  },
  {
    id: "sketch", one: "sketch", many: "sketches",
    noun: /^(?:sketch(?:es)?|drawings?|doodles?|storyboards?)\b/i,
    high: 15, medium: 45,
    dependsOn: "how detailed each one has to be",
    needed: ["Level of detail expected", "Whether rough or clean final line work is needed"],
    questions: (q, time) => ["How detailed should each sketch be: rough ideas or clean final drawings?", `Is the ${time} deadline for all of them or for a first batch?`],
  },
  {
    id: "logo", one: "logo", many: "logos",
    noun: /^(?:logos?|brand identit(?:y|ies)|mascots?|brand kits?)\b/i,
    high: 60, medium: 240,
    dependsOn: "how many concepts and revisions each one includes",
    needed: ["Number of concepts per logo", "Revision rounds included", "Brand guidelines or references"],
    questions: (q, time) => ["How many concepts and revision rounds do you expect for each logo?", `Is the ${time} deadline for final files or for first concepts?`],
  },
  {
    id: "writing", one: "article", many: "articles",
    noun: /^(?:blog posts?|articles?|blogs?|press releases?|essays?|newsletters?|scripts?|case stud(?:y|ies))\b/i,
    high: 30, medium: 120,
    dependsOn: "length, research needed and review rounds",
    needed: ["Length of each piece", "Research or interviews needed", "Who approves the text"],
    questions: (q, time) => ["How long should each piece be, and is research needed?", `Is the ${time} deadline for drafts or for approved final text?`],
  },
  {
    id: "graphic", one: "design", many: "designs",
    noun: /^(?:(?:social media |instagram |facebook |linkedin |twitter |x )?(?:posts?|creatives?|stories)|banners?|flyers?|posters?|thumbnails?|carousels?|ads?|ad creatives?|infographics?|brochures?|templates?|stickers?|icons?)\b/i,
    high: 10, medium: 30,
    dependsOn: "whether the text, images and templates are already ready",
    needed: ["Whether copy and images are supplied", "Whether a template or brand style exists", "Approval rounds"],
    questions: (q, time) => ["Will you supply the text and images for each design, or should I create them?", "Is there an existing template or brand style to follow?", `Is the ${time} deadline for all of them, or can they be delivered in batches?`],
  },
  {
    id: "page", one: "page", many: "pages",
    noun: /^(?:web ?pages?|landing pages?|pages?|screens?)\b/i,
    high: 60, medium: 240,
    dependsOn: "how much content, design and functionality each page needs",
    needed: ["Content for each page (who writes it)", "Whether a design or template exists", "Functionality beyond static content"],
    questions: (q, time) => ["Is the content for every page ready, or does it need to be written?", "Is there an existing design or template, or does each page need a new layout?", `Is the ${time} deadline for a live site or a first preview?`],
  },
  {
    id: "video", one: "video", many: "videos",
    noun: /^(?:videos?|reels?|shorts|clips?|animations?|edits?)\b/i,
    high: 30, medium: 120,
    dependsOn: "the footage length, editing style and graphics required",
    needed: ["Length of each finished video", "Raw footage availability", "Editing style (cuts only, captions, motion graphics)"],
    questions: (q, time) => ["How long is each finished video, and is the raw footage ready?", "What editing is needed: simple cuts, captions, or motion graphics?", `Is the ${time} deadline for final exports or first cuts?`],
  },
  {
    id: "photo", one: "photo", many: "photos",
    noun: /^(?:(?:product )?photos?|photographs?|headshots?|pictures?|product shots?|retouch(?:es|ed images)?)\b/i,
    high: 3, medium: 10,
    dependsOn: "setup, styling and editing for each shot",
    needed: ["Shots per product or subject", "Whether editing or retouching is included", "Where the shoot happens and who arranges the products"],
    questions: (q, time) => ["How many shots are needed per item, and is editing or retouching included?", "Will the items be ready and styled at the location, or do I arrange that?", `Is the ${time} for the shoot only, or for edited final images?`],
  },
  {
    id: "slide", one: "slide", many: "slides",
    noun: /^(?:slides?|presentation slides?)\b/i,
    high: 5, medium: 15,
    dependsOn: "whether the content is already written",
    needed: ["Whether the slide content is written", "Design template to use"],
    questions: (q, time) => ["Is the content for the slides already written?", "Is there a template to use?"],
  },
];

/** "50 products photographed", "photograph 50 products", "shoot 50 products" — counted as photos. */
const PHOTOGRAPHED_RE = new RegExp(String.raw`\b(${NUM})\s+(?:\w+\s+){0,2}?(?:products?|items?|dishes|people|outfits?)\s+(?:to be\s+)?(?:photographed|shot|clicked)\b|\b(?:photograph|shoot|click)\s+(${NUM})\s+(?:\w+\s+){0,2}?(?:products?|items?|dishes|outfits?)\b`, "gi");

/** a single product built as a whole, with no count: needs whole working days, not minutes per item */
const PRODUCTS: { re: RegExp; label: string; high: number; medium: number; dependsOn: string; questions: string[] }[] = [
  {
    re: /\b(?:complete|full|entire|whole|working|fully functional)?\s*(?:mobile app|android app|ios app|app|application|saas|platform|marketplace|crm|erp|dashboard|portal|web app)\b/i,
    label: "app or platform", high: 5 * WORKDAY_HOURS, medium: 15 * WORKDAY_HOURS,
    dependsOn: "the number of screens and features, sign-in, payments, a back end and app-store review",
    questions: ["Which features must the first version include, and which can wait?", "Do you need a working back end, sign-in or payments in this version?", "Would a smaller first release by that date, with the rest delivered later, work for you?"],
  },
  {
    re: /\b(?:complete|full|entire|whole)?\s*(?:e-?commerce (?:site|website|store)|online (?:store|shop)|website|web ?site)\b/i,
    label: "website", high: WORKDAY_HOURS - 1, medium: 3 * WORKDAY_HOURS,
    dependsOn: "the number of pages, whether content is ready, and any features such as payments or bookings",
    questions: ["How many pages does the site need, and is the content ready?", "Which features (payments, bookings, sign-in) must be live on that date?", "Is the deadline for a live site or a first preview?"],
  },
];

/* ---------- helpers ---------- */
// Sentence boundaries are computed once per text and looked up by binary search (was a full re-split per lookup).
let sentenceCache: { text: string; list: { start: number; end: number }[] } = { text: "", list: [] };
const sentences = (text: string) => {
  if (sentenceCache.text === text) return sentenceCache.list;
  const list: { start: number; end: number }[] = [];
  for (const m of text.matchAll(/[^.!?\n]+[.!?]?/g)) list.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
  sentenceCache = { text, list };
  return list;
};
const sentenceOf = (text: string, i: number) => {
  const list = sentences(text);
  let lo = 0, hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, s = list[mid];
    if (i < s.start) hi = mid - 1;
    else if (i >= s.end) lo = mid + 1;
    else return s;
  }
  return { start: 0, end: text.length };
};

const perItem = (minutes: number) => {
  if (minutes < 1) return `under a minute`;
  if (minutes < 90) return `approximately ${Math.round(minutes)} minute${Math.round(minutes) === 1 ? "" : "s"}`;
  const h = minutes / 60;
  return `approximately ${h < 10 ? h.toFixed(1).replace(/\.0$/, "") : Math.round(h)} hours`;
};
const levelFor = (value: number, high: number, medium: number): RiskLevel | undefined => (value < high ? "High" : value < medium ? "Medium" : undefined);
const plural = (n: number, k: WorkKind) => (n === 1 ? k.one : k.many);

/** words that may sit between a number and its noun ("5 large oil paintings"); never time words or prepositions */
const FILLER_BLOCK = /^(?:minutes?|mins?|seconds?|secs?|hours?|hrs?|days?|weeks?|months?|years?|in|within|by|for|of|to|and|or|with|at|on|per|each|from|under|before|after|is|are|was|ghante|din|mein|me|tak)$/i;

/** the work kind named right after a quantity, skipping up to two describing words */
function kindAfter(rest: string): { kind: WorkKind; skipped: string; noun: string } | undefined {
  let skipped = "";
  let tail = rest;
  for (let i = 0; i <= 2; i++) {
    const kind = KINDS.find((k) => k.noun.test(tail));
    if (kind) return { kind, skipped, noun: tail.match(kind.noun)![0] };
    const w = tail.match(/^([a-z][\w'-]*)\s+/i);
    if (!w || FILLER_BLOCK.test(w[1])) return undefined;
    skipped += w[0];
    tail = tail.slice(w[0].length);
  }
  return undefined;
}

/** pick the time span in the same sentence, else the only one in the message */
function timeFor(text: string, at: number, spans: TimeSpan[]): TimeSpan | undefined {
  const s = sentenceOf(text, at);
  const same = spans.filter((t) => t.start >= s.start && t.start < s.end);
  if (same.length) return same.reduce((a, b) => (Math.abs(b.start - at) < Math.abs(a.start - at) ? b : a));
  return spans.length === 1 ? spans[0] : undefined;
}

function timelineAlert(id: string, risk: Risk, facts: { label: string; value: string }[], options: string[], optionDetails: string[]): Alert {
  return {
    id, kind: "feasibility", title: `${risk.level} ${risk.category.toLowerCase()} risk`, detail: risk.reason,
    facts, options, optionDetails, risk,
  };
}

/* ---------- workload vs time ---------- */
const QTY_RE = new RegExp(String.raw`\b(${NUM})(?:\s*-\s*|\s+)`, "gi");
const RUNTIME_RE = new RegExp(String.raw`\b(${NUM})\s*-?\s*(minutes?|mins?|seconds?|secs?|hours?|hrs?)[\s-]+(?:long\s+)?(?:\w+\s+){0,2}?(?:videos?|edits?|films?|reels?|vlogs?|documentar(?:y|ies)|podcasts?)(?:\s+edit(?:s|ing)?)?\b`, "gi");

function workloadRisks(text: string, spans: TimeSpan[]): Alert[] {
  const alerts: Alert[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(QTY_RE)) {
    const at = m.index ?? 0;
    const found = kindAfter(text.slice(at + m[0].length));
    if (!found) continue;
    const { kind } = found;
    const n = toNum(m[1]);
    if (!Number.isFinite(n) || n < 1) continue;
    const time = timeFor(text, at, spans);
    if (!time) continue;
    const minutes = (time.hours * 60) / n;
    const level = levelFor(minutes, kind.high, kind.medium);
    if (!level) continue;
    const qEnd = at + m[0].length + found.skipped.length + found.noun.length;
    const quote = text.slice(Math.min(at, time.start), Math.max(qEnd, time.end)).trim();
    const key = `feas_workload_${kind.id}_${n}_${Math.round(time.hours * 60)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // keep the client's own noun ("100 social media posts", "5 large oil paintings"); "20-page website" reads as "20 pages"
    const items = kind.id === "page" ? `${m[1]} ${plural(n, kind)}` : `${m[1]} ${found.skipped}${found.noun}`.replace(/\s+/g, " ").trim();
    const days = time.calendar ? ` (counting a working day as ${WORKDAY_HOURS} hours)` : "";
    const reason =
      `Producing ${items} within ${time.text.replace(/^(?:in|within|by|before|under|inside|over)\s+/i, "")} allows ${perItem(minutes)} per ${kind.one}${days}, including preparation and finishing. ` +
      (level === "High"
        ? `This may be unrealistic depending on ${kind.dependsOn}. It is not confirmed impossible: it depends on details the client has not given.`
        : `This is tight and depends on ${kind.dependsOn}.`);
    const questions = kind.questions(items, time.text.replace(/^(?:in|within|by|before|under|inside|over)\s+/i, ""));
    alerts.push(timelineAlert(key, { level, category: "Timeline", certainty: "potential", quote, reason, needed: kind.needed, questions }, [
      { label: "Client said", value: `"${quote}"` },
      { label: "Time per item", value: `${perItem(minutes)} per ${kind.one}` },
    ], ["Confirm what each item involves", "Agree fewer items by that time", "Ask for a later deadline", "Deliver in stages"], [
      `Ask about ${kind.needed[0].toLowerCase()} and ${kind.needed[1]?.toLowerCase() ?? "the expected finish"} before accepting.`,
      "Offer the number you can finish well in that time, and schedule the rest.",
      "Ask whether the time is fixed or whether a later date is possible. This tool does not suggest a date for you.",
      "Deliver a first batch by the time given and the remainder later.",
    ]));
  }

  // runtime-based video editing: "a 10-minute video edit in 15 minutes"
  for (const m of text.matchAll(RUNTIME_RE)) {
    const at = m.index ?? 0;
    const unit = /^s/i.test(m[2]) ? 1 / 3600 : unitOf(m[2]) === "hour" ? 1 : 1 / 60;
    const runtimeHours = toNum(m[1]) * unit;
    const spansAfter = spans.filter((t) => !(t.start >= at && t.start < at + m[0].length));
    const time = timeFor(text, at, spansAfter);
    if (!time || !(runtimeHours > 0)) continue;
    const ratio = time.hours / runtimeHours;
    const level = levelFor(ratio, 3, 10);
    if (!level) continue;
    const quote = text.slice(Math.min(at, time.start), Math.max(at + m[0].length, time.end)).trim();
    const reason =
      `The client asked for ${/^(?:a|an)\b/i.test(m[0].trim()) ? "" : "a "}${m[0].trim()} within ${time.text.replace(/^(?:in|within|by|before|under|inside)\s+/i, "")}: about ${ratio < 10 ? ratio.toFixed(1).replace(/\.0$/, "") : Math.round(ratio)}× the finished length. ` +
      (level === "High"
        ? "Editing normally means watching the footage, cutting, adding sound and exporting, so this may be unrealistic depending on how much footage there is and what editing is needed."
        : "This is tight and depends on how much raw footage there is and the editing style.");
    alerts.push(timelineAlert(`feas_runtime_${toNum(m[1])}_${Math.round(time.hours * 60)}`, {
      level, category: "Timeline", certainty: "potential", quote, reason,
      needed: ["Length of the raw footage", "Editing style (cuts, captions, colour, motion graphics)", "Whether music and assets are supplied"],
      questions: ["How much raw footage is there to work from?", "What editing is needed: simple cuts, captions, colour correction or motion graphics?", "Is the deadline for a final export or a first cut?"],
    }, [{ label: "Client said", value: `"${quote}"` }, { label: "Time vs finished length", value: `about ${ratio.toFixed(1).replace(/\.0$/, "")}×` }],
    ["Confirm the footage and editing style", "Ask for a later deadline", "Deliver a rough cut first"],
    ["Ask how much footage there is and what the edit must include.", "Ask whether the time is fixed.", "Offer a quick rough cut by the time given and the polished version later."]));
  }

  // photographed items: "50 products photographed in 1 hour"
  for (const m of text.matchAll(PHOTOGRAPHED_RE)) {
    const at = m.index ?? 0;
    const n = toNum(m[1] ?? m[2]);
    const time = timeFor(text, at, spans);
    if (!time || !(n >= 1)) continue;
    const kind = KINDS.find((k) => k.id === "photo")!;
    const minutes = (time.hours * 60) / n;
    const level = levelFor(minutes, kind.high, kind.medium);
    if (!level) continue;
    const quote = text.slice(Math.min(at, time.start), Math.max(at + m[0].length, time.end)).trim();
    const id = `feas_workload_photo_${n}_${Math.round(time.hours * 60)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const reason =
      `Photographing ${m[1] ?? m[2]} items within ${time.text.replace(/^(?:in|within|by|before|under)\s+/i, "")} allows ${perItem(minutes)} per item, including setup and styling. ` +
      (level === "High" ? `This may be unrealistic depending on ${kind.dependsOn}.` : `This is tight and depends on ${kind.dependsOn}.`);
    alerts.push(timelineAlert(id, { level, category: "Timeline", certainty: "potential", quote, reason, needed: kind.needed, questions: kind.questions(String(n), time.text) },
      [{ label: "Client said", value: `"${quote}"` }, { label: "Time per item", value: `${perItem(minutes)} per item` }],
      ["Confirm shots and editing per item", "Agree fewer items by that time", "Ask for a longer shoot"],
      ["Ask how many angles each item needs and whether editing is included.", "Offer the number you can shoot well in that time.", "Ask whether the shoot time can be extended."]));
  }
  return alerts;
}

/* ---------- whole products vs time ---------- */
function productRisks(text: string, spans: TimeSpan[], skip: boolean): Alert[] {
  if (skip) return [];
  for (const p of PRODUCTS) {
    const m = text.match(p.re);
    if (!m || m.index === undefined) continue;
    // a page count is a workload, handled per page
    if (p.label === "website" && /\b\d+\s*-?\s*pages?\b/i.test(text)) continue;
    const time = timeFor(text, m.index, spans);
    if (!time) continue;
    const level = levelFor(time.hours, p.high, p.medium);
    if (!level) return [];
    const thing = m[0].trim();
    const quote = text.slice(Math.min(m.index, time.start), Math.max(m.index + m[0].length, time.end)).trim();
    const reason =
      `The client asked for ${/^(?:a|an|the)\b/i.test(thing) ? thing : `a ${thing}`} within ${time.text.replace(/^(?:in|within|by|before|under|inside)\s+/i, "")}${time.calendar && time.hours > WORKDAY_HOURS ? ` (about ${Math.round(time.hours / WORKDAY_HOURS)} working days)` : ""}. ` +
      (level === "High"
        ? `That is a major scope and deadline conflict unless the first version is kept very small: the work depends on ${p.dependsOn}.`
        : `That is tight and depends on ${p.dependsOn}.`);
    return [timelineAlert(`feas_product_${p.label.replace(/\W+/g, "_")}`, {
      level, category: "Scope", certainty: "potential", quote, reason,
      needed: ["Features required in the first version", "Content and assets already available", "What 'complete' means for the client"],
      questions: p.questions,
    }, [{ label: "Client said", value: `"${quote}"` }, { label: "Time available", value: time.text }],
    ["Agree a smaller first release", "Ask for a later date", "Deliver in phases"],
    ["Decide together which few features go live first, and which wait.", "Ask the client whether the date is fixed. This tool does not suggest a date for you.", "Deliver the smallest useful version by the date and plan the rest as later phases."])];
  }
  return [];
}

/* ---------- budget ---------- */
const BUDGET_RE = /\b(?:budget|pay|paying|offer(?:ing)?|price|cost)\b(?:\s+(?:is|of|will be|around|approx(?:imately)?|about|hai|max(?:imum)?|upto|up to|:))*\s*((?:rs\.?|inr|₹|\$|usd|eur|€|£|gbp)?\s*\d[\d,]*(?:\.\d+)?\s*(?:k|lakhs?|l|cr|crores?|thousand)?\b(?:\s*(?:rs|rupees|inr|usd|dollars|euros?|pounds))?)/gi;
const CURRENCY_RE = /(?:₹|\$|€|£|\brs\.?|\binr\b|\busd\b|\beur\b|\bgbp\b|\brupees?\b|\bdollars?\b|\beuros?\b|\bpounds?\b)/i;
const RANGE_RE = /\b(?:between|to|or|max(?:imum)?|up to|upto|stretch|negotiable|flexible|range)\b|-|–/i;

const amountValue = (s: string): number => {
  const t = s.toLowerCase().replace(/[₹$€£,]|rs\.?|inr|usd|eur|gbp|rupees|dollars|euros?|pounds/g, "").trim();
  const n = parseFloat(t);
  if (!Number.isFinite(n)) return NaN;
  if (/k\b|thousand/.test(t)) return n * 1000;
  if (/lakh|\bl\b/.test(t)) return n * 100000;
  if (/cr/.test(t)) return n * 10000000;
  return n;
};

function budgetRisks(text: string, itemCount: { n: number; noun: string } | undefined): Alert[] {
  const alerts: Alert[] = [];
  const amounts = [...text.matchAll(BUDGET_RE)].map((m) => ({ raw: m[1].trim(), value: amountValue(m[1]), at: m.index ?? 0, whole: m[0] }));
  const distinct = [...new Map(amounts.filter((a) => Number.isFinite(a.value) && a.value > 0).map((a) => [a.value, a])).values()];

  if (distinct.length >= 2) {
    const [a, b] = distinct;
    const between = text.slice(Math.min(a.at, b.at), Math.max(a.at, b.at) + Math.max(a.whole.length, b.whole.length));
    if (!RANGE_RE.test(between.replace(a.raw, "").replace(b.raw, ""))) {
      const quote = `${text.slice(a.at, a.at + a.whole.length).trim()} … ${text.slice(b.at, b.at + b.whole.length).trim()}`;
      alerts.push(timelineAlert("feas_budget_conflict", {
        level: "High", category: "Budget", certainty: "confirmed", quote,
        reason: `The message states two different budgets (${a.raw} and ${b.raw}). This is a contradiction in the client's own words, so neither figure should be treated as agreed.`,
        needed: ["Which budget figure is correct", "What the budget covers"],
        questions: [`You mentioned both ${a.raw} and ${b.raw}. Which budget should I work with?`],
      }, [{ label: "Client said", value: quote }], ["Confirm the budget before quoting"], ["Ask the client which figure applies and what it covers."]));
    }
  }

  const unpaid = text.match(/\b(?:no budget|for free|free of cost|unpaid|for exposure|in exchange for (?:exposure|credit|a shout-?out)|pay (?:you )?later if|paisa nahi)\b/i);
  if (unpaid && unpaid.index !== undefined) {
    const s = sentenceOf(text, unpaid.index);
    const quote = text.slice(s.start, s.end).trim();
    alerts.push(timelineAlert("feas_budget_unpaid", {
      level: "Medium", category: "Budget", certainty: "confirmed", quote,
      reason: `The client says "${unpaid[0]}". The work is requested without a confirmed payment, so the scope and the terms need agreeing before you start.`,
      needed: ["Whether the work is paid", "What is offered in return"],
      questions: ["Is there a budget for this work, or is it unpaid?"],
    }, [{ label: "Client said", value: `"${quote}"` }], ["Agree payment terms before starting"], ["Confirm whether the work is paid and when."]));
  }

  if (distinct.length >= 1 && !CURRENCY_RE.test(text)) {
    const a = distinct[0];
    const quote = text.slice(a.at, a.at + a.whole.length).trim();
    const each = itemCount && itemCount.n > 1 && Number.isFinite(a.value) ? ` If it covers all ${itemCount.n} ${itemCount.noun}, it works out to ${(a.value / itemCount.n).toLocaleString("en-IN", { maximumFractionDigits: 2 })} each.` : "";
    alerts.push(timelineAlert("feas_budget_unclear", {
      level: "Low", category: "Budget", certainty: "potential", quote,
      reason: `The budget "${a.raw}" has no currency, and it is not stated what it covers.${each} Whether it is enough is not assessed here: no prices are assumed.`,
      needed: ["Currency of the budget", itemCount && itemCount.n > 1 ? "Whether it is the total or per item" : "What the budget covers"],
      questions: [itemCount && itemCount.n > 1 ? `Is ${a.raw} the total for all ${itemCount.n} ${itemCount.noun} or per item, and in which currency?` : `Which currency is ${a.raw} in, and what does it cover?`],
    }, [{ label: "Client said", value: `"${quote}"` }], ["Confirm currency and what the budget covers"], ["Ask whether the figure is the total or per item, and in which currency."]));
  }
  return alerts;
}

/* ---------- dependencies ---------- */
const PENDING_INPUT_RE = /\b(?:(?:i|we)(?:'ll| will| shall| would)\s+(?:send|share|provide|give|forward|upload)(?:\s+you)?(?:\s+the)?\s+[\w\s]{0,30}?\s*(?:later|soon|after|once|when|tomorrow|tonight)|once (?:i|we) (?:send|share|get|receive|approve)|after (?:i|we) (?:send|share|approve)|after (?:my |our )?approval|(?:is|are) (?:still )?(?:not (?:yet )?(?:ready|final(?:i[sz]ed)?)|pending)|still waiting (?:for|on)|(?:hasn'?t|haven'?t) (?:been )?(?:finali[sz]ed|arrived|come)|baad mein (?:bhejunga|bhejenge|dunga|denge))\b/i;
const PHYSICAL_RE = /\b(?:ship(?:ped|ping)?|courier(?:ed)?|deliver(?:ed)? to (?:my|our|the) (?:home|office|address|shop)|framed|framing|print(?:ed|ing)?|mounted)\b/i;

function dependencyRisks(text: string, spans: TimeSpan[]): Alert[] {
  const alerts: Alert[] = [];
  const shortest = spans.length ? Math.min(...spans.map((s) => s.hours)) : undefined;
  const pending = text.match(PENDING_INPUT_RE);
  if (pending && pending.index !== undefined && shortest !== undefined) {
    const s = sentenceOf(text, pending.index);
    const quote = text.slice(s.start, s.end).trim();
    alerts.push(timelineAlert("feas_dependency_inputs", {
      level: shortest <= 2 * WORKDAY_HOURS ? "High" : "Medium", category: "Dependency", certainty: "potential", quote,
      reason: "Part of the work depends on something the client has not provided or approved yet, but the deadline does not move with it. If those inputs arrive late, the deadline may be missed through no fault of yours.",
      needed: ["When the missing inputs will arrive", "Whether the deadline moves if they are late"],
      questions: ["When will the remaining material or approval reach me?", "If it arrives late, does the deadline move by the same amount?"],
    }, [{ label: "Client said", value: `"${quote}"` }], ["Make the deadline depend on receiving inputs", "Agree a date for the inputs"],
    ["State that the deadline counts from the day all inputs arrive.", "Ask the client to commit to a date for the missing material or approval."]));
  }
  const physical = text.match(PHYSICAL_RE);
  if (physical && physical.index !== undefined && shortest !== undefined && shortest <= 2 * WORKDAY_HOURS) {
    const s = sentenceOf(text, physical.index);
    const quote = text.slice(s.start, s.end).trim();
    alerts.push(timelineAlert("feas_dependency_physical", {
      level: "Medium", category: "Dependency", certainty: "potential", quote,
      reason: "The request includes a physical step (printing, framing or delivery) inside a short deadline. Those steps depend on suppliers and couriers, so the time left for the work itself is shorter than it looks.",
      needed: ["Who handles printing, framing or delivery", "Whether the deadline is for the work or for its arrival"],
      questions: ["Is the deadline for finishing the work or for it arriving with you?", "Who handles printing, framing or delivery?"],
    }, [{ label: "Client said", value: `"${quote}"` }], ["Separate work and delivery deadlines"], ["Agree one date for finishing the work and another for delivery."]));
  }
  return alerts;
}

/** All semantic feasibility findings for a message, most serious first. */
export function semanticFeasibility(text: string, opts: { skipProduct?: boolean } = {}): Alert[] {
  if (!text.trim()) return [];
  const spans = timeSpans(text);
  const workload = workloadRisks(text, spans);
  const firstQty = (() => {
    for (const m of text.matchAll(QTY_RE)) {
      const k = kindAfter(text.slice((m.index ?? 0) + m[0].length));
      const n = toNum(m[1]);
      if (k && n > 1) return { n, noun: k.kind.many };
    }
    return undefined;
  })();
  const all = [
    ...workload,
    ...productRisks(text, spans, Boolean(opts.skipProduct) || workload.some((a) => a.risk?.category === "Timeline")),
    ...dependencyRisks(text, spans),
    ...budgetRisks(text, firstQty),
  ];
  const rank = { High: 0, Medium: 1, Low: 2 } as const;
  return all.sort((a, b) => rank[a.risk!.level] - rank[b.risk!.level]);
}
