/**
 * Worksheet view: the same document as a graph, read top to bottom.
 *
 * A worksheet is not a new file format. It is the row list a `/g/` link
 * already carries, laid out as cells instead of drawn on one canvas. A row's
 * first character says what it is:
 *
 *   # Title, ## Section   a heading (the graph view's group heading)
 *   "Some prose"          a paragraph: a text value, so `;` inside it is safe
 *   A = ((1, 2), (3, 4))
 *   det(A)                a math cell; its readout (`= -2`) shows under it
 *   y = x^2               a math cell that draws: it goes into the section's figure
 *   ---                   ends the section; the next rows draw in a new figure
 *   > What is rank?       the reader's message to an AI (its reply is prose and math rows)
 *   ? rank(A) ∈ [0, 1, 2] a question the engine grades; without `∈ [...]` it takes a typed answer
 *
 * So every worksheet is a graph link and every graph link is a worksheet,
 * and the two views are a toggle. `---` is the graph view's panel divider,
 * which is why a section's figure and a panel are the same thing.
 *
 * Definitions are document-wide in both views (order does not matter), so a
 * figure is drawn from every definition plus its own section's drawing rows.
 * A named point is a definition that draws, so it belongs to the section it
 * is written in, and to any other section whose rows mention it.
 */

import { worksheetText } from './statements.ts';

/** What the layout needs to know about each row, from the analysis. */
export interface SheetRowFacts {
  /** The row draws something (a curve, a shaded integral, a point, …). */
  draws: boolean;
  /** A definition that draws nothing by itself (`a = 2`, `f(x) = …`, `M = …`). */
  definition: boolean;
  /** The name a definition binds, for point definitions that draw. */
  name?: string;
  /** `view(…)` and `camera(…)` rows: they frame their section's figure. */
  view?: boolean;
}

export type SheetCell =
  | { kind: 'heading'; row: number; text: string; level: number }
  | { kind: 'prose'; row: number; text: string }
  | { kind: 'prompt'; row: number; text: string }
  | { kind: 'question'; row: number; expr: string; choices: string[] | null }
  | { kind: 'math'; row: number; section: number }
  | { kind: 'figure'; section: number; rows: number[] };

const DIVIDER_RE = /^-{3,}/;

export function isDivider(text: string): boolean {
  return DIVIDER_RE.test(text.trim());
}

/** Commas at the top level of a text, outside brackets and quotes. */
export function topSplit(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = false;
  let start = 0;
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (c === '"') quote = !quote;
    else if (quote) continue;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      out.push(text.slice(start, k).trim());
      start = k + 1;
    }
  }
  out.push(text.slice(start).trim());
  return out;
}

