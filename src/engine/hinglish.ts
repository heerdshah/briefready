/**
 * Hinglish understanding for the rule-based engine: Hindi written in Latin letters, usually mixed with English.
 *   1. detectHinglish    - does this message look like Hinglish? (common Hindi query words)
 *   2. hinglishDeadline  - "kal tak", "parso tak", "3 din mein", "2 haftay mein", "tmrw", "tommorow" ...
 *   3. hinglishAssets    - who provides what: "photos main provide karungi", "logo aap bana dena" ...
 *   4. splitHedged       - "shayad kal tak", "maybe 5 pages": hedged facts stay UNCONFIRMED instead of becoming fact.
 * Nothing here reads quoted wording (analyze/reconcile already mask it) and nothing guesses an owner or a date.
 */
import type { Hit, Span } from "./types";

/* ---------- 1. detection ---------- */
// Words that are (almost) never English. Ambiguous ones ("main", "do", "is", "hi", "me", "to") are deliberately left out.
const HINDI_WORDS = new Set((
  "mujhe mera meri mere hamara hamari hamare humein hume tumhara tumhari aapka aapki aapke aap aapko tumhe tum " +
  "hai hain hoga hogi honge tha thi chahiye chahie chaiye chahta chahti chahte hona hota hoti " +
  "karna karo kariye kijiye karunga karungi karenge karoonga karoongi kardo dena dijiye denge dunga dungi dedo " +
  "banana banao banwana banwani banani likhna likho bhejna bhejo bhej dekho dekhna dekh lena lijiye lo " +
  "kitna kitni kitne kya kaise kaisa kaisi kyun kyu kab kahan kaun kaunsa kaunsi " +
  "nahi nahin nhi mat bahut bohot bahot thoda thodi zyada jyada kam sirf wala wali wale liye " +
  "ka ki ke ko se par mein andar tak tk bhi aur ya lekin magar kyunki isliye toh " +
  "abhi jaldi kal parso parson aaj din dino hafte hafta haftay mahine mahina saal " +
  "shayad kuch koi sab sabhi apna apni apne paas taraf yahan wahan aise aisa jaise jaisa " +
  "accha achha theek thik bilkul ekdum pehle baad phir kaam paisa paise rupaye " +
  "lagega lagta sakte sakta sakti milega chalega chalegi banega jayega dikhe dikhao rakhna rakho lagao lagana hatao " +
  "shuru khatam poora pura sundar badhiya jhakaas mast " +
  "ek teen paanch panch saat aath nau pata"
).split(/\s+/).filter(Boolean));

export interface HinglishInfo { isHinglish: boolean; score: number; hits: string[] }

export function detectHinglish(text: string): HinglishInfo {
  const tokens = text.toLowerCase().match(/[a-z]+/g) ?? [];
  const hits = [...new Set(tokens.filter((t) => HINDI_WORDS.has(t)))];
  const score = hits.length;
  // two different Hindi words is enough; one is enough in a very short message ("photos main provide karungi")
  const isHinglish = score >= 2 || (score === 1 && tokens.length <= 5);
  return { isHinglish, score, hits };
}

/* ---------- shared vocabulary ---------- */
const HI_NUM: Record<string, number> = {
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, chhah: 6, che: 6, saat: 7, aath: 8, nau: 9, das: 10,
  gyarah: 11, barah: 12, pandrah: 15, bees: 20, tees: 30,
};
const NUMH = `\\d+|${Object.keys(HI_NUM).join("|")}`;
const DINU = "din|dino|dinon|days?";
const HAFU = "hafta|hafte|haftay|haftey|haphte|hapte|haftaa|weeks?|wks?";
const MAHU = "mahina|mahine|mahinay|mahinon|maheena|maheene|months?";
const TMRW = "tmrw|tmr|tmrrw|tmw|tmmrw|tomorow|tommorow|tommorrow|tomorrw|tomrw|tomoro|tomorro|2moro|2mrw|2morrow|2mrrw";
const WEEKDAYS_HI: [string, number][] = [
  ["ravivar|raviwar|itwar|itvar|aitwar|ravivaar", 0], ["somvar|somwar|sombar|somvaar", 1], ["mangalvar|mangalwar|mangalvaar", 2],
  ["budhvar|budhwar|budhvaar", 3], ["guruvar|guruwar|veervar|virvar|brihaspativar|guruvaar", 4],
  ["shukravar|shukrawar|sukravar|shukravaar", 5], ["shanivar|shaniwar|sanivar|shanivaar", 6],
];
const NEED = "(?:chahiye|chahie|chaiye|chahiyeh)";
const TOD = "(?:\\s+(?:subah|shaam|raat|dopahar))?(?:\\s+\\d{1,2}(?::\\d{2})?\\s*(?:baje|bje|am|pm))?";
const TAIL = `(?:tak|tk|(?:ko\\s+)?${NEED}|se\\s+pehle)`;
const IN = "(?:ke\\s+)?(?:andar|bhitar|mein|me|main|mai|tak|tk)";
const EN_PREFIX = "(?:within|in|by|before|till|until|on)\\s+";

