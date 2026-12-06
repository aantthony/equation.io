import { describe, expect, it } from 'vitest';
import { analyzeRows } from './analysis.ts';
import { decodePayload } from './link.ts';
import { cellsToRows, notebookCells, notebookPayload, symbolicText } from './notebook.ts';

const symbolic = (rows: string[]) => {
  const obj = analyzeRows(rows).rows.at(-1)!.cls?.object;
  return obj && obj.kind === 'scalar-field' ? symbolicText(obj.expr) : null;
};

describe('notebook links', () => {
  it('round-trips cells, ;; between cells', () => {
    const cells = ['f(x) = x^2', 'a = 2\ny = a f(x)', 'd/dx f(x)'];
    const payload = notebookPayload(cells);
    expect(payload.split(';;')).toHaveLength(3);
    expect(notebookCells(payload)).toEqual(cells);
  });

  it('opens as a graph with the same rows', () => {
    const cells = ['f(x) = x^2', 'a = 2\ny = a f(x)'];
    expect(decodePayload(notebookPayload(cells))).toEqual(['f(x) = x^2', 'a = 2', 'y = a f(x)']);
  });

  it('keeps a row’s own ; and % intact', () => {
    const cells = ['s = "a;b"', 'p = 50%\nq = 1'];
    expect(notebookCells(notebookPayload(cells))).toEqual(cells);
    expect(notebookCells(notebookPayload(cells).replace(/;/g, '%3B'))).toEqual(cells);
  });

  it('drops empty cells and blank lines inside a cell', () => {
    expect(cellsToRows(['', 'a = 1\n\nb = 2', '  '])).toEqual(['a = 1', 'b = 2']);
  });

  it('reads a graph link as one cell', () => {
    expect(notebookCells('y%20%3D%20x;y%20%3D%202x')).toEqual(['y = x\ny = 2x']);
  });
});

describe('symbolic results', () => {
  it('collects a polynomial', () => {
    expect(symbolic(['f(x) = x^3 - 3x + 1', 'd/dx f(x)'])).toBe('3x^2 - 3');
    expect(symbolic(['(x + 1)^2'])).toBe('x^2 + 2x + 1');
    expect(symbolic(['x/2 - 1'])).toBe('(1/2)x - 1');
  });

  it('prints anything else as written, definitions substituted', () => {
    expect(symbolic(['f(x) = sin(x)', 'd/dx f(x)'])).toBe('cos(x)');
    expect(symbolic(['g(x) = x sin(x)', 'd/dx g(x)'])).toMatch(/sin\(x\).*x cos\(x\)|x cos\(x\).*sin\(x\)/);
  });
});
