import { PRICE_SRC } from "./redact";
import type { Meta } from "./types";

/* ---------- core field templates ---------- */
export interface Template {
  key: string; label: string; ask: string; casual: string; priority: number; chips: string[];
}
const CL = ["Client", "Builder"];
export const CORE: Template[] = [
  { key: "deliverable", label: "What to build", ask: "What exactly should I build (website, web app, online store, mobile app)?", casual: "What exactly do you want me to build?", priority: 0, chips: ["Website", "Web app", "Online store", "Mobile app"] },
  { key: "deadline", label: "Deadline", ask: "What is your target launch date?", casual: "What is your target launch date?", priority: 1, chips: ["Within 1 week", "Within 2 weeks", "End of month", "Specific date"] },
  { key: "pages", label: "Pages / scope", ask: "How many pages do you need, and which ones?", casual: "How many pages do you need?", priority: 2, chips: ["1 to 3 pages", "4 to 6 pages", "7 to 10 pages", "More than 10 pages"] },
  { key: "features", label: "Features", ask: "Which features or functions must it have?", casual: "Which features do you need?", priority: 3, chips: [] },
  { key: "budget", label: "Budget", ask: "What budget range do you have in mind?", casual: "What budget are you thinking?", priority: 4, chips: ["Under 25k", "25k to 50k", "50k to 1 lakh", "Above 1 lakh"] },
  { key: "look", label: "Look and feel", ask: "What look and feel do you want? Please share 2 or 3 reference sites.", casual: "Any 2 or 3 sites you like for the look?", priority: 5, chips: ["Minimal and white", "Bold and colourful", "Match reference sites", "Match existing brand"] },
  { key: "theme", label: "Colour theme", ask: "Which colour theme do you want (light, dark, brand colours)? Anything you do not want?", casual: "Light or dark theme? Any colours you do not want?", priority: 6, chips: ["Light", "Dark", "Brand colours", "Colourful"] },
  { key: "copy", label: "Copy / text", ask: "Who will provide the text and written content?", casual: "Will you share the text and content?", priority: 7, chips: CL },
  { key: "images", label: "Images", ask: "Who will provide the images and photos?", casual: "Will you share the images?", priority: 8, chips: CL },
  { key: "logo", label: "Logo / brand kit", ask: "Do you have a logo and brand colours, or should I create them?", casual: "Do you have a logo, or should I make one?", priority: 9, chips: CL },
  { key: "domain", label: "Domain", ask: "Do you already own a domain, or should I buy one?", casual: "Do you already have a domain?", priority: 10, chips: CL },
  { key: "hosting", label: "Hosting", ask: "Who will arrange and pay for hosting?", casual: "Who will handle hosting?", priority: 11, chips: CL },
  { key: "revisions", label: "Revisions", ask: "How many rounds of revisions are included?", casual: "How many revision rounds are okay?", priority: 12, chips: ["1 round", "2 rounds", "3 rounds"] },
];
/** Fields that only exist once the client has said something for them (never shown as "missing"). */
export const EXTRA: Record<string, Template> = {
  wording: { key: "wording", label: "Specific wording", ask: "", casual: "", priority: 7, chips: [] },
  other: { key: "other", label: "Other requirements (as stated)", ask: "", casual: "", priority: 20, chips: [] },
};
export const ASSET_KEYS = ["copy", "images", "logo", "domain", "hosting"];

