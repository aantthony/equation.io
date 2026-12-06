/** rank(M) and rank(T, i, …): counted from numbers (lib/rank.ts). */
import { describe, expect, it } from 'vitest';
import { analyzePrepared, prepareDocument } from './analysis.ts';
import { type Expr, evaluate } from './expr.ts';
import { GLSL_PRELUDE, toGLSL, withHelpers } from './glsl.ts';
import { RANK_FN, RANK_GLSL_MAX, rankValue } from './rank.ts';
import { compileProg, run } from './vm.ts';

describe('rankValue', () => {
  it('counts independent rows', () => {
    expect(rankValue(2, 2, 1, 2, 3, 4)).toBe(2);
    expect(rankValue(2, 2, 1, 2, 2, 4)).toBe(1);
    expect(rankValue(3, 3, 1, 2, 3, 4, 5, 6, 7, 8, 9)).toBe(2);
    expect(rankValue(2, 3, 1, 2, 3, 2, 4, 6)).toBe(1);
    expect(rankValue(3, 2, 1, 0, 0, 1, 1, 1)).toBe(2);
    expect(rankValue(2, 2, 0, 0, 0, 0)).toBe(0);
  });

  it('takes rounding for dependence, and nothing more', () => {
    expect(rankValue(2, 2, 0.1, 0.2, 0.1 + 0.2, 0.6000000000000001)).toBe(1);
    expect(rankValue(2, 2, 1, 2, 2, 4.000001)).toBe(2);
    // Scale does not matter.
    expect(rankValue(2, 2, 1e-20, 2e-20, 3e-20, 4e-20)).toBe(2);
    expect(rankValue(2, 2, 1e20, 2e20, 2e20, 4e20)).toBe(1);
    // Nor do entries of very different sizes.
    expect(rankValue(2, 2, 1e11, 0, 0, 1)).toBe(2);
  });

  it('has no value without its numbers', () => {
    expect(rankValue(2, 2, 1, NaN, 3, 4)).toBeNaN();
    expect(rankValue(2, 2, 1, 2, 3)).toBeNaN();
  });
});

const last = (rows: string[], time = 0) => {
  const analysis = analyzePrepared(prepareDocument(rows), { time, readouts: true });
  expect(analysis.rows.slice(0, -1).map(r => r.error)).toEqual(rows.slice(0, -1).map(() => undefined));
  return analysis.rows.at(-1)!;
};
const info = (...rows: string[]) => last(rows).info;
const error = (...rows: string[]) => last(rows).error;
const GHZ = 'G = (1, 0) ⊗ (1, 0) ⊗ (1, 0) + (0, 1) ⊗ (0, 1) ⊗ (0, 1)';

describe('rank(M)', () => {
  it('reads out for a matrix of any shape', () => {
    expect(info('rank(((1, 2), (3, 4)))')).toBe('= 2');
    expect(info('rank(((1, 2), (2, 4)))')).toBe('= 1');
    expect(info('M = ((1, 2, 3), (4, 5, 6), (7, 8, 9))', 'rank(M)')).toBe('= 2');
    expect(info('rank(((1, 2, 3), (2, 4, 6)))')).toBe('= 1');
    expect(info('X = ((0, 0), (1, 1), (2, 2), (3, 3))', 'rank(X)')).toBe('= 1');
    expect(info('rank((1, 2) ⊗ (3, 4, 5))')).toBe('= 1');
    expect(info('rank(((0, 0), (0, 0)))')).toBe('= 0');
    expect(info('rank((1, 2, 3, 4))')).toBe('= 1');
  });

  it('takes a matrix past 3×3, and algebra on one', () => {
    const C = 'C = ((0, 1, 0, 0, 1), (1, 0, 1, 0, 0), (0, 1, 0, 1, 0), (0, 0, 1, 0, 1), (1, 0, 0, 1, 0))/2';
    const I = 'I = ((1, 0, 0, 0, 0), (0, 1, 0, 0, 0), (0, 0, 1, 0, 0), (0, 0, 0, 1, 0), (0, 0, 0, 0, 1))';
    expect(info(C, 'rank(C)')).toBe('= 5');
    // 1 is an eigenvalue of a walk, once.
    expect(info(C, I, 'rank(C - I)')).toBe('= 4');
    expect(info('A = ((1, 2), (3, 4))', 'B = ((1, 1), (1, 1))', 'rank(A B)')).toBe('= 1');
  });

  it('follows a slider and t', () => {
    expect(info('a = 2', 'rank(((1, a), (2, 4)))')).toBe('= 1');
    expect(info('a = 3', 'rank(((1, a), (2, 4)))')).toBe('= 2');
    const rows = ['rank(((1, 2 + sin(t)), (2, 4)))'];
    expect(last(rows, 0).info).toBe('= 1');
    expect(last(rows, 1).info).toBe('= 2');
  });

  it('is a number like any other', () => {
    expect(info('log2(rank(((1, 2), (3, 4)))) + 1')).toBe('= 2');
    expect(last(['rank(((floor(x), floor(y)), (1, 2))) - 1.5']).error).toBeUndefined();
  });
});

