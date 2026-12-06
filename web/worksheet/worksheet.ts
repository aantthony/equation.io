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
import { decodePayload, encodePayload } from '../../lib/link.ts';
import { assignColors, DARK_PALETTE, LIGHT_PALETTE, takesColor } from '../../lib/palette.ts';
import { sliderForm, writeSlider, type SliderForm } from '../../lib/slider.ts';
import { noteColor, stripNote } from '../../lib/statements.ts';
import { isDivider, readoutMatrix, sheetLayout, type SheetCell, type SheetRowFacts } from '../../lib/worksheet.ts';
import { SHEET_EXAMPLES } from './examples.ts';

const sheet = document.getElementById('sheet')!;
const examplesNav = document.getElementById('examples')!;
const openGraph = document.getElementById('open-graph') as HTMLAnchorElement;
const copyLink = document.getElementById('copy-link') as HTMLButtonElement;

let rows: string[] = [];
let layoutKey = '';
const figures = new Map<number, HTMLIFrameElement>();

/** Kinds that only read out: they never reach a figure. */
const READOUT_ONLY = new Set(['value', 'tuple', 'note']);

/** Mock: `quiz("question", answer, [choices])`. The engine evaluates the answer. */
interface Quiz {
  question: string;
  answer: string;
  choices: string[];
}
function topSplit(text: string): string[] {
  const out: string[] = [];
  let depth = 0,
    quote = false,
    start = 0;
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (c === '"') quote = !quote;
    else if (quote) continue;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      out.push(text.slice(start, k).trim());
      start = k + 1;
    }
  }
  out.push(text.slice(start).trim());
  return out;
}
function parseQuiz(text: string): Quiz | null {
  const m = /^\s*quiz\((.*)\)\s*$/.exec(text);
  if (!m) return null;
  const [q, answer, list] = topSplit(m[1]);
  if (!q || !answer || !list) return null;
  return { question: q.replace(/^"|"$/g, ''), answer, choices: topSplit(list.replace(/^\[|\]$/g, '')) };
}
const picked = new Map<number, string>();

interface Evaluated {
  analysis: Analysis | null;
  facts: SheetRowFacts[];
  /** A definition's own value, read by analysing its bare name. */
  defValue: Map<number, string>;
  sliders: Map<number, { form: SliderForm; rhs: string; name: string }>;
  error?: string;
}

