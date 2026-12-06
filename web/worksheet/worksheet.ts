/**
 * Worksheet prototype: the document as cells, top to bottom.
 *
 * Every cell is a row of the ordinary document, analysed by the same
 * library the graph and the MCP tools use (lib/analysis.ts). Values, matrices
 * and errors read out under their row; rows that draw are collected into a
 * figure per `---` section, drawn by the real app in an embedded frame. The
 * worksheet's link uses the graph's payload unchanged (lib/link.ts).
 */
import { analyzeRows, type Analysis } from '../../lib/analysis.ts';
import type { Env } from '../../lib/env.ts';
import { highlightSpans } from '../../lib/highlight.ts';
import { decodePayload, encodePayload } from '../../lib/link.ts';
import { assignColors, DARK_PALETTE, LIGHT_PALETTE, takesColor } from '../../lib/palette.ts';
import { sliderForm, writeSlider, type SliderForm } from '../../lib/slider.ts';
import { noteColor, stripNote } from '../../lib/statements.ts';
import {
  analysisText,
  answerCheck,
  answerHolds,
  isDivider,
  readoutMatrix,
  sheetLayout,
  textCell,
  type SheetCell,
  type SheetRowFacts,
} from '../../lib/worksheet.ts';
import { SHEET_EXAMPLES } from './examples.ts';

const sheet = document.getElementById('sheet')!;
const examplesNav = document.getElementById('examples')!;
const copyLink = document.getElementById('copy-link') as HTMLButtonElement;

let rows: string[] = [];
let layoutKey = '';
const figures = new Map<number, HTMLIFrameElement>();

/** Kinds that only read out: they never reach a figure. */
const READOUT_ONLY = new Set(['value', 'tuple', 'note']);

/** What the reader has answered: a choice clicked, or an expression typed. */
const answers = new Map<number, string>();
/** The definitions the last analysis built, which colour names. */
let env: Env | null = null;

/** Colour a math cell: a mirror of its text, painted span by span, under the transparent input. */
function paintField(input: HTMLInputElement): void {
  const mirror = input.previousElementSibling as HTMLElement;
  const text = input.value;
  const parts: Node[] = [];
  let at = 0;
  let spans: ReturnType<typeof highlightSpans> = [];
  try {
    if (env) spans = highlightSpans(text, env);
  } catch {
    // colour is never worth an exception
  }
  for (const s of spans) {
    if (s.start > at) parts.push(document.createTextNode(text.slice(at, s.start)));
    parts.push(el('span', `syn-${s.cls}`, text.slice(s.start, s.end)));
    at = s.end;
  }
  parts.push(document.createTextNode(text.slice(at)));
  mirror.firstElementChild!.replaceChildren(...parts);
  (mirror.firstElementChild as HTMLElement).style.transform = `translateX(${-input.scrollLeft}px)`;
}

interface Evaluated {
  analysis: Analysis | null;
  facts: SheetRowFacts[];
  /** A definition's own value, read by analysing its bare name. */
  defValue: Map<number, string>;
  sliders: Map<number, { form: SliderForm; rhs: string; name: string }>;
  /** `row|answer` → whether the engine finds the answer equal to the question's expression. */
  checks: Map<string, boolean>;
  error?: string;
}