describe('rank(T, i, …) across a cut', () => {
  it('counts the wires that cross', () => {
    const rows = ['I = ((1, 0), (0, 1))', 'T = I ⊗ I'];
    expect(info(...rows, 'rank(T, 1, 2)')).toBe('= 1');
    expect(info(...rows, 'rank(T, 3, 4)')).toBe('= 1');
    expect(info(...rows, 'rank(T, 1, 3)')).toBe('= 4');
    expect(info(...rows, 'rank(T, 1)')).toBe('= 2');
  });

  it('is 2 for every cut of GHZ and of W', () => {
    const W = 'W = (1, 0) ⊗ (1, 0) ⊗ (0, 1) + (1, 0) ⊗ (0, 1) ⊗ (1, 0) + (0, 1) ⊗ (1, 0) ⊗ (1, 0)';
    for (const cut of ['1', '2', '3', '1, 2', '3, 1']) {
      expect(info(GHZ, `rank(G, ${cut})`)).toBe('= 2');
      expect(info(W, `rank(W, ${cut})`)).toBe('= 2');
    }
  });

  it('multiplies under ⊗', () => {
    expect(info(GHZ, 'rank(G ⊗ G, 1, 4)')).toBe('= 4');
    expect(info(GHZ, 'rank(G ⊗ G, 1, 2, 3)')).toBe('= 1');
  });

  it('on a matrix is its rank either way', () => {
    expect(info('rank(((1, 2, 3), (2, 4, 6)), 2)')).toBe('= 1');
  });

  it('says what it cannot count', () => {
    expect(error(GHZ, 'rank(G)')).toMatch(/order 3 is not computed.*rank\(T, 1\)/);
    expect(error(GHZ, 'rank(G, 4)')).toMatch(/indices 1 to 3/);
    expect(error(GHZ, 'rank(G, 1, 2, 3)')).toMatch(/an index on each side/);
    expect(error(GHZ, 'a = 1', 'rank(G, a)')).toMatch(/whole number written out/);
    expect(error('rank()')).toBeDefined();
  });
});

describe(`${RANK_FN} as a call`, () => {
  const num = (v: number): Expr => ({ kind: 'num', value: v });
  const x: Expr = { kind: 'var', name: 'x' };
  const call = (rows: number, columns: number, entries: Expr[]): Expr => ({
    kind: 'call',
    name: RANK_FN,
    args: [num(rows), num(columns), ...entries],
  });

  it('evaluates and runs compiled', () => {
    const e = call(2, 2, [num(1), x, num(2), num(4)]);
    expect(evaluate(e, { x: 2 })).toBe(1);
    expect(evaluate(e, { x: 5 })).toBe(2);
    const prog = compileProg(e, new Map([['x', 0]]));
    const stack = new Float64Array(prog.depth);
    expect(run(prog, [2], stack)).toBe(1);
    expect(run(prog, [5], stack)).toBe(2);
  });

  it('is one helper per shape in a shader', () => {
    const glsl = toGLSL(call(2, 2, [num(1), x, num(2), num(4)]));
    const [, helper] = /(eq_loop_[0-9a-f]+)\(float\[4\]\(1\.0, x, 2\.0, 4\.0\)\)/.exec(glsl)!;
    expect(toGLSL(call(2, 2, [x, x, x, x]))).toContain(helper);
    expect(toGLSL(call(1, 4, [x, x, x, x]))).not.toContain(helper);
    expect(withHelpers(`${GLSL_PRELUDE}\nfloat f(float x) { return ${glsl}; }`)).toContain(
      `float ${helper}(float a[4])`,
    );
    const many = Array.from({ length: RANK_GLSL_MAX + 1 }, () => x);
    expect(() => toGLSL(call(1, RANK_GLSL_MAX + 1, many))).toThrow(/at most 64 entries/);
  });
});