const numOf = (s: string) => (/^\d+$/.test(s) ? parseInt(s, 10) : HI_NUM[s.toLowerCase()]);
const startOfToday = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
const daysToMonthEnd = () => { const d = startOfToday(); return Math.max(1, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate()); };
const weekdayDays = (i: number) => (i - new Date().getDay() + 7) % 7 || 7;

/* ---------- 2. deadlines ---------- */
interface DeadlineRule { re: RegExp; days: (m: RegExpMatchArray) => number; ok?: (m: RegExpMatchArray, before: string, after: string) => boolean }
const FREQ_AFTER = /^\s*(?:\d+|ek|do|teen|char|paanch)?\s*(?:baar|bar|posts?|reels?|videos?|times?|stories|story|upload)/i;
const FREQ_BEFORE = /(?:baar|bar|posts?|reels?|videos?|times?|stories|story|har|every|roz)\s*$/i;
const notEvery = (_: RegExpMatchArray, before: string) => !/(?:\bhar|\bevery|\broz)\s*$/i.test(before);
const notRunning = (m: RegExpMatchArray, _b: string, after: string) => !/^\s*(?:chal|run|rahe|rahega|ke\s+baad)/i.test(after) || /chahiye|within|by/i.test(m[0]);

const DEADLINE_RULES: DeadlineRule[] = [
  { re: new RegExp(`\\b(?:(?:by|before)\\s+kal\\b|kal${TOD}\\s+${TAIL}\\b)`, "gi"), days: () => 1 },
  { re: new RegExp(`\\b(?:(?:by|before)\\s+par(?:so|son|soon)\\b|par(?:so|son|soon)${TOD}\\s+${TAIL}\\b)`, "gi"), days: () => 2 },
  { re: new RegExp(`\\baaj${TOD}\\s+(?:tak|tk|hi|(?:ko\\s+)?${NEED}|ke\\s+andar)\\b`, "gi"), days: () => 0 },
  { re: new RegExp(`\\b(?:${EN_PREFIX})?(?:${TMRW})\\b`, "gi"), days: () => 1 },
  // "3 din mein", "teen din ke andar", "2 haftay mein", "2 mahine mein", "within 3 din"
  {
    re: new RegExp(`\\b(?:(?:within|in|by)\\s+)?(${NUMH})\\s*(${DINU}|${HAFU}|${MAHU})(?:\\s+${IN})?\\b`, "gi"),
    days: (m) => {
      const n = numOf(m[1]) ?? 0, u = m[2].toLowerCase();
      return new RegExp(`^(?:${HAFU})$`).test(u) ? n * 7 : new RegExp(`^(?:${MAHU})$`).test(u) ? n * 30 : n;
    },
    ok: (m, before, after) => {
      const hindiTail = new RegExp(`\\s${IN}$`, "i").test(m[0]);
      const englishUnit = /^(?:days?|weeks?|wks?|months?)$/i.test(m[2]);
      // plain English "within 3 days" is left to the English rules; Hindi needs a Hindi unit or a Hindi tail
      return notEvery(m, before) && !/^\s*ke\s+baad/i.test(after) && notRunning(m, before, after)
        && (hindiTail || /^(?:within|in|by)\s/i.test(m[0])) && (!englishUnit || hindiTail);
    },
  },
  // "haftay mein" / "mahine ke andar" without a number = within one week / month (but not "hafte mein 2 baar")
  {
    re: new RegExp(`\\b(?:(?:ek|1)\\s+)?(${HAFU}|${MAHU})\\s+(?:ke\\s+)?(?:andar|mein|me|mai)\\b`, "gi"),
    days: (m) => (new RegExp(`^(?:${HAFU})$`, "i").test(m[1]) ? 7 : 30),
    ok: (m, before, after) => notEvery(m, before) && !FREQ_AFTER.test(after) && !FREQ_BEFORE.test(before) && !/^(?:weeks?|months?|wks?)$/i.test(m[1]),
  },
  { re: new RegExp(`\\b(?:agle|agla|aane\\s+wale|next|nxt)\\s+(${HAFU}|${MAHU})\\s+${TAIL}\\b`, "gi"), days: (m) => (new RegExp(`^(?:${HAFU})$`, "i").test(m[1]) ? 7 : 30) },
  { re: new RegExp(`\\bis\\s+(${HAFU}|${MAHU})\\s+${TAIL}\\b`, "gi"), days: (m) => (new RegExp(`^(?:${HAFU})$`, "i").test(m[1]) ? 4 : daysToMonthEnd()) },
  { re: /\b(?:hafte|haftay|week)\s+ke\s+(?:end|ant|last)\s+(?:tak|tk)\b/gi, days: () => 5 },
  { re: /\b(?:mahine|month)\s+ke\s+(?:end|ant|last)\s+(?:tak|tk)\b/gi, days: () => daysToMonthEnd() },
  ...WEEKDAYS_HI.map(([names, idx]): DeadlineRule => ({
    re: new RegExp(`\\b(?:(?:by|before)\\s+(?:${names})\\b|(?:${names})${TOD}\\s+${TAIL}\\b)`, "gi"), days: () => weekdayDays(idx),
  })),
];

