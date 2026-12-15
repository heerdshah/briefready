/**
 * Text that sits inside quotation marks is something the client wants WRITTEN on the site
 * ("best store"), not an instruction. Rule extractors must not read inside it, otherwise
 * the word "store" in "best store" looks like a new deliverable.
 */
export interface Quoted { start: number; end: number; inner: string }

/** Returns a copy of the text with quoted passages blanked out. Same length, so spans stay valid. */
export function maskQuoted(text: string): { text: string; quoted: Quoted[] } {
  const quoted: Quoted[] = [];
  const out = text.replace(/(["\u201c\u201e])([^"\u201c\u201d\u201e\n]{1,200}?)(["\u201d\u201c])/g, (m: string, _o: string, inner: string, _c: string, offset: number) => {
    quoted.push({ start: offset, end: offset + m.length, inner: inner.trim() });
    return " ".repeat(m.length);
  });
  return { text: out, quoted };
}

/** Sentence (or line) around an index, trimmed. Works on masked text so quotes never split a sentence. */
export function sentenceAt(masked: string, i: number): { start: number; end: number } {
  let s = i, e = i;
  while (s > 0 && !/[.!?\n]/.test(masked[s - 1])) s--;
  while (e < masked.length && !/[.!?\n]/.test(masked[e])) e++;
  while (s < e && /\s/.test(masked[s])) s++;
  while (e > s && /\s/.test(masked[e - 1])) e--;
  return { start: s, end: e };
}
