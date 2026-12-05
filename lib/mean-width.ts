/**
 * The mean width of a finite set of points — the numeric half of
 * `meanwidth(…)`.
 *
 * The width of a set in a direction is the length of its shadow on a line in
 * that direction; the mean width averages it over every direction, scaled so
 * a segment has its own length. With a standard Gaussian vector g,
 *
 *     W(S) = √(2π) · E max_{s ∈ S} ⟨g, s⟩,
 *
 * which depends on S only through its convex hull, does not change when the
 * set is moved or put in a larger space, and adds over Minkowski sums. For a
 * plane polygon it is half the perimeter (Cauchy); for a solid it is
 * (1/2π) Σ (edge length × the angle its two faces' normals turn through).
 * A flat figure in space is a solid whose two faces turn through π at every
 * edge, which is the half perimeter again.
 *
 * Which points are extreme is only known from their values, so the hull is
 * built here (lib/hull.ts) each time the points move.
 */

import { hull2, hull3, type HullFace } from './hull.ts';

/** The call `meanwidth(…)` lowers to: the dimension (2 or 3), then every
 *  point's coordinates, flat. Evaluated here on the CPU; in a shader, by the
 *  eq_meanwidth2 of lib/glsl.ts (plane points only). */
export const MEAN_WIDTH_FN = '[meanwidth]';

/** The functions that take a set of points whole, through its convex hull
 *  (lib/convex.ts writes them out). */
export const CONVEX_FNS: ReadonlySet<string> = new Set(['support', 'width', 'meanwidth']);

/** Points one `meanwidth(…)` takes: the hull is rebuilt whenever one moves. */
export const MEAN_WIDTH_MAX = 2000;
/** Points a shader's copy takes (a row where they depend on x and y): it
 *  wraps the hull per pixel, which is quadratic in them. */
export const MEAN_WIDTH_GLSL_MAX = 16;

type P3 = [number, number, number];

/** Half the length of a closed outline (a segment's outline goes out and back). */
function halfLoop(outline: ReadonlyArray<readonly number[]>): number {
  let length = 0;
  for (let k = 0; k < outline.length; k++) {
    const a = outline[k];
    const b = outline[(k + 1) % outline.length];
    length += Math.hypot(...a.map((c, i) => c - b[i]));
  }
  return length / 2;
}

function solidWidth(faces: readonly HullFace[]): number {
  // Every edge of a solid lies on two faces, which share the very vertex
  // objects hull3 kept: the angle between their outward normals, times the
  // edge, summed.
  const ids = new Map<P3, number>();
  const id = (p: P3): number => ids.get(p) ?? (ids.set(p, ids.size), ids.size - 1);
  const first = new Map<string, P3>();
  let sum = 0;
  for (const { outline } of faces) {
    // Newell's normal: exact for a flat convex outline, whatever its corners.
    const n: P3 = [0, 0, 0];
    for (let k = 0; k < outline.length; k++) {
      const a = outline[k];
      const b = outline[(k + 1) % outline.length];
      n[0] += (a[1] - b[1]) * (a[2] + b[2]);
      n[1] += (a[2] - b[2]) * (a[0] + b[0]);
      n[2] += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const size = Math.hypot(...n);
    const unit: P3 = [n[0] / size, n[1] / size, n[2] / size];
    for (let k = 0; k < outline.length; k++) {
      const a = outline[k];
      const b = outline[(k + 1) % outline.length];
      const [lo, hi] = [id(a), id(b)].sort((p, q) => p - q);
      const key = `${lo},${hi}`;
      const other = first.get(key);
      if (!other) {
        first.set(key, unit);
        continue;
      }
      const cross = Math.hypot(
        unit[1] * other[2] - unit[2] * other[1],
        unit[2] * other[0] - unit[0] * other[2],
        unit[0] * other[1] - unit[1] * other[0],
      );
      const dot = unit[0] * other[0] + unit[1] * other[1] + unit[2] * other[2];
      sum += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * Math.atan2(cross, dot);
    }
  }
  return sum / (2 * Math.PI);
}

/** The mean width of the points whose coordinates are `values`, flat. */
export function meanWidth(values: readonly number[], dim: number): number {
  if ((dim !== 2 && dim !== 3) || values.length % dim) return NaN;
  if (!values.every(Number.isFinite)) return NaN;
  if (dim === 2) {
    const pts: Array<[number, number]> = [];
    for (let k = 0; k < values.length; k += 2) pts.push([values[k], values[k + 1]]);
    return halfLoop(hull2(pts));
  }
  const pts: P3[] = [];
  for (let k = 0; k < values.length; k += 3) pts.push([values[k], values[k + 1], values[k + 2]]);
  const faces = hull3(pts);
  // Flat in space: one face (a polygon, a segment or a point).
  if (faces.length <= 1) return faces.length ? halfLoop(faces[0].outline) : 0;
  return solidWidth(faces);
}

/** `[meanwidth](dim, x1, y1, …)` as the evaluator calls it. */
export const meanWidthFn = (dim: number, ...values: number[]): number => meanWidth(values, dim);
