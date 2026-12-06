/**
 * Notebook: a blank page you type math into. Shift+Enter runs a cell and
 * prints its results under it: values, matrices, collected polynomials,
 * sliders, and a plot when a line draws something.
 *
 * Every run analyses the run cells, in order, with the same library the
 * graph and the MCP tools use (lib/analysis.ts). Plots are the real app in a
 * same-origin frame. The page's link is the ordinary row list (lib/link.ts),
 * an empty row between cells (lib/notebook.ts), so it opens as a graph too.
 */
import { analyzeRows, type Analysis, type RowInfo } from '../../lib/analysis.ts';
import type { Env } from '../../lib/env.ts';
import { highlightSpans } from '../../lib/highlight.ts';
import { encodePayload } from '../../lib/link.ts';
import { cellLines, notebookCells, notebookPayload, symbolicText } from '../../lib/notebook.ts';
import { sliderForm, writeSlider, type SliderForm } from '../../lib/slider.ts';
import { readoutMatrix } from '../../lib/worksheet.ts';

const page = document.getElementById('sheet')!;
const copyLink = document.getElementById('copy-link') as HTMLButtonElement;
const newButton = document.getElementById('new') as HTMLButtonElement;

interface Cell {
  id: number;
  src: string;
  /** What was run, and its In/Out number. Unset until the cell first runs. */
  ran?: { text: string; n: number };
}

let cells: Cell[] = [];
let nextId = 1;
let counter = 0;
/** The definitions of the last run, which colour names as you type. */
let env: Env | null = null;
/** Plots and sliders outlive re-runs, so a drag keeps its grip and a plot doesn't reload. */
const frames = new Map<number, HTMLIFrameElement>();
const sliders = new Map<string, HTMLElement>();

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

// --- running ---

interface Line {
  cell: Cell;
  line: number;
  row: RowInfo;
}

interface Run {
  analysis: Analysis | null;
  lines: Line[];
  /** A computed constant's value (`M = A B`), read by analysing its bare name. */
  values: Map<RowInfo, string>;
  error?: string;
}

/** Analyse every run cell, in page order. */
function runAll(): Run {
  const ran = cells.filter(c => c.ran);
  const texts: string[] = [];
  const owners: { cell: Cell; line: number }[] = [];
  for (const cell of ran)
    for (const [line, text] of cellLines(cell.ran!.text).entries()) {
      texts.push(text);
      owners.push({ cell, line });
    }
  const values = new Map<RowInfo, string>();
  let analysis: Analysis;
  try {
    analysis = analyzeRows(texts, { readouts: true });
  } catch (e) {
    return { analysis: null, lines: [], values, error: e instanceof Error ? e.message : String(e) };
  }
  const lines = analysis.rows.map((row, i) => ({ ...owners[i], row }));
  // Probe each computed constant for its value: its bare name, as a row of its own.
  const probes = lines.filter(
    ({ row }) =>
      !row.error &&
      row.def?.kind === 'const' &&
      !sliderForm(row.def.rhs, analysis.document.fnNames) &&
      !analysis.defs.points.has(row.def.name),
  );
  if (probes.length) {
    try {
      const probed = analyzeRows([...texts, ...probes.map(p => p.row.def!.name)], { readouts: true });
      for (const [k, p] of probes.entries()) {
        const info = probed.rows[texts.length + k]?.info;
        if (info) values.set(p.row, info);
      }
    } catch {
      // A probe that fails just shows no value.
    }
  }
  env = analysis.defs;
  return { analysis, lines, values };
}

/** Kinds that print rather than plot. */
const PRINTS = new Set(['value', 'tuple', 'note', 'list']);

/** Does this line draw (so its cell gets a plot)? */
function draws(row: RowInfo, analysis: Analysis): boolean {
  if (row.error || row.comment || row.worksheet) return false;
  if (row.def) return row.def.kind === 'const' && analysis.defs.points.has(row.def.name);
  const o = row.cls?.object;
  if (!o) return false;
  if (o.kind === 'scalar-field') return false; // printed as an expression
  if (o.kind === 'value') return !!o.shade;
  return !PRINTS.has(o.kind);
}

