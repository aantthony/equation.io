/**
 * `rank(M)`: the rank of a matrix, and `rank(T, i, …)`: the rank of a tensor
 * across a cut — its indices i, … set against the rest, the matrix that
 * flattening is.
 *
 * A rank is a whole number that jumps as entries move, so it has no symbolic
 * form: it is one call, `[rank](rows, columns, entries…)`, counted from the
 * numbers when the row is read. The entries may hold sliders and t.
 *
 * The rank of a tensor of order three or more — the least number of products
 * a ⊗ b ⊗ c that add to it — is not computed: no finite procedure like
 * elimination finds it (it is NP-hard, and depends on the field). Each
 * flattening rank is a lower bound for it.
 */

import type { Expr } from './expr.ts';
import type { Tensor } from './tensor.ts';

export const RANK_FN = '[rank]';
/** Entries of a matrix a shader's copy takes (a row where they depend on x and y). */
export const RANK_GLSL_MAX = 64;

/** A pivot below this, relative to the largest entry (and times the larger
 *  side), is a zero that rounding left: a few thousand times a double's
 *  epsilon, so rounding is dependence but entries of very different sizes,
 *  ((1e11, 0), (0, 1)), are not. */
const RANK_TOLERANCE = 1e-12;

/** Elimination's working copy, kept between calls. */
let scratch = new Float64Array(16);

/**
 * The rank of the rows × columns matrix whose entries are `count` numbers
 * of `read` from `from`, row by row: elimination with full pivoting, a pivot
 * counting while it stands clear of rounding. NaN if any entry is not finite.
 */
export function rankAt(rows: number, columns: number, read: ArrayLike<number>, from: number): number {
  if (!(rows >= 1) || !(columns >= 1)) return NaN;
  // One buffer, grown as needed: the VM calls this once per sample.
  if (scratch.length < rows * columns) scratch = new Float64Array(rows * columns);
  const a = scratch;
  let scale = 0;
  for (let k = 0; k < rows * columns; k++) {
    const v = read[from + k];
    if (!Number.isFinite(v)) return NaN;
    a[k] = v;
    scale = Math.max(scale, Math.abs(v));
  }
  if (scale === 0) return 0;
  const floor = scale * RANK_TOLERANCE * Math.max(rows, columns);
  let rank = 0;
  for (; rank < Math.min(rows, columns); rank++) {
    // The largest entry left, moved to the corner.
    let best = 0;
    let br = rank;
    let bc = rank;
    for (let r = rank; r < rows; r++)
      for (let c = rank; c < columns; c++) {
        const v = Math.abs(a[r * columns + c]);
        if (v > best) [best, br, bc] = [v, r, c];
      }
    if (best <= floor) break;
    if (br !== rank)
      for (let c = 0; c < columns; c++)
        [a[rank * columns + c], a[br * columns + c]] = [a[br * columns + c], a[rank * columns + c]];
    if (bc !== rank)
      for (let r = 0; r < rows; r++)
        [a[r * columns + rank], a[r * columns + bc]] = [a[r * columns + bc], a[r * columns + rank]];
    const pivot = a[rank * columns + rank];
    for (let r = rank + 1; r < rows; r++) {
      const f = a[r * columns + rank] / pivot;
      if (f === 0) continue;
      for (let c = rank; c < columns; c++) a[r * columns + c] -= f * a[rank * columns + c];
    }
  }
  return rank;
}

/** `[rank](rows, columns, entries…)` on numbers. */
export const rankValue = (rows: number, columns: number, ...entries: number[]): number =>
  entries.length === rows * columns ? rankAt(rows, columns, entries, 0) : NaN;

/**
 * The call that counts the rank of `t` across a cut: the indices `cut`
 * (0-based) index the rows of the flattening, the others its columns. A
 * matrix with no cut is itself; a vector is one row.
 */
export function rankCall(t: Tensor, cut: readonly number[]): Expr {
  const order = t.shape.length;
  const rest = t.shape.map((_, k) => k).filter(k => !cut.includes(k));
  const size = (axes: readonly number[]) => axes.reduce((n, k) => n * t.shape[k], 1);
  const [rows, columns] = [size(cut), size(rest)];
  // Strides of the tensor's own row-major layout.
  const stride = t.shape.map((_, k) => t.shape.slice(k + 1).reduce((n, d) => n * d, 1));
  const entries: Expr[] = [];
  const at = new Array<number>(order).fill(0);
  const walk = (axes: readonly number[], d: number, then: () => void) => {
    if (d === axes.length) return then();
    for (let i = 0; i < t.shape[axes[d]]; i++) {
      at[axes[d]] = i;
      walk(axes, d + 1, then);
    }
  };
  walk(cut, 0, () => walk(rest, 0, () => entries.push(t.data[at.reduce((n, i, k) => n + i * stride[k], 0)])));
  const num = (value: number): Expr => ({ kind: 'num', value });
  return { kind: 'call', name: RANK_FN, args: [num(rows), num(columns), ...entries] };
}