/** The cell a row that is not math makes, or null for a math row. */
export function textCell(text: string, row: number): Exclude<SheetCell, { kind: 'math' | 'figure' }> | null {
  const t = text.trim();
  const heading = /^(#+)\s+(.*)$/.exec(t) ?? /^(#+)()$/.exec(t);
  if (heading) return { kind: 'heading', row, text: heading[2], level: heading[1].length };
  const kind = worksheetText(t);
  if (kind === 'prose') return { kind: 'prose', row, text: t.slice(1, -1) };
  if (kind === 'prompt') return { kind: 'prompt', row, text: t.slice(1).trim() };
  if (kind === 'question') {
    const body = t.slice(1).trim();
    const choice = /^(.*?)\s*(?:∈|\bin\b)\s*\[(.*)\]$/.exec(body);
    return choice
      ? { kind: 'question', row, expr: choice[1].trim(), choices: topSplit(choice[2]).filter(Boolean) }
      : { kind: 'question', row, expr: body, choices: null };
  }
  return null;
}

/**
 * What the worksheet asks the engine to evaluate for a row: a question's
 * expression (so its value is known), and every other row as written.
 */
export function analysisText(text: string): string {
  const cell = textCell(text, 0);
  return cell?.kind === 'question' ? cell.expr : text;
}

/** The row that checks an answer: true when the engine finds the two equal (`Always true`, `True now` with sliders, `Holds everywhere`). */
export function answerCheck(answer: string, expr: string): string {
  return `(${answer}) = (${expr})`;
}

export function answerHolds(info: string | undefined): boolean {
  return !!info && /^(Always true|True now|Holds everywhere)/.test(info);
}

/** Each row's section: the number of `---` dividers above it. */
export function sections(texts: readonly string[]): number[] {
  let section = 0;
  return texts.map(text => (isDivider(text) ? ++section : section));
}

/**
 * The rows a section's figure draws, in document order: every definition
 * that draws nothing, plus the section's own drawing rows and views, plus
 * point definitions those rows mention (by name, to a fixed point).
 */
export function figureRows(texts: readonly string[], facts: readonly SheetRowFacts[], section: number): number[] {
  const at = sections(texts);
  const keep = new Set<number>();
  for (const [i, f] of facts.entries()) {
    if (isDivider(texts[i]) || textCell(texts[i], i)) continue;
    if (f.definition && !f.draws) keep.add(i);
    else if (at[i] === section && (f.draws || f.view)) keep.add(i);
  }
  // Points defined in other sections, when this figure's rows use them.
  const points = facts.flatMap((f, i) => (f.draws && f.name && !keep.has(i) ? [i] : []));
  for (let grew = true; grew;) {
    grew = false;
    for (const i of points) {
      if (keep.has(i)) continue;
      const word = new RegExp(`(^|[^\\w'])${escapeName(facts[i].name!)}(?![\\w'])`);
      if ([...keep].some(k => word.test(texts[k]))) {
        keep.add(i);
        grew = true;
      }
    }
  }
  return [...keep].sort((a, b) => a - b);
}

function escapeName(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The cells, top to bottom. A section's figure goes straight after its last
 * drawing (or view) row, so it sits beside the rows that made it; a section that draws
 * nothing has no figure.
 */
export function sheetLayout(texts: readonly string[], facts: readonly SheetRowFacts[]): SheetCell[] {
  const at = sections(texts);
  // The figure follows the section's last row that draws or frames it.
  const drawing = new Set(facts.flatMap((f, i) => (f.draws ? [at[i]] : [])));
  const lastDraw = new Map<number, number>();
  for (const [i, f] of facts.entries()) if (drawing.has(at[i]) && (f.draws || f.view)) lastDraw.set(at[i], i);
  const cells: SheetCell[] = [];
  for (const [i, text] of texts.entries()) {
    if (isDivider(text)) continue;
    cells.push(textCell(text, i) ?? { kind: 'math', row: i, section: at[i] });
    if (lastDraw.get(at[i]) === i)
      cells.push({ kind: 'figure', section: at[i], rows: figureRows(texts, facts, at[i]) });
  }
  return cells;
}

/**
 * A readout's text as a matrix, when it is one: `= ((1, 2), (3, 4))` gives
 * [['1', '2'], ['3', '4']] and the relation sign. Anything deeper or ragged
 * stays text (null).
 */
export function readoutMatrix(info: string): { sign: string; rows: string[][] } | null {
  const m = /^\s*([=≈])\s*\((\(.*\))\)\s*$/.exec(info);
  if (!m) return null;
  const rows: string[][] = [];
  const body = m[2];
  let depth = 0;
  let start = -1;
  for (let k = 0; k < body.length; k++) {
    const c = body[k];
    if (c === '(') {
      if (depth === 0) start = k + 1;
      depth++;
      if (depth > 1) return null;
    } else if (c === ')') {
      depth--;
      if (depth === 0)
        rows.push(
          body
            .slice(start, k)
            .split(',')
            .map(s => s.trim()),
        );
    } else if (depth === 0 && c !== ',' && c !== ' ') return null;
  }
  if (depth !== 0 || rows.length < 2) return null;
  if (rows.some(r => r.length !== rows[0].length)) return null;
  return { sign: m[1], rows };
}
