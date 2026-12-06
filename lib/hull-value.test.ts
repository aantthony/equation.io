/** hull(P) as a tuple of corners (lib/hull-value.ts), and what rows build on it. */
import { describe, expect, it } from 'vitest';
import { analyzePrepared, prepareDocument } from './analysis.ts';
import { type Expr, evaluate } from './expr.ts';
import { GLSL_PRELUDE, toGLSL, withHelpers } from './glsl.ts';
import { HULL_FN, HULL_GLSL_MAX, hullCoord } from './hull-value.ts';
import { compileProg, run } from './vm.ts';

describe('hullCoord', () => {
  // A square with a point inside and one on an edge: four corners.
  const square = [0, 0, 2, 0, 1, 1, 2, 2, 0, 2, 1, 0];
  const corner = (k: number) => [hullCoord(k, 0, ...square), hullCoord(k, 1, ...square)];

  it('walks the corners anticlockwise from the lowest of the leftmost', () => {
    expect([0, 1, 2, 3].map(corner)).toEqual([
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
    ]);
  });

  it('repeats the last corner for every point that is not one', () => {
    expect(corner(4)).toEqual([0, 2]);
    expect(corner(5)).toEqual([0, 2]);
  });

  it('has no value for a point that has none', () => {
    expect(hullCoord(0, 0, 0, 0, NaN, 1)).toBeNaN();
    expect(hullCoord(0, 0, 1)).toBeNaN();
  });
});

const POINTS = ['A = (0, 0)', 'B = (4, 0)', 'C = (0, 3)', 'P = [A, B, C]'];
/** Half the way round a tuple of points: the mean width of a hull. */
const W = 'W(Q) = sum[k=1..count(Q)] |Q[k] - Q[mod(k, count(Q)) + 1]|/2';
const last = (rows: string[], time = 0) => {
  const analysis = analyzePrepared(prepareDocument(rows), { time, readouts: true });
  expect(analysis.rows.slice(0, -1).map(r => r.error)).toEqual(rows.slice(0, -1).map(() => undefined));
  return { analysis, r: analysis.rows.at(-1)! };
};
const info = (row: string, pre = [...POINTS, W]) => last([...pre, row]).r.info;
const error = (row: string, pre = [...POINTS, W]) => last([...pre, row]).r.error;
const value = (row: string, pre = [...POINTS, W]) => Number(info(row, pre)!.replace(/^[=≈] /, ''));

describe('hull(…) as a value', () => {
  it('is a tuple as long as its points', () => {
    expect(info('count(hull(P))')).toBe('= 3');
    expect(info('count(hull(P, (1, 1), (5, 5)))')).toBe('= 5');
    expect(info('H = hull(P, (1, 1))')).toBeUndefined();
    expect(info('count(H)', [...POINTS, 'H = hull(P, (1, 1))'])).toBe('= 4');
    expect(info('|H[2] - H[1]|', [...POINTS, 'H = hull(P)'])).toBe('= 4');
  });

  it('stays the figure as a row, and through a transform', () => {
    for (const row of ['hull(P)', '2 hull(P) + (1, 1)', 'rotate(hull(P), 1)', 'polygon(hull(P))']) {
      const { r } = last([...POINTS, row]);
      expect(r.error).toBeUndefined();
      expect(r.info).toBeUndefined();
    }
  });

  it('lets a function walk it: half the way round is the mean width', () => {
    expect(info('W(hull(P))')).toBe('= 6');
    expect(info('W(hull(A, B, C))')).toBe('= 6');
    expect(info('W(hull(A, B))')).toBe('= 4');
    expect(info('W(hull(P)) log2(4)')).toBe('= 12');
    // A point inside the hull adds nothing; one outside does.
    expect(info('W(hull(P, (1, 1)))')).toBe('= 6');
    expect(info('W(hull(P, (4, 3)))')).toBe('= 7');
    expect(info('W(hull(2 P + (1, 0)))')).toBe('= 12');
    expect(info('W(H)', [...POINTS, W, 'H = hull(P, (1, 1))'])).toBe('= 6');
  });

  it('adds over Minkowski sums', () => {
    // Independent lists cross: every sum of a point of each.
    const sets = [...POINTS, W, 'Q = [(0, 0), (1, 2), (-1, 1)]'];
    expect(info('count(hull(P + Q))', sets)).toBe('= 9');
    expect(value('W(hull(P + Q))', sets)).toBeCloseTo(value('W(hull(P)) + W(hull(Q))', sets), 4);
  });

  it('follows its points: a slider, t, a parameter', () => {
    const rows = [...POINTS, W, 'a = 4', 'W(hull(P, (a, 3 + sin(t))))'];
    expect(last(rows, 0).r.info).toBe('= 7');
    expect(last(rows, Math.PI / 2).r.info).toBe('≈ 7.56155');
    expect(info('f(4)', [...POINTS, W, 'f(c) = W(hull(P, (c, 3)))'])).toBe('= 7');
  });

  it('takes a point of the plane: a field and its level curves', () => {
    for (const row of ['W(hull(P, (x, y))) - W(hull(P))', 'W(hull(P, (x, y))) = 9']) {
      const { r } = last([...POINTS, W, row]);
      expect(r.error).toBeUndefined();
    }
  });

  it('reads corners in the plane only, and not too many', () => {
    expect(error('count(hull(V))', ['V = ([0, 2], [0, 2], [0, 2])'])).toMatch(/in the plane/);
    expect(error('count(hull(L))', ['L = ([1..6], [1..6])'])).toMatch(/at most 32 points \(got 36\)/);
    expect(error('count(hull(3, 4))')).toMatch(/hull takes points of the plane/);
    // A name nothing defines is said to be that.
    expect(error('W(hull(R))')).toBe('Unknown variable: R. Define "R = 1" to make a slider.');
  });
});