/**
 * The rows a cell's plot draws: every definition run so far (this cell's
 * included), then this cell's own drawing and view rows.
 */
function plotRows(cell: Cell, run: Run): string[] {
  const out: string[] = [];
  const end = cells.indexOf(cell);
  for (const l of run.lines) {
    const mine = l.cell === cell;
    if (cells.indexOf(l.cell) > end) break;
    const def = !!l.row.def && !(l.row.def.kind === 'const' && run.analysis!.defs.points.has(l.row.def.name));
    if ((def && !l.row.error) || (mine && (l.row.view || draws(l.row, run.analysis!)))) out.push(l.row.text);
  }
  return out;
}

// --- outputs ---

function valueNode(info: string): HTMLElement {
  const text = info.replace(/^=\s*/, '');
  const matrix = readoutMatrix(info);
  if (!matrix) return el('span', 'value', text);
  const grid = el('span', 'matrix');
  grid.style.gridTemplateColumns = `repeat(${matrix.rows[0].length}, auto)`;
  for (const r of matrix.rows) for (const v of r) grid.append(el('span', 'entry', v));
  const wrap = el('span', 'value');
  if (matrix.sign !== '=') wrap.append(el('span', 'sign', matrix.sign));
  wrap.append(grid);
  return wrap;
}

function sliderNode(cell: Cell, line: number, name: string, form: SliderForm): HTMLElement {
  const box = el('span', 'slider');
  const range = el('input');
  range.type = 'range';
  const lo = form.bounds ? Number(form.bounds.lo) : Math.min(-10, form.literal);
  const hi = form.bounds ? Number(form.bounds.hi) : Math.max(10, form.literal);
  range.min = String(Number.isFinite(lo) ? lo : -10);
  range.max = String(Number.isFinite(hi) ? hi : 10);
  range.step = form.whole ? '1' : String((Number(range.max) - Number(range.min)) / 200);
  range.value = String(form.literal);
  range.setAttribute('aria-label', name);
  const shown = el('span', 'value', `${name} = ${form.literal}`);
  range.addEventListener('input', () => {
    const v = Number(range.value);
    const text = form.whole ? String(Math.round(v)) : String(Math.round(v * 1000) / 1000);
    // Write the new value into the cell's text and re-run it: a slider is an edit.
    const lines = cellLines(cell.src);
    const eq = lines[line].indexOf('=');
    const rhs = lines[line].slice(eq + 1).trim();
    lines[line] = `${lines[line].slice(0, eq + 1)} ${writeSlider(rhs, sliderForm(rhs) ?? form, text)}`;
    cell.src = lines.join('\n');
    if (cell.ran) cell.ran.text = cell.src;
    const input = page.querySelector<HTMLTextAreaElement>(`[data-id="${cell.id}"] textarea`);
    if (input) {
      input.value = cell.src;
      paint(input);
    }
    shown.textContent = `${name} = ${text}`;
    schedule();
  });
  box.append(range, shown);
  return box;
}

