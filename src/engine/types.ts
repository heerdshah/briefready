export type Status = "confirmed" | "unclear" | "tbc";
export type Source = "message" | "call" | "reply" | "manual" | "client";

export interface Span { msgId: string; start: number; end: number }
export interface Hit { value: string; quote: string; span: Span; meta?: Meta }
export interface Meta { n?: number; max?: number; days?: number }

export interface Field {
  id: string;
  key: string;
  label: string;
  group: "core" | "hidden";
  status: Status;
  value?: string;
  quote?: string;
  span?: Span;
  spans?: Span[];          // every phrase this item is anchored to (first one equals `span`)
  quotes?: string[];       // the client phrases behind it
  likes?: string[];        // preferences: what the client wants
  avoids?: string[];       // preferences: what the client does NOT want
  source?: Source;
  why?: string[];          // SMART criteria the quote fails
  ask: string;             // formal question
  askCasual: string;       // WhatsApp-style question
  chips: string[];         // clarification chips (call notes)
  priority: number;        // lower = ask first
  resolveSrc?: string;     // regex source that auto-confirms a hidden decision
  meta?: Meta;
}

export interface Msg { id: string; kind: "original" | "reply"; text: string }

export type RiskLevel = "High" | "Medium" | "Low";
export type RiskCategory = "Timeline" | "Budget" | "Scope" | "Dependency";

/** A reasoned feasibility finding. "potential" = depends on details not given; "confirmed" = contradiction in the client's own words. */
export interface Risk {
  level: RiskLevel;
  category: RiskCategory;
  certainty: "potential" | "confirmed";
  quote: string;           // the client's exact words (from the analysed English text)
  reason: string;          // why it is a risk
  needed: string[];        // information or adjustment needed
  questions: string[];     // clarification questions, fed into the Clarify tab
}

export interface Alert {
  id: string;
  kind: "feasibility" | "drift" | "conflict";
  title: string;
  detail: string;
  options: string[];
  facts?: { label: string; value: string }[];
  optionDetails?: string[];
  question?: string;       // shown in a compulsory yes/no pop-up (conflicts and scope drift)
  apply?: { fieldId: string; value: string; quote?: string; span?: Span; meta?: Meta; patch?: Partial<Field> };
  risk?: Risk;             // set on reasoned feasibility findings
}

export interface Suggestion { id: string; field: string; text: string; state: "quarantined" | "proposed" }
export interface Masked { token: string; kind: "PHONE" | "EMAIL" | "PRICE"; original: string }

export interface Session {
  messages: Msg[];
  /** Clean English used for extraction when the original message was translated. */
  analysisText?: string;
  fields: Field[];
  alerts: Alert[];
  suggestions: Suggestion[];
  masked: Masked[];
  dismissed?: string[];
}

export interface ReplyReport { promoted: string[]; details: { label: string; value: string; quote: string }[]; conflicts: number; drift: boolean; remaining: number; ai?: { accepted: number; rejected: number } }

/** Every phrase an item is anchored to (preferences can have several). */
export const spansOf = (f: Field): Span[] => (f.spans && f.spans.length ? f.spans : f.span ? [f.span] : []);
