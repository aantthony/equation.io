/**
 * Convex geometry of a finite set of points: `support(P, n)`, `width(P, n)`
 * and `meanwidth(P)`.
 *
 * All three read the points only through their convex hull, and take them
 * whole — a list, a figure (`hull(P)`, `segment(A, B)`) or points written
 * out — rather than one member at a time:
 *
 * - `support(P, n)` is the support function max ⟨p, n⟩ over the points: how
 *   far the set reaches along n. It is a maximum of dot products, written
 *   out, so n may be anything a number may be — a slider, t, (x, y), an
 *   angle over an interval.
 * - `width(P, n)` is the length of the set's shadow on a line along n:
 *   (support(P, n) + support(P, −n))/|n|.
 * - `meanwidth(P)` is the width averaged over every direction, scaled so a
 *   segment has its own length (lib/mean-width.ts): half the perimeter of a
 *   plane hull. Which points are extreme depends on their values, so it
 *   stays one call, evaluated from them — once per frame where they depend
 *   only on sliders, points and t (docs/frame-constants-plan.md).
 */

import { type Expr, childrenOf, mapChildren } from './expr.ts';
import { CONVEX_FNS, MEAN_WIDTH_FN, MEAN_WIDTH_MAX } from './mean-width.ts';
import { heldExpr } from './pga.ts';

export const mentionsConvex = (e: Expr): boolean =>
  (e.kind === 'call' && CONVEX_FNS.has(e.name)) || childrenOf(e).some(mentionsConvex);

const num = (value: number): Expr => ({ kind: 'num', value });
const bin = (op: '+' | '-' | '*' | '/' | '^', a: Expr, b: Expr): Expr => ({ kind: 'bin', op, a, b });
const call = (name: string, ...args: Expr[]): Expr => ({ kind: 'call', name, args });

/** Neighbours paired and halved, so a long list nests log₂ n deep (as
 *  list.ts folds its reductions). */
function fold(items: readonly Expr[], join: (a: Expr, b: Expr) => Expr): Expr {
  let level = [...items];
  while (level.length > 1) {
    const next: Expr[] = [];
    for (let k = 0; k < level.length; k += 2) next.push(k + 1 < level.length ? join(level[k], level[k + 1]) : level[k]);
    level = next;
  }
  return level[0];
}

const USAGE: Record<string, string> = {
  meanwidth: 'meanwidth takes points: meanwidth(A, B, C), or meanwidth(P) for a list of points.',
  support: 'support takes points and a direction: support(P, (1, 0)), with P a list of points.',
  width: 'width takes points and a direction: width(P, (1, 0)), with P a list of points.',
};

/**
 * Every `support`, `width` and `meanwidth` call in `e`, written out.
 * `pointsOf` answers with the coordinates of each point an argument holds —
 * already lowered to numbers — or null where it is not points.
 */
export function lowerConvex(e: Expr, pointsOf: (arg: Expr) => Expr[][] | null): Expr {
  const walk = (n: Expr): Expr => {
    if (n.kind !== 'call' || !CONVEX_FNS.has(n.name)) return mentionsConvex(n) ? mapChildren(n, walk) : n;
    const name = n.name;
    const args = n.args.map(walk);
    const whole = name === 'meanwidth' ? args : args.slice(0, 1);
    if (!whole.length || (name !== 'meanwidth' && args.length !== 2)) throw new Error(USAGE[name]);
    const points: Expr[][] = [];
    for (const arg of whole) {
      const found = pointsOf(arg);
      if (!found) throw new Error(USAGE[name]);
      points.push(...found);
    }
    const dim = points[0].length;
    if (points.some(p => p.length !== dim)) throw new Error(`${name} needs points with matching dimensions.`);
    if (dim !== 2 && dim !== 3) throw new Error(`${name} takes points of the plane or of space.`);
    if (points.length > MEAN_WIDTH_MAX)
      throw new Error(`${name} takes at most ${MEAN_WIDTH_MAX} points (got ${points.length}).`);

    if (name === 'meanwidth') {
      // One point has no width, and two are a segment: its length.
      if (points.length === 1) return num(0);
      if (points.length === 2) {
        const [a, b] = points;
        return call(
          'sqrt',
          fold(
            a.map((c, k) => bin('^', bin('-', c, b[k]), num(2))),
            (x, y) => bin('+', x, y),
          ),
        );
      }
      return heldExpr(call(MEAN_WIDTH_FN, num(dim), ...points.flat()));
    }

    // The direction, coordinate by coordinate: written out, or read off a
    // point-valued expression (a named vector, a list of directions).
    const direction = args[1];
    if (direction.kind === 'vec' && direction.items.length !== dim)
      throw new Error(`${name} needs a direction with ${dim} coordinates, like the points.`);
    const along = Array.from({ length: dim }, (_, k): Expr =>
      direction.kind === 'vec'
        ? direction.items[k]
        : { kind: 'comp', value: direction, index: k, arity: dim, functionName: name },
    );
    const reach = points.map(p =>
      fold(
        p.map((c, k) => bin('*', c, along[k])),
        (x, y) => bin('+', x, y),
      ),
    );
    const most = fold(reach, (x, y) => call('max', x, y));
    if (name === 'support') return most;
    const least = fold(reach, (x, y) => call('min', x, y));
    const length = call(
      'sqrt',
      fold(
        along.map(c => bin('^', c, num(2))),
        (x, y) => bin('+', x, y),
      ),
    );
    return bin('/', bin('-', most, least), length);
  };
  return walk(e);
}