/** The results of one cell: one entry per line that prints, then its plot. */
function outputsOf(cell: Cell, run: Run): HTMLElement[] {
  const out: HTMLElement[] = [];
  const analysis = run.analysis;
  if (!analysis) {
    if (run.error) out.push(el('div', 'error', run.error));
    return out;
  }
  let plots = false;
  for (const { row, line } of run.lines.filter(l => l.cell === cell)) {
    if (row.error) {
      out.push(el('div', 'error', row.error));
      continue;
    }
    if (row.comment || row.worksheet || row.view) continue;
    if (draws(row, analysis)) {
      plots = true;
      continue;
    }
    const def = row.def;
    if (def?.kind === 'const') {
      const form = sliderForm(def.rhs, analysis.document.fnNames);
      if (form) {
        const key = `${cell.id}:${line}:${def.name}:${form.bounds?.lo}:${form.bounds?.hi}`;
        const node = sliders.get(key) ?? sliderNode(cell, line, def.name, form);
        sliders.set(key, node);
        out.push(node);
        continue;
      }
      const v = run.values.get(row);
      if (v) out.push(valueNode(v));
      continue;
    }
    if (def) continue; // f(x) = …, fields: defined, nothing to print
    const o = row.cls?.object;
    if (o?.kind === 'scalar-field') {
      const text = symbolicText(o.expr);
      if (text) out.push(el('span', 'value', text));
      continue;
    }
    if (row.info) out.push(valueNode(row.info));
  }
  if (plots) {
    const payload = encodePayload(plotRows(cell, run));
    const frame = frames.get(cell.id) ?? el('iframe');
    frames.set(cell.id, frame);
    frame.title = `Plot for In[${cell.ran!.n}]`;
    const src = `/?plot#${payload}`;
    if (frame.getAttribute('src') !== src) frame.setAttribute('src', src);
    const fig = el('figure', 'plot');
    const open = el('a', 'open', 'Open as graph ↗');
    open.href = `/g/${payload}`;
    open.target = '_blank';
    open.rel = 'noopener';
    fig.append(frame, open);
    out.push(fig);
  }
  return out;
}

// --- the page ---

/** Colour a cell's text: a mirror of it, painted span by span, under the transparent textarea. */
function paint(input: HTMLTextAreaElement): void {
  const mirror = input.previousElementSibling!.firstElementChild as HTMLElement;
  const text = input.value;
  const parts: Node[] = [];
  for (const [i, line] of text.split('\n').entries()) {
    if (i) parts.push(document.createTextNode('\n'));
    let spans: ReturnType<typeof highlightSpans> = [];
    try {
      if (env && !line.trimStart().startsWith('#')) spans = highlightSpans(line, env);
    } catch {
      // colour is never worth an exception
    }
    let pos = 0;
    for (const s of spans) {
      if (s.start > pos) parts.push(document.createTextNode(line.slice(pos, s.start)));
      parts.push(el('span', `syn-${s.cls}`, line.slice(s.start, s.end)));
      pos = s.end;
    }
    parts.push(document.createTextNode(line.slice(pos)));
  }
  // A trailing newline needs a character after it to take up its line.
  parts.push(document.createTextNode('​'));
  mirror.replaceChildren(...parts);
  mirror.style.transform = `translateX(${-input.scrollLeft}px)`;
  input.rows = Math.max(1, text.split('\n').length);
}

function cellNode(cell: Cell): HTMLElement {
  const box = el('section', 'cell');
  box.dataset.id = String(cell.id);
  const inRow = el('div', 'in');
  const label = el('span', 'label');
  const field = el('div', 'field');
  const mirror = el('pre', 'hl');
  mirror.setAttribute('aria-hidden', 'true');
  mirror.append(el('span'));
  const input = el('textarea', 'src');
  input.value = cell.src;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.wrap = 'off';
  input.rows = 1;
  input.setAttribute('aria-label', 'Input');
  if (cells.length === 1 && !cell.src) input.placeholder = 'Type math, then Shift+Enter to run it';
  input.addEventListener('input', () => {
    cell.src = input.value;
    paint(input);
    box.classList.toggle('stale', !!cell.ran && cell.ran.text !== cell.src);
    syncUrl();
  });
  input.addEventListener('scroll', () => paint(input));
  input.addEventListener('keydown', e => onKey(e, cell, input));
  field.append(mirror, input);
  inRow.append(label, field);
  const outRow = el('div', 'out');
  outRow.append(el('span', 'label'), el('div', 'results'));
  box.append(inRow, outRow);
  paint(input);
  return box;
}

/** Rebuild the cells' DOM (only when cells are added or removed). */
function build(): void {
  page.replaceChildren(...cells.map(cellNode));
  for (const id of frames.keys()) if (!cells.some(c => c.id === id)) frames.delete(id);
}

