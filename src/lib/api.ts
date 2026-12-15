/**
 * The ONLY file the UI calls for "AI" work.
 *
 * Rules always run locally (src/engine). If VITE_API_URL points at the AI agent server (see /server),
 * an AI agent ALSO reads each message and its findings are merged in. The server and this file both
 * verify that every finding's quote really appears in the client's text, so the AI can fill gaps but
 * can never invent a requirement. If the server is missing, slow or errors, the app silently keeps
 * working on rules alone.
 */
import type { AiFinding } from "../engine/ai";
import { analyze } from "../engine/analyze";
import { reconcileStaged, type ReconcileStage } from "../engine/reconcile";
import { redact } from "../engine/redact";
import type { Masked, ReplyReport, Session } from "../engine/types";
import { DEFAULT_AUDIO_ENDPOINT } from "../audio/transcribeClient";

const API: string | undefined = (import.meta as unknown as { env?: { VITE_API_URL?: string } }).env?.VITE_API_URL;
const TRANSLATE_API = DEFAULT_AUDIO_ENDPOINT.replace(/\/transcribe(?=[?#]|$)/, "/translate");
export const aiEnabled = Boolean(API);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// field values come from the un-masked text, so mask them too before anything leaves the browser
const mask = (s: string | undefined, masked: Masked[]) => (s === undefined ? s : redact(masked.reduce((out, m) => out.split(m.original).join(m.token), s), masked).text);
const unmask = (s: string, masked: Masked[]) => masked.reduce((out, m) => out.split(m.token).join(m.original), s);

async function interpret(kind: "original" | "reply", text: string, session: Session | null): Promise<{ findings: AiFinding[]; rejected: number } | null> {
  if (!API) return null;
  const red = redact(text, session?.masked ?? []); // ONLY masked text leaves the browser
  try {
    const res = await fetch(`${API.replace(/\/$/, "")}/api/interpret`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, text: red.text, fields: session ? session.fields.map((f) => ({ id: f.id, key: f.key, label: f.label, status: f.status, value: mask(f.value, session.masked) })) : [] }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { findings?: AiFinding[]; rejected?: number };
    const findings = (data.findings ?? []).map((f) => ({ ...f, quote: unmask(f.quote, red.masked), value: unmask(f.value, red.masked) }));
    return { findings, rejected: data.rejected ?? 0 };
  } catch {
    return null; // fall back to rules
  }
}

export const TRANSLATION_FAILED =
  "The message could not be translated to English, so it was not analyzed. Check that the BriefReady audio service is running and try again.";

// English comes back unchanged from the service; any other language comes back translated. A failure is an error,
// never a silent fall back to analysing text the rules cannot read.
// Audio arrives already translated by the audio service; remember its English so the original transcript can stay in
// the message box without being sent through the text translator a second time.
const knownTranslations = new Map<string, string>();
export function rememberTranslation(original: string, english: string): void {
  if (original.trim() && english.trim() && original.trim() !== english.trim()) knownTranslations.set(original.trim(), english.trim());
}

async function translateForAnalysis(text: string): Promise<string> {
  const known = knownTranslations.get(text.trim());
  if (known) return known;
  const red = redact(text);
  let data: { translated_text?: unknown };
  try {
    const res = await fetch(TRANSLATE_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: red.text, source_language: "auto", input_mode: "typed" }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`translate ${res.status}`);
    data = (await res.json()) as { translated_text?: unknown };
  } catch {
    throw new Error(TRANSLATION_FAILED);
  }
  if (typeof data.translated_text !== "string" || !data.translated_text.trim()) throw new Error(TRANSLATION_FAILED);
  return unmask(data.translated_text, red.masked);
}

async function extractSemanticFindings(text: string): Promise<AiFinding[]> {
  if (!API) return [];
  const red = redact(text);
  try {
    const res = await fetch(`${API.replace(/\/$/, "")}/api/analyze-clauses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: red.text }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { findings?: unknown };
    if (!Array.isArray(data.findings)) return [];
    return data.findings.flatMap((raw): AiFinding[] => {
      if (!raw || typeof raw !== "object") return [];
      const finding = raw as Partial<AiFinding>;
      if (
        typeof finding.field_id !== "string" ||
        (finding.polarity !== "want" && finding.polarity !== "avoid") ||
        typeof finding.value !== "string" ||
        typeof finding.quote !== "string"
      ) return [];
      return [{ ...finding, quote: unmask(finding.quote, red.masked), value: unmask(finding.value, red.masked) } as AiFinding];
    });
  } catch {
    return [];
  }
}

export async function analyzeBrief(text: string): Promise<Session> {
  const analysisText = await translateForAnalysis(text);
  const [ai, semanticFindings] = await Promise.all([
    interpret("original", analysisText, null),
    extractSemanticFindings(analysisText),
  ]);
  if (!API) await wait(250);
  const session = analyze(analysisText, [...(ai?.findings ?? []), ...semanticFindings]);
  if (analysisText !== text) {
    session.messages[0].text = text;
    session.analysisText = analysisText;
    session.masked = redact(text).masked;
  }
  return session;
}

export async function reconcileReply(
  session: Session,
  reply: string,
  onStage?: (stage: ReconcileStage) => void,
): Promise<{ session: Session; report: ReplyReport }> {
  onStage?.("reading");
  const ai = await interpret("reply", reply, session);
  if (!API) await wait(80);
  const out = await reconcileStaged(session, reply, ai?.findings ?? [], onStage);
  if (ai) out.report.ai = { accepted: ai.findings.length, rejected: ai.rejected };
  return out;
}
