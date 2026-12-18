import { VAGUE } from "./lexicon";
import { sentenceAt, type Quoted } from "./text";
import type { Span } from "./types";

/**
 * Preferences: what the client WANTS and what they DO NOT want, for look, colour theme and features.
 * "I don't want a dark theme" is a confirmed fact ("Not dark"), not a missing answer.
 */
export const PREF_KEYS = ["look", "theme", "features", "wording", "other"] as const;
export const sepFor = (key: string) => (key === "wording" || key === "other" ? "; " : ", ");
export interface Pref { label: string; quote: string; span: Span }
export interface PrefHit { likes: Pref[]; avoids: Pref[] }

const SFX = "(?:\\s+(?:look|style|vibe|aesthetic|design|feel))?";
const THEME_SFX = "(?:\\s+(?:theme|mode|colou?rs?|background|version))?";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

interface Term { key: "look" | "theme" | "features"; re: string; label: string | ((m: RegExpMatchArray) => string) }
const TERMS: Term[] = [
  // look
  { key: "look", re: `\\bminimal(?:ist(?:ic)?|ism)?${SFX}\\b`, label: "Minimalistic" },
  { key: "look", re: `\\by2k${SFX}\\b`, label: "Y2K" },
  { key: "look", re: `\\b(?:retro|vintage)${SFX}\\b`, label: "Retro" },
  { key: "look", re: `\\bbrutalis(?:t|m)${SFX}\\b`, label: "Brutalist" },
  { key: "look", re: `\\b(?:neon|cyberpunk)${SFX}\\b`, label: "Neon" },
  { key: "look", re: `\\bglass(?:morphism| effect)${SFX}\\b`, label: "Glassmorphism" },
  { key: "look", re: `\\bflat${SFX}\\b(?=\\s*(?:look|style|design|ui))`, label: "Flat design" },
  { key: "look", re: `\\b(?:playful|quirky)${SFX}\\b`, label: "Playful" },
  { key: "look", re: `\\bcorporate${SFX}\\b`, label: "Corporate" },
  { key: "look", re: `\\bbold${SFX}\\b`, label: "Bold" },
  { key: "look", re: `\\bgradients?\\b`, label: "Gradients" },
  { key: "look", re: `\\b(?:hand-?drawn|illustrated)${SFX}\\b`, label: "Illustrated" },
  { key: "look", re: `\\bfuturistic${SFX}\\b`, label: "Futuristic" },
  { key: "look", re: `\\brustic${SFX}\\b`, label: "Rustic" },
  // colour theme
  { key: "theme", re: `\\bdark${THEME_SFX}\\b`, label: "Dark" },
  { key: "theme", re: `\\b(?:light|white)\\s+(?:theme|mode|background|colou?rs?|version)\\b|\\blight\\b(?!-?weight)`, label: "Light" },
  { key: "theme", re: `\\b(?:colou?rful|vibrant|bright colou?rs?)\\b`, label: "Colourful" },
  { key: "theme", re: `\\bpastel${THEME_SFX}\\b`, label: "Pastel" },
  { key: "theme", re: `\\b(?:monochrome|black and white|black & white|b&w)\\b`, label: "Monochrome" },
  { key: "theme", re: `\\b(?:brand|our|company)\\s+colou?rs?\\b(?!\\s+palette)`, label: "Brand colours" },
  { key: "theme", re: `\\b(blue|red|green|orange|purple|violet|yellow|pink|teal|navy|maroon|beige|brown|grey|gray|gold)\\s+(?:theme|colou?rs?|shades?|tones?|based)\\b`, label: (m) => `${cap(m[1].toLowerCase())} theme` },
  // features
  { key: "features", re: `\\bcontact form\\b`, label: "Contact form" },
  { key: "features", re: `\\bgallery\\b`, label: "Gallery" },
  { key: "features", re: `\\bblog\\b`, label: "Blog" },
  { key: "features", re: `\\b(?:log ?in|sign ?up|sign ?in|user accounts?)\\b`, label: "User login" },
  { key: "features", re: `\\bchat ?bot\\b`, label: "Chatbot" },
  { key: "features", re: `\\blive chat\\b`, label: "Live chat" },
  { key: "features", re: `\\bnewsletter\\b`, label: "Newsletter" },
  { key: "features", re: `\\bsearch (?:bar|function|feature)\\b`, label: "Search" },
  { key: "features", re: `\\btestimonials?\\b`, label: "Testimonials" },
  { key: "features", re: `\\bfaqs?\\b`, label: "FAQ" },
  { key: "features", re: `\\bwhatsapp (?:button|chat|integration)\\b`, label: "WhatsApp button" },
  { key: "features", re: `\\banimations?\\b`, label: "Animations" },
  { key: "features", re: `\\bpop-?ups?\\b`, label: "Popups" },
  { key: "features", re: `\\bautoplay\\b`, label: "Autoplay" },
  { key: "features", re: `\\bvideos?\\b`, label: "Video" },
  // functional features clients ask for by name ("website mein booking system add kar dena")
  { key: "features", re: `\\b(?:(?:online\\s+)?bookings?(?:\\s+(?:system|feature|form|page|module|option|calendar))?|(?:online\\s+|book(?:ing)?\\s+)(?:appointments?|reservations?)|(?:appointment|reservation|table)\\s+(?:booking|system|form|page|module|feature)s?)\\b(?!\\s+(?:fee|amount|charges?))`, label: "Booking system" },
  { key: "features", re: `\\b(?:select|choose|pick|book)(?:s|ing)?\\s+(?:a\\s+|an\\s+|their\\s+|your\\s+|the\\s+|own\\s+)*(?:time\\s+)?slots?\\b|\\b(?:time\\s+)?slot\\s+(?:selection|booking|picker)\\b`, label: "Slot selection" },
  { key: "features", re: `\\b(?:online\\s+payments?|payment\\s+(?:gateway|option|integration|system|page)s?|(?:add|accept|take|collect|integrate)\\s+(?:online\\s+)?payments?|upi\\s+payments?|razorpay|stripe)\\b`, label: "Online payment" },
  { key: "features", re: `\\bonline\\s+order(?:ing|s)?\\b|\\border(?:ing)?\\s+online\\b`, label: "Online ordering" },
  { key: "features", re: `\\b(?:shopping\\s+)?cart\\b|\\bcheckout\\b`, label: "Cart and checkout" },
  { key: "features", re: `\\bgoogle\\s+maps?\\b|\\blocation\\s+map\\b|\\bmap\\s+(?:of|showing|with)\\b`, label: "Map" },
  { key: "features", re: `\\b(?:customer|google)\\s+reviews\\b|\\breviews?\\s+section\\b`, label: "Reviews" },
  { key: "features", re: `\\bmulti-?lingual\\b|\\blanguage\\s+(?:switch(?:er)?|toggle|option)s?\\b`, label: "Multiple languages" },
  { key: "features", re: `\\b(?:email|sms|whatsapp)\\s+(?:notifications?|alerts?|reminders?|confirmations?)\\b`, label: "Notifications" },
  { key: "features", re: `\\badmin\\s+(?:panel|dashboard)\\b|\\bcms\\b`, label: "Admin panel" },
];