/* ---------- confirmed extraction ---------- */
const NUM = "\\d+|one|two|three|four|five|six|seven|eight|nine|ten";
export const WORDNUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const toN = (s: string) => (/^\d+$/.test(s) ? parseInt(s, 10) : WORDNUM[s.toLowerCase()]);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const WD = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export function daysFrom(s: string): number | undefined {
  const t = s.toLowerCase().replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/g, (w) => String(WORDNUM[w]));
  if (/tonight|today|end of (the )?day|\beod\b|evening|noon|midnight/.test(t)) return 0;
  if (/tomorrow/.test(t)) return 1;
  const m = t.match(/(\d+)\s*(hour|day|week|month)/);
  if (m) { const n = +m[1]; return m[2] === "hour" ? 0 : m[2] === "day" ? n : m[2] === "week" ? n * 7 : n * 30; }
  if (/\b(a|1) fortnight/.test(t)) return 14;
  if (/\ba (week|month)\b/.test(t)) return /week/.test(t) ? 7 : 30;
  if (/next month/.test(t)) return 30;
  if (/next week/.test(t)) return 7;
  if (/this week\b/.test(t)) return 4;
  if (/weekend/.test(t)) return 3;
  if (/end of (the )?week/.test(t)) return 5;
  if (/end of (the )?month/.test(t)) {
    const d = new Date();
    return Math.max(1, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate());
  }
  const endOfMonth = t.match(/end of (?:the )?(january|february|march|april|may|june|july|august|september|october|november|december)/);
  const monthFirst = t.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/);
  const dayFirst = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(january|february|march|april|may|june|july|august|september|october|november|december)(?:,?\s+(\d{4}))?\b/);
  if (endOfMonth || monthFirst || dayFirst) {
    const monthName = endOfMonth?.[1] ?? monthFirst?.[1] ?? dayFirst![2];
    const month = new Date(`${monthName} 1, 2000`).getMonth();
    const day = endOfMonth ? new Date(new Date().getFullYear(), month + 1, 0).getDate() : Number(monthFirst?.[2] ?? dayFirst![1]);
    const now = new Date();
    const explicitYear = Number(monthFirst?.[3] ?? dayFirst?.[3]);
    let targetYear = explicitYear || now.getFullYear();
    let target = new Date(targetYear, month, day);
    if (!explicitYear && target < new Date(now.getFullYear(), now.getMonth(), now.getDate())) {
      targetYear += 1;
      target = new Date(targetYear, month, day);
    }
    return Math.max(0, Math.ceil((target.getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86400000));
  }
  const i = WD.findIndex((w) => t.includes(w));
  if (i >= 0) return (i - new Date().getDay() + 7) % 7 || 7;
  return undefined;
}

export interface CoreRule {
  key: string;
  re: RegExp;
  value: (m: RegExpMatchArray) => string;
  meta?: (m: RegExpMatchArray) => Meta;
}

const assetRes = (words: string) => {
  const W = `\\b(?:${words})\\b`;
  const give = "(?:give|send|share|provide|arrange|handle)";
  const client = new RegExp(
    [
      `\\b(?:i|we)\\b[^.!?\\n]{0,30}?\\b(?:have|has|own|will ${give}|can ${give}|provide)\\b[^.!?\\n]{0,30}?${W}`,
      `\\b(?:i|we)\\b[^.!?\\n]{0,30}?\\b(?:will|can|should)\\s+(?:send|share|provide|give|arrange|handle)\\b[^.!?\\n]{0,30}?${W}`,
      `\\b(?:i|we)'ll\\s+${give}\\b[^.!?\\n]{0,30}?${W}`,
      `\\b(?:my|our)\\s+(?:existing\\s+)?${W}`,
      `${W}[^.!?\\n]{0,25}?\\b(?:from my side|from our side|by me|by us|i will ${give}|we will ${give}|i'll ${give}|we'll ${give}|i have|we have|is ready|are ready|already (?:have|there|ready))\\b`,
    ].join("|"),
    "i",
  );
  const builder = new RegExp(
    [
      `\\b(?:you|builder|designer|developer)\\b[^.!?\\n]{0,30}?\\b(?:write|create|design|make|handle|arrange|buy|set up|source|manage|do)\\b[^.!?\\n]{0,30}?${W}(?!\\s+(?:bigger|smaller|larger|better|more|less|bolder|brighter|darker|lighter|visible|prominent))`,
      `\\bplease\\s+(?:design|make|create|write|arrange|buy|set up|handle)\\b[^.!?\\n]{0,25}?${W}(?!\\s+(?:bigger|smaller|larger|better|more|less|bolder|brighter|darker|lighter|visible|prominent))`,
      `${W}[^.!?\\n]{0,25}?\\b(?:by you|from your side|your side|up to you|you (?:can|will|please) (?:handle|do|make|create|write|design|arrange))\\b`,
    ].join("|"),
    "i",
  );
  return { client, builder };
};
const ASSET_WORDS: Record<string, string> = {
  copy: "content|text|copy|copywriting",
  images: "images?|photos?|pictures?|photography",
  logo: "logo|branding|brand kit",
  domain: "domain name|domain",
  hosting: "hosting|server",
};
export const ASSET_RULES = Object.entries(ASSET_WORDS).map(([key, w]) => ({ key, ...assetRes(w) }));

