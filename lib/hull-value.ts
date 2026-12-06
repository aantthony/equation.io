/**
 * `hull(P)` as a value: the corners of the convex hull of plane points, in
 * order — a tuple (docs/multisets.md §3), where the row `hull(P)` is the
 * figure.
 *
 * Which points are corners depends on where they are, and they may move (a
 * slider, t, even x and y), while a tuple's length is fixed when the row
 * compiles. So the tuple is as long as the points given: the corners,
 * anticlockwise from the lowest of the leftmost, then the last corner again
 * for every point that is not one. Walking it round — each position to the
 * next, the last to the first — walks the hull, the repeats adding nothing.
 *
 * Each coordinate is one call, `[hull](k, c, x1, y1, …)`: coordinate c of
 * position k (both from 0). On the CPU the hull is built by lib/hull.ts, once
 * for all the calls that share their points; in a shader, by eq_hull2
 * (lib/glsl.ts).
 */

import { hull2 } from './hull.ts';

export const HULL_FN = '[hull]';
/** Stands in a resolved expression for "these points' hull, as a tuple":
 *  object lowering, which knows what the points are, writes the tuple out. */
export const HULL_TUPLE = '[hulltuple]';

/** Points one hull value takes: its tuple holds every point's coordinates
 *  in every coordinate. */
export const HULL_VALUE_MAX = 32;
/** Points a shader's copy takes (a row where they depend on x and y). */
export const HULL_GLSL_MAX = 16;

let last: { values: Float64Array; corners: Array<[number, number]> } | null = null;

/**
 * Coordinate c of position k of the hull of the points whose coordinates are
 * `count` numbers of `read` from `from`, flat. A row reads every coordinate
 * of every corner, each a call with the same points, so the corners are kept
 * for the next call that brings those points again.
 */
export function hullAt(k: number, c: number, read: ArrayLike<number>, from: number, count: number): number {
  if (count < 2 || count % 2) return NaN;
  let kept = last !== null && last.values.length === count;
  for (let i = 0; kept && i < count; i++) kept = read[from + i] === last!.values[i];
  if (!kept) {
    const values = new Float64Array(count);
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < count; i++) {
      values[i] = read[from + i];
      // (NaN is never kept, and never a corner.)
      if (!Number.isFinite(values[i])) return NaN;
      if (i % 2) pts.push([values[i - 1], values[i]]);
    }
    last = { values, corners: hull2(pts) };
  }
  const all = last!.corners;
  const at = all[Math.min(k, all.length - 1)];
  return at ? at[c] : NaN;
}

/** `[hull](k, c, x1, y1, …)`: coordinate c of the hull's position k. */
export const hullCoord = (k: number, c: number, ...values: number[]): number => hullAt(k, c, values, 0, values.length);