function evaluateSheet(texts: string[]): Evaluated {
  const sliders = new Map<number, { form: SliderForm; rhs: string; name: string }>();
  const defValue = new Map<number, string>();
  const checks = new Map<string, boolean>();
  const engineRows = texts.map(analysisText);
  let analysis: Analysis;
  try {
    analysis = analyzeRows(engineRows, { readouts: true });
  } catch (e) {
    return {
      analysis: null,
      facts: texts.map(() => ({ draws: false, definition: false })),
      defValue,
      sliders,
      checks,
      error: e instanceof Error ? e.message : String(e),
    };
  }
  // Probe each computed constant (`M = A B`, `best = …`) for its value: the
  // bare name as a row of its own reads out what the definition holds.
  const probes: { row: number; text: string; answer?: string }[] = [];
  for (const [i, row] of analysis.rows.entries()) {
    const def = row.def;
    if (row.error || def?.kind !== 'const') continue;
    const form = sliderForm(def.rhs, analysis.document.fnNames);
    if (form) sliders.set(i, { form, rhs: def.rhs, name: def.name });
    else if (/[A-Za-zͰ-Ͽ]/.test(def.rhs) && !analysis.defs.points.has(def.name))
      probes.push({ row: i, text: def.name });
  }
  // Grade each question's choices, and the reader's typed answer, by asking
  // the engine whether answer = expression holds.
  for (const [i, text] of texts.entries()) {
    const cell = textCell(text, i);
    if (cell?.kind !== 'question' || !cell.expr) continue;
    const typed = answers.get(i);
    const candidates = [...(cell.choices ?? []), ...(typed !== undefined && !cell.choices ? [typed] : [])];
    for (const answer of candidates) probes.push({ row: i, text: answerCheck(answer, cell.expr), answer });
  }
  if (probes.length) {
    try {
      const probed = analyzeRows([...engineRows, ...probes.map(p => p.text)], { readouts: true });
      for (const [k, p] of probes.entries()) {
        const row = probed.rows[texts.length + k];
        if (p.answer !== undefined) checks.set(`${p.row}|${p.answer}`, !row?.error && answerHolds(row?.info));
        else if (row?.info && !row.error) defValue.set(p.row, row.info);
      }
    } catch {
      // A probe that fails just shows no value.
    }
  }
  const facts = analysis.rows.map((row, i): SheetRowFacts => {
    if (textCell(texts[i], i)) return { draws: false, definition: false };
    if (row.comment || isDivider(texts[i])) return { draws: false, definition: false };
    if (row.def) {
      const point = row.def.kind === 'const' && analysis.defs.points.has(row.def.name);
      return point ? { draws: true, definition: true, name: row.def.name } : { draws: false, definition: true };
    }
    if (row.view) return { draws: false, definition: false, view: true };
    const object = row.cls?.object;
    if (!object || row.error) return { draws: false, definition: false };
    const shaded = object.kind === 'value' && !!object.shade;
    return { draws: shaded || !READOUT_ONLY.has(object.kind), definition: false };
  });
  return { analysis, facts, defValue, sliders, checks };
}