/** Re-run and refresh every cell's outputs in place. */
function refresh(): void {
  const run = runAll();
  for (const cell of cells) {
    const box = page.querySelector<HTMLElement>(`[data-id="${cell.id}"]`);
    if (!box) continue;
    const [inLabel, outLabel] = box.querySelectorAll<HTMLElement>('.label');
    const results = box.querySelector<HTMLElement>('.results')!;
    const outs = cell.ran ? outputsOf(cell, run) : [];
    inLabel.textContent = cell.ran ? `In[${cell.ran.n}]:=` : 'In[ ]:=';
    outLabel.textContent = outs.length ? `Out[${cell.ran!.n}]=` : '';
    results.replaceChildren(...outs);
    box.classList.toggle('has-out', outs.length > 0);
    box.classList.toggle('stale', !!cell.ran && cell.ran.text !== cell.src);
    const input = box.querySelector('textarea')!;
    paint(input);
  }
  syncUrl();
}

let pending = 0;
function schedule(): void {
  cancelAnimationFrame(pending);
  pending = requestAnimationFrame(refresh);
}

function focusCell(cell: Cell, at: 'start' | 'end' = 'end'): void {
  const input = page.querySelector<HTMLTextAreaElement>(`[data-id="${cell.id}"] textarea`);
  if (!input) return;
  input.focus();
  const pos = at === 'start' ? 0 : input.value.length;
  input.setSelectionRange(pos, pos);
}

function runCell(cell: Cell): void {
  if (!cell.src.trim()) return;
  cell.ran = { text: cell.src, n: ++counter };
  const i = cells.indexOf(cell);
  let next = cells[i + 1];
  if (!next) {
    next = { id: nextId++, src: '' };
    cells.push(next);
    build();
  }
  refresh();
  focusCell(next);
}

function onKey(e: KeyboardEvent, cell: Cell, input: HTMLTextAreaElement): void {
  const i = cells.indexOf(cell);
  if (e.key === 'Enter' && (e.shiftKey || e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    runCell(cell);
    return;
  }
  const caret = input.selectionStart;
  const collapsed = caret === input.selectionEnd;
  if (e.key === 'Backspace' && !input.value && cells.length > 1) {
    e.preventDefault();
    cells.splice(i, 1);
    build();
    refresh();
    focusCell(cells[Math.max(0, i - 1)]);
    return;
  }
  if (e.key === 'ArrowUp' && collapsed && !input.value.slice(0, caret).includes('\n') && i > 0) {
    e.preventDefault();
    focusCell(cells[i - 1]);
  }
  if (e.key === 'ArrowDown' && collapsed && !input.value.slice(caret).includes('\n') && i < cells.length - 1) {
    e.preventDefault();
    focusCell(cells[i + 1], 'start');
  }
}

function syncUrl(): void {
  const path = `/w/${notebookPayload(cells.map(c => c.src))}`;
  if (location.pathname !== path || location.hash) history.replaceState(null, '', path);
}

/** The cells the URL names: the /w/ path, or a #fragment, which wins. */
function urlCells(): string[] {
  const payload = location.hash.slice(1) || (location.pathname.startsWith('/w/') ? location.pathname.slice(3) : '');
  try {
    return payload ? notebookCells(payload) : [];
  } catch {
    return [];
  }
}

/** Open what the URL holds, every cell run, or a blank page. */
function load(): void {
  counter = 0;
  frames.clear();
  sliders.clear();
  cells = urlCells().map(src => ({ id: nextId++, src, ran: { text: src, n: ++counter } }));
  cells.push({ id: nextId++, src: '' });
  build();
  refresh();
  focusCell(cells[cells.length - 1]);
}

newButton.addEventListener('click', () => {
  history.pushState(null, '', '/w/');
  load();
});
copyLink.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    copyLink.textContent = 'Copied';
  } catch {
    copyLink.textContent = 'Copy failed';
  }
  setTimeout(() => (copyLink.textContent = 'Copy link'), 1500);
});
addEventListener('popstate', load);
addEventListener('hashchange', load);
load();