export function hinglishDeadline(text: string, msgId: string): Hit | undefined {
  let best: Hit | undefined;
  for (const rule of DEADLINE_RULES) {
    for (const m of text.matchAll(rule.re)) {
      const start = m.index ?? 0, end = start + m[0].length;
      const before = text.slice(Math.max(0, start - 25), start), after = text.slice(end, end + 25);
      if (rule.ok && !rule.ok(m, before, after)) continue;
      if (/\b(?:start|starting|begin|shuru)\b/i.test(before.slice(-12)) && !/tak|chahiye/i.test(m[0])) continue;
      const value = m[0].trim();
      if (!best || start < (best.span.start)) best = { value, quote: value, span: { msgId, start, end }, meta: { days: rule.days(m) } };
    }
  }
  return best;
}

/* ---------- 3. who provides what ---------- */
const ASSET_WORDS_HI: Record<string, string> = {
  copy: "content|text|copy|copywriting|matter|likhai|description|descriptions",
  images: "images?|photos?|pictures?|pics?|photography|tasveer|tasveeren|photo\\s*shoot",
  logo: "logo|branding|brand\\s+kit",
  domain: "domain\\s+name|domain",
  hosting: "hosting|server",
};
const YOU = "(?:aap|aapko|aapse|aapki|aapke|tum|tumhe|tumse|tumhari|tumhare|you)";
const ME = "(?:main|mai|mein|me|hum|ham|humein|hume|mujhe|meri|mere|hamari|hamare)";
// first-person future: karunga, dungi, bhejungi, launga, banaunga, karenge, denge ...
const STEM = "(?:kar|d|l|bhej|la|laa|likh|dekh|bana|banaa|sambhal|kharid|bhijwa|upload|arrange|provide|share|send)";
const FUT_SG = `${STEM}(?:unga|ungi|oonga|oongi|uga|ugi)`;
const FUT_PL = `${STEM}(?:enge|ege)`;
const NEG_H = /\b(?:nahi|nahin|nhi|na\s+hai|nai)\b/i;
const BUILD_V = "(?:bana\\w*|banwa\\w*|likh\\w*|design|create|arrange|handle|manage|provide|kharid\\w*|dekh\\s*(?:lo|lena|lijiye|na|le)|dekhna|sambhal\\w*|set\\s*up|setup|kar\\s*(?:do|dena|lo|lena|dijiye|diji)|karo|karna|kariye|kijiye|dena|dedo|de\\s*(?:do|dena))";
const SIZE_H = "(?:bad[ai]|chhot[ai]|choti|zyada|jyada|kam|dikh\\w*|bold|bright|visible|prominent)";

