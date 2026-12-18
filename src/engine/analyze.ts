import { fromAi, type AiFinding } from "./ai";
import { contextHits, deadlineFromContext, findContextAmbiguities, hasDatePhrase, preferenceTarget, taskPlan } from "./context";
import { ASSET_RULES, COMPLEX, CORE, CORE_RULES, EXTRA, SUGGEST, TRIGGERS, VAGUE, daysFrom, type Template } from "./lexicon";
import { applyHinglish } from "./hinglish";
import { PREF_KEYS, extractOther, extractPrefs, extractWording, mergePrefs, prefValue, sepFor, type PrefHit } from "./prefs";
import { semanticFeasibility } from "./feasibility";
import { redact } from "./redact";
import { maskQuoted } from "./text";
import { spansOf, type Alert, type Field, type Hit, type Session, type Span, type Suggestion } from "./types";

export const norm = (v?: string) => (v || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

export type { Hit };
const spanOf = (m: RegExpMatchArray, msgId: string): Span => ({ msgId, start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });

/** Everything the client literally said in one message, keyed by field. */
export function extractCore(text: string, msgId: string): Record<string, Hit> {
  const out: Record<string, Hit> = {};
  for (const r of CORE_RULES) {
    if (out[r.key]) continue; // first matching rule per field wins
    const m = text.match(r.re);
    if (m) out[r.key] = { value: r.value(m), quote: m[0].trim(), span: spanOf(m, msgId), meta: r.meta?.(m) };
  }
  for (const a of ASSET_RULES) {
    const c = text.match(a.client), b = text.match(a.builder);
    const clientLacksAsset = c && /\b(?:don't|dont|do not|doesn't|does not|haven't|have not|no longer have|no)\b/i.test(c[0]);
    const m = c && !clientLacksAsset ? c : b;
    if (m) out[a.key] = { value: m === c ? "Client" : "Builder", quote: m[0].trim(), span: spanOf(m, msgId) };
  }
  return out;
}

export function hiddenFor(text: string, msgId: string, have: Set<string>): Field[] {
  const out: Field[] = [];
  for (const t of TRIGGERS) {
    const m = text.match(t.re);
    if (!m) continue;
    for (const d of t.items) {
      if (have.has(d.k)) continue;
      have.add(d.k);
      const hit = d.resolve ? text.match(new RegExp(d.resolve, "i")) : null;
      out.push({
        id: `h_${d.k}`, key: `dec_${d.k}`, label: `${t.name}: ${d.label}`, group: "hidden",
        status: hit ? "confirmed" : "tbc", value: hit ? hit[0] : undefined, quote: hit ? hit[0] : m[0],
        span: hit ? spanOf(hit, msgId) : spanOf(m, msgId), source: hit ? "message" : undefined,
        ask: d.ask, askCasual: d.ask, chips: d.chips, priority: 6, resolveSrc: d.resolve,
      });
    }
  }
  return out;
}

const blank = (t: Template): Field => ({
  id: t.key, key: t.key, label: t.label, group: "core", status: "tbc", ask: t.ask, askCasual: t.casual, chips: t.chips, priority: t.priority,
});

export const extraField = (key: string): Field => {
  const t = EXTRA[key];
  return { id: key, key, label: t.label, group: "core", status: "tbc", ask: t.ask, askCasual: t.casual, chips: t.chips, priority: t.priority };
};

/** Apply a preference hit (likes + avoids) to a field as confirmed. */
export function applyPrefs(f: Field, p: PrefHit, source: Field["source"]) {
  const all = [...p.likes, ...p.avoids];
  const likes = p.likes.map((x) => x.label), avoids = p.avoids.map((x) => x.label);
  Object.assign(f, { status: "confirmed", likes, avoids, value: prefValue(likes, avoids, sepFor(f.key)), spans: all.map((x) => x.span), span: all[0].span, quotes: all.map((x) => x.quote), quote: all[0].quote, source, why: undefined });
}

export function feasibility(fields: Field[], text: string, dismissed: string[] = []): Alert[] {
  const get = (k: string) => fields.find((f) => f.key === k);
  const dl = get("deadline"), del = get("deliverable"), pg = get("pages"), ft = get("features");
  const days = dl?.status === "confirmed" ? dl.meta?.days : undefined;
  const big = text.match(COMPLEX) || (ft?.quote && ft.quote.match(COMPLEX)) || (del?.quote && del.quote.match(COMPLEX));
  const alerts: Alert[] = [];
  const when = dl?.value || "that time";
  if (days !== undefined) {
    if (big && days <= 14) {
      const what = big[0];
      const game = /game|gta/i.test(what);
      const asked = [...new Set([del?.value, ft?.status !== "tbc" ? ft?.quote : undefined, what].filter(Boolean) as string[])].join(", ");
      alerts.push({
        id: "feas_big", kind: "feasibility", title: "The request is bigger than the time allows",
        detail: `The client asked for "${what}" ${/^(?:in|within|by|before|until|till|on)\b/i.test(when) ? when : `by ${when}`}. A product of that size cannot realistically be finished in that time, so nothing has been quoted or assumed. Decide how to handle it before you reply.`,
        facts: [{ label: "What was asked for", value: asked }, { label: "Time available", value: when }],
        options: [game ? "Build a 2D prototype of one level" : "Build one core flow only", "Ask for a later date", "Deliver in phases, smallest version first"],
        optionDetails: [
          game ? "Show the idea with one playable level in 2D instead of the full game. Agree exactly what \"playable\" means before you start." : "Pick the single most important thing the product must do and build only that. Agree what is left out.",
          "Tell the client the full scope needs more time and ask them for a date that fits. This tool does not guess a number for you.",
          "Deliver a small first version by the date they gave, and plan everything else as later phases, each with its own scope.",
        ],
      });
    } else if (days <= 2 && del && /store|app|saas|platform|dashboard/i.test(del.value || "")) {
      alerts.push({
        id: "feas_tight", kind: "feasibility", title: "Very tight timeline",
        detail: `A ${del.value?.toLowerCase()} ${/^(?:in|within|by|before|until|till|on)\b/i.test(when) ? when : `by ${when}`} is possible only if the first version is kept small.`,
        facts: [{ label: "What was asked for", value: del.value ?? "" }, { label: "Time available", value: when }],
        options: ["Agree a smaller first release", "Ask for a later date"],
        optionDetails: ["Decide together which few features go live first, and which wait.", "Ask the client whether the date is fixed or whether a few more days are possible."],
      });
    } else if (pg?.meta?.n && pg.meta.n >= 10 && days <= 2) {
      alerts.push({
        id: "feas_pages", kind: "feasibility", title: "Many pages in very little time",
        detail: `${pg.value} ${/^(?:in|within|by|before|until|till|on)\b/i.test(when) ? when : `by ${when}`} is a lot of work to confirm before starting.`,
        facts: [{ label: "What was asked for", value: pg.value ?? "" }, { label: "Time available", value: when }],
        options: ["Reduce the page count", "Ask for a later date"],
        optionDetails: ["Agree the few pages that matter most for launch and add the rest later.", "Ask the client whether the date can move."],
      });
    }
  }

  // reasoned workload / scope / budget / dependency findings; they replace the older coarse timeline checks they cover
  const semantic = semanticFeasibility(text, { skipProduct: alerts.some((a) => a.id === "feas_big") });
  if (semantic.some((a) => a.risk?.category === "Timeline" || a.risk?.category === "Scope")) {
    for (let i = alerts.length - 1; i >= 0; i--) if (alerts[i].id === "feas_tight" || alerts[i].id === "feas_pages") alerts.splice(i, 1);
  }
  // "100 social media posts" is a workload, not a social-network product: drop the coarse warning when a reasoned one covers its words
  if (big && semantic.some((a) => a.risk && a.risk.quote.toLowerCase().includes(big[0].toLowerCase()))) {
    const i = alerts.findIndex((a) => a.id === "feas_big");
    if (i >= 0) alerts.splice(i, 1);
  }
  alerts.push(...semantic);

  const revisions = get("revisions");
  const unboundedRevisionRequest = text.match(/\b(?:unlimited|no limits?|no cap)\s+(?:rounds? of\s+)?revisions?\b|\bno limit on revisions?\b|\b(?:revisions?|revision rounds?)\b[^.!?;,]{0,50}\b(?:until|till)\s+(?:i(?:'m| am)|we(?:'re| are)|you(?:'re| are))\s+(?:completely\s+)?satisfied\b/i);
  if (unboundedRevisionRequest || (revisions?.status === "confirmed" && /\b(?:unlimited|no limit|as many as (?:i|you|we) (?:want|need)|until (?:i'm|i am|we are|you are) satisfied)\b/i.test(`${revisions.value ?? ""} ${revisions.quote ?? ""}`))) {
    alerts.push({
      id: "feas_unlimited_revisions", kind: "feasibility", title: "Unlimited revisions create open-ended scope",
      detail: "The brief asks for revisions without a fixed limit. That can leave approval and delivery open-ended, so agree a clear revision cap and define how new requirements will be handled.",
      facts: [{ label: "Revision request", value: unboundedRevisionRequest?.[0] ?? revisions?.quote ?? revisions?.value ?? "Unlimited revisions" }],
      options: ["Agree a fixed number of revision rounds", "Define what counts as a revision", "Treat new requirements as separately scoped work"],
      optionDetails: ["Set the included rounds before work begins.", "Clarify whether revisions mean corrections to an agreed direction or a new direction.", "Keep substantial new requests outside the original deliverable unless both sides agree to add them."],
    });
  }

  if (/\b(?:competitor(?:'s|’s)?|rival(?:'s|’s)?|another company['’]?s)\b[^.!?\n]{0,70}\b(?:website|site|images?|photos?)\b/i.test(text)) {
    alerts.push({
      id: "feas_competitor_assets", kind: "feasibility", title: "Third-party image rights need confirmation",
      detail: "The brief suggests using images from a competitor or another company. Permission and usage rights are not established, so do not treat these as client-provided assets or publish them until rights are confirmed.",
      facts: [{ label: "Suggested source", value: "Competitor or third-party website" }, { label: "Usage rights", value: "Not confirmed" }],
      options: ["Use client-owned or licensed images", "Obtain permission or a suitable license", "Replace them with newly created assets"],
      optionDetails: ["Use files the client owns or can document rights to.", "Confirm the rights holder permits the intended use before publishing.", "Plan a new shoot or create original visuals instead."],
    });
  }
  return alerts.filter((a) => !dismissed.includes(a.id));
}

function suggestions(fields: Field[], kind: ReturnType<typeof taskPlan>["kind"]): Suggestion[] {
  if (kind !== "web") return [];
  const del = fields.find((f) => f.key === "deliverable");
  const k = del?.value?.toLowerCase() ?? "";
  const list = SUGGEST[k.includes("store") || k.includes("commerce") ? "online store" : k.includes("app") && !k.includes("web") ? "app" : k === "logo" ? "logo" : k === "website" || k.includes("landing") || k.includes("portfolio") || k.includes("blog") || k.includes("web") ? "website" : "default"];
  return list
    .filter((s) => fields.find((f) => f.key === s.field)?.status !== "confirmed")
    .map((s, i) => ({ id: `s${i}`, field: s.field, text: s.text, state: "quarantined" as const }));
}

export function analyze(text: string, ai: AiFinding[] = []): Session {
  const msgId = "m0";
  const { masked } = redact(text);
  const q = maskQuoted(text);       // quoted wording is content, not instructions
  const clean = q.text;
  const plan = taskPlan(clean);
  const aiR = fromAi(ai, text, msgId);
  const fields = [
    ...CORE.filter((t) => plan.coreKeys.includes(t.key)).map((t) => blank({ ...t, ...plan.overrides[t.key] })),
    ...plan.additions.map(blank),
  ];
  const taskHits = contextHits(clean, msgId, plan);
  let hits: Record<string, Hit> = { ...aiR.hits, ...extractCore(clean, msgId), ...taskHits }; // task-specific wording wins over broad defaults
  if (hasDatePhrase(clean)) {
    const deadline = deadlineFromContext(clean, msgId);
    if (deadline) hits.deadline = deadline;
    else delete hits.deadline;
  }
  if (!taskHits.deadline && /\b(?:every|each)\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(clean)) delete hits.deadline;
  if (taskHits.monthly_fee && !/\bbudget\b/i.test(clean)) delete hits.budget;
  // Hinglish deadlines / who-provides-what, then pull out hedged facts ("shayad kal tak") so they stay unconfirmed
  const hl = applyHinglish(hits, clean, msgId);
  hits = hl.hits;

  for (const f of fields) {
    const h = hits[f.key];
    if (h) Object.assign(f, { status: "confirmed", value: h.value, quote: h.quote, span: h.span, meta: h.meta, source: "message" });
    const hd = hl.hedged[f.key];
    if (hd && !h) Object.assign(f, {
      status: "unclear", quote: hd.quote, span: hd.span, why: ["Certain"],
      ask: `You said "${hd.quote}", which sounds tentative. ${f.ask}`, askCasual: `"${hd.quote}": is that fixed, or still open? ${f.askCasual}`,
    });
  }
  for (const issue of findContextAmbiguities(clean, msgId, plan)) {
    const f = fields.find((candidate) => candidate.key === issue.key);
    if (f?.status === "tbc") Object.assign(f, { status: "unclear", quote: issue.quote, span: issue.span, why: ["Specific"], ask: issue.ask, askCasual: issue.casual });
  }
  const all: Field[] = [...fields, ...hiddenFor(clean, msgId, new Set())];
  for (const f of all) {
    const h = f.group === "hidden" && f.status !== "confirmed" ? aiR.hits[f.id] : undefined;
    if (h) Object.assign(f, { status: "confirmed", value: h.value, quote: h.quote, span: h.span, source: "message" });
  }

  const prefs = mergePrefs(extractPrefs(clean, msgId), extractWording(text, q, msgId), aiR.prefs);
  const used: Span[] = all.flatMap(spansOf);
  Object.values(prefs).forEach((p) => [...p.likes, ...p.avoids].forEach((x) => used.push(x.span)));
  for (const v of VAGUE) { // a vague phrase is already shown as an "unclear" field, so it is not also an "other requirement"
    const target = preferenceTarget(v.key, all.map((field) => field.key));
    const f = target ? all.find((x) => x.key === target) : undefined;
    if (!f || f.status === "confirmed") continue;
    for (const re of v.res) { const m = clean.match(re); if (m) { used.push(spanOf(m, msgId)); break; } }
  }
  const other = extractOther(clean, text, msgId, used);
  if (other.other) prefs.other = mergePrefs({ other: other.other }, prefs.other ? { other: prefs.other } : {}).other;

  for (const key of PREF_KEYS) {
    const p = prefs[key];
    if (!p || p.likes.length + p.avoids.length === 0) continue;
    const target = preferenceTarget(key, all.map((f) => f.key));
    let f = target ? all.find((x) => x.key === target) : undefined;
    if (!f && key in EXTRA) { f = extraField(key); all.push(f); }
    if (!f) continue;
    applyPrefs(f, p, "message");
  }
  for (const v of VAGUE) {
    const target = preferenceTarget(v.key, all.map((field) => field.key));
    const f = target ? all.find((x) => x.key === target) : undefined;
    if (!f || f.status === "confirmed") continue;
    for (const re of v.res) {
      const m = clean.match(re);
      if (m) {
        Object.assign(f, { status: "unclear", quote: m[0].trim(), span: spanOf(m, msgId), why: v.why, ask: v.ask(m[0].trim()), askCasual: v.casual(m[0].trim()) });
        break;
      }
    }
  }
  return {
    messages: [{ id: msgId, kind: "original", text }],
    fields: all,
    alerts: feasibility(all, text),
    suggestions: suggestions(all, plan.kind),
    masked,
  };
}

export function readiness(s: Session) {
  const fs = s.fields.filter((f) => !(f.key in EXTRA)); // wording / other requirements do not count as "missing"
  const total = fs.length;
  const confirmed = fs.filter((f) => f.status === "confirmed").length;
  const unclear = fs.filter((f) => f.status === "unclear").length;
  const tbc = total - confirmed - unclear;
  const pct = Math.round((confirmed / total) * 100);
  const label = pct === 100 ? "Ready to build" : pct >= 70 ? "Almost ready" : pct >= 35 ? "Partly clear" : "Not ready";
  return { total, confirmed, unclear, tbc, pct, label, open: total - confirmed };
}

export { daysFrom };
