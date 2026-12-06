import { describe, expect, it } from 'vitest';
import { analyzeRows } from './analysis.ts';
import { takesColor } from './palette.ts';
import {
  analysisText,
  answerHolds,
  figureRows,
  readoutMatrix,
  sections,
  sheetLayout,
  textCell,
  type SheetRowFacts,
} from './worksheet.ts';

const def: SheetRowFacts = { draws: false, definition: true };
const value: SheetRowFacts = { draws: false, definition: false };
const draws: SheetRowFacts = { draws: true, definition: false };
const none: SheetRowFacts = { draws: false, definition: false };

describe('worksheet layout', () => {
  it('turns comments into prose and places a figure after the last drawing row', () => {
    const texts = ['## Tangents', '"A cubic"', 'f(x) = x^3', 'f(2)', 'y = f(x)', 'y = 12x - 16', '"done"'];
    const facts = [none, none, def, value, draws, draws, none];
    expect(sheetLayout(texts, facts)).toEqual([
      { kind: 'heading', row: 0, text: 'Tangents', level: 2 },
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

describe('row markers', () => {
  it('reads headings, prose, prompts and questions', () => {
    expect(textCell('# Rank', 0)).toEqual({ kind: 'heading', row: 0, text: 'Rank', level: 1 });
    expect(textCell('"Rank counts; directions"', 1)).toEqual({
      kind: 'prose',
      row: 1,
      text: 'Rank counts; directions',
    });
    expect(textCell('> what is rank?', 2)).toEqual({ kind: 'prompt', row: 2, text: 'what is rank?' });
    expect(textCell('? rank(A) ∈ [0, 1, 2]', 3)).toEqual({
      kind: 'question',
      row: 3,
      expr: 'rank(A)',
      choices: ['0', '1', '2'],
    });
    expect(textCell('? d/dx f(x)', 4)).toEqual({ kind: 'question', row: 4, expr: 'd/dx f(x)', choices: null });
    expect(textCell('y = x^2 # parabola', 5)).toBeNull();
  });

  it('hands the engine only the math', () => {
    expect(analysisText('"prose"')).toBe('"prose"');
    expect(analysisText('> hi')).toBe('> hi');
    expect(analysisText('? max(L) in [1, 2]')).toBe('max(L)');
    expect(analysisText('det(M)')).toBe('det(M)');
  });

  it('accepts what the engine says holds', () => {
    expect(answerHolds('Always true (1 = 1)')).toBe(true);
    expect(answerHolds('Holds everywhere (checked numerically)')).toBe(true);
    expect(answerHolds('True now (1 = 1)')).toBe(true);
    expect(answerHolds('Never true (2 ≠ 1)')).toBe(false);
    expect(answerHolds('False now (2 ≠ 0)')).toBe(false);
    expect(answerHolds(undefined)).toBe(false);
  });
});

describe('worksheet rows in the graph view', () => {
  it('draw nothing and are not errors', () => {
    const rows = analyzeRows(['"A note; with a semicolon"', '> what is rank?', '? rank(A) ∈ [0, 1, 2]', 'x >= 2']).rows;
    expect(rows.map(r => [r.worksheet, r.error, r.cls?.object.kind])).toEqual([
      ['prose', undefined, undefined],
      ['prompt', undefined, undefined],
      ['question', undefined, undefined],
      [undefined, undefined, 'region'],
    ]);
  });
});

describe('row colours', () => {
  it('skips worksheet text rows', () => {
    expect(['"prose"', '> ask', '? rank(A)'].map(text => takesColor({ text }))).toEqual([false, false, false]);
  });
});