export const CORE_RULES: CoreRule[] = [
  {
    key: "deliverable",
    re: new RegExp(`\\b(${NUM})\\s+(?:digital\\s+)?(?:illustrations?|drawings?|artworks?)\\b`, "i"),
    value: (m) => `${toN(m[1])} digital illustrations`,
  },
  {
    key: "deliverable",
    re: /\b(online store|e-?commerce(?: site| store)?|web\s?site|landing page|web ?app|mobile app|android app|ios app|portfolio(?: site)?|blog|logo|dashboard|game|saas|store|app)\b/i,
    value: (m) => cap(m[1].toLowerCase().replace("web site", "website")),
  },
  {
    key: "pages",
    re: new RegExp(`\\b(?:(under|less than|max(?:imum)?(?: of)?|up to|at most|around|about)\\s+)?(${NUM})[\\s-]*pages?\\b`, "i"),
    value: (m) => `${m[1] ? m[1].toLowerCase() + " " : ""}${toN(m[2])} pages`,
    meta: (m) => {
      const n = toN(m[2]); const c = (m[1] || "").toLowerCase();
      return { n, max: c === "under" || c === "less than" ? n - 1 : /up to|max|at most/.test(c) ? n : undefined };
    },
  },
  {
    key: "deadline",
    re: /\b(?:(?:by|before|on|within|in|till|until|due(?: on)?)\s+)?(?:the\s+)?(?:(?:next|this|coming)\s+)?((?:next|this)\s+(?:week|month|weekend)|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|tonight|today|eod|evening|noon|midnight|end of (?:the )?(?:month|week|day)|(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|a)\s*(?:hours?|days?|weeks?|months?|fortnight)|\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b/i,
    value: (m) => m[0].trim(),
    meta: (m) => ({ days: daysFrom(m[1]) }),
  },
  { key: "budget", re: new RegExp(PRICE_SRC, "i"), value: (m) => m[0].trim() },
  { key: "budget", re: /\bbudget\b[^.!?\n]{0,25}?(\d[\d,]{3,}(?:\.\d+)?)/i, value: (m) => m[1] },
  {
    key: "revisions",
    re: new RegExp(`\\b(${NUM}|unlimited)\\s+(?:rounds? of\\s+)?revisions?\\b`, "i"),
    value: (m) => `${/unlimited/i.test(m[1]) ? "Unlimited" : toN(m[1])} revision${toN(m[1]) === 1 ? "" : "s"}`,
  },
  {
    key: "revisions",
    re: new RegExp(`\\b(${NUM})\\s+(?:rounds?|changes|edits)\\b`, "i"),
    value: (m) => `${toN(m[1])} revision${toN(m[1]) === 1 ? "" : "s"}`,
  },
];

/* ---------- vague modifiers (English + Hinglish) ---------- */
export interface Vague { key: string; res: RegExp[]; why: string[]; ask: (q: string) => string; casual: (q: string) => string }
export const VAGUE: Vague[] = [
  {
    key: "look",
    res: [
      /\b(?:ekdum\s+)?(?:modern|sleek|clean|premium|professional|stylish|attractive|beautiful|fancy|trendy|classy|elegant|stunning|mast|badiya|badhiya|jhakaas|zabardast|sundar|accha|achha)(?:\s+look)?\b/i,
      /\bkuch\s+(?:simple|basic|clean|cool|nice|decent|modern|stylish|premium|minimal|sundar|accha|achha|badhiya|hatke|alag)(?:\s+sa)?\b/i,
      /\b(?:simple|basic|clean|cool|nice|decent|minimal)\s+sa\b/i,
    ],
    why: ["Specific"],
    ask: (q) => `You mentioned "${q}". What does that look like to you? Please share 2 or 3 sites you like.`,
    casual: (q) => `What does "${q}" mean for you? Any 2 or 3 sites you like?`,
  },
  {
    key: "deadline",
    res: [/\b(?:jaldi(?:\s+se\s+jaldi)?(?:\s+chahiye)?|jald|quickly|quick|fast|asap|urgent(?:ly)?|immediately|turant|fatafat|soon|rush|kuch\s+din(?:\s+mein)?|thode\s+din|kabhi\s+bhi|abhi\s+chahiye)\b/i],
    why: ["Time-bound"],
    ask: (q) => `You mentioned "${q}". What is your target launch date?`,
    casual: (q) => `By "${q}", what date do you need it?`,
  },
  {
    key: "budget",
    res: [/\b(?:budget\s+(?:kam|low|tight|limited)(?:\s+hai)?|(?:low|tight|limited|small)\s+budget|kam\s+budget|cheap(?:ly)?|affordable|sasta|economical|cost[- ]effective|budget[- ]friendly|zyada\s+nahi|thoda\s+kam)\b/i],
    why: ["Specific", "Realistic"],
    ask: (q) => `You mentioned "${q}". What budget range do you have in mind?`,
    casual: (q) => `"${q}": what budget range are you thinking?`,
  },
  {
    key: "budget",
    // "Budget same hi rahega": same as an amount agreed earlier, which this brief does not have yet
    res: [/\b(?:budget\s+(?:will\s+)?(?:remain|stay|stays|remains|is)\s+(?:the\s+)?same|same\s+budget|budget\s+same(?:\s+hi)?(?:\s+rahega)?|budget\s+(?:as\s+before|unchanged))\b/i],
    why: ["Specific"],
    ask: (q) => `You said "${q}". What is the agreed budget amount, so it can be written into this brief?`,
    casual: (q) => `"${q}": what's the amount we agreed on?`,
  },
  {
    key: "pages",
    res: [/\b(?:big|large|huge|bahut\s+saare|lots\s+of|many|multiple|several|few|kuch)\s+pages?\b/i, /\b(?:simple|small|basic)\s+(?:site|website)\b/i],
    why: ["Measurable"],
    ask: (q) => `You mentioned "${q}". How many pages do you need, and which ones?`,
    casual: (q) => `"${q}": roughly how many pages?`,
  },
  {
    key: "features",
    res: [/\blike\s+[A-Z][\w.]*(?:\s+\d+)?/, /\b(?:user[- ]friendly|easy to use|all features|full[- ]featured|best features|advanced|smart|seo[- ]friendly|engaging|interactive)\b/i],
    why: ["Specific", "Measurable"],
    ask: (q) => `You mentioned "${q}". Which exact features should it include?`,
    casual: (q) => `For "${q}", which exact features do you need?`,
  },
];

/* ---------- hidden-decision triggers ---------- */
export interface Decision { k: string; label: string; ask: string; chips: string[]; resolve?: string }
export interface Trigger { re: RegExp; name: string; items: Decision[] }
const PAY: Decision = { k: "payment", label: "Payment gateway", ask: "Which payment gateway should we use (for example Razorpay or Stripe)?", chips: ["Razorpay", "Stripe", "PayPal", "Cash on delivery only"], resolve: "\\b(razorpay|stripe|paypal|paytm|phonepe|cashfree|payu|cod|cash on delivery)\\b" };
export const TRIGGERS: Trigger[] = [
  { re: /\b(online store|e-?commerce|webshop|shop online|sell (?:products|online))\b/i, name: "Online store", items: [PAY,
    { k: "shipping", label: "Shipping rules", ask: "How should shipping be calculated (flat rate, by weight, free above a limit)?", chips: ["Flat rate", "By weight", "Free above a limit", "No shipping"] },
    { k: "inventory", label: "Product and stock management", ask: "Who will add and manage products and stock?", chips: ["Client manages", "Builder manages"] }] },
  { re: /\b(?:payment gateways?|payment processing|accept(?:ing)? payments?|checkout|subscriptions?)\b/i, name: "Payments", items: [PAY, { k: "refunds", label: "Refunds and invoices", ask: "How should refunds and invoices be handled?", chips: [] }] },
  { re: /\b(log ?in|sign ?up|sign ?in|user accounts?|registration|authentication|members? area)\b/i, name: "User accounts", items: [
    { k: "auth", label: "Sign-in method", ask: "How should users sign in (email and password, Google, OTP)?", chips: ["Email and password", "Google", "OTP"] },
    { k: "roles", label: "User roles", ask: "Which user roles and permissions are needed?", chips: [] }] },
  { re: /\b(book(?:ing|ings)?|appointments?|reservations?)\b/i, name: "Booking", items: [
    { k: "calendar", label: "Calendar integration", ask: "Should bookings sync with a calendar (Google Calendar or other)?", chips: ["Google Calendar", "No calendar"] },
    { k: "cancel", label: "Cancellation rules", ask: "What are the cancellation and rescheduling rules?", chips: [] }] },
  { re: /\b(cms|admin panel|admin dashboard|content management)\b/i, name: "Content management", items: [
    { k: "editor", label: "Who updates content", ask: "Who will update content after launch, and how technical are they?", chips: ["Client", "Builder"] }] },
  { re: /\b(mobile app|android app|ios app)\b/i, name: "Mobile app", items: [
    { k: "platform", label: "Platforms", ask: "Which platforms are needed (Android, iOS, or both)?", chips: ["Android", "iOS", "Both"] },
    { k: "stores", label: "App store accounts", ask: "Who owns the Play Store and App Store developer accounts?", chips: ["Client", "Builder"] }] },
  { re: /\b(multi-?language|multilingual|bilingual|hindi and english|translations?)\b/i, name: "Multiple languages", items: [
    { k: "langs", label: "Languages", ask: "Which languages are needed?", chips: [] },
    { k: "translations", label: "Who provides translations", ask: "Who will provide the translated text?", chips: ["Client", "Builder"] }] },
];

/* ---------- feasibility ---------- */
export const COMPLEX = /\b(gta(?:\s*\d+)?|grand theft|game|3d|multiplayer|metaverse|social (?:network|media)|like\s+(?:Uber|Ola|Zomato|Swiggy|Amazon|Flipkart|Netflix|Instagram|Facebook|WhatsApp|YouTube|TikTok|Airbnb|Paytm|ChatGPT|Google))\b/i;

/* ---------- assumption firewall (quarantined suggestions) ---------- */
export const SUGGEST: Record<string, { field: string; text: string }[]> = {
  website: [
    { field: "pages", text: "Standard 5-page business site (Home, About, Services, Work, Contact)" },
    { field: "features", text: "Contact form that emails each enquiry to the client" },
    { field: "look", text: "Mobile-first responsive layout" },
    { field: "hosting", text: "Managed hosting with free SSL" },
    { field: "revisions", text: "2 rounds of revisions included" },
  ],
  "online store": [
    { field: "features", text: "Product catalogue with cart and checkout" },
    { field: "pages", text: "Home, Shop, Product, Cart, Checkout, Contact" },
    { field: "revisions", text: "2 rounds of revisions included" },
  ],
  app: [
    { field: "features", text: "MVP with sign-in and one core flow" },
    { field: "revisions", text: "2 rounds of revisions after the MVP" },
  ],
  logo: [
    { field: "features", text: "3 initial concepts, then refine one" },
    { field: "revisions", text: "2 rounds of revisions included" },
  ],
  default: [{ field: "revisions", text: "2 rounds of revisions included" }],
};
