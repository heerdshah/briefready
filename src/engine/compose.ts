import { ASSET_KEYS, CORE } from "./lexicon";
import type { Field, Session } from "./types";

/** Clarification questions raised by feasibility findings, shaped as open items so they join the Clarify list. */
export const feasibilityQuestions = (s: Session): Field[] => {
  // a question that a brief field already asks (or the client already answered) is not repeated
  const seen = new Set<string>(s.fields.map((f) => f.ask.toLowerCase()));
  const out: Field[] = [];
  const rank = { High: -1, Medium: 4.5, Low: 50 } as const;
  for (const a of s.alerts) {
    if (a.kind !== "feasibility" || !a.risk) continue;
    a.risk.questions.forEach((q, i) => {
      const k = q.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      out.push({
        id: `${a.id}__q${i}`, key: "feasibility", label: `${a.risk!.level} ${a.risk!.category.toLowerCase()} risk`, group: "core", status: "tbc",
        ask: q, askCasual: q, chips: [], priority: rank[a.risk!.level] + i * 0.01, quote: a.risk!.quote,
      });
    });
  }
  return out;
};

export const openFields = (s: Session) => [...s.fields.filter((f) => f.status !== "confirmed"), ...feasibilityQuestions(s)].sort((a, b) => a.priority - b.priority);
const proposals = (s: Session) => s.suggestions.filter((x) => x.state === "proposed");
const deliverable = (s: Session) => s.fields.find((f) => f.key === "deliverable");
const noun = (s: Session) => { const d = deliverable(s); return d?.status === "confirmed" && d.value ? d.value.toLowerCase() : "project"; };

export function buildEmail(s: Session, ids: string[]) {
  const qs = openFields(s).filter((f) => ids.includes(f.id));
  const ps = proposals(s);
  const body = [
    "Hi [Client name],", "",
    `Thanks for reaching out about your ${noun(s)}. Before I start, I want to get it exactly right and avoid any assumptions. Could you confirm the following?`, "",
    ...qs.map((f, i) => `${i + 1}. ${f.ask}`),
    ...(ps.length ? ["", "For your confirmation, would these suit you?", ...ps.map((p) => `- ${p.text}`)] : []),
    "", "Once I have your answers, I will send back a confirmed brief for your sign-off.", "", "Best regards,", "[Your name]",
  ].join("\n");
  return { subject: `Quick questions before I start your ${noun(s)}`, body };
}

export function buildWhatsApp(s: Session, ids: string[]) {
  const qs = openFields(s).filter((f) => ids.includes(f.id));
  const ps = proposals(s);
  return ["Hey! Quick check before I start:", ...qs.map((f, i) => `(${i + 1}) ${f.askCasual}`), ...(ps.length ? ["Also, would this work: " + ps.map((p) => p.text).join("; ") + "?"] : []), "Thanks!"].join("\n");
}

/* ---------- who provides what + definition of done ---------- */
export const matrix = (s: Session) =>
  ASSET_KEYS.map((key) => {
    const existing = s.fields.find((field) => field.key === key);
    if (existing) return existing;
    const template = CORE.find((field) => field.key === key);
    if (!template) return undefined;
    return {
      id: key,
      key,
      label: template.label,
      group: "core" as const,
      status: "tbc" as const,
      ask: template.ask,
      askCasual: template.casual,
      chips: template.chips,
      priority: template.priority,
    };
  }).filter((field): field is Field => Boolean(field));

export function definitionOfDone(s: Session): { text: string; tbc: boolean }[] {
  const v = (k: string, label: (x: string) => string, tbcText: string) => {
    const f = s.fields.find((x) => x.key === k);
    return f?.status === "confirmed" && f.value ? { text: label(f.value), tbc: false } : { text: tbcText, tbc: true };
  };
  return [
    v("deliverable", (x) => `Delivered: ${x}`, "Delivered: [To be confirmed]"),
    v("pages", (x) => `Scope: ${x}`, "Scope (pages): [To be confirmed]"),
    v("deadline", (x) => `Launch: ${x}`, "Launch date: [To be confirmed]"),
    v("revisions", (x) => `Revisions included: ${x}`, "Revision rounds: [To be confirmed]"),
    v("hosting", (x) => `Hosting arranged by: ${x}`, "Hosting responsibility: [To be confirmed]"),
    v("domain", (x) => `Domain provided by: ${x}`, "Domain responsibility: [To be confirmed]"),
    { text: "Client sign-off on the confirmed brief", tbc: false },
  ];
}

/* ---------- exports ---------- */
const line = (f: Field) => `- ${f.label}: ${f.value}${f.quote && f.quote !== f.value ? ` (client said: "${f.quote}")` : ""}${f.source && f.source !== "message" ? ` [${f.source === "call" ? "call note" : f.source}]` : ""}`;

export function briefMarkdown(s: Session): string {
  const c = s.fields.filter((f) => f.status === "confirmed"), u = s.fields.filter((f) => f.status === "unclear"), t = s.fields.filter((f) => f.status === "tbc");
  return [
    "# Project brief", "", "> Original message:", `> ${s.messages[0].text.replace(/\n/g, "\n> ")}`, "",
    "## Confirmed", ...(c.length ? c.map(line) : ["- Nothing confirmed yet"]), "",
    "## Unclear (needs a precise answer)", ...(u.length ? u.map((f) => `- ${f.label}: "${f.quote}" fails ${f.why?.join(", ")}`) : ["- None"]), "",
    "## To be confirmed", ...(t.length ? t.map((f) => `- ${f.label}: [To be confirmed]`) : ["- None"]), "",
    "## Who provides what", ...matrix(s).map((f) => `- ${f.label}: ${f.status === "confirmed" ? f.value : "[To be confirmed]"}`), "",
    "## Definition of done", ...definitionOfDone(s).map((d) => `- [ ] ${d.text}`),
  ].join("\n");
}

export type Tool = "v0" | "Lovable" | "Cursor" | "ChatGPT";
export function buildPrompt(s: Session, tool: Tool): string {
  const c = s.fields.filter((f) => f.status === "confirmed"), o = s.fields.filter((f) => f.status !== "confirmed");
  return [
    `Target tool: ${tool}`, "",
    "CONFIRMED REQUIREMENTS (verified with the client):", ...(c.length ? c.map(line) : ["- None yet"]), "",
    "TO BE CONFIRMED (do NOT assume any of these):", ...(o.length ? o.map((f) => `- ${f.label}: [TO BE CONFIRMED]`) : ["- None"]), "",
    "RULES:",
    "1. Build only what is listed under CONFIRMED. Do not invent pages, features, copy, pricing or integrations.",
    "2. Wherever a value is TO BE CONFIRMED, render a clearly marked placeholder and ask me before choosing a default.",
    "3. If anything above is ambiguous, ask clarifying questions before generating.",
  ].join("\n");
}
