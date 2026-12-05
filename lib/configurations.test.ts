/**
 * What a graph on points, a walk on it and a potential over prices need of
 * the language: an entry of a matrix, a reduction over edge lengths, a power
 * of a large matrix, a recurrence whose terms are tuples of points, and an
 * extremum that follows a parameter.
 */
import { describe, expect, it } from 'vitest';
import { analyzePrepared, prepareDocument } from './analysis.ts';

const X = 'X = ((0, 0), (2, 0), (3, 2), (1, 3), (-1, 1))';
const G = 'G = ((0, 1, 0, 0, 1), (1, 0, 1, 0, 0), (0, 1, 0, 1, 0), (0, 0, 1, 0, 1), (1, 0, 0, 1, 0))/2';
const J = 'J = [(1, 2), (2, 3), (3, 4), (4, 5), (5, 1)]';
const last = (rows: string[]) => {
  const analysis = analyzePrepared(prepareDocument(rows), { time: 0, readouts: true });
  expect(analysis.rows.slice(0, -1).map(r => r.error)).toEqual(rows.slice(0, -1).map(() => undefined));
  return analysis.rows.at(-1)!;
};
const info = (...rows: string[]) => last(rows).info;
const error = (...rows: string[]) => last(rows).error;
const value = (...rows: string[]) => Number(info(...rows)!.replace(/^[=≈] /, ''));

describe('an index after an index', () => {
  it('reads an entry of a matrix, and deeper', () => {
    expect(info(G, 'G[2][3]')).toBe('= 0.5');
    expect(info(X, 'X[3][2]')).toBe('= 2');
    expect(info('T = (((1, 2), (3, 4)), ((5, 6), (7, 8)))', 'T[2][1][2]')).toBe('= 6');
    expect(info(G, 'g(a, b) = G[a][b]', 'g(1, 5)')).toBe('= 0.5');
  });

  it('weights a sum over pairs', () => {
    expect(value(X, G, 'n = count(X)', 'sum[a=1..n] sum[b=1..n] G[a][b] |X[a] - X[b]|^2/n')).toBeCloseTo(4.8, 9);
  });

  it('still multiplies across a space', () => {
    expect(info(G, 'G[2] [3]')).toBe('= (1.5, 0, 1.5, 0, 0)');
  });
});

describe('a reduction over arithmetic on points', () => {
  it('takes the lengths of a graph’s edges', () => {
    expect(value(X, J, 'mean(|X[J.x] - X[J.y]|^2)')).toBeCloseTo(4.8, 9);
    expect(value(X, J, 'total(|X[J.x] - X[J.y]|)')).toBeCloseTo(10.7148, 4);
    expect(value(X, J, 'max(|X[J.x] - X[J.y]|)')).toBeCloseTo(Math.sqrt(8), 5);
  });

  it('takes distances from a list of points', () => {
    expect(info('P = [(0, 0), (3, 4)]', 'total(|P|)')).toBe('= 5');
    expect(value('P = [(0, 0), (3, 4)]', 'B = (1, 1)', 'mean(|P - B|^2)')).toBeCloseTo(7.5, 9);
  });

  it('gives the Poincaré ratio of a cycle', () => {
    const rows = [
      X,
      J,
      'n = count(X)',
      'S = mean(|X[J.x] - X[J.y]|^2)',
      'V = sum[a=1..n] sum[b=1..n] |X[a] - X[b]|^2/n^2',
    ];
    expect(value(...rows, 'V/S')).toBeCloseTo(1.4, 9);
  });
});

describe('a whole power of a matrix past 3×3', () => {
  it('is the product repeated', () => {
    expect(info(G, 'H = G^2', 'H[1]')).toBe('= (0.5, 0, 0.25, 0.25, 0)');
    expect(info(G, 'H = G^3', 'K = G G G', 'H[1][2] - K[1][2]')).toBe('= 0');
    expect(value(G, 'contract(G^4, 1, 2)')).toBeCloseTo(1.875, 9);
  });

  it('is a whole number written out', () => {
    expect(error(G, 'G^0.5')).toMatch(/whole number from 1 to 8/);
  });
});

