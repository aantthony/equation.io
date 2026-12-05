/** support(P, n), width(P, n) and meanwidth(P): lib/mean-width.ts, lib/convex.ts. */
import { describe, expect, it } from 'vitest';
import { analyzePrepared, prepareDocument } from './analysis.ts';
import { type Expr, evaluate } from './expr.ts';
import { toGLSL } from './glsl.ts';
import { MEAN_WIDTH_FN, MEAN_WIDTH_GLSL_MAX, meanWidth } from './mean-width.ts';
import { plotReadout } from './plot.ts';
import { compileProg, run } from './vm.ts';

type P = number[];
const flat = (points: P[]) => points.flat();
const cube = (a: number): P[] => [0, a].flatMap(x => [0, a].flatMap(y => [0, a].map(z => [x, y, z])));

/** π · the mean of the support function over the circle, or 4 · over the
 *  sphere: the mean width by its definition, to compare the hull against. */
function byDirections(points: P[], dim: 2 | 3, n = 20000): number {
  let sum = 0;
  for (let k = 0; k < n; k++) {
    let u: number[];
    if (dim === 2) {
      const a = (2 * Math.PI * (k + 0.5)) / n;
      u = [Math.cos(a), Math.sin(a)];
    } else {
      // A Fibonacci lattice: even over the sphere.
      const z = 1 - (2 * (k + 0.5)) / n;
      const a = Math.PI * (1 + Math.sqrt(5)) * k;
      const r = Math.sqrt(1 - z * z);
      u = [r * Math.cos(a), r * Math.sin(a), z];
    }
    sum += Math.max(...points.map(p => p.reduce((s, c, i) => s + c * u[i], 0)));
  }
  return ((dim === 2 ? Math.PI : 4) * sum) / n;
}

describe('meanWidth', () => {
  it('is half the perimeter of a plane hull', () => {
    expect(
      meanWidth(
        flat([
          [0, 0],
          [4, 0],
          [0, 3],
        ]),
        2,
      ),
    ).toBe(6);
    // Interior, repeated and collinear points change nothing.
    expect(
      meanWidth(
        flat([
          [0, 0],
          [4, 0],
          [0, 3],
          [1, 1],
          [2, 0],
          [4, 0],
        ]),
        2,
      ),
    ).toBe(6);
  });

  it('gives a segment its length and a point nothing', () => {
    expect(meanWidth([1, 2], 2)).toBe(0);
    expect(meanWidth([1, 2, 1, 2], 2)).toBe(0);
    expect(meanWidth([0, 0, 3, 4], 2)).toBe(5);
    expect(meanWidth([0, 0, 1.5, 2, 3, 4], 2)).toBe(5);
    expect(meanWidth([0, 0, 0, 1, 2, 2], 3)).toBe(3);
    expect(meanWidth([], 2)).toBe(0);
  });

  it('gives a flat figure in space what it has in its plane', () => {
    // A 3 by 4 rectangle, tilted: half its perimeter.
    const tilted = [
      [0, 0, 0],
      [3, 0, 0],
      [3, 2.4, 3.2],
      [0, 2.4, 3.2],
    ];
    expect(meanWidth(flat(tilted), 3)).toBeCloseTo(7, 12);
  });

  it('sums edge length × the angle between the faces at it, over 2π', () => {
    // A cube of side a is the sum of three segments of length a.
    expect(meanWidth(flat(cube(2)), 3)).toBeCloseTo(6, 12);
    const octahedron = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];
    expect(meanWidth(flat(octahedron), 3)).toBeCloseTo((12 * Math.SQRT2 * Math.acos(1 / 3)) / (2 * Math.PI), 12);
    const tetrahedron = [
      [1, 1, 1],
      [1, -1, -1],
      [-1, 1, -1],
      [-1, -1, 1],
    ];
    expect(meanWidth(flat(tetrahedron), 3)).toBeCloseTo(
      (6 * 2 * Math.SQRT2 * (Math.PI - Math.acos(1 / 3))) / (2 * Math.PI),
      12,
    );
  });

  it('agrees with the average of the support function over directions', () => {
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 4 - 2;
    const plane = Array.from({ length: 12 }, () => [random(), random()]);
    const space = Array.from({ length: 30 }, () => [random(), random(), random()]);
    expect(meanWidth(flat(plane), 2)).toBeCloseTo(byDirections(plane, 2), 5);
    expect(meanWidth(flat(space), 3)).toBeCloseTo(byDirections(space, 3), 3);
  });

  it('adds over Minkowski sums and ignores translation', () => {
    const k = [
      [0, 0, 0],
      [2, 0, 0],
      [1, 1.5, 0],
      [0.5, 0.5, 2],
    ];
    const l = [
      [0, 0, 0],
      [0, 1, 1],
      [-1, 0.5, 2],
      [1, 1, -1],
    ];
    const sum = k.flatMap(p => l.map(q => p.map((c, i) => c + q[i])));
    expect(meanWidth(flat(sum), 3)).toBeCloseTo(meanWidth(flat(k), 3) + meanWidth(flat(l), 3), 10);
    expect(meanWidth(flat(k.map(p => p.map(c => c + 7))), 3)).toBeCloseTo(meanWidth(flat(k), 3), 10);
  });

  it('has no value for a point that has none', () => {
    expect(meanWidth([0, 0, NaN, 1, 2, 2], 2)).toBeNaN();
    expect(meanWidth([0, 0, 1], 2)).toBeNaN();
  });
});

