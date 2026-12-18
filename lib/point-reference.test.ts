import { describe, expect, it } from 'vitest';
import { analyzeRows } from './analysis.ts';
import { evaluate } from './expr.ts';
import { markerReferences } from './point-reference.ts';
import { runtimeSliderNames } from './runtime-sliders.ts';
import { specialPoints } from './special.ts';

describe('roots in expressions', () => {
  it('orders distinct real roots and supports a named tuple, a single root and an empty tuple', () => {
    const a = analyzeRows([
      'p(s) = (s-1)^2 (s+3) (s-5) (s^2+1)',
      'R = roots(p)',
      'A = (R[1], roots(p)[2])',
      'B = (R[3], roots(p, 0, 2)[1])',
      'C = (roots(x - 2)[1], count(roots(x^2 + 1)))',
    ]);
    expect(a.rows.flatMap(r => r.error ?? [])).toEqual([]);
    expect(a.constEnv).toMatchObject({ A_x: -3, A_y: 1, B_x: 5, B_y: 1, C_x: 2, C_y: 0 });
  });

  it('tracks coefficients and bounds and leaves user definitions of roots alone', () => {
    const a = analyzeRows(['a = 3', 'b = 5', 'c = 1', '(roots(a-x^2)[2], roots(sin(x), 1, b)[1])']);
    expect(a.rows.at(-1)?.error).toBeUndefined();
    expect([...runtimeSliderNames(a)]).toEqual(['c']);
    const b = analyzeRows(['roots(q) = q + 1', 'a = roots(4)', 'roots(4)[1]']);
    expect(b.constEnv.a).toBe(5);
    expect(b.rows[2].error).toBeUndefined();
  });

  it('solves named derivatives after substituting slider values, with optional numeric bounds', () => {
    const a = analyzeRows([
      'n = 4',
      'a = 2',
      'p(s) = (s-a)^n + 1',
      'g(u) = sin(u)',
      "A = (roots(p')[1], p(roots(p')[1]))",
      "B = (roots(g', -3, 0)[1], roots(g'', -1, 1)[1])",
      'C = (roots(d/dx (x-2)^2)[1], roots(d^2/dx^2 x^3)[1])',
    ]);
    expect(a.rows.flatMap(r => r.error ?? [])).toEqual([]);
    expect(a.constEnv).toMatchObject({ A_x: 2, A_y: 1, B_x: expect.closeTo(-Math.PI / 2, 12), B_y: 0, C_x: 2, C_y: 0 });
  });

  it.each([
    ['roots(x - x)', /every input/i],
    ['roots(sin(x))', /interval/],
    ['roots(x, 1, 1)', /bounds/],
    ['roots(x^2 + 1)[1]', /out of range/],
    ['roots(x + y)', /one variable/],
    ['roots((x, 1))', /scalar/],
    ['roots(t - x)', /fixed/],
    ["roots(q')", /function of one variable/],
  ])('diagnoses %s', (text, message) => {
    expect(analyzeRows([text]).rows[0].error).toMatch(message);
  });
});