describe('a tuple as an argument', () => {
  it('arrives whole, named or written out', () => {
    expect(info('W(((0, 0), (4, 0), (0, 3)))')).toBe('= 6');
    expect(info('W(T)', [W, 'T = ((0, 0), (4, 0), (0, 3))'])).toBe('= 6');
    expect(info('avg(S)', ['L = [1, 2, 6]', 'S = sort(L)', 'avg(s) = mean(s)'])).toBe('= 3');
  });

  it('still hands a list over a member at a time', () => {
    expect(info('avg(L)', ['L = [1, 2, 6]', 'avg(s) = mean(s)'])).toMatch(/^= \[1, 2, 6\]/);
  });
});

describe('a list reduced inside an average over an interval', () => {
  const rows = [...POINTS, W, 'h(q) = max(P.x cos(q) + P.y sin(q))', 's(q) = h(q) + h(q + pi)', 'g = interval(0, pi)'];

  it('is a number there: the support function, and Cauchy’s formula', () => {
    expect(info('h(0)', rows)).toBe('= 4');
    expect(info('s(pi/2)', rows)).toBe('= 3');
    expect(value('pi/2 mean(s(g))', rows)).toBeCloseTo(6, 4);
    expect(value('pi/2 mean(max(P.x cos(g) + P.y sin(g)) - min(P.x cos(g) + P.y sin(g)))', rows)).toBeCloseTo(6, 4);
  });

  it('plots against the interval, and bounds a region', () => {
    for (const row of ['(g, s(g))', '-h(0.6 + pi) < x cos(0.6) + y sin(0.6) < h(0.6)']) {
      expect(last([...rows, row]).r.error).toBeUndefined();
    }
  });

  it('leaves a list that is not reduced a multiset', () => {
    // 6x, a function of x: not an integral over it.
    expect(info('total(L x)', ['L = [1, 2, 3]'])).toMatch(/^scalar field/);
  });
});

describe(`${HULL_FN} as a call`, () => {
  const num = (v: number): Expr => ({ kind: 'num', value: v });
  const call = (k: number, c: number, coordinates: Expr[]): Expr => ({
    kind: 'call',
    name: HULL_FN,
    args: [num(k), num(c), ...coordinates],
  });
  const x: Expr = { kind: 'var', name: 'x' };
  const triangle = [0, 0, 4, 0].map(num);

  it('evaluates and runs compiled', () => {
    const e = call(1, 0, [...triangle, x, num(3)]);
    expect(evaluate(e, { x: 0 })).toBe(4);
    const prog = compileProg(e, new Map([['x', 0]]));
    expect(run(prog, [0], new Float64Array(prog.depth))).toBe(4);
    // With the third point at (4, 3) it is the second corner's turn.
    expect(evaluate(call(2, 1, [...triangle, x, num(3)]), { x: 4 })).toBe(3);
  });

  it('wraps the hull once in a shader, ahead of every read of a corner', () => {
    const points = [...triangle, x, num(3)];
    const e: Expr = { kind: 'bin', op: '+', a: call(2, 1, points), b: call(0, 0, points) };
    const glsl = toGLSL(e);
    const [, hull] =
      /^\((eq_loop_[0-9a-f]+)\(vec2\[3\]\(vec2\(0\.0, 0\.0\), vec2\(4\.0, 0\.0\), vec2\(x, 3\.0\)\)\), /.exec(glsl)!;
    expect(glsl.split(`${hull}(`).length).toBe(2);
    expect(glsl).toContain(`(${hull}_h[2].y + ${hull}_h[0].x)`);
    expect(withHelpers(`${GLSL_PRELUDE}\nfloat f(float x) { return ${glsl}; }`)).toContain(`vec2 ${hull}_h[3];`);
    // Other points keep their own corners.
    expect(toGLSL(call(0, 0, [...triangle, x, num(5)]))).not.toContain(hull);
    const many = Array.from({ length: 2 * (HULL_GLSL_MAX + 1) }, (_, k) => (k ? num(k) : x));
    expect(() => toGLSL(call(0, 0, many))).toThrow(/at most 16/);
  });
});

describe('what reading hulls as values leaves alone', () => {
  const rows = (rs: string[]) => analyzePrepared(prepareDocument(rs), { time: 0, readouts: true }).rows;

  it('keeps a restricted or labelled hull a figure, not its corners', () => {
    for (const row of ['{a > 0: hull(P)}', 'label(hull(P), "S")']) {
      const r = rows([...POINTS, 'a = 1', row]).at(-1)!;
      expect(r.cls?.object.kind).not.toBe('list');
    }
  });

  it('still asks for a bounded set when a condition bounds one side only', () => {
    expect(rows(['max({y > 0, 0 < x < 1: x y})'])[0].error).toMatch(/bounded set/);
  });

  it('names a matrix with a number for a row, rather than failing inside', () => {
    expect(rows(['s_0 = (1, 2)', 's_{n+1} = ((1, 2), 3) s_n'])[1].error).toMatch(/matrix is a tuple of rows/);
  });
});