const POINTS = ['A = (0, 0)', 'B = (4, 0)', 'C = (0, 3)', 'P = [A, B, C]'];
const last = (rows: string[], time = 0) => {
  const analysis = analyzePrepared(prepareDocument(rows), { time, readouts: true });
  expect(analysis.rows.slice(0, -1).map(r => r.error)).toEqual(rows.slice(0, -1).map(() => undefined));
  return { analysis, r: analysis.rows.at(-1)! };
};
const info = (row: string, pre = POINTS) => last([...pre, row]).r.info;
const error = (row: string, pre = POINTS) => last([...pre, row]).r.error;

describe('meanwidth(…)', () => {
  it('reads a list, points written out, or a figure', () => {
    expect(info('meanwidth(P)')).toBe('= 6');
    expect(info('meanwidth(A, B, C)')).toBe('= 6');
    expect(info('meanwidth((0, 0), (4, 0), (0, 3))')).toBe('= 6');
    expect(info('meanwidth(hull(P))')).toBe('= 6');
    expect(info('meanwidth(segment(A, B))')).toBe('= 4');
    expect(info('meanwidth(A, B)')).toBe('= 4');
    expect(info('meanwidth(A)')).toBe('= 0');
    expect(info('meanwidth(P) log2(4)')).toBe('= 12');
  });

  it('takes a computed list whole', () => {
    // A point inside the hull adds nothing; one outside does.
    expect(info('meanwidth([P, (1, 1)])')).toBe('= 6');
    expect(info('meanwidth([P, (4, 3)])')).toBe('= 7');
    expect(info('meanwidth(2 P + (1, 0))')).toBe('= 12');
    // Independent lists cross: every sum of a point of each.
    const sets = [...POINTS, 'Q = [(0, 0), (1, 2), (-1, 1)]'];
    expect(info('count(P + Q)', sets)).toBe('= 9');
    expect(info('meanwidth(P + Q)', sets)).toBe(info('meanwidth(P) + meanwidth(Q)', sets));
  });

  it('measures a solid', () => {
    const cubeRows = ['V = ([0, 2], [0, 2], [0, 2])'];
    expect(info('meanwidth(V)', cubeRows)).toBe('= 6');
    expect(info('meanwidth(hull(V))', cubeRows)).toBe('= 6');
  });

  it('follows sliders and t, computed once per frame', () => {
    const rows = [...POINTS, 's = 2', 'meanwidth(s P + (t, 0))'];
    for (const time of [0, 1.5]) {
      const { analysis, r } = last(rows, time);
      expect(r.error).toBeUndefined();
      expect(plotReadout(r.cpu!, { ...analysis.constEnv, t: time })).toBe('= 12');
    }
    // A row that draws reads the width as one hidden constant, not a hull per pixel.
    const { analysis, r } = last([...POINTS, 'y = meanwidth(P) x']);
    expect(r.error).toBeUndefined();
    const hidden = [...analysis.defs.consts.keys()].filter(n => n.startsWith('#'));
    expect(hidden).toHaveLength(1);
    expect(analysis.constEnv[hidden[0]]).toBe(6);
  });

  it('is a field of the plane where a point is (x, y)', () => {
    expect(error('meanwidth([P, (x, y)]) - meanwidth(P)')).toBeUndefined();
    expect(error('meanwidth([P, (x, y)]) = 8')).toBeUndefined();
    expect(error('(u, meanwidth([A, B, (u, 2)]))')).toBeUndefined();
  });

  it('refuses what is not points', () => {
    expect(error('meanwidth(3)')).toMatch(/meanwidth takes points/);
    expect(error('meanwidth([1, 2])')).toMatch(/meanwidth takes points/);
    expect(error('meanwidth([])')).toMatch(/meanwidth takes points/);
    expect(error('meanwidth([A, (1, 1, 1)])')).toMatch(/matching dimensions/);
  });

  it('can be the name of a document’s own function', () => {
    expect(info('meanwidth(3)', ['meanwidth(s) = 2 s'])).toBe('= 6');
  });
});

