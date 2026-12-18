import { analyze, applyPrefs, extraField, extractCore, feasibility, hiddenFor, norm } from "./analyze";
import { fromAi, type AiFinding } from "./ai";
import { contextHits, deadlineFromContext, hasDatePhrase, preferenceTarget, taskPlan } from "./context";
import { CORE, EXTRA } from "./lexicon";
import { applyHinglish } from "./hinglish";
import { PREF_KEYS, extractOther, extractPrefs, extractWording, mergePrefs, prefValue, sepFor } from "./prefs";
import { redact } from "./redact";
import { maskQuoted } from "./text";
import { spansOf, type Alert, type Field, type Hit, type ReplyReport, type Session, type Span } from "./types";

const patch = (s: Session, id: string, p: Partial<Field>): Session => ({ ...s, fields: s.fields.map((f) => (f.id === id ? { ...f, ...p } : f)) });
const refresh = (s: Session): Session => ({
  ...s,
  alerts: [...s.alerts.filter((a) => a.kind !== "feasibility"), ...feasibility(s.fields, [s.analysisText ?? s.messages[0]?.text ?? "", ...s.messages.slice(1).map((m) => m.text)].join("\n"), s.dismissed ?? [])],
});

/** "by Friday" and "Friday", "within 2 days" and "2 days" are the same answer. */
const normValue = (v?: string) => norm((v || "").toLowerCase().replace(/^\s*(?:by|before|on|within|in|till|until|due(?: on)?)\s+/, "").replace(/\bthe\b/g, ""));
const sameValue = (key: string, a?: string, b?: string) => {
  const x = normValue(a), y = normValue(b);
  return x === y || (key === "deliverable" && (x.includes(y) || y.includes(x)));
};

/** A deliverable ("logo", "store") mentioned in passing in a reply is not a change of what is being built. */
const CHANGE = /\b(?:actually|instead|rather|switch|change|no longer|not a|scrap)\b/i;
const acceptDeliverable = (f: Field, h: Hit, reply: string) => CHANGE.test(reply) || (f.status !== "confirmed" && !/^(?:logo|blog|dashboard)$/i.test(h.value));
const NOUN: Record<string, string> = { deliverable: "thing to build", pages: "page count", revisions: "number of revisions" };