function assetRegexes(words: string) {
  const W = `\\b(?:${words})\\b`;
  const client = new RegExp([
    `${W}[^]{0,35}?\\b(?:${FUT_SG}|(?:${ME})\\b[^]{0,25}?\\b(?:${FUT_PL}|${FUT_SG}|provide\\s+kar\\w*|bhej\\w*))\\b`,
    `\\b(?:${FUT_SG})\\b[^]{0,35}?${W}`,
    `${W}[^]{0,25}?\\b(?:(?:mere|hamare)\\s+paas|meri\\s+taraf\\s+se|hamari\\s+taraf\\s+se|mere\\s+side\\s+se|my\\s+side)\\b[^]{0,20}?(?:hai|hain|h|ready|available|already|nahi|nhi|nahin|$)`,
    `\\b(?:mere|hamare)\\s+paas\\b[^]{0,25}?${W}`,
    `\\b(?:mera|meri|mere|hamara|hamari|hamare)\\s+(?:existing\\s+)?${W}(?!\\s+${SIZE_H})`,
    `${W}[^]{0,12}?\\b(?:meri|hamari|mere|my|our)\\s+(?:taraf|side)\\b`,
    `${W}[^]{0,15}?\\b(?:main|mai|hum|ham)\\s+(?:hi\\s+)?(?:dunga|dungi|denge|launga|laungi|lenge|bhejunga|bhejungi|karunga|karungi)\\b`,
  ].join("|"), "i");
  const builder = new RegExp([
    `${W}[^]{0,30}?\\b${YOU}\\b[^]{0,30}?\\b${BUILD_V}\\b`,
    `\\b${YOU}\\b[^]{0,30}?${W}[^]{0,30}?\\b${BUILD_V}\\b`,
    `${W}[^]{0,25}?\\b(?:aapki|aapke|tumhari|tumhare|your)\\s+(?:taraf|side)\\b`,
    `${W}[^]{0,25}?\\b${YOU}\\s+(?:hi\\s+)?(?:pe|par|ke\\s+upar)\\b`,
  ].join("|"), "i");
  return { client, builder };
}
const ASSET_RULES_HI = Object.entries(ASSET_WORDS_HI).map(([key, w]) => ({ key, ...assetRegexes(w) }));

/** Split into clauses on sentence ends, commas and "aur / and / lekin / but" so two assets in one sentence do not bleed into each other. */
export function clausesOf(text: string): { start: number; end: number; sentence: number }[] {
  const out: { start: number; end: number; sentence: number }[] = [];
  const sep = /[.!?\n;]|,|\b(?:aur|and|lekin|but|magar|jabki|however|though)\b/gi;
  let last = 0, sentence = 0;
  const push = (end: number) => { if (text.slice(last, end).trim()) out.push({ start: last, end, sentence }); };
  for (const m of text.matchAll(sep)) {
    const i = m.index ?? 0;
    push(i);
    last = i + (/^[,]|^\b(?:aur|and)\b/i.test(m[0]) || /^[.!?\n;]$/.test(m[0]) ? m[0].length : 0); // keep "lekin/but" in the next clause (it does not hedge it)
    if (/^[.!?\n;]$/.test(m[0])) sentence++;
  }
  push(text.length);
  return out;
}

export function hinglishAssets(text: string, msgId: string): Record<string, Hit> {
  const out: Record<string, Hit> = {};
  for (const c of clausesOf(text)) {
    const clause = text.slice(c.start, c.end);
    for (const r of ASSET_RULES_HI) {
      if (out[r.key]) continue;
      const cm = clause.match(r.client), bm = clause.match(r.builder);
      const lacks = cm ? NEG_H.test(cm[0]) : false;
      const m = cm && !lacks ? cm : bm;
      if (!m) continue;
      const start = c.start + (m.index ?? 0);
      out[r.key] = { value: m === cm ? "Client" : "Builder", quote: m[0].trim(), span: { msgId, start, end: start + m[0].length } };
    }
  }
  return out;
}

