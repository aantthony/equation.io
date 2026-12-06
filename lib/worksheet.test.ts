import { describe, expect, it } from 'vitest';
import { figureRows, readoutMatrix, sections, sheetLayout, type SheetRowFacts } from './worksheet.ts';

const def: SheetRowFacts = { draws: false, definition: true };
const value: SheetRowFacts = { draws: false, definition: false };
const draws: SheetRowFacts = { draws: true, definition: false };
const none: SheetRowFacts = { draws: false, definition: false };

describe('worksheet layout', () => {
  it('turns comments into prose and places a figure after the last drawing row', () => {
    const texts = ['## Tangents', '# A cubic', 'f(x) = x^3', 'f(2)', 'y = f(x)', 'y = 12x - 16', '# done'];
    const facts = [none, none, def, value, draws, draws, none];
    expect(sheetLayout(texts, facts)).toEqual([
      { kind: 'heading', row: 0, text: 'Tangents' },
      { kind: 'prose', row: 1, text: 'A cubic' },
      { kind: 'math', row: 2, section: 0 },
      { kind: 'math', row: 3, section: 0 },
      { kind: 'math', row: 4, section: 0 },
      { kind: 'math', row: 5, section: 0 },
      { kind: 'figure', section: 0, rows: [2, 4, 5] },
      { kind: 'prose', row: 6, text: 'done' },
    ]);
  });

  it('gives each --- section its own figure, sharing definitions', () => {
    const texts = ['a = 2', 'y = a x', '--- right', 'y = x^a', 'a'];
    const facts = [def, draws, none, draws, value];
    expect(sections(texts)).toEqual([0, 0, 1, 1, 1]);
    const figures = sheetLayout(texts, facts).filter(c => c.kind === 'figure');
    expect(figures).toEqual([
      { kind: 'figure', section: 0, rows: [0, 1] },
      { kind: 'figure', section: 1, rows: [0, 3] },
    ]);
  });

  it('draws a point only where it is defined or used', () => {
    const texts = ['A = (1, 2)', 'B = (3, 4)', '---', 'segment(A, (0, 0))', '---', 'y = x'];
    const facts = [
      { draws: true, definition: true, name: 'A' },
      { draws: true, definition: true, name: 'B' },
      none,
      draws,
      none,
      draws,
    ];
    expect(figureRows(texts, facts, 0)).toEqual([0, 1]);
    expect(figureRows(texts, facts, 1)).toEqual([0, 3]);
    expect(figureRows(texts, facts, 2)).toEqual([5]);
  });

  it('leaves a section that draws nothing without a figure', () => {
    const texts = ['M = ((1, 2), (3, 4))', 'det(M)'];
    expect(sheetLayout(texts, [def, value]).some(c => c.kind === 'figure')).toBe(false);
  });
});

describe('readoutMatrix', () => {
  it('reads a matrix readout', () => {
    expect(readoutMatrix('= ((1, 2), (3, 4))')).toEqual({
      sign: '=',
      rows: [
        ['1', '2'],
        ['3', '4'],
      ],
    });
    expect(readoutMatrix('≈ ((1.14286, -0.285714), (-0.285714, 0.571429))')?.sign).toBe('≈');
  });

  it('leaves vectors, tensors and ragged tuples as text', () => {
    expect(readoutMatrix('= (1, 2, 3, 4)')).toBeNull();
    expect(readoutMatrix('= (((1, 2), (3, 4)), ((5, 6), (7, 8)))')).toBeNull();
    expect(readoutMatrix('= ((1, 2), (3))')).toBeNull();
    expect(readoutMatrix('= 4')).toBeNull();
  });
});

describe('figure placement', () => {
  it('puts the figure after a view row that follows the drawing rows', () => {
    const texts = ['y = x', 'view(x = 0..1)', 'a = 2', '---', 'view(x = 0..1)'];
    const view = { draws: false, definition: false, view: true };
    const cells = sheetLayout(texts, [draws, view, def, none, view]);
    expect(cells.map(c => (c.kind === 'figure' ? 'F' : c.kind === 'math' ? c.row : c.kind))).toEqual([0, 1, 'F', 2, 4]);
  });
});