/** Swatch colors for the rows of one figure, as the embedded graph assigns them. */
function figureColors(analysis: Analysis, figureRows: number[]): Map<number, string> {
  const dark = document.documentElement.dataset.theme === 'dark';
  const palette = dark ? DARK_PALETTE : LIGHT_PALETTE;
  const colorRows = figureRows.map(i => {
    const r = analysis.rows[i];
    const point = r.def?.kind === 'const' && analysis.defs.points.has(r.def.name);
    return { text: r.text, comment: r.comment, def: r.def, point, view: r.view, cpu: r.cpu };
  });
  const takes = colorRows.map(r => takesColor(r));
  const slots = colorRows.map(() => ({ colorIndex: -1 }));
  assignColors(slots, takes, palette.length);
  const out = new Map<number, string>();
  for (const [k, i] of figureRows.entries()) {
    const explicit = noteColor(analysis.rows[i].text);
    const rgb = explicit ?? (slots[k].colorIndex >= 0 ? palette[slots[k].colorIndex] : null);
    if (rgb) out.set(i, `rgb(${rgb.map(c => Math.round(c * 255)).join(' ')})`);
  }
  return out;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A readout, with matrices set as a grid. */
function readoutNode(info: string): HTMLElement {
  const matrix = readoutMatrix(info);
  if (!matrix) return el('span', 'value', info);
  const wrap = el('span', 'value');
  wrap.append(el('span', 'sign', matrix.sign));
  const grid = el('span', 'matrix');
  grid.style.gridTemplateColumns = `repeat(${matrix.rows[0].length}, auto)`;
  for (const r of matrix.rows) for (const v of r) grid.append(el('span', 'entry', v));
  wrap.append(grid);
  return wrap;
}

function figureSrc(payload: string): string {
  return `/#${payload}`;
}

function sync(): void {
  const payload = encodePayload(rows);
  if (location.pathname !== `/w/${payload}` || location.hash) history.replaceState(null, '', `/w/${payload}`);
  for (const a of examplesNav.querySelectorAll('a')) {
    a.classList.toggle('on', a.dataset.payload === payload);
  }
}

/** Re-analyse and redraw. Inputs are rebuilt only when the layout changes, so typing keeps focus. */
function render(force = false): void {
  const evaluated = evaluateSheet(rows);
  const cells = sheetLayout(rows, evaluated.facts);
  const key = JSON.stringify(cells.map(c => (c.kind === 'figure' ? ['f', c.section] : [c.kind, c.row])));
  if (force || key !== layoutKey) {
    layoutKey = key;
    build(cells);
  }
  update(cells, evaluated);
  sync();
}

function build(cells: SheetCell[]): void {
  const focused = document.activeElement as HTMLElement | null;
  const focusRow = focused?.dataset.row;
  const caret = focused instanceof HTMLInputElement ? focused.selectionStart : null;
  sheet.replaceChildren();
  const kept = new Map(figures);
  figures.clear();
  let figureNumber = 0;
  for (const cell of cells) {
    if (cell.kind === 'figure') {
      figureNumber++;
      const fig = el('figure', 'fig');
      fig.dataset.section = String(cell.section);
      const frame = kept.get(cell.section) ?? el('iframe');
      frame.title = `Figure ${figureNumber}`;
      frame.loading = 'lazy';
      figures.set(cell.section, frame);
      const caption = el('figcaption');
      caption.append(el('span', 'fig-n', `Figure ${figureNumber}`));
      const open = el('a', 'fig-open', 'Open in graph view ↗');
      open.target = '_blank';
      caption.append(open);
      fig.append(frame, caption);
      sheet.append(fig);
      continue;
    }
    const row = cell.row;
    if (cell.kind === 'question') {
      sheet.append(questionNode(cell));
      continue;
    }
    if (cell.kind === 'heading' || cell.kind === 'prose' || cell.kind === 'prompt') {
      const node = el(cell.kind === 'heading' ? (cell.level === 1 ? 'h1' : 'h2') : 'p', cell.kind);
      node.contentEditable = 'plaintext-only';
      node.spellcheck = true;
      node.textContent = cell.text;
      node.dataset.row = String(row);
      const write = (text: string) =>
        cell.kind === 'heading'
          ? `${'#'.repeat(cell.level)} ${text}`
          : cell.kind === 'prompt'
            ? `> ${text}`
            : // Straight quotes would end the text value: write curly ones.
              `"${text.replace(/"([^"]*)"?/g, '“$1”')}"`;
      node.addEventListener('input', () => {
        rows[row] = write((node.textContent ?? '').replace(/\n/g, ' '));
        render();
      });
      node.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          insertRow(row + 1, '');
        }
      });
      if (cell.kind === 'prompt') {
        const bubble = el('div', 'chat me');
        bubble.append(el('span', 'who', 'You asked'), node);
        sheet.append(bubble);
      } else sheet.append(node);
      continue;
    }
    const wrap = el('div', 'cell');
    wrap.dataset.row = String(row);
    const gutter = el('span', 'gutter');
    const field = el('div', 'field');
    const mirror = el('div', 'hl');
    mirror.setAttribute('aria-hidden', 'true');
    mirror.append(el('span'));
    const input = el('input', 'src');
    field.append(mirror, input);
    input.value = rows[row];
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.dataset.row = String(row);
    input.setAttribute('aria-label', `Row ${row + 1}`);
    input.addEventListener('input', () => {
      rows[row] = input.value;
      render();
    });
    input.addEventListener('keydown', e => onRowKey(e, row, input));
    input.addEventListener('scroll', () => paintField(input));
    input.addEventListener('keyup', () => paintField(input));
    const out = el('div', 'out');
    out.append(el('span', 'ctl'), el('span', 'res'));
    wrap.append(gutter, field, out);
    sheet.append(wrap);
  }
  const add = el('button', 'add', '+ Add a row');
  add.type = 'button';
  add.addEventListener('click', () => insertRow(rows.length, ''));
  sheet.append(add);
  if (focusRow !== undefined) {
    const again = sheet.querySelector<HTMLElement>(`[data-row="${focusRow}"]:is(input, h1, h2, p)`);
    again?.focus();
    if (again instanceof HTMLInputElement && caret !== null) again.setSelectionRange(caret, caret);
  }
}

