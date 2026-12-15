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

const API: string | undefined = (import.meta as unknown as { env?: { VITE_API_URL?: string } }).env?.VITE_API_URL;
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

export async function analyzeBrief(text: string): Promise<Session> {
  const ai = await interpret("original", text, null);
  if (!API) await wait(250);
  return analyze(text, ai?.findings ?? []);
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
