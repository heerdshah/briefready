import { daysFrom } from "./lexicon";
import { PREF_KEYS, type PrefHit } from "./prefs";
import type { Hit, Meta, Span } from "./types";

/**
 * One thing an AI agent found in a client message. The agent never decides what is "true":
 * every finding must carry an exact quote, and findings whose quote cannot be located in the
 * real text are dropped before they reach the brief.
 */
export interface AiFinding { field_id: string; polarity: "want" | "avoid"; value: string; quote: string }

const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Find a quote in the text, tolerant of curly vs straight quotes, case and whitespace. */
export function locate(text: string, quote: string, msgId: string): Span | null {
  const q = quote.trim();
  if (q.length < 2) return null;
  const pattern = q.split(/(\s+)/).map((part) => (/^\s+$/.test(part) ? "\\s+" : [...part].map((c) => (/["\u201c\u201d\u201e\u201f]/.test(c) ? "[\"\u201c\u201d\u201e\u201f]" : /['\u2018\u2019]/.test(c) ? "['\u2018\u2019]" : esc(c))).join(""))).join("");
  const m = new RegExp(pattern, "i").exec(text);
  return m ? { msgId, start: m.index, end: m.index + m[0].length } : null;
}

function metaFor(key: string, value: string): Meta | undefined {
  if (key === "deadline") return { days: daysFrom(value) };
  if (key === "pages") {
    const n = parseInt(value.match(/\d+/)?.[0] ?? "", 10);
    if (Number.isNaN(n)) return undefined;
    const c = (value.match(/under|less than|max(?:imum)?|up to|at most/i)?.[0] ?? "").toLowerCase();
    return { n, max: c === "under" || c === "less than" ? n - 1 : c ? n : undefined };
  }
  return undefined;
}

export function fromAi(findings: AiFinding[], text: string, msgId: string): { hits: Record<string, Hit>; prefs: Record<string, PrefHit> } {
  const hits: Record<string, Hit> = {};
  const prefs: Record<string, PrefHit> = {};
  for (const f of findings) {
    const span = locate(text, f.quote, msgId);
    if (!span) continue; // cannot be verified in the real text: ignored
    const quote = text.slice(span.start, span.end);
    const value = (f.value || quote).trim().slice(0, 200);
    if ((PREF_KEYS as readonly string[]).includes(f.field_id)) {
      const p = (prefs[f.field_id] ||= { likes: [], avoids: [] });
      const neg = f.polarity === "avoid" && f.field_id !== "wording" && f.field_id !== "other";
      (neg ? p.avoids : p.likes).push({ label: value, quote, span });
    } else if (f.polarity !== "avoid") {
      hits[f.field_id] = { value, quote, span, meta: metaFor(f.field_id, `${value} ${quote}`) };
    }
  }
  return { hits, prefs };
}
