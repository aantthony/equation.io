/**
 * Notebook: a blank page of input cells, each run with Shift+Enter, its
 * results printed under it (lib side; the page is web/worksheet/).
 *
 * A notebook is still an ordinary row list (lib/link.ts), so its link opens
 * as a graph too. A cell's lines are its rows, and cells are separated by an
 * empty row (`;;`), which the graph reads past. Everything here is pure.
 */
import type { Expr } from './expr.ts';
import { ESCAPED_PERCENT_VERSION, decodePayload, encodePayload } from './link.ts';
import { freeVars } from './expr.ts';
import { exprToPoly, type Frac } from './poly.ts';

/** A cell's lines, blank lines dropped (a blank row separates cells in the link). */
export function cellLines(src: string): string[] {
  return src
    .split('\n')
    .map(l => l.trimEnd())
    .filter(l => l.trim() !== '');
}

/** Rows of the link, cells in order, with an empty row between cells. Empty cells are dropped. */
export function cellsToRows(cells: readonly string[]): string[] {
  const out: string[] = [];
  for (const c of cells) {
    const lines = cellLines(c);
    if (!lines.length) continue;
    if (out.length) out.push('');
    out.push(...lines);
  }
  return out;
}

/**
 * The link payload for a notebook: lib/link.ts's payload of all its rows, with
 * `;;` where one cell ends and the next begins. A row's own `;` is encoded, so
 * a bare `;;` only ever separates cells, and the graph drops the empty row.
 */
export function notebookPayload(cells: readonly string[]): string {
  const rows = cellsToRows(cells);
  let encoded = encodePayload(rows);
  const head = encoded.startsWith(ESCAPED_PERCENT_VERSION) ? ESCAPED_PERCENT_VERSION : '';
  encoded = encoded.slice(head.length);
  const parts = encoded ? encoded.split(';') : [];
  let k = 0;
  return head + rows.map(r => (r === '' ? '' : parts[k++])).join(';');
}

/** A notebook's cells from its payload; a plain graph link is one cell. */
export function notebookCells(payload: string): string[] {
  let body = payload.replace(/%3B/gi, ';');
  const head = body.startsWith(ESCAPED_PERCENT_VERSION) ? ESCAPED_PERCENT_VERSION : '';
  body = body.slice(head.length);
  return body
    .split(/;{2,}/)
    .map(chunk => decodePayload(head + chunk).join('\n'))
    .filter(Boolean);
}

// --- printing results ---

function fracText(f: Frac): string {
  if (f.d === 1n) return String(f.n);
  if (f.d <= 1000n) return `${f.n}/${f.d}`;
  return String(Number(Number(f.n) / Number(f.d)).toPrecision(6)).replace(/\.?0+$/, '');
}

/** A polynomial in v, highest power first: `3x^2 - 3`. */
function polyText(p: readonly Frac[], v: string): string {
  const terms: string[] = [];
  for (let k = p.length - 1; k >= 0; k--) {
    const c = p[k];
    if (c.n === 0n) continue;
    const neg = c.n < 0n;
    const abs: Frac = { n: neg ? -c.n : c.n, d: c.d };
    const one = abs.n === 1n && abs.d === 1n;
    const power = k === 0 ? '' : k === 1 ? v : `${v}^${k}`;
    let coef = k === 0 || !one ? fracText(abs) : '';
    if (coef.includes('/') && power) coef = `(${coef})`;
    const term = `${coef}${power}`;
    terms.push(terms.length ? `${neg ? '-' : '+'} ${term}` : `${neg ? '-' : ''}${term}`);
  }
  return terms.length ? terms.join(' ') : '0';
}

const PREC: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2, '^': 4 };

function numText(v: number): string {
  if (Number.isInteger(v)) return String(v);
  return String(Number(v.toPrecision(10)));
}

/** Plain-text math for a resolved expression, with as few parentheses as its precedence needs. */
export function exprText(e: Expr, outer = 0): string {
  const wrap = (s: string, p: number) => (p < outer ? `(${s})` : s);
  switch (e.kind) {
    case 'num':
      return e.value < 0 ? wrap(numText(e.value), 3) : numText(e.value);
    case 'var':
      return e.name;
    case 'neg':
      return wrap(`-${exprText(e.a, 3)}`, 3);
    case 'call':
      return `${e.name}(${e.args.map(a => exprText(a)).join(', ')})`;
    case 'bin': {
      const p = PREC[e.op];
      if (e.op === '^') return wrap(`${exprText(e.a, 5)}^${exprText(e.b, 5)}`, p);
      if (e.op === '*') {
        const a = exprText(e.a, 2);
        const b = exprText(e.b, 3);
        // 3x and 3x^2 run together; anything else is a product by juxtaposition, `a sin(x)`.
        const tight =
          e.a.kind === 'num' && (e.b.kind === 'var' || (e.b.kind === 'bin' && e.b.op === '^' && e.b.a.kind === 'var'));
        return wrap(tight ? `${a}${b}` : `${a} ${b}`, p);
      }
      const right = exprText(e.b, p + 1);
      return wrap(`${exprText(e.a, p)} ${e.op} ${right}`, p);
    }
    default:
      throw new Error(`no text for ${e.kind}`);
  }
}

/**
 * The printed form of an expression in its free variables: a polynomial in
 * one variable comes out collected (`3x^2 - 3`), anything else as written
 * after definitions are substituted. Null when it has no plain-text form.
 */
export function symbolicText(e: Expr): string | null {
  const vars = [...freeVars(e)];
  if (vars.length === 1) {
    const p = exprToPoly(e, vars[0]);
    if (p) return polyText(p, vars[0]);
  }
  try {
    return exprText(e);
  } catch {
    return null;
  }
}