// "Don't add payment now, it will be done in the next phase" defers a feature; it is not a permanent "no".
const DEFER = /\b(?:now|right now|for now|yet|abhi|next phase|later|phase\s*(?:2|two)|second phase|baad mein|in future|future)\b/i;

/* ---------- polarity: does the client want it, or not want it? ---------- */
const NEG = /\b(?:don'?t|dont|do not|doesn'?t|shouldn'?t|mustn'?t|isn'?t|aren'?t|won'?t|can'?t|cannot|wouldn'?t|never|no|not|avoid|remove|delete|drop|omit|exclude|abandon|get rid of|leave out|without|hate|dislike|skip|nothing|nahi|nahin|nhi|mat)\b/gi;
const NEUTRAL = /\b(?:maybe|perhaps|might|not sure|unsure|don'?t know|dont know|no idea|don'?t mind|dont mind|doesn'?t matter|no problem|fine with|ok(?:ay)? with|either)\b/i;
const FREE_STOP = new Set("the a an this that same new good nice great best whole overall any your my our their its whatever similar such particular specific certain other different old current existing final perfect proper real right better more most little big small only exact".split(" "));

function clauseStart(text: string, i: number): number {
  const re = /[.,;!?\n]|\bbut\b|\blekin\b|\bhowever\b/gi;
  const head = text.slice(0, i);
  let s = 0, m: RegExpExecArray | null;
  while ((m = re.exec(head))) s = m.index + m[0].length;
  return s;
}

function polarity(text: string, start: number, end: number): { kind: "like" | "avoid" | "skip"; from: number } {
  const pre = text.slice(clauseStart(text, start), start).slice(-50);
  const preStart = start - pre.length;
  if (NEUTRAL.test(pre)) return { kind: "skip", from: start };
  let neg: RegExpMatchArray | undefined;
  for (const m of pre.matchAll(NEG)) neg = m;
  if (neg) return { kind: "avoid", from: preStart + (neg.index ?? 0) };
  const rest = text.slice(end).split(/[.,;!?\n]/)[0].slice(0, 22);
  if (/\b(?:nahi|nahin|nhi|mat)\b/i.test(rest)) return { kind: "avoid", from: start };
  return { kind: "like", from: start };
}

export function extractPrefs(text: string, msgId: string): Record<string, PrefHit> {
  const out: Record<string, PrefHit> = {};
  const add = (key: string, label: string, start: number, end: number) => {
    const p = polarity(text, start, end);
    if (p.kind === "skip") return;
    if (p.kind === "avoid" && key === "features") {
      const sentence = text.slice(clauseStart(text, start)).split(/[.!?\n]/)[0];
      if (DEFER.test(sentence)) label = `${label} (later phase)`;
    }
    const hit = (out[key] ||= { likes: [], avoids: [] });
    const list = p.kind === "avoid" ? hit.avoids : hit.likes;
    const other = p.kind === "avoid" ? hit.likes : hit.avoids;
    if (list.some((x) => x.label.toLowerCase() === label.toLowerCase()) || other.some((x) => x.label.toLowerCase() === label.toLowerCase())) return;
    list.push({ label, quote: text.slice(p.from, end).trim(), span: { msgId, start: p.from, end } });
  };

  for (const t of TERMS) {
    for (const m of text.matchAll(new RegExp(t.re, "gi"))) {
      const start = m.index ?? 0;
      add(t.key, typeof t.label === "function" ? t.label(m) : t.label, start, start + m[0].length);
    }
  }
  const colors = "blue|navy|red|green|orange|purple|violet|yellow|pink|teal|maroon|beige|brown|grey|gray|gold|black|white|cream|coral|mint|lavender|cyan|magenta";
  const palette = new RegExp(`\\b(?:preferably|prefer|use|using|with|in|palette(?: of)?|colou?rs?(?: scheme| palette)?)\\s+((?:${colors})(?:\\s*(?:and|&|,)\\s*(?:${colors})){0,3})\\b`, "gi");
  for (const m of text.matchAll(palette)) {
    const paletteText = m[1];
    const start = (m.index ?? 0) + m[0].indexOf(paletteText);
    const label = paletteText.toLowerCase().replace(/^./, (letter) => letter.toUpperCase());
    add("theme", label, start, start + paletteText.length);
  }
  // reference links: "like https://..."
  for (const m of text.matchAll(/\b(?:like|similar to|reference|references|inspired by|as in|see)\b[^.!?\n]{0,25}?((?:https?:\/\/|www\.)\S+)/gi)) {
    const start = (m.index ?? 0) + m[0].indexOf(m[1]);
    add("look", `Reference: ${m[1]}`, start, start + m[1].length);
  }
  // "<word> look/style/vibe": any specific adjective the client chose; vague ones stay unclear
  const vague = VAGUE.find((v) => v.key === "look")!;
  for (const m of text.matchAll(/\b([a-z][a-z0-9-]{2,18})\s+(?:look|style|vibe|aesthetic)\b/gi)) {
    const adj = m[1].toLowerCase();
    if (FREE_STOP.has(adj) || vague.res.some((r) => new RegExp(r.source, "i").test(adj))) continue;
    const start = m.index ?? 0;
    add("look", /^[a-z0-9]+$/.test(m[1]) && m[1] === m[1].toUpperCase() ? m[1] : cap(adj), start, start + m[0].length);
  }
  // a vague word the client rejects ("not modern") is a clear exclusion
  for (const re of vague.res) {
    for (const m of text.matchAll(new RegExp(re.source, "gi"))) {
      const start = m.index ?? 0;
      if (polarity(text, start, start + m[0].length).kind === "avoid") add("look", cap(m[0].replace(/^ekdum\s+/i, "").replace(/\s+look$/i, "").toLowerCase()), start, start + m[0].length);
    }
  }
  return out;
}

/** "Minimalistic; not Y2K" */
const soft = (l: string) => (/[A-Z0-9]/.test(l.slice(1)) ? l : l.charAt(0).toLowerCase() + l.slice(1)); // keeps Y2K, FAQ, WhatsApp
export function prefValue(likes: string[], avoids: string[], sep = ", "): string {
  const parts = [likes.join(sep), avoids.length ? `not ${avoids.map(soft).join(", ")}` : ""].filter(Boolean).join("; ");
  return cap(parts);
}

/* ---------- exact wording: "I want 'best store' written on the home page" ---------- */
const WORDING_CUE = /\b(?:writ(?:e|ten|ing)|say(?:s|ing)?|text|heading|headline|tagline|slogan|title|mention|display|show|banner|hero|caption|words?|line|copy|content|put|print|add)\b|\bhome ?page\b|\babout\b|\bfooter\b|\bheader\b|\bbutton\b/i;
const PLACES: [RegExp, string][] = [
  [/\bhome ?page\b|\bmain page\b|\bhero\b|\blanding page\b/i, "Home page"],
  [/\babout(?: us)?(?: page)?\b/i, "About page"],
  [/\bcontact(?: page)?\b/i, "Contact page"],
  [/\bfooter\b/i, "Footer"],
  [/\bheader\b|\bnavbar\b|\bmenu\b/i, "Header"],
  [/\bbanner\b/i, "Banner"],
  [/\bbutton\b/i, "Button"],
  [/\bproducts? page\b/i, "Product page"],
  [/\btagline\b|\bslogan\b/i, "Tagline"],
  [/\btitle\b/i, "Title"],
];

export function extractWording(text: string, masked: { text: string; quoted: Quoted[] }, msgId: string): Record<string, PrefHit> {
  const likes: Pref[] = [];
  for (const q of masked.quoted) {
    if (!q.inner) continue;
    const s = sentenceAt(masked.text, q.start);
    const around = masked.text.slice(s.start, s.end); // quoted passages are blank here
    if (!WORDING_CUE.test(around)) continue;
    const place = PLACES.find(([re]) => re.test(around))?.[1] ?? "Site";
    likes.push({ label: `${place}: \u201c${q.inner}\u201d`, quote: text.slice(s.start, s.end), span: { msgId, start: s.start, end: s.end } });
  }
  return likes.length ? { wording: { likes, avoids: [] } } : {};
}

/* ---------- catch-all: any other explicit requirement, kept exactly as the client wrote it ---------- */
const REQ_CUE = /\b(?:want|wants|need|needs|must|should|require[sd]?|please|pls|make sure|ensure|add|include|keep|use|put|show|display|chahiye|chahie|karna|rakhna|dena|do not|don'?t|never|avoid|make|reduce|increase|change|changing|try|remove|replace|resize|swap|update|move|shrink|enlarge|tweak|adjust)\b/i; // edit verbs: revision feedback ("reduce the size of the icon") is a requirement too

export function extractOther(masked: string, text: string, msgId: string, used: Span[]): Record<string, PrefHit> {
  const likes: Pref[] = [];
  const re = /[.!?\n;,]+|\s(?:and|also|aur|but|lekin)\s/gi;
  let start = 0, m: RegExpExecArray | null;
  const flush = (end: number) => {
    let s = start, e = end;
    while (s < e && /\s/.test(masked[s])) s++;
    while (e > s && /\s/.test(masked[e - 1])) e--;
    if (e - s < 6 || !REQ_CUE.test(masked.slice(s, e))) return;
    if (used.some((u) => u.msgId === msgId && u.start < e && u.end > s)) return;
    const quote = text.slice(s, e);
    likes.push({ label: quote.length > 110 ? `${quote.slice(0, 107)}...` : quote, quote, span: { msgId, start: s, end: e } });
  };
  while ((m = re.exec(masked))) { flush(m.index); start = m.index + m[0].length; }
  flush(masked.length);
  return likes.length ? { other: { likes, avoids: [] } } : {};
}

/** Union of preference hits from several sources (rules, AI). Earlier sources win on a clash. */
export function mergePrefs(...parts: Record<string, PrefHit>[]): Record<string, PrefHit> {
  const out: Record<string, PrefHit> = {};
  const same = (a: Pref, b: Pref) => a.label.toLowerCase() === b.label.toLowerCase();
  for (const part of parts) {
    for (const [k, p] of Object.entries(part)) {
      const o = (out[k] ||= { likes: [], avoids: [] });
      for (const x of p.likes) if (![...o.likes, ...o.avoids].some((y) => same(x, y))) o.likes.push(x);
      for (const x of p.avoids) if (![...o.likes, ...o.avoids].some((y) => same(x, y))) o.avoids.push(x);
    }
  }
  return out;
}
