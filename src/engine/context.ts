import { daysFrom, type Template } from "./lexicon";
import type { Hit, Session, Span } from "./types";

export type TaskKind = "video" | "social" | "web" | "design" | "art" | "writing" | "photography" | "marketing" | "audio" | "general";

/** Hand-made or commissioned artwork: paintings, murals, portraits of someone, sculptures. */
export const ART_RE = /\b(?:paintings?|murals?|canvas(?:es)?|sculptures?|caricatures?|(?:oil|acrylic|watercolou?r|family|pet|wedding|couple)\s+portraits?|portraits?\s+of\b)|\bpaint\s+(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s/i;

export interface TaskPlan {
  kind: TaskKind;
  coreKeys: string[];
  overrides: Record<string, Partial<Template>>;
  additions: Template[];
}

const MONTH = "january|february|march|april|may|june|july|august|september|october|november|december";
const WEEKDAY = "monday|tuesday|wednesday|thursday|friday|saturday|sunday";
const CLOCK_VALUE = `(?:at\\s+)?(?:[01]?\\d|2[0-3])(?::[0-5]\\d)?\\s*(?:a\\.?m\\.?|p\\.?m\\.?|o['’]?clock)`;
const DATE_VALUE = `tomorrow|today|tonight|eod|end of (?:the )?(?:month|week|day|${MONTH})|(?:next|this|coming)\\s+(?:week|month|weekend|${WEEKDAY})|(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|a)\\s*(?:hours?|days?|weeks?|months?|fortnight)|(?:${MONTH})\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTH})(?:,?\\s+\\d{4})?|${WEEKDAY}|${CLOCK_VALUE}`;
const DATE_SUFFIX = `(?:today|tomorrow|tonight|${WEEKDAY}|(?:${MONTH})\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?)`;
const DATE_RE = new RegExp(`\\b(?:(?:by|before|on|within|in|till|until|due(?: on)?|from|starting(?: on| from)?|start(?:ing)? from)\\s+)?(?:the\\s+)?(?:${DATE_VALUE})(?:\\s+${CLOCK_VALUE})?(?:\\s+${DATE_SUFFIX})?\\b`, "gi");
const COMPLETION = /\b(?:finish|complete|deliver|delivery|launch|go live|publish|ready|deadline|due|need it|need this|target date)\b/i;
const START = /\b(?:start|starting|begin|beginning|kick\s*off|commence)\b/i;
const ASSET_HANDOFF = /\b(?:send|share|provide|supply|email|upload|give)\b[^.!?;]{0,100}\b(?:logo|brand|reference|asset|file|footage|photo|image|content|material|source)\b/i;
const DURATION_CUE = /\b(?:run|last|continue|duration|for)\s*$/i;

export function hasDatePhrase(text: string): boolean {
  return new RegExp(DATE_RE.source, "i").test(text);
}

export function deadlineFromContext(text: string, msgId: string): Hit | undefined {
  const datePattern = new RegExp(DATE_RE.source, "gi");
  const candidates: { hit: Hit; score: number }[] = [];
  for (const match of text.matchAll(datePattern)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const leftBoundary = Math.max(text.lastIndexOf(".", start - 1), text.lastIndexOf("!", start - 1), text.lastIndexOf("?", start - 1), text.lastIndexOf(";", start - 1), text.lastIndexOf(",", start - 1), text.lastIndexOf("\n", start - 1)) + 1;
    const rightCandidates = [".", "!", "?", ";", ",", "\n"].map((separator) => text.indexOf(separator, end)).filter((position) => position >= 0);
    const rightBoundary = rightCandidates.length ? Math.min(...rightCandidates) : text.length;
    const clauseBefore = text.slice(leftBoundary, start);
    const clause = text.slice(leftBoundary, rightBoundary);
    const completion = COMPLETION.test(clauseBefore) || (COMPLETION.test(clause) && !ASSET_HANDOFF.test(clause));
    const startDate = (START.test(clauseBefore) || /^(?:from|starting(?: on| from)?|start(?:ing)? from)\b/i.test(match[0].trim())) && !completion;
    const recurringDay = /\b(?:every|each)\s*$/i.test(clauseBefore) && /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(match[0]);
    const duration = DURATION_CUE.test(clauseBefore) && /\b(?:hours?|days?|weeks?|months?)\b/i.test(match[0]);
    if (startDate || recurringDay || duration || (ASSET_HANDOFF.test(clause) && !completion)) continue;

    const explicitPrefix = /^(?:by|before|due|until|till)\b/i.test(match[0].trim());
    const deadlineLanguage = /\b(?:deadline|due date|launch date|target date|need it|need this)\b/i.test(clauseBefore);
    const score = completion ? 5 : deadlineLanguage ? 4 : explicitPrefix ? 3 : 1;
    const value = match[0].trim();
    candidates.push({ score, hit: { value, quote: value, span: { msgId, start, end }, meta: { days: daysFrom(value) } } });
  }
  return candidates.sort((a, b) => b.score - a.score)[0]?.hit;
}

const VIDEO_FIELDS: Template[] = [
  { key: "video_length", label: "Video length", ask: "How long should each reel or video be?", casual: "How long should each video be?", priority: 2, chips: ["15 seconds", "30 seconds", "60 seconds", "Custom length"] },
  { key: "aspect_ratio", label: "Platform and format", ask: "Which platform and aspect ratio should the edit be delivered for?", casual: "Which platform or format do you need?", priority: 3, chips: ["Instagram Reel (9:16)", "TikTok (9:16)", "YouTube Shorts (9:16)", "Multiple formats"] },
  { key: "visual_style", label: "Visual treatment", ask: "What visual treatment should the edit use (for example clean cuts, kinetic text, gradients, or brand colours)?", casual: "What style should the edit have? Any gradients or brand colours?", priority: 4, chips: ["Clean cuts", "Kinetic text", "Gradient overlays", "Match brand colours"] },
  { key: "captions", label: "Captions", ask: "Should captions or subtitles be included, and should they be burned into the video?", casual: "Do you want subtitles on the video?", priority: 5, chips: ["Burned-in captions", "Subtitle file", "No captions"] },
  { key: "audio", label: "Audio", ask: "Should the edit use music, voiceover, original audio, or a mix?", casual: "What should we do for music or voiceover?", priority: 6, chips: ["Music", "Voiceover", "Original audio", "No added audio"] },
  { key: "source_media", label: "Footage and assets", ask: "Which footage and source assets should be used for the edit?", casual: "Which footage and assets should I use?", priority: 7, chips: ["Client supplies footage", "Use supplied brand assets", "Assets to be confirmed"] },
  { key: "edit_quantity", label: "Edit quantity", ask: "How many videos or reels need editing, and how often?", casual: "How many reels, and how often?", priority: 8, chips: ["One video", "Weekly batch", "Monthly batch"] },
  { key: "edit_details", label: "Edit requirements", ask: "Which edits or effects are essential for the finished video?", casual: "What edits or effects are must-haves?", priority: 9, chips: ["Trim and pacing", "On-screen text", "Transitions", "Colour treatment"] },
];

const SOCIAL_FIELDS: Template[] = [
  { key: "content_volume", label: "Content volume", ask: "How many posts, reels, or stories should be created, and how often?", casual: "How many posts or reels do you need each week or month?", priority: 2, chips: ["Weekly", "Monthly", "One-time batch"] },
  { key: "channels", label: "Platforms", ask: "Which social platforms should this content be prepared for?", casual: "Which platforms should we post for?", priority: 3, chips: ["Instagram", "TikTok", "YouTube", "Multiple platforms"] },
  { key: "brand_voice", label: "Voice and style", ask: "What tone and visual style should the content use?", casual: "What should the content sound and look like?", priority: 4, chips: ["Playful", "Informative", "Premium", "Match existing brand"] },
  { key: "approval", label: "Review and approval", ask: "How should drafts be reviewed and approved before publishing?", casual: "How do you want to review posts before they go live?", priority: 5, chips: ["Approve each post", "Approve a monthly calendar", "No review needed"] },
  { key: "posting_cadence", label: "Posting cadence", ask: "Which days and cadence should the content follow?", casual: "Which days should posts go out?", priority: 6, chips: ["Weekly", "Weekdays", "Custom schedule"] },
];

const DESIGN_FIELDS: Template[] = [
  { key: "dimensions", label: "Dimensions and format", ask: "What dimensions and final file format do you need?", casual: "What size and file format do you need?", priority: 2, chips: ["Social post", "Story / reel", "Print", "Web"] },
  { key: "visual_style", label: "Visual treatment", ask: "What visual style, colour treatment, or references should guide the design?", casual: "What style or colours should I use?", priority: 3, chips: ["Minimal", "Bold", "Gradient", "Match reference"] },
  { key: "brand_assets", label: "Brand assets", ask: "Which existing brand assets should be included?", casual: "Any existing logo, fonts, or brand assets to use?", priority: 4, chips: ["Logo", "Brand colours", "Fonts", "No existing assets"] },
  { key: "copy", label: "Copy and text", ask: "What exact text should appear in the design, and who will provide it?", casual: "What text should go on it?", priority: 5, chips: ["Copy supplied", "Copy needed"] },
];

const LOGO_FIELDS: Template[] = [
  { key: "visual_style", label: "Visual treatment", ask: "What style should the logo or brand identity use? Any references?", casual: "What style should the logo have? Any references?", priority: 2, chips: ["Minimal", "Bold", "Wordmark", "Icon plus wordmark"] },
  { key: "concept_count", label: "Initial concepts", ask: "How many initial concepts should be presented?", casual: "How many first concepts do you need?", priority: 3, chips: ["1 concept", "3 concepts", "5 concepts"] },
  { key: "concept_owner", label: "Concept development", ask: "Who will develop the initial visual concepts?", casual: "Who is creating the first concepts?", priority: 4, chips: ["Designer", "Client", "Collaboratively"] },
  { key: "final_files", label: "Final files", ask: "Which editable and export file formats do you need?", casual: "Which final file formats do you need?", priority: 5, chips: ["SVG", "AI", "PDF", "PNG"] },
  { key: "brand_inputs", label: "Brand inputs", ask: "What brand name, product details, or references should guide the design?", casual: "What brand name, product details, or references should I use?", priority: 6, chips: ["Client provides name and product details", "Need naming too"] },
];

const BRAND_FIELDS: Template[] = [
  { key: "brand_palette", label: "Brand colour palette", ask: "Which specific colours should make up the brand palette?", casual: "Which colours should the brand use?", priority: 6, chips: ["Use existing brand colours", "Choose a new palette", "Client will provide palette"] },
  { key: "typography", label: "Typography", ask: "What typography direction should the brand use (for example modern sans serif, editorial serif, or rounded)?", casual: "What kind of fonts fit the brand?", priority: 7, chips: ["Modern sans serif", "Editorial serif", "Rounded", "Use existing fonts"] },
  { key: "packaging", label: "Packaging design", ask: "Which products and packaging formats need design, and what are their dimensions?", casual: "Which packages need design, and what sizes?", priority: 8, chips: ["Product label", "Box", "Jar or bottle", "Multiple formats"] },
  { key: "template_count", label: "Template count", ask: "How many Instagram templates do you need?", casual: "How many Instagram templates do you need?", priority: 9, chips: ["3 templates", "5 templates", "10 templates"] },
  { key: "template_formats", label: "Template types", ask: "Which template types and formats do you need (feed posts, stories, or reels covers)?", casual: "What kinds of templates do you need?", priority: 10, chips: ["Feed posts", "Stories", "Both", "Reels covers"] },
];

const BRAND_UNCLEAR: { key: string; re: RegExp; ask: string; casual: string }[] = [
  { key: "brand_palette", re: /\bbrand\s+colou?r\s+palette\b/i, ask: "You mentioned a brand colour palette. Which specific colours should it use?", casual: "Which exact colours should the brand use?" },
  { key: "typography", re: /\btypography\s+guidelines?\b/i, ask: "You mentioned typography guidelines. What font style should they specify?", casual: "What font style should the guidelines set?" },
  { key: "packaging", re: /\b(?:product\s+)?packaging\s+design\b/i, ask: "You mentioned packaging design. Which packaging formats and sizes are in scope?", casual: "Which package types and sizes need design?" },
];

const WRITING_FIELDS: Template[] = [
  { key: "word_count", label: "Length", ask: "What word count or reading length should the piece target?", casual: "How long should it be?", priority: 2, chips: ["500 words", "1,000 words", "1,500 words", "Flexible"] },
  { key: "target_audience", label: "Audience", ask: "Who is the intended reader or audience?", casual: "Who are we writing this for?", priority: 3, chips: ["General audience", "Customers", "Industry specialists"] },
  { key: "tone", label: "Tone", ask: "What tone should the writing use?", casual: "What should the tone sound like?", priority: 4, chips: ["Conversational", "Formal", "Persuasive", "Informative"] },
  { key: "source_material", label: "Source material", ask: "What notes, research, or source material should the writer use?", casual: "What notes or sources should I work from?", priority: 5, chips: ["Client supplies notes", "Research required"] },
  { key: "writing_format", label: "Output format", ask: "What format should the final copy be delivered in?", casual: "What file format do you need?", priority: 6, chips: ["Google Doc", "Word document", "Markdown", "CMS-ready copy"] },
];

/* Asks match the feasibility engine's artwork questions word for word, so Clarify never asks the same thing twice. */
const ART_FIELDS: Template[] = [
  { key: "art_size", label: "Size and level of detail", ask: "What size and level of detail are expected for each piece?", casual: "What size should each piece be, and how detailed?", priority: 2, chips: ["A4", "A3", "24 x 36 in", "Wall size"] },
  { key: "art_finish", label: "Finish", ask: "Are these quick sketches or fully finished pieces?", casual: "Quick sketches or fully finished pieces?", priority: 2.1, chips: ["Quick sketches", "Fully finished"] },
  { key: "art_medium", label: "Medium", ask: "Which medium should be used (for example acrylic, oil, watercolour or digital)?", casual: "Which medium: acrylic, oil, watercolour or digital?", priority: 3, chips: ["Acrylic", "Oil", "Watercolour", "Digital"] },
  { key: "art_subject", label: "Subject and references", ask: "What should each piece show, and do you have reference photos?", casual: "What should each piece show? Any reference photos?", priority: 4, chips: ["Reference photos supplied", "Artist's choice"] },
  { key: "art_delivery", label: "Delivery", ask: "Do you need framing, shipping, or a digital scan of the finished pieces?", casual: "Framing, shipping or a digital scan?", priority: 5, chips: ["Framed", "Shipped", "Collect in person", "Digital scan"] },
];

const PHOTO_FIELDS: Template[] = [
  { key: "shoot_subject", label: "Shoot subject", ask: "Which products, people, or scenes need to be photographed?", casual: "What are we photographing?", priority: 2, chips: ["Products", "People", "Event", "Food"] },
  { key: "shoot_date", label: "Shoot date", ask: "What date should the photography session take place?", casual: "When should the shoot happen?", priority: 3, chips: ["Next week", "Weekend", "Date to be confirmed"] },
  { key: "shot_count", label: "Shot count", ask: "How many final edited photographs do you need?", casual: "How many finished photos do you need?", priority: 3, chips: ["5 images", "10 images", "20 images", "To be decided"] },
  { key: "photo_style", label: "Photo style", ask: "What background, lighting, or visual style should the photographs use?", casual: "What look or background do you want?", priority: 4, chips: ["White background", "Lifestyle", "Studio", "Natural light"] },
  { key: "shoot_location", label: "Shoot location", ask: "Where will the shoot take place, and who is arranging the location?", casual: "Where should the shoot happen?", priority: 5, chips: ["Client location", "Studio", "Outdoor location"] },
  { key: "photo_delivery", label: "Photo delivery", ask: "Which file formats, sizes, and usage rights should be included?", casual: "What formats and usage rights do you need?", priority: 6, chips: ["High-resolution JPEG", "Web-optimized JPEG", "Commercial use"] },
];

const MARKETING_FIELDS: Template[] = [
  { key: "campaign_goal", label: "Campaign goal", ask: "What should this campaign achieve?", casual: "What is the main goal?", priority: 2, chips: ["Awareness", "Leads", "Sales", "Event sign-ups"] },
  { key: "campaign_start", label: "Campaign start", ask: "When should the campaign begin?", casual: "When should the campaign start?", priority: 3, chips: ["Next week", "Start of month", "Date to be confirmed"] },
  { key: "target_audience", label: "Audience", ask: "Who should the campaign reach, and where are they located?", casual: "Who are we trying to reach?", priority: 3, chips: ["Local customers", "Existing customers", "New audience"] },
  { key: "channels", label: "Channels", ask: "Which channels should the campaign use?", casual: "Where should this run?", priority: 4, chips: ["Instagram", "Google Search", "Email", "Multiple channels"] },
  { key: "creative_count", label: "Creative assets", ask: "How many campaign copy or creative variations are needed?", casual: "How many ad versions do you need?", priority: 5, chips: ["1 version", "3 versions", "A/B test"] },
  { key: "campaign_length", label: "Campaign duration", ask: "How long should the campaign run?", casual: "How long should it run?", priority: 6, chips: ["1 week", "2 weeks", "1 month"] },
];

const AUDIO_FIELDS: Template[] = [
  { key: "audio_length", label: "Recording length", ask: "How long is the source recording or final audio?", casual: "How long is the audio?", priority: 2, chips: ["Under 15 minutes", "15 to 30 minutes", "30 to 60 minutes", "Over 60 minutes"] },
  { key: "audio_treatment", label: "Audio treatment", ask: "Which cleanup or sound treatment should be applied?", casual: "What audio cleanup do you need?", priority: 3, chips: ["Remove pauses", "Noise reduction", "Leveling", "Mix and master"] },
  { key: "audio_music", label: "Music and effects", ask: "Should intro music, outro music, or sound effects be added?", casual: "Should I add music or sound effects?", priority: 4, chips: ["Intro music", "Outro music", "Sound effects", "No added music"] },
  { key: "audio_delivery", label: "Final audio files", ask: "Which final audio formats and quality settings do you need?", casual: "Which final audio formats do you need?", priority: 5, chips: ["MP3", "WAV", "Both"] },
];

const MONTHLY_FEE: Template = {
  key: "monthly_fee", label: "Monthly fee", ask: "Is the monthly fee fixed, and what work does it cover?", casual: "What does the monthly fee include?", priority: 9, chips: [],
};

const VIDEO_OVERRIDES: Record<string, Partial<Template>> = {
  deliverable: { label: "What to edit", ask: "Which video or reel needs editing, and what should the finished cut achieve?", casual: "Which video are we editing, and what should the final cut do?", chips: ["Instagram Reel", "TikTok", "YouTube Short", "Promo video"] },
  deadline: { ask: "When do you need the first edited video delivered?", casual: "When do you need the first edit?" },
  features: { label: "Edit requirements", ask: "Which edits or effects are essential for the finished video?", casual: "What edits or effects are must-haves?" },
};

const SOCIAL_OVERRIDES: Record<string, Partial<Template>> = {
  deliverable: { label: "Content work", ask: "What content should be created or managed for the business?", casual: "What kind of content do you need help with?" },
  deadline: { ask: "When should the first content batch or calendar be ready?", casual: "When do you need the first batch?" },
  features: { label: "Content scope", ask: "Which content tasks are included (planning, writing, design, editing, or publishing)?", casual: "Do you need planning, writing, editing, posting, or all of these?" },
};

const hasExplicitDueDate = (text: string) => /\b(?:finish|complete|deliver(?:y)?|ready|due(?: date)?|deadline|publish|go live|write|submit)\b[^.!?;,\n]{0,60}\b(?:by|before|on|within|no later than)\b/i.test(text);

export function taskPlan(text: string): TaskPlan {
  // "the budget falls short" is not a YouTube Short
  const video = /\b(?:reels?|videos?|clips?|shorts?|footage|montage|video editing|video edit)\b/i.test(text.replace(/\b(?:falls?|fell|falling|runs?|ran|running|comes?|came|coming)\s+short\b/gi, ""));
  const social = /\b(?:instagram|tiktok|social media|posts?\s+(?:per|every|a)\s+(?:week|month)|content calendar)\b/i.test(text);
  const hasProjectBudget = /\b(?:budget|spend|pay|cost|fee|charge)\b/i.test(text) || (/[₹$€£]/.test(text) && !/\bmonthly\s+(?:payment|fee|retainer)\b/i.test(text));
  const asksForWebsite = /\b(?:website|web site|landing page|online store|e-?commerce|web app|mobile app|portfolio website)\b/i.test(text)
    && !/\b(?:website|web site)\s+(?:copy|copywriting|content|text|writing)\b/i.test(text);
  const withBudget = (keys: string[]) => [
    ...keys,
    ...(asksForWebsite && !keys.includes("pages") ? ["pages"] : []),
    ...(hasProjectBudget ? ["budget"] : []),
  ];
  if (video) return {
    kind: "video",
    coreKeys: withBudget(["deliverable", "deadline", "features"]),
    overrides: social ? { ...VIDEO_OVERRIDES, deliverable: SOCIAL_OVERRIDES.deliverable, features: SOCIAL_OVERRIDES.features } : VIDEO_OVERRIDES,
    additions: [...VIDEO_FIELDS, ...(social ? SOCIAL_FIELDS : []), ...(social && /\bmonthly\s+(?:payment|fee|retainer)\b/i.test(text) ? [MONTHLY_FEE] : [])],
  };
  if (/\b(?:digital\s+)?(?:illustrations?|drawings?|artworks?|character\s+design|character\s+illustrations?)\b/i.test(text)) {
    const additions = [DESIGN_FIELDS[0], DESIGN_FIELDS[1], DESIGN_FIELDS[2]];
    if (/\b(?:copy|text|wording|caption|story)\b/i.test(text)) additions.push(DESIGN_FIELDS[3]);
    return {
      kind: "design",
      coreKeys: withBudget(["deliverable", "deadline", "theme", "revisions"]),
      overrides: { deliverable: { label: "What to build", ask: "How many illustrations or drawings are needed, and what should each set depict?", casual: "How many illustrations do you need, and what should they show?", chips: ["15 digital illustrations", "Book illustrations", "Character illustrations"] } },
      additions,
    };
  }
  if (ART_RE.test(text)) {
    return {
      kind: "art",
      coreKeys: withBudget(["deliverable", "deadline"]),
      overrides: {
        deliverable: { ask: "What artwork do you need, and how many pieces?", casual: "What artwork do you need, and how many pieces?", chips: ["1 painting", "A set of paintings", "Portrait", "Mural"] },
        deadline: { ask: "When do you need the finished pieces?", casual: "When do you need them finished?", chips: ["Within 1 week", "Within 2 weeks", "End of month", "Specific date"] },
      },
      additions: ART_FIELDS,
    };
  }
  if (/\b(?:logo|brand identity|branding|brand colou?r palette|typography guidelines?|packaging design|Instagram templates?)\b/i.test(text)) {
    const additions: Template[] = [];
    if (/\blogos?\b/i.test(text)) additions.push(...LOGO_FIELDS);
    else additions.push(DESIGN_FIELDS[1]);
    if (/\b(?:brand\s+colou?r\s+palette|colou?r\s+palette|brand\s+colou?rs?)\b/i.test(text)) additions.push(BRAND_FIELDS[0]);
    if (/\btypography\b/i.test(text)) additions.push(BRAND_FIELDS[1]);
    if (/\bpackaging\s+design\b/i.test(text)) additions.push(BRAND_FIELDS[2]);
    if (/\bInstagram\s+templates?\b/i.test(text)) additions.push(BRAND_FIELDS[3], BRAND_FIELDS[4]);
    return { kind: "design", coreKeys: withBudget(["deliverable", "deadline", "revisions"]), overrides: {}, additions };
  }
  if (/\b(?:campaign|marketing|ad campaign|paid ads?|ad creatives?|seo|email marketing|lead generation)\b/i.test(text)) {
    return { kind: "marketing", coreKeys: withBudget(["deliverable", ...(hasExplicitDueDate(text) ? ["deadline"] : [])]), overrides: { deliverable: { label: "Marketing work", ask: "What campaign or marketing work should be delivered?", casual: "What marketing work do you need?" } }, additions: MARKETING_FIELDS };
  }
  if (/\b(?:photoshoot|photography|photographer|product photos?|portrait session|event photos?)\b/i.test(text)) {
    return { kind: "photography", coreKeys: withBudget(["deliverable", ...(hasExplicitDueDate(text) ? ["deadline"] : [])]), overrides: { deliverable: { label: "Photo assignment", ask: "What products, people, or scenes need to be photographed?", casual: "What are we photographing?" } }, additions: PHOTO_FIELDS };
  }
  if (/\b(?:podcast|voiceover|voice-over|audio editing|audio edit|mix(?:ing)? and master(?:ing)?|sound design)\b/i.test(text)) {
    return { kind: "audio", coreKeys: withBudget(["deliverable", "deadline"]), overrides: { deliverable: { label: "Audio work", ask: "What audio work should be delivered?", casual: "What do you need done with the audio?" } }, additions: AUDIO_FIELDS };
  }
  if (/\b(?:copywriting|write|writing|blog post|article|newsletter|case study|product description|website copy|script|resume|grant proposal)\b/i.test(text)) {
    return { kind: "writing", coreKeys: withBudget(["deliverable", "deadline"]), overrides: { deliverable: { label: "Writing deliverable", ask: "What should be written, and what is the intended outcome?", casual: "What do you need written?" } }, additions: WRITING_FIELDS };
  }
  if (social) return { kind: "social", coreKeys: withBudget(["deliverable", "deadline", "features"]), overrides: SOCIAL_OVERRIDES, additions: /\bmonthly\s+(?:payment|fee|retainer)\b/i.test(text) ? [...SOCIAL_FIELDS, MONTHLY_FEE] : SOCIAL_FIELDS };
  if (/\b(?:website|web site|landing page|online store|e-?commerce|web app|mobile app|app|dashboard|portal)\b/i.test(text)) {
    const keys = withBudget(["deliverable", "deadline", "pages", "features", "look", "theme", "revisions"]);
    if (/\b(?:copy|text|content(?!\s+management)|written content|product descriptions?)\b/i.test(text)) keys.push("copy");
    if (/\b(?:images?|photos?|photography|product shots?)\b/i.test(text)) keys.push("images");
    if (/\b(?:logo|brand kit|branding)\b/i.test(text)) keys.push("logo");
    if (/\b(?:domain|web address)\b/i.test(text)) keys.push("domain");
    if (/\b(?:hosting|server|deploy|deployment)\b/i.test(text)) keys.push("hosting");
    return { kind: "web", coreKeys: keys, overrides: {}, additions: [] };
  }
  if (/\b(?:logo|brand identity|branding|visual identity)\b/i.test(text)) {
    return { kind: "design", coreKeys: withBudget(["deliverable", "deadline", "theme"]), overrides: {}, additions: LOGO_FIELDS };
  }
  if (/\b(?:design|poster|flyer|graphic|thumbnail|banner|packaging)\b/i.test(text)) {
    const additions = [DESIGN_FIELDS[0], DESIGN_FIELDS[1]];
    if (/\b(?:brand|logo|font|identity)\b/i.test(text)) additions.push(DESIGN_FIELDS[2]);
    if (/\b(?:copy|text|wording|headline|caption)\b/i.test(text)) additions.push(DESIGN_FIELDS[3]);
    return { kind: "design", coreKeys: withBudget(["deliverable", "deadline", "theme", "revisions"]), overrides: {}, additions };
  }
  return { kind: "general", coreKeys: withBudget(["deliverable", "deadline", "features"]), overrides: {}, additions: [] };
}

export interface ContextAmbiguity { key: string; quote: string; span: Span; ask: string; casual: string }

export function findContextAmbiguities(text: string, msgId: string, plan: TaskPlan): ContextAmbiguity[] {
  if (plan.kind !== "design") return [];
  return BRAND_UNCLEAR.flatMap((item) => {
    if (!plan.additions.some((field) => field.key === item.key)) return [];
    const match = text.match(item.re);
    if (!match) return [];
    const start = match.index ?? 0;
    return [{ key: item.key, quote: match[0], span: { msgId, start, end: start + match[0].length }, ask: item.ask, casual: item.casual }];
  });
}

export function contextHits(text: string, msgId: string, plan: TaskPlan): Record<string, Hit> {
  const out: Record<string, Hit> = {};
  const hit = (key: string, re: RegExp, value: (m: RegExpMatchArray) => string = (m) => m[0].trim()) => {
    const m = text.match(re);
    if (m) out[key] = { value: value(m), quote: m[0].trim(), span: { msgId, start: m.index ?? 0, end: (m.index ?? 0) + m[0].length } as Span };
  };
  if (plan.kind === "video") {
    hit("deliverable", /\b(?:manage|handle|run)\s+(?:my\s+)?(?:Instagram|TikTok|YouTube|Facebook|LinkedIn|social media)\b/i, () => "Social media management");
    if (!out.deliverable) hit("deliverable", /\b(?:edit|editing)\b[^.!?\n]{0,40}\b(?:reels?|videos?|clips?|shorts?)\b/i, () => "Video editing");
    hit("video_length", /\b\d{1,3}\s*(?:seconds?|secs?|s)\b/i);
    hit("aspect_ratio", /\b(?:9\s*:\s*16|16\s*:\s*9|vertical|portrait|landscape|square)\b/i);
    hit("visual_style", /\b(?:gradient(?:s)?(?:\s+(?:overlay|overlays|background|text))?|cinematic|minimal|bold|colourful|colorful|clean cuts|kinetic text)\b/i);
    hit("captions", /\b(?:(?:with|includ(?:e|es|ed|ing)|need|want|without|no)\s+(?:burned[- ]in\s+)?(?:captions?|subtitles?)|(?:captions?|subtitles?)\s+(?:included|required|optional))\b/i);
    hit("audio", /\b(?:voiceover|voice-over|music|original audio|sound effects?)\b/i);
    hit("edit_quantity", /\b\d+\s+(?:reels?|videos?|clips?|shorts?)\b/i);
    hit("edit_details", /\b(?:edit|trim|cut)\b[^.!?\n]{0,40}\b(?:them|videos?|reels?|clips?|shorts?)\b/i);
    hit("source_media", /\b(?:i|we)(?:'ll|\s+(?:will|can))\s+(?:send|share|provide|upload)\b[^.!?\n]{0,50}\b(?:footage|videos?|clips?|photos?|images?|assets)\b/i, () => "Client");
    hit("source_media", /\b(?:you|your team)\s+(?:will|can)\s+(?:source|shoot|record|create|provide)\b[^.!?\n]{0,50}\b(?:footage|videos?|clips?|photos?|images?)\b/i, () => "Builder");
    hit("channels", /\b(?:Instagram|TikTok|YouTube|Facebook|LinkedIn)\b/i);
    hit("content_volume", /\b\d+\s+(?:posts?|stories|reels?)\b(?:[^.!?\n]{0,30}\b(?:weekly|monthly|per week|per month|every week|every month)\b)?/i);
    hit("posting_cadence", /\b(?:please\s+)?(?:share|send|provide)\s+(?:the\s+)?content calendar\b[^.!?\n]{0,30}\b(?:every|each)\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|weekday|weekend)\b/i, (m) => `Content calendar: ${m[0].match(/(?:every|each)\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|weekday|weekend)/i)?.[0] ?? m[0]}`);
    if (!out.posting_cadence) hit("posting_cadence", /\b(?:every|each)\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|weekday|weekend)\b/i, (m) => `Every ${m[0].replace(/^(?:every|each)\s+/i, "")}`);
  } else if (plan.kind === "design") {
    hit("dimensions", /\b(?:\d{2,4}\s*[x×]\s*\d{2,4}|A[0-6]|square|portrait|landscape|9\s*:\s*16|16\s*:\s*9)\b/i);
    hit(
      "visual_style",
      /\bshould\s+(?:look|appear|remain|stay)\s+(?:consistent|cohesive|uniform)(?:\s+(?:throughout|across)\s+(?:the\s+)?[^.!?,;\n]{1,80})?\b/i,
      (m) => m[0].trim().replace(/^should\s+/i, "").replace(/^look\b/i, "Look").replace(/^appear\b/i, "Appear").replace(/^remain\b/i, "Remain").replace(/^stay\b/i, "Stay"),
    );
    if (!out.visual_style) hit(
      "visual_style",
      /\b(?:the\s+)?(?:illustrations?|drawings?|artworks?|characters?|style)\b[^.!?\n]{0,100}\b(?:consistent|cohesive|uniform|matching|throughout)\b[^.!?\n]{0,100}/i,
    );
    if (!out.visual_style) hit("visual_style", /\b(?:gradient(?:s)?|minimal|bold|cinematic|playful|premium|clean|colourful|colorful)\b/i);
    hit("concept_count", /\b(\d+|one|two|three|four|five|six)\s+(?:initial\s+)?(?:logo\s+)?concepts?\b/i, (m) => `${({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 } as Record<string, number>)[m[1].toLowerCase()] ?? m[1]} initial concepts`);
    hit("concept_owner", /\byou(?:'ll|\s+will|\s+need to)\s+(?:need to\s+)?create\s+(?:the\s+)?visual concepts?\s+yourself\b/i, () => "Builder");
    hit("final_files", /\b(?:editable\s+formats?|editable\s+files?|(?:final\s+)?(?:editable\s+)?(?:vector|SVG|AI|EPS|PDF|PNG|JPEG|JPG|PSD|INDD)(?:\s+file)?s?)\b/i, (m) => m[0].trim());
    hit("brand_inputs", /\b(?:i|we)(?:'ll|\s+will|\s+can)\s+(?:send|share|provide|supply)\s+(?:you\s+)?(?:the\s+)?(?:brand name(?:\s+and\s+(?:product\s+)?details?)?|(?:brand name and )?product details|references?\s+and\s+brand name|brand references?)\b/i, () => "Client will provide brand name and product details");
    hit("typography", /\b(?:sans[- ]serif|serif|rounded|geometric|humanist|display typeface|font family|typeface:?)\b/i);
    hit("packaging", /\b(?:labels?|boxes?|cartons?|jars?|bottles?|tubes?|pouches?)\s+packaging\b|\bpackaging\s+(?:for|including)\s+(?:labels?|boxes?|cartons?|jars?|bottles?|tubes?|pouches?)\b/i);
    hit("template_count", /\b(\d+)\s+Instagram\s+templates?\b/i, (m) => `${m[1]} templates`);
  } else if (plan.kind === "art") {
    // "5 paintings", "3 large oil portraits", "a mural": the client's own wording, with the number normalised
    hit(
      "deliverable",
      /\b(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty)\s+((?:(?!(?:in|within|by|for|of|on|to|and|at|before|under)\b)[a-z-]+\s+){0,2}?)(paintings?|murals?|canvas(?:es)?|sculptures?|caricatures?|portraits?)\b(?!\s+(?:photo\w*|session|mode|orientation|format|shots?))/i,
      (m) => {
        const n = /^\d+$/.test(m[1]) ? +m[1] : ({ a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, twenty: 20 } as Record<string, number>)[m[1].toLowerCase()];
        const phrase = `${m[2]}${m[3]}`.replace(/\s+/g, " ").trim().toLowerCase();
        const v = `${n} ${n === 1 ? phrase.replace(/(?:es|s)$/, (x) => (/canvases$|sketches$/.test(phrase) ? "" : x === "es" ? "e" : "")) : phrase}`;
        return v.charAt(0).toUpperCase() + v.slice(1);
      },
    );
    if (!out.deliverable) hit("deliverable", /\b(?:paintings?|murals?|sculptures?|caricatures?|(?:oil|acrylic|watercolou?r|family|pet|wedding|couple)\s+portraits?)\b/i, (m) => m[0].charAt(0).toUpperCase() + m[0].slice(1).toLowerCase());
    hit("art_medium", /\b(?:oil|acrylics?|watercolou?rs?|gouache|charcoal|pastels?|ink|pencil|spray paint|digital)\b(?=[^.!?\n]{0,30}\b(?:paint|painting|portrait|mural|canvas|piece|artwork|sketch)|\s+on\s+canvas)/i, (m) => m[0].trim().replace(/^\w/, (c) => c.toUpperCase()));
    hit("art_size", /\b\d+(?:\.\d+)?\s*(?:x|×|by)\s*\d+(?:\.\d+)?\s*(?:in(?:ches)?|cm|mm|ft|feet|")?|\bA[0-5]\b(?=\s*(?:size|paper|canvas|sheets?)?)|\b(?:life[- ]size|wall[- ]size(?:d)?)\b/i);
    hit("art_finish", /\b(?:quick|rough|loose|simple)\s+sketch(?:es)?\b|\b(?:fully finished|highly detailed|hyper-?realistic|photo-?realistic)\b/i);
    hit("art_subject", /\b(?:paintings?|portraits?|murals?|sketch(?:es)?|canvas(?:es)?)\s+of\s+[^.,;!?\n]{2,50}?(?=\s+(?:by|in|within|before|for|on|and|until|till|budget)\b|[.,;!?\n]|$)/i);
    hit("art_delivery", /\b(?:framed|framing|ship(?:ped|ping)?|courier(?:ed)?|deliver(?:ed)?\s+to\s+(?:my|our|the)\s+\w+|digital (?:scan|copy|copies)|scanned)\b/i);
  } else if (plan.kind === "social") {
    hit("deliverable", /\b(?:manage|handle|run)\s+(?:my\s+)?(?:Instagram|TikTok|YouTube|Facebook|LinkedIn|social media)\b/i, () => "Social media management");
    hit("channels", /\b(?:Instagram|TikTok|YouTube|Facebook|LinkedIn)\b/i);
    hit("content_volume", /\b\d+\s+(?:posts?|stories|reels?)\b(?:[^.!?\n]{0,20}\b(?:weekly|monthly|per week|per month|every week|every month)\b)?/i);
    hit("posting_cadence", /\b(?:please\s+)?(?:share|send|provide)\s+(?:the\s+)?content calendar\b[^.!?\n]{0,30}\b(?:every|each)\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|weekday|weekend)\b/i, (m) => `Content calendar: ${m[0].match(/(?:every|each)\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|weekday|weekend)/i)?.[0] ?? m[0]}`);
    if (!out.posting_cadence) hit("posting_cadence", /\b(?:every|each)\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|weekday|weekend)\b/i, (m) => `Every ${m[0].replace(/^(?:every|each)\s+/i, "")}`);
  } else if (plan.kind === "writing") {
    hit("word_count", /\b\d{1,3}(?:,\d{3})*\s*-?\s*words?\b/i, (m) => m[0].replace(/\s*-?\s*words?$/i, " words"));
    hit("target_audience", /\b(?:for|aimed at|written for|target(?:ed)? at)\s+(?:an?\s+)?(?:small\s+business(?:es)?|business owners|customers|parents|students|developers|founders|professionals|beginners|experts|[a-z][a-z -]{2,30})/i, (m) => m[0].replace(/^(?:for|aimed at|written for|target(?:ed)? at)\s+/i, "").trim());
    hit("tone", /\b(?:conversational|informal|formal|persuasive|informative|friendly|professional|authoritative|playful|empathetic)\s+(?:tone|style|voice)?\b/i, (m) => m[0].trim());
    hit("source_material", /\b(?:i|we)(?:'ll|\s+will|\s+can)\s+(?:send|share|provide|supply|upload)\b[^.!?\n]{0,50}\b(?:notes?|research|brief|source material|references?|interviews?)\b/i, () => "Client will provide source material");
    hit("writing_format", /\b(?:Google Docs?|Google Doc|Word document|DOCX?|Markdown|PDF|CMS-ready copy)\b/i);
  } else if (plan.kind === "photography") {
    hit("deliverable", /\b(?:product|food|event|portrait|headshot|wedding|property|real estate)\s+(?:photoshoot|photography|photographer)\b/i, () => "Product photography");
    hit("shoot_date", new RegExp(`\\b(?:photoshoot|photo shoot|shoot|session)\\b[^.!?\\n]{0,60}?\\b(${DATE_VALUE})\\b`, "i"), (m) => m[1]);
    hit("shoot_subject", /\b(?:product|food|event|portrait|headshot|wedding|property|real estate)\s+(?:photoshoot|photography|photographer|photos?)\b/i, (m) => m[0].trim());
    hit("shot_count", /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:(?:final|edited|retouched)\s+)?(?:photos?|images?|shots?)\b/i, (m) => `${m[1]} final edited images`);
    hit("photo_style", /\b(?:white|black|neutral|plain|studio|natural light|lifestyle)\s+(?:background|backdrop|lighting|style)?\b/i, (m) => m[0].trim());
    hit("shoot_location", /\b(?:at|inside|outside|in)\s+(?:the\s+)?(?:client'?s?\s+)?(?:studio|store|shop|office|venue|location|bakery|restaurant|home)\b/i, (m) => m[0].trim());
    hit("photo_delivery", /\b(?:high[- ]?res(?:olution)?\s+)?(?:JPEG|JPG|PNG|TIFF|RAW|web[- ]optimized|commercial use|full usage rights)(?:\s*(?:\+|and|,)?\s*(?:high[- ]?res(?:olution)?\s+)?(?:JPEG|JPG|PNG|TIFF|RAW|web[- ]optimized|commercial use|full usage rights))*\b/i, (m) => m[0].trim());
  } else if (plan.kind === "marketing") {
    hit("deliverable", /\b(?:Instagram|TikTok|YouTube|Facebook|LinkedIn|Google)?\s*(?:ad\s+)?campaign\b/i, (m) => m[0].trim());
    hit("campaign_start", new RegExp(`\\b(?:starting|starts?|beginning|from)\\s+(?:on\\s+)?(${DATE_VALUE})\\b`, "i"), (m) => m[1]);
    hit("campaign_goal", /\b(?:awareness|lead generation|leads|sales|sign-ups?|registrations?|launch|website traffic|app installs?)\b/i, (m) => m[0].trim());
    hit("target_audience", /\b(?:target(?:ing)?|reach)\s+(?:at\s+)?(?:local\s+)?[a-z][a-z -]{2,35}/i, (m) => m[0].replace(/^(?:target(?:ing)?|reach)\s+(?:at\s+)?/i, "").trim());
    hit("channels", /\b(?:Instagram|TikTok|YouTube|Facebook|LinkedIn|Google Ads?|Google Search|email|newsletter)\b/i);
    hit("creative_count", /\b\d+\s+(?:ad\s+)?(?:creatives?|variations?|versions?|ads?)\b/i);
    hit("campaign_length", /\b(?:one|two|three|four|five|six|\d+)\s+(?:days?|weeks?|months?)\b/i);
  } else if (plan.kind === "audio") {
    hit("deliverable", /\b(?:edit|editing|mix|master)\b[^.!?\n]{0,40}\b(?:podcast|recording|episode|voiceover|audio)\b/i, () => "Podcast editing");
    hit("audio_length", /\b\d+[- ]minute\s+(?:podcast|recording|episode)\b/i, (m) => `${m[0].match(/\d+/)?.[0]} minutes`);
    hit("audio_treatment", /\b(?:remove|edit out|clean up|reduce|level|mix|master)\b[^.!?\n]{0,45}\b(?:pauses?|silence|noise|filler words?|audio|levels?|recording)\b/i);
    hit("audio_music", /\b(?:intro music|outro music|background music|sound effects?)\b/i);
    hit("audio_delivery", /\b(?:MP3|WAV|AAC|FLAC|AIFF)(?:\s*(?:and|&|\+)\s*(?:MP3|WAV|AAC|FLAC|AIFF))?\b/i);
  }

  const monthlyFee = text.match(/\b(?:monthly\s+(?:payment|fee|retainer)|monthly\s+retainer)\b[^.!?\n]{0,20}(?:₹|\$|€|£)\s?\d[\d,]*(?:\.\d{1,2})?/i);
  if (monthlyFee && !/\bbudget\b/i.test(text)) {
    const amount = monthlyFee[0].match(/(?:₹|\$|€|£)\s?\d[\d,]*(?:\.\d{1,2})?/);
    if (amount) out.monthly_fee = { value: `${amount[0]}/month`, quote: monthlyFee[0].trim(), span: { msgId, start: monthlyFee.index ?? 0, end: (monthlyFee.index ?? 0) + monthlyFee[0].length } };
  }
  return out;
}

export function taskWhatIfs(session: Session) {
  const text = session.analysisText ?? session.messages[0]?.text ?? "";
  const plan = taskPlan(text);
  if (plan.kind === "video") {
    const target = /\b(?:reels?|shorts?)\b/i.test(text) ? "reel" : "video";
    const count = text.match(/\b\d+\s+(?:posts?|reels?|videos?)\b(?:[^.!?\n]{0,20}\b(?:weekly|monthly|per week|per month|every week|every month)\b)?/i)?.[0];
    const scenarios = [
      { id: "video-length", label: `What if each ${target} needs a longer cut?`, impacts: [["Edit", "Rework pacing, cuts, and the story arc"], ["Audio", "Re-time music and voiceover"], ["Review", "Check the revised runtime and export"]] as [string, string][] },
      { id: "gradient", label: "What if we add gradient titles or overlays?", impacts: [["Design", "Choose gradient colours and text treatment"], ["Edit", "Animate overlays and keep text readable"], ["Review", "Check contrast on a phone screen"]] as [string, string][] },
      { id: "captions", label: "What if captions are required?", impacts: [["Content", "Transcribe and proofread the spoken audio"], ["Edit", "Time and style captions to the cut"], ["Export", "Include burned-in captions or a subtitle file"]] as [string, string][] },
      { id: "formats", label: "What if another platform needs a separate format?", impacts: [["Design", "Reframe titles and safe areas"], ["Edit", "Create a platform-specific crop"], ["Export", "Deliver and check each aspect ratio"]] as [string, string][] },
    ];
    if (count) scenarios.push({ id: "volume", label: `What if the batch grows beyond ${count}?`, impacts: [["Planning", "Schedule more source footage and edits"], ["Review", "Allow time to review each cut"], ["Delivery", "Organize versions and exports"]] as [string, string][] });
    if (/\b(?:instagram|tiktok|social media|content calendar)\b/i.test(text)) scenarios.push(
      { id: "content-volume", label: "What if the monthly content volume increases?", impacts: [["Planning", "Plan additional topics and a content calendar"], ["Production", "Create more copy and visual assets"], ["Approval", "Review and schedule the expanded batch"]] as [string, string][] },
      { id: "platforms", label: "What if content is needed on another platform?", impacts: [["Content", "Adapt the message for that audience"], ["Design", "Resize assets to platform formats"], ["Publishing", "Add another review and publishing workflow"]] as [string, string][] },
    );
    return scenarios;
  }
  if (plan.kind === "social") {
    return [
      { id: "content-volume", label: "What if the monthly content volume increases?", impacts: [["Planning", "Plan additional topics and a content calendar"], ["Production", "Create more copy and visual assets"], ["Approval", "Review and schedule the expanded batch"]] as [string, string][] },
      { id: "platforms", label: "What if content is needed on another platform?", impacts: [["Content", "Adapt the message for that audience"], ["Design", "Resize assets to platform formats"], ["Publishing", "Add another review and publishing workflow"]] as [string, string][] },
      { id: "video", label: "What if a post also needs a reel?", impacts: [["Production", "Edit footage and add captions or audio"], ["Design", "Create a vertical visual treatment"], ["Delivery", "Prepare video exports and cover art"]] as [string, string][] },
    ];
  }
  if (plan.kind === "web") {
    const scenarios = [];
    if (/\b(?:pages?|website|site|landing page)\b/i.test(text)) scenarios.push({ id: "pages", label: "What if +5 pages?", impacts: [["Content", "Copywriting for 5 more pages"], ["Design", "Layouts for each new page"], ["Build", "Navigation and routing changes"], ["QA", "Cross-device testing of new pages"]] as [string, string][] });
    if (/\b(?:online store|e-?commerce|checkout|payment gateway|accept payments|razorpay|stripe|paypal)\b/i.test(text)) scenarios.push({ id: "pay", label: "What if payment integration is required?", impacts: [["Decision", "Payment gateway choice"], ["Decision", "Refund and invoice rules"], ["Build", "API integration and webhooks"], ["QA", "Test payments and failure cases"]] as [string, string][] });
    if (/\b(?:login|log in|sign in|user accounts?|authentication)\b/i.test(text)) scenarios.push({ id: "login", label: "What if users need to log in?", impacts: [["Decision", "Sign-in method and user roles"], ["Design", "Login, signup and account screens"], ["Build", "Authentication and sessions"], ["QA", "Security and password reset testing"]] as [string, string][] });
    if (/\b(?:multi-?language|multilingual|bilingual|translations?|Hindi and English)\b/i.test(text)) scenarios.push({ id: "lang", label: "What if a second language is needed?", impacts: [["Content", "Translated copy for every page"], ["Design", "Layouts that survive longer text"], ["Build", "Language switcher and routing"]] as [string, string][] });
    if (/\b(?:cms|admin panel|admin dashboard|content management|client edits? content)\b/i.test(text)) scenarios.push({ id: "cms", label: "What if the client edits content themselves?", impacts: [["Decision", "Who is trained and who owns access"], ["Build", "Admin panel or CMS setup"], ["QA", "Permissions testing"]] as [string, string][] });
    return scenarios;
  }
  if (plan.kind === "design") return [
    { id: "gradient", label: "What if the design needs a gradient treatment?", impacts: [["Design", "Choose a gradient palette and direction"], ["Assets", "Check text and logo contrast"], ["Export", "Verify colours in the final format"]] as [string, string][] },
    { id: "formats", label: "What if another size or format is needed?", impacts: [["Layout", "Reflow the design for new dimensions"], ["Assets", "Check crops and safe areas"], ["Export", "Prepare another delivery format"]] as [string, string][] },
  ];
  if (plan.kind === "art") return [
    { id: "art-size", label: "What if the pieces need to be larger?", impacts: [["Materials", "Larger canvases and more paint"], ["Time", "More painting and drying time per piece"], ["Delivery", "Bigger packaging or on-site work"]] as [string, string][] },
    { id: "art-count", label: "What if more pieces are added?", impacts: [["Time", "Each extra piece needs its own preparation and finishing"], ["Materials", "More canvases and supplies"], ["Deadline", "Recheck whether the date still holds"]] as [string, string][] },
    { id: "art-delivery", label: "What if framing or shipping is added?", impacts: [["Supplier", "Framer or courier lead time"], ["Cost", "Framing and shipping are extra costs to agree"], ["Deadline", "Work must finish earlier to allow transit"]] as [string, string][] },
  ];
  if (plan.kind === "writing") return [
    { id: "word-count", label: "What if the requested word count changes?", impacts: [["Structure", "Rework the outline and section lengths"], ["Research", "Recheck evidence and examples"], ["Review", "Proofread the revised draft"]] as [string, string][] },
    { id: "research", label: "What if original research or interviews are needed?", impacts: [["Research", "Gather and verify source material"], ["Writing", "Incorporate findings and attribution"], ["Review", "Confirm factual approval"]] as [string, string][] },
    { id: "versions", label: "What if you need extra versions or formats?", impacts: [["Writing", "Adapt the copy for each channel"], ["Formatting", "Prepare each requested file format"], ["Review", "Check consistency across versions"]] as [string, string][] },
  ];
  if (plan.kind === "photography") return [
    { id: "photo-count", label: "What if more final images are needed?", impacts: [["Shoot", "Capture additional setups or angles"], ["Editing", "Retouch the extra selections"], ["Delivery", "Export and organize more files"]] as [string, string][] },
    { id: "location", label: "What if the shoot needs another location?", impacts: [["Planning", "Arrange access, travel, and timing"], ["Lighting", "Adapt equipment to the location"], ["Delivery", "Coordinate separate shoot selections"]] as [string, string][] },
    { id: "formats", label: "What if extra crops or usage formats are needed?", impacts: [["Editing", "Create alternate crops and sizes"], ["Rights", "Confirm intended usage"], ["Delivery", "Export web and print-ready files"]] as [string, string][] },
  ];
  if (plan.kind === "marketing") return [
    { id: "audience", label: "What if the campaign targets another audience?", impacts: [["Strategy", "Adjust audience and message"], ["Creative", "Prepare audience-specific variations"], ["Measurement", "Review results separately"]] as [string, string][] },
    { id: "channels", label: "What if another channel is added?", impacts: [["Creative", "Adapt assets to channel requirements"], ["Setup", "Configure another placement"], ["Reporting", "Track channel performance"]] as [string, string][] },
    { id: "duration", label: "What if the campaign runs longer?", impacts: [["Planning", "Extend the schedule and approvals"], ["Creative", "Refresh assets to reduce fatigue"], ["Reporting", "Review results over the longer period"]] as [string, string][] },
  ];
  if (plan.kind === "audio") return [
    { id: "audio-length", label: "What if the recording is longer than expected?", impacts: [["Editing", "Review and clean the additional runtime"], ["Audio", "Rebalance levels across the longer cut"], ["Delivery", "Render and quality-check the final file"]] as [string, string][] },
    { id: "music", label: "What if intro or outro music is added?", impacts: [["Selection", "Choose cleared music"], ["Edit", "Mix transitions with the recording"], ["Review", "Check levels and licensing"]] as [string, string][] },
    { id: "formats", label: "What if you need both MP3 and WAV?", impacts: [["Mastering", "Set appropriate loudness and quality"], ["Export", "Render each requested format"], ["Delivery", "Check file names and playback"]] as [string, string][] },
  ];
  return [];
}

export function preferenceTarget(key: string, fieldKeys: string[]): string | undefined {
  if (fieldKeys.includes(key)) return key;
  if (key === "look" || key === "theme") {
    if (key === "theme" && fieldKeys.includes("brand_palette")) return "brand_palette";
    if (fieldKeys.includes("visual_style")) return "visual_style";
    if (fieldKeys.includes("brand_voice")) return "brand_voice";
  }
  return undefined;
}