function evaluateSheet(texts: string[]): Evaluated {
  const sliders = new Map<number, { form: SliderForm; rhs: string; name: string }>();
  const defValue = new Map<number, string>();
  let analysis: Analysis;
  try {
    analysis = analyzeRows(
      texts.map(t => parseQuiz(t)?.answer ?? t),
      { readouts: true },
    );
  } catch (e) {
    return {
      analysis: null,
      facts: texts.map(() => ({ draws: false, definition: false })),
      defValue,
      sliders,
      error: e instanceof Error ? e.message : String(e),
    };
  }
  // Probe each computed constant (`M = A B`, `best = …`) for its value: the
  // bare name as a row of its own reads out what the definition holds.
  const probes: { row: number; name: string }[] = [];
  for (const [i, row] of analysis.rows.entries()) {
    const def = row.def;
    if (row.error || def?.kind !== 'const') continue;
    const form = sliderForm(def.rhs, analysis.document.fnNames);
    if (form) sliders.set(i, { form, rhs: def.rhs, name: def.name });
    else if (/[A-Za-zͰ-Ͽ]/.test(def.rhs) && !analysis.defs.points.has(def.name))
      probes.push({ row: i, name: def.name });
  }
  if (probes.length) {
    try {
      const probed = analyzeRows([...texts, ...probes.map(p => p.name)], { readouts: true });
      for (const [k, p] of probes.entries()) {
        const info = probed.rows[texts.length + k]?.info;
        if (info && !probed.rows[texts.length + k].error) defValue.set(p.row, info);
      }
    } catch {
      // A probe that fails just shows no value.
    }
  }
  const facts = analysis.rows.map((row, i): SheetRowFacts => {
    if (parseQuiz(texts[i])) return { draws: false, definition: false };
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
  return { analysis, facts, defValue, sliders };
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
  history.replaceState(null, '', `#${payload}`);
  openGraph.href = `/#${payload}`;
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
    if (cell.kind === 'heading' || cell.kind === 'prose') {
      const who = cell.kind === 'prose' ? /^(Claude|You):\s*/.exec(cell.text) : null;
      if (who) {
        const bubble = el('div', `chat ${who[1] === 'You' ? 'me' : 'ai'}`);
        bubble.append(el('span', 'who', who[1]), el('p', 'said', cell.text.slice(who[0].length)));
        sheet.append(bubble);
        continue;
      }
      const node = el(cell.kind === 'heading' ? 'h1' : 'p', cell.kind);
      node.contentEditable = 'plaintext-only';
      node.spellcheck = true;
      node.textContent = cell.text;
      node.dataset.row = String(row);
      node.addEventListener('input', () => {
        rows[row] = (cell.kind === 'heading' ? '## ' : '# ') + (node.textContent ?? '').replace(/[;\n]/g, ',');
        render();
      });
      node.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          insertRow(row + 1, '');
        }
      });
      sheet.append(node);
      continue;
    }
    const wrap = el('div', 'cell');
    wrap.dataset.row = String(row);
    const gutter = el('span', 'gutter');
    const input = el('input', 'src');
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
    const out = el('div', 'out');
    out.append(el('span', 'ctl'), el('span', 'res'));
    wrap.append(gutter, input, out);
    sheet.append(wrap);
  }
  const add = el('button', 'add', '+ Add a row');
  add.type = 'button';
  add.addEventListener('click', () => insertRow(rows.length, ''));
  sheet.append(add);
  if (focusRow !== undefined) {
    const again = sheet.querySelector<HTMLElement>(`[data-row="${focusRow}"]:is(input, h1, p)`);
    again?.focus();
    if (again instanceof HTMLInputElement && caret !== null) again.setSelectionRange(caret, caret);
  }
}

function update(cells: SheetCell[], evaluated: Evaluated): void {
  const { analysis } = evaluated;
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
    const quiz = parseQuiz(rows[i]);
    if (quiz) {
      wrap.classList.add('quiz');
      const truth = (info.info ?? '').replace(/^[=≈]\s*/, '');
      const box = el('div', 'qbox');
      box.append(el('p', 'qq', quiz.question));
      const opts = el('div', 'opts');
      for (const c of quiz.choices) {
        const b = el('button', 'opt', c);
        b.type = 'button';
        const chosen = picked.get(i) === c;
        if (chosen) b.classList.add(Number(c) === Number(truth) ? 'right' : 'wrong');
        b.addEventListener('click', () => {
          picked.set(i, c);
          render();
        });
        opts.append(b);
      }
      box.append(opts);
      const p = picked.get(i);
      if (p !== undefined)
        box.append(
          el(
            'p',
            'verdict',
            Number(p) === Number(truth)
              ? `Correct. equation.io computed ${quiz.answer} = ${truth}.`
              : `Not quite. Drag the slider and look again.`,
          ),
        );
      out.append(box);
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
  sheet.querySelector<HTMLElement>(`[data-row="${at}"]:is(input, h1, p)`)?.focus();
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

function load(): void {
  const hash = location.hash.slice(1);
  const example = SHEET_EXAMPLES.find(x => x.id === hash);
  if (example) rows = [...example.rows];
  else if (hash) {
    try {
      rows = decodePayload(hash);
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
  a.href = `#${ex.id}`;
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
addEventListener('hashchange', () => {
  if (location.hash.slice(1) !== encodePayload(rows)) load();
});
load();