function update(cells: SheetCell[], evaluated: Evaluated): void {
  const { analysis } = evaluated;
  if (analysis) env = analysis.defs;
  for (const input of sheet.querySelectorAll<HTMLInputElement>('input.src')) paintField(input);
  let figureNumber = 0;
  const drawnIn = new Map<number, number>();
  const colors = new Map<number, string>();
  for (const cell of cells) {
    if (cell.kind !== 'figure') continue;
    figureNumber++;
    const payload = encodePayload(cell.rows.map(i => rows[i]));
    const frame = figures.get(cell.section)!;
    const src = figureSrc(payload);
    if (frame.getAttribute('src') !== src) frame.setAttribute('src', src);
    const open = frame.parentElement?.querySelector<HTMLAnchorElement>('.fig-open');
    if (open) open.href = `/#${payload}`;
    for (const i of cell.rows) if (evaluated.facts[i].draws) drawnIn.set(i, figureNumber);
    if (analysis) for (const [i, c] of figureColors(analysis, cell.rows)) colors.set(i, c);
  }
  for (const box of sheet.querySelectorAll<HTMLElement>('.qbox')) {
    const i = Number(box.dataset.row);
    const answer = answers.get(i);
    const right = answer !== undefined ? evaluated.checks.get(`${i}|${answer}`) : undefined;
    for (const b of box.querySelectorAll<HTMLButtonElement>('.opt')) {
      b.classList.toggle('right', b.dataset.answer === answer && right === true);
      b.classList.toggle('wrong', b.dataset.answer === answer && right === false);
    }
    box.querySelector('.answer')?.classList.toggle('right', right === true);
    const verdict = box.querySelector<HTMLElement>('.verdict')!;
    const expr = box.dataset.expr!;
    verdict.textContent =
      answer === undefined || answer === ''
        ? ''
        : right
          ? `Correct. equation.io checked that ${answer} = ${expr}.`
          : `Not quite: equation.io finds ${answer} ≠ ${expr} here.`;
  }
  for (const wrap of sheet.querySelectorAll<HTMLElement>('.cell')) {
    const i = Number(wrap.dataset.row);
    const gutter = wrap.querySelector<HTMLElement>('.gutter')!;
    const ctl = wrap.querySelector<HTMLElement>('.ctl')!;
    const out = wrap.querySelector<HTMLElement>('.res')!;
    out.replaceChildren();
    gutter.replaceChildren();
    wrap.classList.remove('has-error');
    const info = analysis?.rows[i];
    const color = colors.get(i);
    if (color) {
      const dot = el('span', 'swatch');
      dot.style.background = color;
      gutter.append(dot);
    }
    if (!info) {
      ctl.replaceChildren();
      delete ctl.dataset.key;
      if (evaluated.error) out.append(el('span', 'error', evaluated.error));
      continue;
    }
    if (info.error) {
      ctl.replaceChildren();
      delete ctl.dataset.key;
      wrap.classList.add('has-error');
      out.append(el('span', 'error', info.error));
      continue;
    }
    const slider = evaluated.sliders.get(i);
    // The slider survives updates, so a drag in progress keeps its grip.
    if (!slider) {
      ctl.replaceChildren();
      delete ctl.dataset.key;
    } else if (ctl.dataset.key !== sliderKey(slider)) {
      ctl.replaceChildren(sliderNode(i, slider));
      ctl.dataset.key = sliderKey(slider);
    }
    const value = info.info ?? evaluated.defValue.get(i);
    if (value && !slider) out.append(readoutNode(value));
    const fig = drawnIn.get(i);
    if (fig !== undefined) out.append(el('span', 'drawn', `drawn in Figure ${fig}`));
    const at = stripNote(info.text);
    if (at.length < info.text.trim().length)
      out.append(el('span', 'note', info.text.slice(at.length).replace(/^\s*#\s?/, '')));
    if (info.note) out.append(el('span', 'note', info.note));
  }
}

/** A question: choice buttons, or a field for a typed answer, graded by the engine. */
function questionNode(cell: Extract<SheetCell, { kind: 'question' }>): HTMLElement {
  const box = el('div', 'qbox');
  box.dataset.row = String(cell.row);
  box.dataset.expr = cell.expr;
  const head = el('div', 'qhead');
  head.append(el('span', 'qmark', '?'), el('code', 'qexpr', cell.expr));
  box.append(head);
  if (cell.choices) {
    const opts = el('div', 'opts');
    for (const c of cell.choices) {
      const b = el('button', 'opt', c);
      b.type = 'button';
      b.dataset.answer = c;
      b.addEventListener('click', () => {
        answers.set(cell.row, c);
        render();
      });
      opts.append(b);
    }
    box.append(opts);
  } else {
    const input = el('input', 'answer');
    input.placeholder = 'Type your answer';
    input.spellcheck = false;
    input.value = answers.get(cell.row) ?? '';
    input.dataset.row = String(cell.row);
    input.addEventListener('input', () => {
      answers.set(cell.row, input.value.trim());
      render();
    });
    box.append(input);
  }
  box.append(el('p', 'verdict'));
  return box;
}

/** A slider is rebuilt only when its name or range changes, not its value. */
function sliderKey(s: { form: SliderForm; name: string }): string {
  return JSON.stringify([s.name, s.form.bounds?.lo, s.form.bounds?.hi, s.form.whole]);
}

function sliderNode(row: number, s: { form: SliderForm; rhs: string; name: string }): HTMLElement {
  const box = el('span', 'slider');
  const range = el('input');
  range.type = 'range';
  const lo = s.form.bounds ? Number(s.form.bounds.lo) : Math.min(-10, s.form.literal);
  const hi = s.form.bounds ? Number(s.form.bounds.hi) : Math.max(10, s.form.literal);
  range.min = String(Number.isFinite(lo) ? lo : -10);
  range.max = String(Number.isFinite(hi) ? hi : 10);
  range.step = s.form.whole ? '1' : String((Number(range.max) - Number(range.min)) / 200);
  range.value = String(s.form.literal);
  range.setAttribute('aria-label', s.name);
  const shown = el('span', 'value', `${s.name} = ${s.form.literal}`);
  range.addEventListener('input', () => {
    const v = Number(range.value);
    const text = s.form.whole ? String(Math.round(v)) : String(Math.round(v * 1000) / 1000);
    const eq = rows[row].indexOf('=');
    const rhs = rows[row].slice(eq + 1).trim();
    const form = sliderForm(rhs) ?? s.form;
    rows[row] = `${rows[row].slice(0, eq + 1)} ${writeSlider(rhs, form, text)}`;
    const input = sheet.querySelector<HTMLInputElement>(`input.src[data-row="${row}"]`);
    if (input) input.value = rows[row];
    shown.textContent = `${s.name} = ${text}`;
    scheduleRender();
  });
  box.append(range, shown);
  return box;
}

let pending = 0;
function scheduleRender(): void {
  cancelAnimationFrame(pending);
  pending = requestAnimationFrame(() => render());
}

function insertRow(at: number, text: string): void {
  rows.splice(at, 0, text);
  render(true);
  sheet.querySelector<HTMLElement>(`[data-row="${at}"]:is(input, h1, h2, p)`)?.focus();
}

function onRowKey(e: KeyboardEvent, row: number, input: HTMLInputElement): void {
  if (e.key === 'Enter') {
    e.preventDefault();
    insertRow(row + 1, '');
  } else if (e.key === 'Backspace' && input.value === '' && rows.length > 1) {
    e.preventDefault();
    rows.splice(row, 1);
    render(true);
    sheet.querySelector<HTMLInputElement>(`input.src[data-row="${Math.max(0, row - 1)}"]`)?.focus();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const next = sheet.querySelector<HTMLInputElement>(
      `input.src[data-row="${row + (e.key === 'ArrowDown' ? 1 : -1)}"]`,
    );
    if (next) {
      e.preventDefault();
      next.focus();
    }
  }
}

/** The worksheet the URL names: the /w/ path, or a #fragment (an example's id, or rows), which wins. */
function urlPayload(): string {
  const hash = location.hash.slice(1);
  if (hash) return hash;
  return location.pathname.startsWith('/w/') ? location.pathname.slice('/w/'.length) : '';
}

function load(): void {
  const payload = urlPayload();
  const example = SHEET_EXAMPLES.find(x => x.id === payload);
  if (example) rows = [...example.rows];
  else if (payload) {
    try {
      rows = decodePayload(payload);
    } catch {
      rows = [...SHEET_EXAMPLES[0].rows];
    }
  } else rows = [...SHEET_EXAMPLES[0].rows];
  if (!rows.length) rows = [''];
  render(true);
}

for (const ex of SHEET_EXAMPLES) {
  const a = el('a', undefined, ex.title);
  a.dataset.payload = encodePayload(ex.rows);
  a.href = `/w/${a.dataset.payload}`;
  a.addEventListener('click', e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    history.pushState(null, '', a.href);
    load();
  });
  examplesNav.append(a);
}
copyLink.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    copyLink.textContent = 'Copied';
  } catch {
    copyLink.textContent = 'Copy failed';
  }
  setTimeout(() => (copyLink.textContent = 'Copy link'), 1500);
});
const onUrl = () => {
  if (urlPayload() !== encodePayload(rows)) load();
};
addEventListener('hashchange', onUrl);
addEventListener('popstate', onUrl);
load();