describe('derived point references', () => {
  it('retains separate root indices for a minimum that is also an intercept', () => {
    const { rows, defs } = analyzeRows(['y = (x^2 - 1)^2']);
    const eq = rows[0];
    if (eq.cpu?.type !== 'implicit2d') throw new Error(eq.text);
    const pt = specialPoints(eq.cpu.equation, 0.5, 2, -1, 2).find(p => p.x === 1)!;
    expect(pt.lines[0]).toBe('x-intercept, local minimum');
    const minimum = pt.alternate!;
    const { expressions } = markerReferences(
      rows,
      [
        { eq, pt },
        { eq, pt: minimum },
      ],
      defs,
    );
    expect(expressions.get(pt)).toBe('(roots(f)[2], 0)');
    expect(expressions.get(minimum)).toBe("(roots(f')[3], f(roots(f')[3]))");
  });

  it('reserves names across panels and reuses a named graph on the next edit', () => {
    const { rows, defs } = analyzeRows(['y = 3-x^2', 'y = x-1', '--- right', 'f = 4']);
    const markers = rows.slice(0, 2).map(eq => {
      if (eq.cpu?.type !== 'implicit2d') throw new Error(eq.text);
      return { eq, pt: specialPoints(eq.cpu.equation, -5, 5, -5, 5)[0] };
    });
    const { expressions, rewrites } = markerReferences(rows, markers, defs);
    expect([...expressions.values()]).toEqual(['(roots(g)[1], 0)', '(roots(h)[1], 0)']);
    const next = analyzeRows([...rewrites.values()].flatMap(({ definition, plot }) => [definition, plot]));
    const reuse = markerReferences(next.rows, [{ eq: next.rows[1], pt: markers[0].pt }], next.defs);
    expect(reuse.rewrites.size).toBe(0);
    expect(reuse.expressions.get(markers[0].pt)).toBe('(roots(g)[1], 0)');
  });

  it.each([
    ['y = 3-x^2', 1, 3, 'x-intercept', '(roots(f)[2], 0)'],
    ['3-x^2 = y', -2, 2, 'y-intercept', '(0, f(0))'],
    ['y = x^3 - 3x', 0, 2, 'local minimum', "(roots(f')[2], f(roots(f')[2]))"],
    ['y = (x-1)^3 + 3', -2, 2, 'stationary inflection', "(roots(f')[1], f(roots(f')[1]))"],
    ['y = (x-1)^3 + x', -2, 2, 'inflection', "(roots(f'')[1], f(roots(f'')[1]))"],
    ['y = sin(x)', -3, 3, 'local minimum', "(roots(f', -3, 3)[1], f(roots(f', -3, 3)[1]))"],
    ['y = sin(x)', 1, 5, 'x-intercept', '(roots(f, 1, 5)[1], 0)'],
    ['x^2 + y^2 = 4', -5, 5, 'y-intercept', '(0, roots(f(0, y))[1])'],
  ] as const)('round-trips the selected marker on %s', (text, lo, hi, heading, expected) => {
    const {
      defs,
      rows: [row],
    } = analyzeRows([text]);
    if (row.cpu?.type !== 'implicit2d' || row.cls?.object.kind !== 'curve') throw new Error(text);
    const marker = specialPoints(row.cpu.equation, lo, hi, -5, 5).find(pt => pt.lines[0].includes(heading))!;
    const { expressions, rewrites } = markerReferences([row], [{ eq: row, pt: marker }], defs);
    const point = expressions.get(marker)!;
    expect(point).toBe(expected);
    const { definition, plot } = rewrites.get(row)!;
    const a = analyzeRows([definition, plot, point, `circle(${point}, distance(${point}, (4, 4)))`]);
    expect(a.rows.flatMap(r => r.error ?? [])).toEqual([]);
    const cpu = a.rows[2].cpu!;
    if (cpu.type !== 'point') throw new Error(point);
    const [x, y] = cpu.coords.map(c => evaluate(c, a.constEnv));
    expect(x).toBeCloseTo(marker.x, 12);
    expect(y).toBeCloseTo(marker.y, 12);
  });

  it.each([
    ['k = x^2 + 2', 'y = k', 'y-intercept'],
    ['roots(x) = 0', 'y = x - 1', 'x-intercept'],
    ['r = x^2 + y^2', 'r = 4', 'x-intercept'],
  ])('keeps the original curve when %s prevents a live reference', (def, text, kind) => {
    const { rows, defs } = analyzeRows([def, text]);
    const eq = rows[1];
    if (eq.cpu?.type !== 'implicit2d') throw new Error(text);
    const pt = specialPoints(eq.cpu.equation, -5, 5, -5, 5).find(p => p.lines[0].includes(kind))!;
    const { expressions, rewrites } = markerReferences(rows, [{ eq, pt }], defs);
    expect(expressions.size).toBe(0);
    expect(rewrites.size).toBe(0);
  });
});
