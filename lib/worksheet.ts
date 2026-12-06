/**
 * Worksheet view: the same document as a graph, read top to bottom.
 *
 * A worksheet is not a new file format. It is the row list a `/g/` link
 * already carries, laid out as cells instead of drawn on one canvas:
 *
 *   ## Heading          a heading cell (any `#` row is a comment to the graph view)
 *   # Some prose        a paragraph
 *   A = ((1, 2), (3, 4))
 *   det(A)              a math cell; its readout (`= -2`) shows under it
 *   y = x^2             a math cell that draws: it goes into the section's figure
 *   ---                 ends the section; the next rows draw in a new figure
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
  | { kind: 'heading'; row: number; text: string }
  | { kind: 'prose'; row: number; text: string }
  | { kind: 'math'; row: number; section: number }
  | { kind: 'figure'; section: number; rows: number[] };

const DIVIDER_RE = /^-{3,}/;

export function isDivider(text: string): boolean {
  return DIVIDER_RE.test(text.trim());
}

/** `## Title` is a heading, `# text` prose; `#e24` alone is not a comment the app accepts. */
function commentCell(text: string, row: number): SheetCell | null {
  const t = text.trim();
  const heading = /^##+\s*(.*)$/.exec(t);
  if (heading) return { kind: 'heading', row, text: heading[1] };
  const prose = /^#\s?(.*)$/.exec(t);
  if (prose) return { kind: 'prose', row, text: prose[1] };
  return null;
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
    if (isDivider(texts[i]) || commentCell(texts[i], i)) continue;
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
    cells.push(commentCell(text, i) ?? { kind: 'math', row: i, section: at[i] });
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