const GENERIC_CHIPS = ["Client", "Builder", "Both"];
function hiddenHit(f: Field, reply: string, msgId: string): Hit | undefined {
  const at = (m: RegExpMatchArray): Hit => ({ value: m[0], quote: m[0], span: { msgId, start: m.index ?? 0, end: (m.index ?? 0) + m[0].length } });
  const byRule = f.resolveSrc ? reply.match(new RegExp(f.resolveSrc, "i")) : null;
  if (byRule) return at(byRule);
  for (const c of f.chips.filter((x) => !GENERIC_CHIPS.includes(x))) {
    const m = reply.match(new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"));
    if (m) return at(m);
  }
  return undefined;
}

export type ReconcileStage = "reading" | "matching" | "resolving" | "contradictions" | "updating";

/** Shared synchronous core used by both `reconcile` and `reconcileProgressive`. */
function prepareReconcileContext(s: Session, reply: string, ai: AiFinding[]) {
  const msgId = `m${s.messages.length}`;
  const q = maskQuoted(reply);
  const clean = q.text;
  const aiR = fromAi(ai, reply, msgId);
  return { msgId, q, clean, aiR };
}

function extractStatements(s: Session, clean: string, reply: string, q: ReturnType<typeof maskQuoted>, msgId: string, aiR: ReturnType<typeof fromAi>) {
  const taskHits = contextHits(clean, msgId, taskPlan(s.analysisText ?? s.messages[0]?.text ?? ""));
  let hits: Record<string, Hit> = { ...aiR.hits, ...extractCore(clean, msgId), ...taskHits };
  if (hasDatePhrase(clean)) {
    const deadline = deadlineFromContext(clean, msgId);
    if (deadline) hits.deadline = deadline;
    else delete hits.deadline;
  }
  if (!taskHits.deadline && /\b(?:every|each)\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(clean)) delete hits.deadline;
  if (taskHits.monthly_fee && !/\bbudget\b/i.test(clean)) delete hits.budget;
  hits = applyHinglish(hits, clean, msgId).hits; // Hinglish facts in; hedged ("shayad ...") replies never promote a field
  const prefs = mergePrefs(extractPrefs(clean, msgId), extractWording(reply, q, msgId), aiR.prefs);
  return { hits, prefs };
}

function resolveHiddenAndOther(
  fields: Field[],
  clean: string,
  reply: string,
  msgId: string,
  aiR: ReturnType<typeof fromAi>,
  hits: Record<string, Hit>,
  prefs: ReturnType<typeof mergePrefs>,
) {
  const hiddenHits: Record<string, Hit> = {};
  for (const f of fields) {
    if (f.group === "hidden" && f.status !== "confirmed") {
      const h = hiddenHit(f, clean, msgId) ?? aiR.hits[f.id];
      if (h) hiddenHits[f.id] = h;
    }
  }
  const have = new Set(fields.filter((f) => f.group === "hidden").map((f) => f.id.slice(2)));
  const newHidden = hiddenFor(clean, msgId, have);

  const used: Span[] = [...Object.values(hits).map((h) => h.span), ...Object.values(hiddenHits).map((h) => h.span), ...newHidden.flatMap(spansOf)];
  Object.values(prefs).forEach((p) => [...p.likes, ...p.avoids].forEach((x) => used.push(x.span)));
  const other = extractOther(clean, reply, msgId, used);
  if (other.other) prefs.other = mergePrefs(prefs.other ? { other: prefs.other } : {}, { other: other.other }).other;

  return { hiddenHits, newHidden };
}

function applyReconcileUpdates(
  fields: Field[],
  hits: Record<string, Hit>,
  prefs: ReturnType<typeof mergePrefs>,
  hiddenHits: Record<string, Hit>,
  reply: string,
  msgId: string,
) {
  const promoted: string[] = [];
  const details: { label: string; value: string; quote: string }[] = [];
  const alerts: Alert[] = [];
  let drift = false;

  /* 1) preferences MERGE: likes, dislikes, exact wording and other requirements add to what is known */
  const has = (arr: string[], l: string) => arr.some((x) => x.toLowerCase() === l.toLowerCase());
  const mappedPreferenceKeys = new Set(PREF_KEYS.map((key) => preferenceTarget(key, fields.map((f) => f.key))).filter(Boolean));
  for (const key of PREF_KEYS) {
    const p = prefs[key];
    if (!p) continue;
    const target = preferenceTarget(key, fields.map((f) => f.key));
    let f = target ? fields.find((x) => x.key === target) : undefined;
    if (!f && key in EXTRA) { f = extraField(key); fields.push(f); }
    if (!f) continue;
    const baseL = f.likes ?? (f.status === "confirmed" && f.value ? [f.value] : []);
    const baseA = f.avoids ?? [];
    const newL = p.likes.filter((x) => !has(baseL, x.label));
    const newA = p.avoids.filter((x) => !has(baseA, x.label));
    const clash = [...newL.filter((x) => has(baseA, x.label)), ...newA.filter((x) => has(baseL, x.label))];
    const free = { likes: newL.filter((x) => !clash.includes(x)), avoids: newA.filter((x) => !clash.includes(x)) };
    const keepSpans = f.status === "confirmed" ? f.spans ?? (f.span ? [f.span] : []) : [];
    const keepQuotes = f.status === "confirmed" ? f.quotes ?? (f.quote ? [f.quote] : []) : [];
    const sep = sepFor(key);

    for (const c of clash) {
      const wasAvoid = has(baseA, c.label);
      const likes = wasAvoid ? [...baseL, c.label] : baseL.filter((x) => x.toLowerCase() !== c.label.toLowerCase());
      const avoids = wasAvoid ? baseA.filter((x) => x.toLowerCase() !== c.label.toLowerCase()) : [...baseA, c.label];
      alerts.push({
        id: `pref_${f.id}_${c.label}_${msgId}`, kind: "conflict", title: `Conflict: ${f.label}`,
        detail: `Earlier the client ${wasAvoid ? "did not want" : "wanted"} "${c.label}". New reply: "${c.quote}". Neither has been overwritten.`,
        question: `Earlier the client ${wasAvoid ? "did not want" : "wanted"} "${c.label}". Now they said "${c.quote}". Do you want to use the new preference?`,
        options: ["Yes, use the new preference", "No, keep the earlier one"],
        apply: { fieldId: f.id, value: prefValue(likes, avoids, sep), patch: { likes, avoids, value: prefValue(likes, avoids, sep), spans: [...keepSpans, c.span], quotes: [...keepQuotes, c.quote], source: "reply" } },
      });
    }
    if (free.likes.length + free.avoids.length === 0) continue;
    const addL = [...baseL, ...free.likes.map((x) => x.label)];
    const addA = [...baseA, ...free.avoids.map((x) => x.label)];
    const all = [...free.likes, ...free.avoids];
    Object.assign(f, {
      status: "confirmed", likes: addL, avoids: addA, value: prefValue(addL, addA, sep), source: "reply", why: undefined,
      spans: [...keepSpans, ...all.map((x) => x.span)], span: keepSpans[0] ?? all[0].span,
      quotes: [...keepQuotes, ...all.map((x) => x.quote)], quote: keepQuotes[0] ?? all[0].quote,
    });
    promoted.push(f.label);
    details.push({ label: f.label, value: prefValue(free.likes.map((x) => x.label), free.avoids.map((x) => x.label), sep), quote: all[0].quote });
  }

  /* 2) plain fields: confirm what is new, ask about what changed */
  for (const f of fields) {
    if ((PREF_KEYS as readonly string[]).includes(f.key) || mappedPreferenceKeys.has(f.key)) continue;
    const h = f.group === "hidden" ? hiddenHits[f.id] : hits[f.key];
    if (!h) continue;
    if (f.key === "deliverable" && !acceptDeliverable(f, h, reply)) continue;
    if (f.status === "confirmed") {
      if (sameValue(f.key, f.value, h.value)) continue;
      const max = f.meta?.max;
      const apply = { fieldId: f.id, value: h.value, quote: h.quote, span: h.span, meta: h.meta };
      if (f.key === "pages" && max !== undefined && (h.meta?.n ?? 0) > max) {
        drift = true;
        alerts.push({
          id: `drift_${msgId}`, kind: "drift", title: "Scope drift detected",
          detail: `The first message said "${f.quote}" (${f.value}), but the reply asks for ${h.value}.`,
          question: `The page count was "${f.value}", but the client now asks for "${h.value}". Do you want to change it to "${h.value}"?`,
          options: ["Yes, change it", "No, keep the old one"], apply,
        });
      } else {
        alerts.push({
          id: `conf_${f.id}_${msgId}`, kind: "conflict", title: `Conflict: ${f.label}`,
          detail: `Earlier: "${f.value}". New reply: "${h.value}". Neither has been overwritten.`,
          question: `The ${NOUN[f.key] ?? f.label.toLowerCase()} was "${f.value}". Do you want to change it to "${h.value}"?`,
          options: ["Yes, change it", "No, keep the old one"], apply,
        });
      }
      continue;
    }
    Object.assign(f, { status: "confirmed", value: h.value, quote: h.quote, span: h.span, meta: h.meta, source: "reply", why: undefined });
    promoted.push(f.label);
    details.push({ label: f.label, value: h.value, quote: h.quote });
  }

  return { promoted, details, alerts, drift };
}

function ensureAssetFields(fields: Field[], hits: Record<string, Hit>): void {
  for (const key of ["copy", "images", "logo"]) {
    if (!hits[key] || fields.some((field) => field.key === key)) continue;
    const template = CORE.find((field) => field.key === key);
    if (!template) continue;
    fields.push({
      id: template.key,
      key: template.key,
      label: template.label,
      group: "core",
      status: "tbc",
      ask: template.ask,
      askCasual: template.casual,
      chips: template.chips,
      priority: template.priority,
    });
  }
}

function finalizeReconcile(
  s: Session,
  reply: string,
  msgId: string,
  fields: Field[],
  newHidden: Field[],
  outcome: ReturnType<typeof applyReconcileUpdates>,
): { session: Session; report: ReplyReport } {
  const next = refresh({
    ...s,
    fields: [...fields, ...newHidden],
    masked: redact(reply, s.masked).masked,
    messages: [...s.messages, { id: msgId, kind: "reply", text: reply }],
    alerts: [...s.alerts, ...outcome.alerts],
  });
  const open = next.fields.filter((f) => !(f.key in EXTRA) && f.status !== "confirmed").length;
  return {
    session: next,
    report: {
      promoted: outcome.promoted,
      details: outcome.details,
      conflicts: outcome.alerts.length,
      drift: outcome.drift,
      remaining: open,
    },
  };
}

/** Paste only the client's follow-up: promote answered fields, ask about contradictions, never overwrite silently. */
export function reconcile(s: Session, reply: string, ai: AiFinding[] = []): { session: Session; report: ReplyReport } {
  const { msgId, q, clean, aiR } = prepareReconcileContext(s, reply, ai);
  const fields = s.fields.map((f) => ({ ...f }));
  const { hits, prefs } = extractStatements(s, clean, reply, q, msgId, aiR);
  ensureAssetFields(fields, hits);
  const { hiddenHits, newHidden } = resolveHiddenAndOther(fields, clean, reply, msgId, aiR, hits, prefs);
  const outcome = applyReconcileUpdates(fields, hits, prefs, hiddenHits, reply, msgId);
  return finalizeReconcile(s, reply, msgId, fields, newHidden, outcome);
}

/** Async wrapper over the exact same pipeline, yielding a frame between real stages so the UI can reflect live progress. */
export async function reconcileStaged(
  s: Session,
  reply: string,
  ai: AiFinding[],
  onStage?: (stage: ReconcileStage) => void,
  yieldStep: () => Promise<void> = () => new Promise((r) => setTimeout(r, 65)),
): Promise<{ session: Session; report: ReplyReport }> {
  onStage?.("matching");
  const { msgId, q, clean, aiR } = prepareReconcileContext(s, reply, ai);
  const fields = s.fields.map((f) => ({ ...f }));
  const { hits, prefs } = extractStatements(s, clean, reply, q, msgId, aiR);
  ensureAssetFields(fields, hits);
  await yieldStep();

  onStage?.("resolving");
  const { hiddenHits, newHidden } = resolveHiddenAndOther(fields, clean, reply, msgId, aiR, hits, prefs);
  await yieldStep();

  onStage?.("contradictions");
  const outcome = applyReconcileUpdates(fields, hits, prefs, hiddenHits, reply, msgId);
  await yieldStep();

  onStage?.("updating");
  const res = finalizeReconcile(s, reply, msgId, fields, newHidden, outcome);
  await yieldStep();
  return res;
}

/* ---------- manual / call-note / client actions ---------- */
export const confirmField = (s: Session, id: string, value: string, source: Field["source"] = "call"): Session =>
  refresh(patch(s, id, { status: "confirmed", value, source, why: undefined, likes: undefined, avoids: undefined }));

/** Undo a confirmation: back to what the ORIGINAL message supports (unclear), or to-be-confirmed. Extras are removed. */
export const reopenField = (s: Session, id: string): Session => {
  const cur = s.fields.find((f) => f.id === id);
  if (!cur) return s;
  if (cur.key in EXTRA) return refresh({ ...s, fields: s.fields.filter((f) => f.id !== id) });
  if (cur.group === "hidden") return refresh(patch(s, id, { status: "tbc", value: undefined, source: undefined }));
  const base = analyze(s.analysisText ?? s.messages[0].text).fields.find((f) => f.id === id);
  const clear = { value: undefined, source: undefined, meta: undefined, quote: undefined, span: undefined, spans: undefined, quotes: undefined, likes: undefined, avoids: undefined, why: undefined };
  if (base && base.status === "unclear") {
    return refresh(patch(s, id, { ...clear, status: "unclear", quote: base.quote, span: base.span, why: base.why, ask: base.ask, askCasual: base.askCasual }));
  }
  return refresh(patch(s, id, { ...clear, status: "tbc", ask: base?.ask ?? cur.ask, askCasual: base?.askCasual ?? cur.askCasual }));
};
export const applyAlert = (s: Session, a: Alert): Session => {
  const next = a.apply ? patch(s, a.apply.fieldId, a.apply.patch ?? { value: a.apply.value, quote: a.apply.quote, span: a.apply.span, meta: a.apply.meta, source: "reply" }) : s;
  return refresh({ ...next, alerts: next.alerts.filter((x) => x.id !== a.id) });
};
export const dismissAlert = (s: Session, id: string): Session => ({
  ...s,
  alerts: s.alerts.filter((a) => a.id !== id),
  dismissed: s.alerts.some((a) => a.id === id && a.kind === "feasibility") ? [...new Set([...(s.dismissed ?? []), id])] : s.dismissed,
});
export const setSuggestion = (s: Session, id: string, state: "quarantined" | "proposed"): Session => ({ ...s, suggestions: s.suggestions.map((x) => (x.id === id ? { ...x, state } : x)) });
/** Only the client confirming moves a suggestion into the brief. */
export function clientConfirmed(s: Session, id: string): Session {
  const sg = s.suggestions.find((x) => x.id === id);
  if (!sg) return s;
  const f = s.fields.find((x) => x.key === sg.field);
  const base = f ? confirmField(s, f.id, sg.text, "client") : s;
  return { ...base, suggestions: base.suggestions.filter((x) => x.id !== id) };
}