describe('a recurrence over tuples of points', () => {
  const walk = [X, G, 'p_0 = X', 'p_{n+1} = (p_n + G p_n)/2'];

  it('steps a configuration by a matrix', () => {
    expect(last(walk).error).toBeUndefined();
    expect(info(...walk, 'count(p_3)')).toBe('= 5');
    // p_1[1] is halfway from X[1] to the midpoint of X[2] and X[5].
    expect(info(...walk, '|p_1[1] - (0.25, 0.25)|')).toBe('= 0');
    for (const row of ['polygon(p_k)', 'p_k[2]', 'segment(p_k[1], p_k[2])']) {
      expect(last([...walk, 'k = 2', row]).error).toBeUndefined();
    }
  });

  it('draws its points together: the walk contracts', () => {
    const V = 'V(Q) = sum[a=1..5] sum[b=1..5] |Q[a] - Q[b]|^2/25';
    const ratio = (k: number) => value(...walk, V, `V(p_${k})/V(X)`);
    expect(ratio(1)).toBeLessThan(1);
    expect(ratio(4)).toBeLessThan(ratio(1));
  });

  it('reads its terms by position, written out', () => {
    const rows = [
      'q_0 = ((0, 0), (2, 0), (3, 2))',
      'q_{n+1} = ((q_n[1] + q_n[2])/2, (q_n[2] + q_n[3])/2, (q_n[3] + q_n[1])/2)',
    ];
    expect(info(...rows, '|q_1[1] - (1, 0)|')).toBe('= 0');
    expect(info(...rows, '|q_2[3] - (1.25, 0.5)|')).toBe('= 0');
  });

  it('moves every point by a point, a named one too', () => {
    const rows = ['C = (1, 2)', 'q_0 = ((0, 0), (2, 0), (3, 2))', 'q_{n+1} = (q_n + C)/2'];
    expect(value(...rows, '|q_1[1]|')).toBeCloseTo(Math.hypot(0.5, 1), 5);
  });

  it('steps a matrix by a matrix', () => {
    expect(info('M = ((0, 1), (1, 0))', 'r_0 = ((1, 0), (0, 2))', 'r_{n+1} = M r_n', 'r_1')).toBe('= ((0, 2), (1, 0))');
  });

  it('says when the shapes do not meet', () => {
    expect(error(X, 'M = ((0, 1), (1, 0))', 'p_0 = X', 'p_{n+1} = M p_n')).toMatch(
      /2 columns takes a tuple of 2, not of 5/,
    );
  });

  it('leaves a tuple of numbers stepping as it did', () => {
    expect(info('s_0 = (1, 2, 3, 4)', 's_{n+1} = (s_n[2], s_n[3], s_n[4], s_n[1])', 's_2')).toBe('= (3, 4, 1, 2)');
  });
});

describe('an extremum over an interval that follows something', () => {
  const rows = ['f(a) = a^2/2', 'q = interval(0, 2)', 'F(z) = max(z q - f(q))'];

  it('is a function of a parameter: a Legendre transform', () => {
    expect(value(...rows, 'F(1)')).toBeCloseTo(0.5, 3);
    expect(value(...rows, 'F(3)')).toBeCloseTo(4, 9);
    expect(info(...rows, 'F(-1)')).toBe('= 0');
    // Its slope is where the maximum is attained.
    expect(value(...rows, '(F(1.1) - F(0.9))/0.2')).toBeCloseTo(1, 2);
    expect(value('q = interval(0, 2)', 'K(z) = min((z - q)^2 + q)', 'K(3)')).toBeCloseTo(3, 9);
  });

  it('plots against x, and follows t', () => {
    expect(last([...rows, 'y = F(x)']).error).toBeUndefined();
    expect(last(['q = interval(0, 2)', 'y = max(x q - q^2)']).error).toBeUndefined();
    expect(info('q = interval(0, 2)', 'max(sin(t) q - q^2)')).toBe('= 0');
  });

  it('is still measured once when nothing is followed', () => {
    expect(info('q = interval(0, 2)', 'c = 1', 'max(c q - q^2)')).toBe('= 0.25');
    expect(info('max({0 < x < 1: x (1 - x)})')).toBe('= 0.25');
  });
});