describe('support(P, n) and width(P, n)', () => {
  it('reach along a direction, and across it', () => {
    expect(info('support(P, (1, 0))')).toBe('= 4');
    expect(info('support(P, (0, -1))')).toBe('= 0');
    expect(info('support(P, (0, 2))')).toBe('= 6');
    expect(info('width(P, (1, 0))')).toBe('= 4');
    // The shadow's length does not depend on how long n is.
    expect(info('width(P, (0, 2))')).toBe('= 3');
    expect(info('width(P, n)', [...POINTS, 'n = (3, 4)'])).toBe('= 2.4');
    expect(info('width(V, (1, 1, 1))', ['V = ([0, 2], [0, 2], [0, 2])'])).toMatch(/^≈ 3\.4641/);
  });

  it('broadcast over a list of directions, not over the points', () => {
    expect(info('width(P, (cos(th), sin(th)))', [...POINTS, 'th = [0, 1] pi/2'])).toBe('= [4, 3]');
  });

  it('average to the mean width (Cauchy)', () => {
    const rows = [...POINTS, 'g = interval(0, pi)'];
    expect(info('pi/2 mean(width(P, (cos(g), sin(g))))', rows)).toBe('≈ 6');
    expect(info('max(width(P, (cos(g), sin(g))))', rows)).toBe('≈ 5');
    expect(info('min(width(P, (cos(g), sin(g))))', rows)).toBe('≈ 2.4');
    expect(error('(g, width(P, (cos(g), sin(g))))', rows)).toBeUndefined();
  });

  it('draw in the plane', () => {
    expect(error('support(P, (x, y)) = 1')).toBeUndefined();
    expect(error('-support(P, -(1, 1)) < x + y < support(P, (1, 1))')).toBeUndefined();
  });

  it('refuse a missing or mismatched direction', () => {
    expect(error('support(P)')).toMatch(/support takes points and a direction/);
    expect(error('width(P, (1, 1, 1))')).toMatch(/direction with 2 coordinates/);
    expect(error('width(3, (1, 0))')).toMatch(/width takes points and a direction/);
  });
});

describe('[meanwidth] on every evaluator', () => {
  const num = (value: number): Expr => ({ kind: 'num', value });
  const call = (dim: number, coordinates: Expr[]): Expr => ({
    kind: 'call',
    name: MEAN_WIDTH_FN,
    args: [num(dim), ...coordinates],
  });
  const x: Expr = { kind: 'var', name: 'x' };
  const triangle = [0, 0, 4, 0].map(num);

  it('evaluates and runs compiled', () => {
    const e = call(2, [...triangle, x, num(3)]);
    expect(evaluate(e, { x: 0 })).toBe(6);
    const prog = compileProg(e, new Map([['x', 0]]));
    expect(run(prog, [0], new Float64Array(prog.depth))).toBe(6);
    expect(run(prog, [4], new Float64Array(prog.depth))).toBe(6);
  });

  it('hands a shader its plane points as an array', () => {
    const glsl = toGLSL(call(2, [...triangle, x, num(3)]));
    expect(glsl).toMatch(new RegExp(`^eq_meanwidth2\\(vec2\\[${MEAN_WIDTH_GLSL_MAX}\\]\\(vec2\\(0\\.0, 0\\.0\\), `));
    expect(glsl).toMatch(/vec2\(x, 3\.0\)/);
    expect(glsl).toMatch(/, 3\)$/);
  });

  it('refuses a shader points in space, or too many', () => {
    expect(() => toGLSL(call(3, [x, num(0), num(0), ...triangle, num(1), num(1)]))).toThrow(/points in space/);
    const many = Array.from({ length: 2 * (MEAN_WIDTH_GLSL_MAX + 1) }, (_, k) => (k ? num(k) : x));
    expect(() => toGLSL(call(2, many))).toThrow(/at most 16/);
  });
});
