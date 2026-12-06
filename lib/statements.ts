/**
 * The statement-list text format shared by the URL hash, the examples menu,
 * and clipboard paste: statements separate on newlines or ';', but only at
 * bracket depth zero, so a formula wrapped across lines inside parens (how
 * LLMs and textbooks format multi-component tuples) stays one statement.
 * Newlines swallowed inside brackets become spaces so token boundaries
 * survive.
 *
 * Implemented as a raw character scan rather than on the tokenizer: splitting
 * must be total (the editor splits half-typed, unparseable text, and one
 * broken statement must not corrupt the rows after it).
 *
 * Quoted text — file names, column values — is the one token that can hold a
 * bracket, so the scan tracks it: `open("a)b.csv")` must not read as depth
 * zero halfway through. A newline always ends a string, so a half-typed
 * `y = "` cannot swallow the rows below it — and it ends the statement's
 * brackets with it. An unbalanced bracket at a newline is ambiguous (a
 * formula wrapped across lines looks exactly like that), but an unclosed
 * string is not: text never spans a line, so the statement is known broken
 * and its depth is only open because it is broken. Leaving the depth stranded
 * would half-recover — `p = open("foo.csv` would still eat every row below.
 *
 * Both quotes count, because both open text in the grammar. `'` is also the
 * prime mark, so it opens text only where a token could start, which is what
 * keeps `f'(x)` and `a' = -a` whole. Anything that ENDS a value counts, not
 * just the symbol characters the tokenizer absorbs a prime into: after `)`,
 * `]` or `!` no string can begin, and reading one there let a stray prime —
 * `f(x)' ; y = 2`, a typo or a half-typed row — swallow the `;` and take the
 * perfectly good row after it out of the document. Splitting wrongly costs a
 * whole row; tokenizing wrongly costs one row its message.
 * A closing quote always closes, wherever it falls.
 */
import { GLYPH_CHARS, SUPERSCRIPT_CHARS, WRITTEN_NAME_CHARS } from './expr.ts';

/** Characters a value can end with, so a following `'` is a prime mark:
 *  written name characters (Greek and subscript spellings included),
 *  constant/operator glyphs, superscript exponents, and everything that
 *  closes or ends a value. */
export const VALUE_END = new RegExp(`[${WRITTEN_NAME_CHARS}${GLYPH_CHARS}${SUPERSCRIPT_CHARS}')\\]}!]`);

export function splitStatements(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  let quote: string | null = null;
  let prev = '';
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    const wasPrev = prev;
    prev = ch;
    if (ch === '\n') {
      if (quote) depth = 0;
      quote = null;
    } else if (quote) {
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    } else if (ch === '"' || (ch === "'" && !VALUE_END.test(wasPrev))) quote = ch;
    else if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    if ((ch === '\n' || ch === ';') && depth === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch === '\n' ? ' ' : ch;
    }
  }
  parts.push(cur);
  return parts;
}

/**
 * Rows that are text in a worksheet (lib/worksheet.ts) and draw nothing in
 * the graph view: `"prose"` (a text value, so a `;` inside it stays in the
 * row), `> a message to an AI`, and `? expr` / `? expr ∈ [choices]`, a
 * question the worksheet grades. Each is an error in a plain graph row, so
 * giving them a meaning changes no existing link.
 */
export type WorksheetText = 'prose' | 'prompt' | 'question';

export function worksheetText(text: string): WorksheetText | null {
  const t = text.trim();
  if (/^"[^"]*"$/.test(t)) return 'prose';
  if (t.startsWith('>') && !t.startsWith('>=')) return 'prompt';
  if (t.startsWith('?')) return 'question';
  return null;
}

/**
 * Where a row's trailing `# note` starts (`y = x^2 # parabola`), or -1. The
 * note is prose, not math: analysis reads only the text before it, and the
 * editor sets it under the row in a smaller face. A row that STARTS with `#`
 * is a comment row (a group heading), not a row with a note, so it has none.
 * A `#` in quoted text (a file name, a column value) is data, not a note —
 * the same quote scan as splitStatements.
 */
export function noteStart(text: string): number {
  if (text.trimStart().startsWith('#') || worksheetText(text) === 'prompt') return -1;
  let quote = '';
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (quote) {
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || (c === "'" && !VALUE_END.test(text[k - 1] ?? ''))) quote = c;
    else if (c === '#') return k;
  }
  return -1;
}

/** A row's math, without its trailing `# note`. */
export function stripNote(text: string): string {
  const at = noteStart(text);
  return at < 0 ? text : text.slice(0, at).trimEnd();
}

/**
 * A row's color, when its note opens with a hex color glued to the `#`:
 * `y = x^2 #e24` or `y = x^2 #1f77b4 parabola`. The glue is what makes it a
 * color — `# fed` or `# 100 samples` stay plain notes — so the collisions
 * left are glued notes whose first word is 3 or 6 hex characters (`#bad`,
 * `#100`). Returns the channels in 0–1, or null for no (or a malformed) color.
 */
export function noteColor(text: string): [number, number, number] | null {
  const at = noteStart(text);
  if (at < 0) return null;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})(?![\w])/i.exec(text.slice(at));
  if (!m) return null;
  const hex = m[1].length === 3 ? [...m[1]].map(c => c + c).join('') : m[1];
  return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
}

/** `code` with `old`'s trailing note carried over, for writers that rebuild a
 *  row's math (a slider drag, a dragged point) and must not drop the note. */
export function keepNote(old: string, code: string): string {
  const at = noteStart(old);
  return at < 0 ? code : `${code} ${old.slice(at)}`;
}