/* ---------- 4. hedging ---------- */
export const HEDGE = new RegExp(
  "\\b(?:" + [
    "shayad", "shaayad", "shyd", "shayd", "ho\\s+sakta\\s+hai", "ho\\s+sakta", "pata\\s+nahi", "pata\\s+nhi", "patanahi", "nahi\\s+pata", "kya\\s+pata",
    "dekhte\\s+hain", "dekhenge", "dekhna\\s+padega", "sochna\\s+padega", "soch\\s+(?:raha|rahi|rhe|rhi)", "lagta\\s+hai", "pakka\\s+nahi", "pakka\\s+nhi",
    "confirm\\s+nahi", "kuch\\s+bhi\\s+chalega", "ya\\s+(?:fir|phir)", "ho\\s+sake\\s+to", "agar\\s+ho\\s+sake", "koshish\\s+karunga",
    "maybe", "perhaps", "probably", "possibly", "might", "not\\s+sure", "tentative(?:ly)?", "tbd", "tbc", "idk", "unsure", "not\\s+certain",
  ].join("|") + ")\\b", "i",
);
const HEDGE_G = new RegExp(HEDGE.source, "gi");
const FILLER = /^(?:hai|hain|na|ji|yaar|toh|to|bhi|ho|sakta|\W)+$/i;

/** Clauses that are hedged. A clause that is ONLY a hedge ("..., shayad") hedges its neighbour in the same sentence. */
export function hedgedRanges(text: string): { start: number; end: number }[] {
  const cl = clausesOf(text);
  const flagged = new Set<number>();
  cl.forEach((c, i) => {
    const s = text.slice(c.start, c.end);
    if (!HEDGE.test(s)) return;
    flagged.add(i);
    const rest = s.replace(HEDGE_G, " ").replace(/\b(?:hai|hain|na|ji|yaar|toh|to|bhi|ho|sakta)\b/gi, " ").trim();
    if (rest === "" || FILLER.test(rest)) {
      const prevSame = cl[i - 1]?.sentence === c.sentence, nextSame = cl[i + 1]?.sentence === c.sentence;
      if (!prevSame && nextSame) flagged.add(i + 1);      // "Pata nahi, 2 haftay mein"
      else if (prevSame) flagged.add(i - 1);              // "Kal tak chahiye, shayad"
    }
  });
  return [...flagged].map((i) => ({ start: cl[i].start, end: cl[i].end }));
}

export interface Hedged { quote: string; span: Span }

/** Moves hits that sit inside a hedged clause out of `hits`. They must stay "unclear", never "confirmed". */
export function splitHedged(hits: Record<string, Hit>, text: string): { hits: Record<string, Hit>; hedged: Record<string, Hedged> } {
  const ranges = hedgedRanges(text);
  if (!ranges.length) return { hits, hedged: {} };
  const kept: Record<string, Hit> = {}, hedged: Record<string, Hedged> = {};
  for (const [key, h] of Object.entries(hits)) {
    const r = ranges.find((x) => h.span.start >= x.start && h.span.start < x.end + 1);
    if (!r) { kept[key] = h; continue; }
    const raw = text.slice(r.start, r.end), lead = raw.length - raw.trimStart().length;
    const quote = raw.trim();
    hedged[key] = quote.length <= 90 ? { quote, span: { msgId: h.span.msgId, start: r.start + lead, end: r.start + lead + quote.length } } : { quote: h.quote, span: h.span };
  }
  return { hits: kept, hedged };
}

/** One call for analyze + reconcile: add Hinglish facts, then take hedged ones out. */
export function applyHinglish(hits: Record<string, Hit>, text: string, msgId: string): { hits: Record<string, Hit>; hedged: Record<string, Hedged> } {
  const next: Record<string, Hit> = { ...hits };
  const dl = hinglishDeadline(text, msgId);
  if (dl) next.deadline = dl;
  const assets = hinglishAssets(text, msgId);
  for (const [k, h] of Object.entries(assets)) if (!next[k]) next[k] = h;
  return splitHedged(next, text);
}
