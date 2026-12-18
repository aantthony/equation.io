/**
 * Browser tests for the contentEditable equation editor: `pnpm test:editor`.
 *
 * The editor is the app's primary input surface and its logic (caret math,
 * state/DOM sync, widget-boundary handling) can only run in a real DOM, so it
 * is invisible to the vitest suite. This drives the actual app in headless
 * Chromium and asserts behavior end to end.
 *
 * Widget-origin cases are the reason this exists: sliders and error blocks
 * live *inside* the contentEditable as contenteditable=false widgets, so their
 * inputs bubble key and clipboard events to the editor host. Without target
 * guards those events edit whatever line the caret last touched.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright';
import { FEATURED, sameRows } from '../lib/featured.ts';
import { LIGHT_PALETTE } from '../lib/palette.ts';

const PORT = 5197;
const ORIGIN = `http://localhost:${PORT}`;
const ROOT = fileURLToPath(new URL('..', import.meta.url));

const results: { name: string; ok: boolean; detail: string }[] = [];

function check(name: string, ok: boolean, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `\n      ${detail}` : ''}`);
}

/** Run a scenario; a thrown error (e.g. a widget the bug destroyed) is a failure, not a crash. */
async function scenario(label: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (err) {
    check(label, false, String(err).split('\n')[0]);
  }
}

const rowTexts = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll('.eq-line')].map(l => l.textContent));

async function load(page: Page, rows: string[]) {
  // goto with only a differing hash does not reload, which would leak the
  // previous scenario's equations into the next one.
  await page.goto('about:blank');
  await page.goto(ORIGIN + '/#' + rows.map(encodeURIComponent).join(';'));
  await page.waitForSelector('.eq-line');
  await page.waitForSelector('.eq-slider input[type=range]', { timeout: 3000 }).catch(() => {});
}

/** Put the caret in a line at a character offset (mirrors user clicking). */
async function caretTo(page: Page, line: number, offset: number) {
  await page.evaluate(
    ({ line, offset }) => {
      const el = [...document.querySelectorAll('.eq-line')][line] as HTMLElement;
      el.focus();
      const node = el.firstChild ?? el;
      const r = document.createRange();
      r.setStart(node, Math.min(offset, node.textContent?.length ?? 0));
      r.collapse(true);
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
    },
    { line, offset },
  );
}

const server = spawn(`${ROOT}node_modules/.bin/vite`, ['web', '--port', String(PORT), '--strictPort'], {
  cwd: ROOT,
  stdio: 'ignore',
});
process.on('exit', () => server.kill());

for (let i = 0; ; i++) {
  try {
    if ((await fetch(ORIGIN)).ok) break;
  } catch {}
  if (i > 100) throw new Error(`vite did not come up on ${ORIGIN}`);
  await new Promise(r => setTimeout(r, 200));
}

// CHROMIUM overrides the browser binary, for containers with a system build.
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || undefined,
  args: ['--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });

const graphMenu = page.getByRole('menu', { name: 'Graph actions' });
const gridModes = graphMenu.getByRole('group', { name: 'Grid mode' });
const gridOption = (name: string) => gridModes.getByRole('menuitemradio', { name });
const graphItem = (name: string) =>
  graphMenu.getByRole('menuitem', { name: new RegExp('^' + name, 'i') }).or(gridOption(name));
const splits = graphMenu.getByRole('menu', { name: 'Split Viewport' });
const links = graphMenu.getByRole('menu', { name: 'Link Axes' });
const linkMode = (name: string) => links.getByRole('menuitemradio', { name, exact: true });
const selectedGrid = async (name: string) =>
  (await gridModes.getByRole('menuitemradio', { checked: true }).count()) === 1 && (await gridOption(name).isChecked());
async function rightClick(x: number, y: number, action?: string) {
  await page.mouse.click(x, y, { button: 'right' });
  await graphMenu.waitFor({ timeout: 2000 });
  if (action) {
    if (!(await graphItem(action).count()))
      throw new Error(`Missing ${action} at (${x}, ${y}) in ${await graphMenu.textContent()}`);
    await graphItem(action).click({ timeout: 2000 });
  }
}

async function chooseSplit(x: number, y: number, name: string) {
  await rightClick(x, y);
  await graphItem('Split Viewport').hover({ timeout: 2000 });
  await splits.getByRole('menuitem', { name, exact: true }).click({ timeout: 2000 });
}

await scenario('graph menu edits points and grids in place', async () => {
  const grid = 'grid(x, y) # guide';
  await load(page, ['a = 1', 'view(x = -5..5, ratio = 2)', grid, 'A = (a + 1, sin(0))']);
  await rightClick(700, 250, 'Add point');
  check('point uses the clicked position and axis ratio', (await rowTexts(page)).at(-1) === '(2, 0.5)');
  check('added point is in the share URL', decodeURIComponent(page.url()).endsWith('(2, 0.5)'));
  await rightClick(700, 250, 'Delete point');
  check('deleting the new point leaves the other rows alone', (await rowTexts(page)).length === 4);
  await page.keyboard.press('ControlOrMeta+z');
  check('undo works immediately after a menu edit', (await rowTexts(page)).at(-1) === '(2, 0.5)');
  await rightClick(700, 350, 'Delete point');
  check('a pinned named point can also be deleted', !(await rowTexts(page)).some(s => s?.startsWith('A =')));
  await rightClick(700, 350);
  check('custom grid selects Grid alone', await selectedGrid('Grid'));
  await gridOption('Grid').click();
  check('selecting the active mode keeps the custom grid', (await rowTexts(page))[2] === grid);
  await rightClick(700, 350, 'None');
  check('None hides the grid and preserves the note', (await rowTexts(page))[2] === 'grid(off) # guide');
  await rightClick(700, 350);
  check('hidden grid selects None alone', await selectedGrid('None'));
  await page.keyboard.press('g');
  check(
    'G restores the custom grid without adding a duplicate',
    (await rowTexts(page))[2] === grid && (await rowTexts(page)).length === 4,
  );
});

await scenario('the graph menu shares undo and redo with the editor', async () => {
  await load(page, ['a = 1']);
  const undo = graphItem('Undo');
  const redo = graphItem('Redo');
  await rightClick(700, 250);
  check('Undo and Redo start disabled', (await undo.isDisabled()) && (await redo.isDisabled()));
  const mac = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
  check(
    'history shortcuts match the platform',
    (await undo.locator('kbd').textContent()) === (mac ? '⌘Z' : 'Ctrl+Z') &&
      (await redo.locator('kbd').textContent()) === (mac ? '⇧⌘Z' : 'Ctrl+Shift+Z'),
  );
  await graphItem('Add Point').click();
  const point = (await rowTexts(page))[1];
  await rightClick(700, 250);
  check('an edit enables only Undo', (await undo.isEnabled()) && (await redo.isDisabled()));
  await undo.click();
  check('menu Undo removes the point', (await graphMenu.isHidden()) && (await rowTexts(page)).length === 1);
  await rightClick(700, 250);
  check('undoing the first edit enables only Redo', (await undo.isDisabled()) && (await redo.isEnabled()));
  await redo.click();
  check('menu Redo restores the point', !!point && (await rowTexts(page))[1] === point);
  await rightClick(700, 250, 'Split Viewport');
  await page.keyboard.press('ControlOrMeta+z');
  check('Undo works inside a submenu', (await graphMenu.isHidden()) && (await rowTexts(page)).length === 1);
  await rightClick(700, 250);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  check('Redo works with the menu open', (await graphMenu.isHidden()) && (await rowTexts(page))[1] === point);
  await page.keyboard.press('ControlOrMeta+z');
  await rightClick(700, 250, 'Axes');
  await rightClick(700, 250);
  check('a different edit clears Redo', await redo.isDisabled());
  await page.keyboard.press('Escape');
  await caretTo(page, 0, 5);
  await page.keyboard.type('2');
  await rightClick(700, 250, 'Undo');
  check('menu Undo also reverses typing in the editor', (await rowTexts(page))[0] === 'a = 1');
  await page.keyboard.press('Control+y');
  check('Ctrl+Y redoes the same edit', (await rowTexts(page))[0] === 'a = 12');
});

await scenario('undo a menu zoom without a written view or camera', async () => {
  await load(page, ['a = 1', '--- right', '(1, 2, 3)']);
  const state = () =>
    page.evaluate(() => {
      const [left, right] = (window as any).__eq.panels;
      return { scale: left.view.upp, radius: right.camera.radius };
    });
  const initial = await state();
  await rightClick(400, 350, 'Zoom In');
  await rightClick(750, 350, 'Zoom Out');
  await rightClick(400, 350, 'Undo');
  const one = await state();
  check(
    'Undo targets the last action across viewports',
    one.scale === initial.scale / 2 && one.radius === initial.radius,
  );
  await rightClick(750, 350, 'Undo');
  check('Undo restores the original 2D zoom', (await state()).scale === initial.scale);
  await rightClick(400, 350, 'Reset Center');
  await rightClick(750, 350, 'Redo');
  await rightClick(750, 350, 'Redo');
  const both = await state();
  check(
    'an unchanged reset preserves both redo steps',
    both.scale === initial.scale / 2 && both.radius === initial.radius * 2,
  );
});

await scenario('graph shortcuts target the pointer and leave the editor alone', async () => {
  await load(page, ['a = 1', 'view(x = -5..5, ratio = 2)']);
  await page.mouse.click(700, 250);
  await page.keyboard.press('p');
  check('P adds a point under the pointer', (await rowTexts(page)).at(-1) === '(2, 0.5)');
  await page.keyboard.press('Delete');
  check('Delete removes the point under the pointer', (await rowTexts(page)).length === 2);
  await page.keyboard.press('+');
  const view = () => page.evaluate(() => (window as any).__eq.panels[0].view);
  check('plus zooms at the pointer', (await view()).cx === 1 && (await view()).upp === 0.005);
  await page.keyboard.press('-');
  check('minus keeps the same anchor', (await view()).cx === 0 && (await view()).upp === 0.01);
  await page.keyboard.press('=');
  await page.keyboard.press('0');
  await page.keyboard.press('1');
  check('0 and 1 reset the center and scale', (await view()).cx === 0 && (await view()).ratio === 1);
  await page.keyboard.press('a');
  await rightClick(700, 250);
  check('A selects Axes alone', await selectedGrid('Axes'));
  await page.keyboard.press('a');
  check('repeating A keeps the axes visible', (await rowTexts(page)).at(-1) === 'grid(axes)');
  await page.keyboard.press('n');
  await rightClick(700, 250);
  check('N selects None alone', await selectedGrid('None'));
  await page.keyboard.press('n');
  await page.keyboard.press('ControlOrMeta+z');
  check('reselecting None adds no undo step', (await rowTexts(page)).at(-1) === 'grid(axes)');
  await rightClick(700, 250);
  check('the menu displays the key for zoom', (await graphItem('Zoom In').locator('kbd').innerText()) === '+');
  await page.keyboard.press('Shift+ArrowRight');
  check('split shortcut works in the menu', (await rowTexts(page)).at(-2) === '--- right');
  await page.keyboard.type('gap01');
  check('typing shortcut keys in the editor does not trigger graph actions', (await rowTexts(page)).at(-1) === 'gap01');
  await page.mouse.move(750, 350);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(450, 450, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  check(
    'right-drag across 2D panels leaves the view alone',
    (await graphMenu.isHidden()) && (await page.evaluate(() => (window as any).__eq.panels[1].view.cx === 0)),
  );
});

await scenario('graph menu acts on the clicked viewport', async () => {
  await load(page, ['a = 1', 'view(x = -4..6, ratio = 2)']);
  await rightClick(700, 350, 'Zoom in');
  const view = () => page.evaluate(() => (window as any).__eq.panels[0].view);
  const zoomed = await view();
  check('zoom in anchors the clicked coordinate', zoomed.cx === 2 && zoomed.upp === 0.005 && zoomed.ratio === 2);
  await rightClick(700, 350, 'Zoom out');
  check('zoom out reverses zoom in', (await view()).cx === 1 && (await view()).upp === 0.01);
  await rightClick(700, 350, 'Reset center');
  check('reset center keeps scale', (await view()).cx === 0 && (await view()).ratio === 2);
  await rightClick(700, 350, 'Normalise scale');
  check(
    'normalise restores equal units in the view row',
    (await view()).ratio === 1 && !(await rowTexts(page))[1]?.includes('ratio'),
  );
  await chooseSplit(700, 350, 'Split Right');
  await page.keyboard.type('y = x');
  check('split makes an editable new viewport', (await rowTexts(page)).slice(-2).join(';') === '--- right;y = x');
  await rightClick(750, 350, 'Axes');
  await rightClick(400, 350, 'Add point');
  const rows = await rowTexts(page);
  check(
    'row edits stay on their side of the divider',
    rows.slice(-4).join(';') === '(1.5, 0);--- right;y = x;grid(axes)',
    String(rows),
  );
  await chooseSplit(400, 350, 'Split Below');
  await page.reload();
  await page.waitForFunction(() => (window as any).__eq?.panels.length === 3, undefined, { timeout: 3000 });
  const boxes = await page.evaluate(() => (window as any).__eq.panels.map((p: any) => p.layout.rect));
  check(
    'splitting the left tile leaves the right tile intact after reload',
    boxes[1].h === 700 && boxes[2].x === 0 && boxes[2].y === 350,
  );
});

await scenario('split and navigate the submenus with the keyboard', async () => {
  await load(page, ['a = 1', 'view(x = -5..5)']);
  await rightClick(995, 695);
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowRight');
  const box = (await splits.boundingBox())!;
  check(
    'the split submenu fits at the lower right',
    box.x >= 0 && box.x + box.width <= 1000 && box.y + box.height <= 700,
  );
  check('2D offers all six split choices', (await splits.getByRole('menuitem').count()) === 6);
  await page.keyboard.press('ArrowLeft');
  check(
    'Left returns to Split Viewport',
    (await splits.isHidden()) && (await graphItem('Split Viewport').evaluate(el => el === document.activeElement)),
  );
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  check('Escape closes one level', (await graphMenu.isVisible()) && (await splits.isHidden()));
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  check('keyboard chooses a side-by-side split sharing Y', (await rowTexts(page)).at(-2) === '--- right, shared y');
  await rightClick(750, 350, 'Link Axes');
  check(
    'the new panel has one selected mode',
    (await links.getByRole('menuitemradio', { checked: true }).count()) === 1 &&
      (await linkMode('Shared Y').isChecked()),
  );
  await page.keyboard.press('Shift+ArrowDown');
  check('the original shortcut still makes an independent split', (await rowTexts(page)).at(-2) === '--- below');
});

await scenario('share axes, change the link from either side, and unlink', async () => {
  await load(page, ['a = 1', 'view(x = -5..5)']);
  await chooseSplit(600, 300, 'Split Below, Share X');
  await page.keyboard.type('y = x');
  check('stacked views share X in the URL', decodeURIComponent(page.url()).includes('--- below, shared x'));
  const views = () => page.evaluate(() => (window as any).__eq.panels.map((p: any) => p.view));
  const pan = async () => {
    await page.mouse.move(620, 520);
    await page.mouse.down();
    await page.mouse.move(670, 550, { steps: 3 });
    await page.mouse.up();
  };
  await pan();
  const [top, bottom] = await views();
  check(
    'panning the bottom moves only the shared center in the top',
    top.cx === bottom.cx && top.cx !== 0 && top.cy === 0 && bottom.cy !== 0,
  );
  await rightClick(620, 200, 'Zoom In');
  const [zoomed, linked] = await views();
  check('zoom from the top keeps the shared scale', zoomed.upp === top.upp / 2 && linked.upp === zoomed.upp);
  await rightClick(620, 200, 'Link Axes');
  check('the original panel can edit its link', await linkMode('Shared X').isChecked());
  await linkMode('Shared Both').click();
  check('shared both updates the existing divider', (await rowTexts(page))[2] === '--- below, shared xy');
  await page.keyboard.press('ControlOrMeta+z');
  check('undo restores shared X', (await rowTexts(page))[2] === '--- below, shared x');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await page.waitForFunction(() => decodeURIComponent(location.pathname).includes('shared xy'), undefined, {
    timeout: 2500,
  });
  await page.reload();
  await page.waitForSelector('.eq-line');
  await pan();
  const [first, second] = await views();
  check('both axes still move together after reload', first.cx === second.cx && first.cy === second.cy);
  await rightClick(620, 500, 'Link Axes');
  await linkMode('Independent').click();
  check('unlink keeps the split', (await rowTexts(page))[2] === '--- below');
  await pan();
  const [still, moved] = await views();
  check('unlinked panels pan separately', still.cx === first.cx && moved.cx !== still.cx);
});

await scenario('edit one of several linked splits without losing divider options', async () => {
  await load(page, ['a = 1', '--- right 40%, shared x # side', 'y = x']);
  await chooseSplit(450, 330, 'Split Below, Share Both');
  check('sharing targets the original tile', (await rowTexts(page)).at(-2) === '--- below, panel 1, shared xy');
  await rightClick(450, 200, 'Link Axes');
  const side = links.getByRole('group', { name: 'Panel 2' });
  const lower = links.getByRole('group', { name: 'Panel 3' });
  check(
    'each linked neighbor has its own radio selection',
    (await side.getByRole('menuitemradio', { name: 'Shared X' }).isChecked()) &&
      (await lower.getByRole('menuitemradio', { name: 'Shared Both' }).isChecked()),
  );
  await side.getByRole('menuitemradio', { name: 'Shared Y' }).click();
  const rows = await rowTexts(page);
  check(
    'changing one link preserves size, note and other links',
    rows[1] === '--- right 40%, shared y # side' && rows[3] === '--- below, panel 1, shared xy',
  );
});

await scenario('the submenu leaves the trigger clickable on a narrow screen', async () => {
  try {
    await page.setViewportSize({ width: 390, height: 670 });
    await load(page, ['a = 1', 'view(x = -5..5)']);
    await rightClick(335, 527, 'Split Viewport');
    const box = (await splits.boundingBox())!;
    const parent = (await graphItem('Split Viewport').boundingBox())!;
    check('the popup avoids its parent row', box.y + box.height <= parent.y || box.y >= parent.y + parent.height);
    await splits.getByRole('menuitem', { name: 'Split Right, Share Both' }).click({ timeout: 2000 });
    check('the compact submenu splits with both axes linked', (await rowTexts(page)).at(-2) === '--- right, shared xy');
  } finally {
    await page.setViewportSize({ width: 1000, height: 700 });
  }
});

await scenario('delete a nested viewport, undo, redo and remove the last split', async () => {
  const rows = ['a = 1', 'y = x', '--- right', 'grid(axes)', 'y = 2x', '--- below', 'y = 3x'];
  await load(page, rows);
  await rightClick(750, 180, 'Delete Viewport');
  const remaining = 'a = 1;y = x;--- right;y = 3x';
  check('removes just the clicked viewport and its rows', (await rowTexts(page)).join(';') === remaining);
  await page.waitForFunction(() => (window as any).__eq.panels[1].layout.rect.h === 700, undefined, { timeout: 2000 });
  await page.keyboard.press('ControlOrMeta+z');
  check('one undo restores the nested viewport and its rows', (await rowTexts(page)).join(';') === rows.join(';'));
  await page.keyboard.press('ControlOrMeta+Shift+z');
  check('redo removes the same viewport', (await rowTexts(page)).join(';') === remaining);
  await rightClick(750, 500, 'Delete Viewport');
  check('deleting the last split leaves a single graph', (await rowTexts(page)).join(';') === 'a = 1;y = x');
  await rightClick(750, 500);
  check('the only viewport cannot be deleted', await graphItem('Delete Viewport').isDisabled());
  await page.keyboard.press('Escape');
});

await scenario('delete the original viewport without losing another split', async () => {
  await load(page, ['y = x', '--- right 40% # note', 'a = 1', 'y = 2x', '--- below, panel 1', 'y = 3x']);
  await rightClick(430, 190, 'Delete Viewport');
  await page.reload();
  await page.waitForFunction(() => (window as any).__eq?.panels.length === 2, undefined, { timeout: 3000 });
  const boxes = await page.evaluate(() => (window as any).__eq.panels.map((p: any) => p.layout.rect));
  check('the lower panel fills the left side after reload', boxes[0].h === 700 && boxes[1].x === 600);
  check(
    'the other split keeps its rows and note',
    (await rowTexts(page)).join(';') === 'y = 3x;--- right 40% # note;a = 1;y = 2x',
  );
});

await scenario('delete an inset or its host', async () => {
  await load(page, ['a = 1', 'y = x', '--- inset top right 35% # detail', 'y = 2x']);
  await rightClick(850, 100, 'Delete Viewport');
  check('right-click inside the inset deletes only the inset', (await rowTexts(page)).join(';') === 'a = 1;y = x');
  await page.keyboard.press('ControlOrMeta+z');
  await rightClick(550, 500, 'Delete Viewport');
  check(
    'the last inset becomes the main viewport and keeps its note',
    (await rowTexts(page)).join(';') === '# detail;y = 2x',
  );
});

await scenario('undo viewport deletion restores windows, seeds and cameras without rows', async () => {
  await load(page, ['a = 1', '(1, 2, 3)', '--- right', '(-y, x)']);
  await rightClick(400, 400, 'Zoom In');
  await rightClick(820, 320, 'Zoom In');
  await page.mouse.click(700, 400);
  const state = () =>
    page.evaluate(() =>
      (window as any).__eq.panels.map((p: any) => ({
        cx: p.view.cx,
        zoom: p.view.upp,
        seeds: p.drops,
        radius: p.camera.radius,
      })),
    );
  const [left, right] = await state();
  await rightClick(400, 400, 'Delete Viewport');
  const [expanded] = await state();
  check(
    'the expanded graph keeps its zoom and seed',
    expanded.cx !== 0 && expanded.zoom === right.zoom && expanded.seeds.length === 1,
  );
  await page.keyboard.press('ControlOrMeta+z');
  const [camera, field] = await state();
  check(
    'undo restores the 3D camera separately from the 2D window',
    camera.radius === left.radius && camera.seeds.length === 0 && field.zoom === right.zoom && field.seeds.length === 1,
  );
});

await scenario('graph menu respects locks and mapped axes', async () => {
  await load(page, ['a = 1', 'view(x = 1..100, x = 10^X, locked)']);
  await rightClick(997, 697);
  const box = (await graphMenu.boundingBox())!;
  check(
    'menu stays inside the viewport',
    box.x >= 0 && box.y >= 0 && box.x + box.width <= 1000 && box.y + box.height <= 700,
  );
  check(
    'locked views disable movement',
    (await graphItem('Zoom in').isDisabled()) && (await graphItem('Reset center').isDisabled()),
  );
  await page.keyboard.press('Escape');
  check('Escape dismisses the menu', await graphMenu.isHidden());
  const before = await rowTexts(page);
  await page.keyboard.press('+');
  check('zoom shortcut respects a locked view', (await rowTexts(page))[1] === before[1]);
  await page.keyboard.press('Shift+F10');
  await page.keyboard.press('Enter');
  check('keyboard action writes world coordinates on mapped axes', (await rowTexts(page)).at(-1) === '(10, 0)');
});

await scenario('right click and right drag in 3D', async () => {
  await load(page, ['a = 1', '(1, 2, 3)', 'camera(0.4, 0.5, 10)']);
  await rightClick(500, 350, 'Split Viewport');
  check('3D offers only independent splits', (await splits.getByRole('menuitem').count()) === 2);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await rightClick(500, 350, 'Add point');
  check('3D point lands on the reference plane', (await rowTexts(page)).at(-1) === '(0, 0, 0)');
  await rightClick(500, 350, 'Delete point');
  await page.mouse.move(650, 350);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(700, 400, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  check(
    'right drag neither pans nor opens the menu in 3D',
    (await graphMenu.isHidden()) && (await rowTexts(page))[2] === 'camera(0.4, 0.5, 10)',
  );
  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(650, 350, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  check('Shift-drag still pans in 3D', (await rowTexts(page))[2]?.includes('10, (') === true);
  await rightClick(700, 400, 'Reset center');
  check('reset center preserves 3D zoom and angles', (await rowTexts(page))[2] === 'camera(0.4, 0.5, 10)');
  await page.keyboard.press('r');
  check('R resets the 3D camera', (await rowTexts(page))[2]?.endsWith(', 14)') === true);
});

await scenario('point picking on a surface and in a list', async () => {
  await load(page, ['a = 1', 'on((X, Y, Z) = (x, y, 0), x = -5..5, y = -5..5)']);
  await rightClick(500, 350, 'Add point');
  check('surface points use the two surface coordinates', (await rowTexts(page)).at(-1) === '(0, 0)');
  await rightClick(500, 350, 'Delete point');
  check('deleting a surface point keeps the surface', (await rowTexts(page)).length === 2);
  const list = '[(0, 0), (1, 1)]';
  await load(page, ['a = 1', 'view(x = -5..5)', list]);
  await rightClick(500, 350);
  check('one dot cannot delete the whole point list', (await graphItem('Delete point').count()) === 0);
  await page.mouse.click(850, 600);
  check('clicking outside closes the menu', await graphMenu.isHidden());
  await rightDrag(508, 352, 603, 242);
  await page.keyboard.press('s');
  check(
    'snapping to dots takes their coordinates and leaves the list intact',
    (await rowTexts(page)).slice(2).join(';') === [list, 'A = (0, 0)', 'B = (1, 1)', 'segment(A, B)'].join(';'),
  );
});

async function rightDrag(x: number, y: number, toX: number, toY: number) {
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(toX, toY, { steps: 5 });
  await page.mouse.up({ button: 'right' });
}

await scenario('construct from a parabola’s intercepts', async () => {
  const rows = ['a = 3', 'view(x = -6..4)', 'y = a - x^2 #e24 peak', 'B = (2, -1)'];
  await load(page, rows);
  await rightClick(608, 57);
  check(
    'the menu defaults to the y-intercept',
    await graphMenu.getByRole('menuitemradio', { name: 'y-intercept', checked: true }).isVisible(),
  );
  check('a marker cannot delete its source curve', !(await graphItem('Delete Point').count()));
  await page.keyboard.press('s');
  await page.mouse.move(806, 449);
  check('the preview leaves the equation inline', String(await rowTexts(page)) === String(rows));
  await page.mouse.click(806, 449);
  const plot = ['f(x) = a - x^2', 'y = f(x) #e24 peak', rows[3]];
  check(
    'a segment uses the intercept directly and keeps the note on the graph',
    (await rowTexts(page)).slice(2).join(';') === [...plot, 'segment((0, f(0)), B)'].join(';'),
  );
  await page.keyboard.press('ControlOrMeta+z');
  check('one undo reverses extraction and drawing', String(await rowTexts(page)) === String(rows));
  await rightDrag(432, 342, 779, 356);
  await page.keyboard.press('s');
  const chord = 'segment((roots(f)[1], 0), (roots(f)[2], 0))';
  check('both roots share one definition', (await rowTexts(page)).slice(2).join(';') === [...plot, chord].join(';'));
  await rightClick(780, 355, 'Add Point');
  check('Add Point reuses the named graph', (await rowTexts(page)).slice(5).join(';') === chord + ';(roots(f)[2], 0)');
  await page.reload();
  await page.waitForSelector('.eq-slider-range');
  await page
    .locator('.eq-slider-range')
    .first()
    .evaluate((slider: HTMLInputElement) => {
      slider.value = '4';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
    });
  await rightClick(800, 350);
  check(
    'after reload and a slider edit the explicit point follows the root and wins the tie',
    (await graphItem('Delete Point').count()) === 1 &&
      (await page.evaluate(() => (window as any).__eq.equations.every((row: any) => !row.error))),
  );
});

await scenario('track a local minimum that starts on the y-axis', async () => {
  const rows = ['a = 0', 'view(x = -5..5)', 'y = (x-a)^2 + 1'];
  await load(page, rows);
  await rightClick(506, 252);
  const track = graphMenu.getByRole('group', { name: 'Track', exact: true });
  const minimum = track.getByRole('menuitemradio', { name: 'local minimum' });
  await minimum.click({ timeout: 2000 });
  check(
    'choosing the minimum leaves the menu open and the equation intact',
    (await minimum.isChecked()) && String(await rowTexts(page)) === String(rows),
  );
  await graphItem('Add Point').click({ timeout: 2000 });
  check(
    'the minimum uses the derivative instead of fixing x at zero',
    (await rowTexts(page)).at(-1) === "(roots(f')[1], f(roots(f')[1]))",
  );
  await page.reload();
  await page
    .locator('.eq-slider-range')
    .first()
    .evaluate((slider: HTMLInputElement) => {
      slider.value = '2';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
    });
  await rightClick(700, 250);
  check(
    'the saved minimum moves away from the axis with the slider',
    (await graphItem('Delete Point').count()) === 1 &&
      (await page.evaluate(() => (window as any).__eq.equations.every((row: any) => !row.error))),
  );
});

await scenario('choose the local minimum at a double root when drawing', async () => {
  const rows = ['a = 2', 'view(x = -5..5)', 'y = (x-a)^2', 'A = (0, 1)'];
  await load(page, rows);
  await rightDrag(500, 250, 703, 352);
  const track = graphMenu.getByRole('group', { name: 'Track second point' });
  await track.getByRole('menuitemradio', { name: 'local minimum' }).click({ timeout: 2000 });
  await page.keyboard.press('s');
  check(
    'the segment tracks the minimum at the second endpoint',
    (await rowTexts(page)).at(-1) === "segment(A, (roots(f')[1], f(roots(f')[1])))",
  );
  await page.keyboard.press('ControlOrMeta+z');
  check('one undo restores the inline curve', String(await rowTexts(page)) === String(rows));
  await rightClick(700, 350);
  check(
    'a fresh pick still defaults to the x-intercept',
    await graphMenu.getByRole('menuitemradio', { name: 'x-intercept', checked: true }).isVisible(),
  );
});

await scenario('right drag to a stationary point with a function name already taken', async () => {
  const rows = ['f = 1', 'view(x = -5..5)', 'y = (x - 2)^2 + f', 'A = (0, 0)'];
  await load(page, rows);
  await rightDrag(500, 350, 695, 255);
  await page.keyboard.press('Escape');
  check('cancelling the shape picker leaves the graph alone', String(await rowTexts(page)) === String(rows));
  await rightDrag(500, 350, 695, 255);
  await page.keyboard.press('l');
  check(
    'the second endpoint tracks the derivative root without shadowing f',
    (await rowTexts(page)).at(-1) === "line(A, (roots(g')[1], g(roots(g')[1])))" &&
      (await page.evaluate(() => (window as any).__eq.equations.every((row: any) => !row.error))),
  );
});

await scenario('right-drag snaps both ends before choosing a shape', async () => {
  const rows = ['a = 1', 'view(x = -5..5, ratio = 2)', 'A = (a + 1, sin(0))', 'B = (0, 0.5)'];
  await load(page, rows);
  await rightDrag(509, 254, 692, 356);
  await graphMenu.waitFor({ timeout: 2000 });
  check('drag offers just the three shapes', (await graphMenu.getByRole('menuitem').count()) === 3);
  await graphItem('Circle').hover({ timeout: 2000 });
  check('preview leaves the document untouched', String(await rowTexts(page)) === String(rows));
  await page.keyboard.press('Escape');
  check('cancelling the picker adds no rows', (await graphMenu.isHidden()) && (await rowTexts(page)).length === 4);
  await rightDrag(509, 254, 692, 356);
  await page.keyboard.press('c');
  check(
    'the circle stays linked to both snapped points, including a pinned point',
    (await rowTexts(page)).slice(4).join(';') === 'circle(B, distance(B, A))',
  );
  check('the circle is shareable', decodeURIComponent(page.url()).endsWith('circle(B, distance(B, A))'));
  await page.mouse.move(500, 250);
  await page.mouse.down();
  await page.mouse.move(600, 250, { steps: 3 });
  await page.mouse.up();
  check('the center is still draggable', (await rowTexts(page))[3] === 'B = (1, 0.5)');
  check(
    'the circle compiles after moving the center',
    await page.evaluate(() => {
      const row = (window as any).__eq.equations.at(-1);
      return !row.error && row.cpu?.type === 'implicit2d';
    }),
  );
});

await scenario('choose a shape first, then click to finish', async () => {
  const rows = ['a = 1', 'view(x = -5..5)', 'A = (0, 0)', '(2, 1) # keep'];
  await load(page, rows);
  await rightClick(507, 345, 'Line');
  const hint = page.locator('#construction-hint');
  await page.mouse.move(694, 243);
  check('choosing a tool starts a preview', (await hint.isVisible()) && String(await rowTexts(page)) === String(rows));
  await page.mouse.click(694, 243);
  check(
    'the next click reuses a bare point and keeps its note',
    (await hint.isHidden()) && (await rowTexts(page)).slice(3).join(';') === 'B = (2, 1) # keep;line(A, B)',
  );
  await page.keyboard.press('ControlOrMeta+z');
  check('one undo restores the original point and removes the line', String(await rowTexts(page)) === String(rows));
  await page.mouse.click(600, 450);
  await page.keyboard.press('s');
  await page.mouse.move(800, 350);
  check('S starts a segment directly', await hint.isVisible());
  await page.keyboard.press('Escape');
  check('Escape cancels placement', (await hint.isHidden()) && String(await rowTexts(page)) === String(rows));
  await rightDrag(496, 350, 506, 354);
  check(
    'two snaps to the same point do nothing',
    (await graphMenu.isHidden()) && String(await rowTexts(page)) === String(rows),
  );
  await page.mouse.move(600, 450);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(800, 350);
  await page.keyboard.press('Escape');
  await page.mouse.up({ button: 'right' });
  check('Escape during a drag suppresses the picker', await graphMenu.isHidden());
  await rightDrag(700, 250, 990, 690);
  const picker = (await graphMenu.boundingBox())!;
  check(
    'the picker leaves the endpoint visible near a corner',
    picker.x + picker.width < 980 && picker.y + picker.height < 680,
  );
  await graphItem('Line').hover({ timeout: 2000 });
  await page.keyboard.press('Enter');
  check('Enter accepts the hovered preview', (await rowTexts(page)).at(-1) === 'line(B, C)');
});

await scenario('new geometry is local to its panel and can snap to earlier drawings', async () => {
  const rows = ['a = 1', 'view(x = -5..5)', '--- right', 'A = (1, 1)'];
  await load(page, rows);
  await rightDrag(350, 350, 450, 450);
  await page.keyboard.press('Enter');
  const segment = (await rowTexts(page)).slice(2);
  check(
    'a segment adds two fresh handles before the divider',
    segment.join(';') === 'B = (2, 0);C = (4, -2);segment(B, C);--- right;A = (1, 1)',
    String(segment),
  );
  await rightDrag(359, 349, 444, 445);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  check('the next line shares those handles', (await rowTexts(page))[5] === 'line(B, C)');
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+z');
  check('each drawing is one undo step', String(await rowTexts(page)) === String(rows));
});

await scenario('deleting a handle removes its shapes in one edit', async () => {
  const rows = ['a = 1', 'view(x = -5..5)'];
  await load(page, rows);
  await rightDrag(500, 350, 700, 350);
  await page.keyboard.press('s');
  await rightDrag(700, 350, 500, 350);
  await page.keyboard.press('c');
  const drawn = await rowTexts(page);
  check('the shared point sets the circle radius', drawn.at(-1) === 'circle(B, distance(B, A))');
  await rightClick(500, 350, 'Delete Point');
  const remaining = [...rows, 'B = (2, 0)'];
  check('the segment and circle go with A, leaving B', String(await rowTexts(page)) === String(remaining));
  check('the share URL drops both shapes', !/segment|circle/.test(decodeURIComponent(page.url())));
  await page.keyboard.press('ControlOrMeta+z');
  check('one undo restores the point and both shapes', String(await rowTexts(page)) === String(drawn));
  await page.keyboard.press('ControlOrMeta+Shift+z');
  check('redo removes them together', String(await rowTexts(page)) === String(remaining));
  await rightDrag(600, 500, 800, 430);
  await page.keyboard.press('l');
  check(
    'reusing A cannot revive old shapes',
    (await rowTexts(page)).slice(remaining.length).join(';') === 'A = (1, -1.5);C = (3, -0.8);line(A, C)',
  );
});

await scenario('point deletion follows geometry dependencies across panels', async () => {
  const keep = ['a = 1', 'view(x = -5..5)', 'B = (0, 0)', 'AA = (1, 1)', '--- right', 'segment(B, AA) # A'];
  await load(page, [
    ...keep.slice(0, 4),
    'A = (3, -2)',
    'line(A, B)',
    ...keep.slice(4),
    'polygon(A, B, AA)',
    'circle(B, distance(AA, A))',
    'vector(B, midpoint(A, AA))',
  ]);
  await page.mouse.click(400, 450);
  await page.keyboard.press('Delete');
  check('Delete follows references, ignoring similar names and notes', String(await rowTexts(page)) === String(keep));
  await page.reload();
  await page.waitForSelector('.eq-line');
  check('only independent geometry remains after reload', String(await rowTexts(page)) === String(keep));
});

await scenario('delete only shapes that depend on the point', async () => {
  const keep = ['a = 1', 'view(x = -5..5)', 'B = (2, 1)', 'R = distance(A, B)', 'y = A_x + x', 'circle(B, 2)'];
  await load(page, ['A = (0, 0)', ...keep, 'circle(B, R)']);
  check('the radius is valid before deleting A', (await page.locator('.eq-line.invalid').count()) === 0);
  await rightClick(500, 350, 'Delete Point');
  check(
    'deletion follows the radius through a definition and leaves non-shape formulas editable',
    String(await rowTexts(page)) === String(keep),
  );
});

// --- events originating in slider widgets must not edit the document ---

await load(page, ['a = 1', 'y = sin(a x)']);
await scenario('paste into slider bound', async () => {
  // Paste into a slider bound input: must reach the input, not the equations.
  const before = await rowTexts(page);
  await page.evaluate(() => {
    const min = document.querySelector<HTMLInputElement>('.eq-slider input[type=number]')!;
    min.focus();
    const dt = new DataTransfer();
    dt.setData('text/plain', '-42');
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    min.dispatchEvent(ev);
    (globalThis as { __pasteDefaultPrevented?: boolean }).__pasteDefaultPrevented = ev.defaultPrevented;
  });
  const after = await rowTexts(page);
  const prevented = await page.evaluate(
    () => (globalThis as { __pasteDefaultPrevented?: boolean }).__pasteDefaultPrevented,
  );
  check(
    'paste into slider bound does not rewrite equations',
    JSON.stringify(before) === JSON.stringify(after),
    `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`,
  );
  check('paste into slider bound is not preventDefaulted', prevented === false, `prevented=${prevented}`);
});

await scenario('Enter in slider bound', async () => {
  // Enter inside a bound input must not split an unrelated equation.
  await caretTo(page, 1, 4); // caret parked mid "y = sin(a x)"
  const before = await rowTexts(page);
  await page.evaluate(() => {
    const min = document.querySelector<HTMLInputElement>('.eq-slider input[type=number]')!;
    min.focus();
    min.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  const after = await rowTexts(page);
  check(
    'Enter in slider bound does not split a line',
    JSON.stringify(before) === JSON.stringify(after),
    `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`,
  );
});

await scenario('undo shortcut in slider bound', async () => {
  // Cmd/Ctrl+Z inside a bound input must stay native, not pop our undo stack.
  const before = await rowTexts(page);
  await page.evaluate(() => {
    const min = document.querySelector<HTMLInputElement>('.eq-slider input[type=number]')!;
    min.focus();
    min.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }),
    );
  });
  const after = await rowTexts(page);
  check(
    'undo shortcut in slider bound does not revert equations',
    JSON.stringify(before) === JSON.stringify(after),
    `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`,
  );
});

// --- normal editing still works (regression guards for the same handlers) ---

await scenario('Enter in a line splits', async () => {
  await load(page, ['a = 1', 'y = sin(a x)']);
  await caretTo(page, 1, 12); // end of "y = sin(a x)"
  await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('#equations')!;
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  const after = await rowTexts(page);
  check('Enter in a line still splits into a new row', after.length === 3, `rows=${JSON.stringify(after)}`);
});

await scenario('paste a system', async () => {
  // Pasting a system of equations into an empty document: the headline
  // capability of the unified editor.
  await load(page, ['y = x', 'y = 2x']);
  await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('#equations')!;
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    const sel = getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    const dt = new DataTransfer();
    dt.setData('text/plain', 'a = 2\ny = a x^2\ny = x^3');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  const after = await rowTexts(page);
  check(
    'pasting a system into an empty document creates one row per statement',
    after.length === 3 && after[0] === 'a = 2' && after[1] === 'y = a x^2' && after[2] === 'y = x^3',
    `rows=${JSON.stringify(after)}`,
  );
});

await scenario('insertParagraph', async () => {
  // insertParagraph (mobile IME / dictation newline) must split like Enter.
  await load(page, ['y = x']);
  await caretTo(page, 0, 5);
  await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('#equations')!;
    el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertParagraph', bubbles: true, cancelable: true }));
  });
  const after = await rowTexts(page);
  check('insertParagraph splits the line (IME/dictation newline)', after.length === 2, `rows=${JSON.stringify(after)}`);
});

await scenario('typing syncs', async () => {
  // Typing still syncs to state and renders.
  await load(page, ['y = x']);
  await caretTo(page, 0, 5);
  await page.evaluate(() => {
    const line = document.querySelector<HTMLElement>('.eq-line')!;
    line.textContent = 'y = x^2';
    document
      .querySelector<HTMLElement>('#equations')!
      .dispatchEvent(new InputEvent('input', { inputType: 'insertText', bubbles: true }));
  });
  // Edits normalize the address to the /g/ path form (writeUrl), so the
  // payload lives in the pathname, not the hash.
  const url = await page.evaluate(() => decodeURIComponent(location.pathname + location.hash));
  check('typing syncs state to the URL', url.includes('y = x^2'), `url=${url}`);
});

// --- trailing # notes ---

const noteTexts = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.eq-line')].map(l => l.querySelector('.eq-note')?.textContent ?? null),
  );

await scenario('trailing # notes render under the row and stay out of the math', async () => {
  await load(page, ['y = x^2 # parabola']);
  check(
    'a loaded note gets its own span',
    JSON.stringify(await noteTexts(page)) === '["# parabola"]',
    JSON.stringify(await noteTexts(page)),
  );
  check('a row with a note still plots', (await page.locator('.eq-line.invalid').count()) === 0);
  const font = await page.evaluate(() => {
    const note = document.querySelector('.eq-note')!;
    const line = note.closest('.eq-line')!;
    return [getComputedStyle(note).display, getComputedStyle(note).fontFamily, getComputedStyle(line).fontFamily];
  });
  check(
    'the note is a block in a prose face',
    font[0] === 'block' && font[1] !== font[2] && !/mono/i.test(font[1]),
    JSON.stringify(font),
  );

  // Typing the `#` moves what follows onto its own line, caret intact.
  await load(page, ['y = x']);
  await caretTo(page, 0, 5);
  await page.keyboard.type(' # line');
  check(
    'typing a note builds the span',
    JSON.stringify(await noteTexts(page)) === '["# line"]',
    JSON.stringify(await noteTexts(page)),
  );
  check(
    'typing through the # keeps every character in order',
    JSON.stringify(await rowTexts(page)) === '["y = x # line"]',
    JSON.stringify(await rowTexts(page)),
  );
  for (let k = 0; k < 6; k++) await page.keyboard.press('Backspace');
  check(
    'deleting the # folds the note back in',
    JSON.stringify(await noteTexts(page)) === '[null]' && JSON.stringify(await rowTexts(page)) === '["y = x "]',
    JSON.stringify(await rowTexts(page)),
  );
});

await scenario("a slider drag keeps the row's note", async () => {
  await load(page, ['a = 2 # slope', 'y = a x']);
  const slider = page.locator('.eq-slider-range').first();
  await slider.evaluate((el: HTMLInputElement) => {
    el.value = '3';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  check(
    'the drag rewrites the value and keeps the note',
    (await rowTexts(page))[0] === 'a = 3 # slope',
    JSON.stringify(await rowTexts(page)),
  );
  check('the note stays in its span', (await noteTexts(page))[0] === '# slope');
});

// --- comment rows and collapsible groups ---

const visibleRows = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.eq-line')]
      .filter(l => !l.classList.contains('eq-hidden'))
      .map(l => l.textContent),
  );

/** Click a line's left gutter (chevron/color dot) via the app's pointerdown path. */
const gutterClick = (page: Page, line: number) =>
  page.evaluate(l => {
    const el = [...document.querySelectorAll<HTMLElement>('.eq-line')][l];
    const r = el.getBoundingClientRect();
    el.dispatchEvent(
      new PointerEvent('pointerdown', { clientX: r.left + 10, clientY: r.top + 10, bubbles: true, cancelable: true }),
    );
  }, line);

await scenario('comment rows collapse their group', async () => {
  await load(page, ['# Lines', 'y=x', 'y=x^2', '# Another group', 'y=3']);
  const classed = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.eq-line')].map(l => l.classList.contains('is-comment')),
  );
  check(
    '# rows render as comments, not errors',
    JSON.stringify(classed) === JSON.stringify([true, false, false, true, false]) &&
      (await page.evaluate(() => document.querySelectorAll('.eq-error').length)) === 0,
    `is-comment=${JSON.stringify(classed)}`,
  );
  await gutterClick(page, 0);
  const collapsed = await visibleRows(page);
  const badge = await page.evaluate(() => document.querySelector<HTMLElement>('.eq-line')!.dataset.hidden);
  check(
    'gutter click collapses the group up to the next comment',
    JSON.stringify(collapsed) === JSON.stringify(['# Lines', '# Another group', 'y=3']) && badge === '2 hidden',
    `visible=${JSON.stringify(collapsed)} badge=${badge}`,
  );
  await gutterClick(page, 0);
  const expanded = await visibleRows(page);
  check('second gutter click expands it again', expanded.length === 5, `visible=${JSON.stringify(expanded)}`);
});

await scenario('collapsed rows still copy and share', async () => {
  await load(page, ['# Lines', 'y=x', 'y=x^2']);
  await gutterClick(page, 0);
  const url = await page.evaluate(() => decodeURIComponent(location.pathname + location.hash));
  check('collapsed rows stay in the share URL', url.includes('y=x^2') && url.includes('# Lines'), `url=${url}`);
});

await scenario('Enter after a collapsed heading expands it', async () => {
  await load(page, ['# Lines', 'y=x']);
  await gutterClick(page, 0);
  await caretTo(page, 0, 7); // caret at end of "# Lines"
  await page.keyboard.press('Enter');
  const visible = await visibleRows(page);
  check('the new row is visible (group auto-expanded)', visible.length === 3, `visible=${JSON.stringify(visible)}`);
});

// --- code-editor keyboard shortcuts ---

await scenario('Cmd+/ toggles a line comment', async () => {
  await load(page, ['y = x', 'y = x^2']);
  await caretTo(page, 0, 3);
  await page.keyboard.press('ControlOrMeta+/');
  let rows = await rowTexts(page);
  const classed = await page.evaluate(() => document.querySelector('.eq-line')!.classList.contains('is-comment'));
  check(
    'Cmd+/ comments the caret line only',
    rows[0] === '# y = x' && rows[1] === 'y = x^2' && classed,
    `rows=${JSON.stringify(rows)} is-comment=${classed}`,
  );
  await page.keyboard.press('ControlOrMeta+/');
  rows = await rowTexts(page);
  check('Cmd+/ again uncomments it', rows[0] === 'y = x', JSON.stringify(rows));
  await page.keyboard.type('!');
  rows = await rowTexts(page);
  check('caret keeps its character through both toggles', rows[0] === 'y =! x', JSON.stringify(rows));
});

await scenario('comment toggle is one undo step', async () => {
  await load(page, ['y = sin(x)']);
  await caretTo(page, 0, 4);
  await page.keyboard.press('ControlOrMeta+/');
  check('toggle applied', (await rowTexts(page))[0] === '# y = sin(x)');
  await page.keyboard.press('ControlOrMeta+z');
  check('one undo reverts the toggle', (await rowTexts(page))[0] === 'y = sin(x)');
});

await scenario('multi-line Cmd+/ follows editor conventions', async () => {
  await load(page, ['# a', 'y = x', 'y = x^2']);
  await caretTo(page, 0, 0); // focus the editor so select-all stays inside it
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+/');
  let rows = await rowTexts(page);
  check(
    'mixed selection comments only the uncommented rows',
    JSON.stringify(rows) === JSON.stringify(['# a', '# y = x', '# y = x^2']),
    JSON.stringify(rows),
  );
  await page.keyboard.press('ControlOrMeta+/');
  rows = await rowTexts(page);
  check(
    'fully commented selection uncomments every row',
    JSON.stringify(rows) === JSON.stringify(['a', 'y = x', 'y = x^2']),
    JSON.stringify(rows),
  );
});

await scenario('Alt+arrows move rows', async () => {
  await load(page, ['a = 1', 'y = sin(a x)']);
  await caretTo(page, 0, 2);
  await page.keyboard.press('Alt+ArrowDown');
  let rows = await rowTexts(page);
  check(
    'Alt+Down moves the row past the next (and its slider widget)',
    JSON.stringify(rows) === JSON.stringify(['y = sin(a x)', 'a = 1']),
    JSON.stringify(rows),
  );
  await page.keyboard.press('Alt+ArrowUp');
  rows = await rowTexts(page);
  check(
    'Alt+Up moves it back',
    JSON.stringify(rows) === JSON.stringify(['a = 1', 'y = sin(a x)']),
    JSON.stringify(rows),
  );
  await page.keyboard.type('9');
  rows = await rowTexts(page);
  check('the caret rode along with the row', rows[0] === 'a 9= 1', JSON.stringify(rows));
});

await scenario('Alt+Down moves a multi-row selection as a block', async () => {
  await load(page, ['a = 1', 'b = 2', 'y = a x + b']);
  await page.evaluate(() => {
    const lines = [...document.querySelectorAll<HTMLElement>('.eq-line')];
    (document.querySelector('#equations') as HTMLElement).focus();
    getSelection()!.setBaseAndExtent(lines[0].firstChild!, 0, lines[1].firstChild!, 2);
  });
  await page.keyboard.press('Alt+ArrowDown');
  const rows = await rowTexts(page);
  check(
    'the block moves below the next row',
    JSON.stringify(rows) === JSON.stringify(['y = a x + b', 'a = 1', 'b = 2']),
    JSON.stringify(rows),
  );
  await page.keyboard.press('Alt+ArrowDown'); // already at the bottom
  check(
    'moving stops at the document edge',
    JSON.stringify(await rowTexts(page)) === JSON.stringify(['y = a x + b', 'a = 1', 'b = 2']),
  );
});

await scenario('Shift+Alt+Down duplicates the row', async () => {
  await load(page, ['y = x']);
  await caretTo(page, 0, 5);
  await page.keyboard.press('Shift+Alt+ArrowDown');
  const rows = await rowTexts(page);
  check('the row is duplicated', JSON.stringify(rows) === JSON.stringify(['y = x', 'y = x']), JSON.stringify(rows));
  await page.keyboard.type('^2');
  check(
    'the caret moved to the lower copy',
    JSON.stringify(await rowTexts(page)) === JSON.stringify(['y = x', 'y = x^2']),
    JSON.stringify(await rowTexts(page)),
  );
});

/** Each row's palette slot, read from its swatch color (-1: not a palette color). */
const rowSlots = async (page: Page) => {
  const css = LIGHT_PALETTE.map(c => `rgb(${c.map(v => Math.round(v * 255)).join(', ')})`);
  const colors = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.eq-line')].map(l => l.style.getPropertyValue('--eq-color')),
  );
  return colors.map(c => css.indexOf(c));
};
const SIX = ['y = x', 'y = x^2', 'y = x^3', 'y = x^4', 'y = x^5', 'y = x^6'];

await scenario('new rows take the least-used color, whatever made them', async () => {
  // Definitions draw nothing, so the curves after them start at blue.
  await load(page, ['a = 1', 'b = 2', 'y = a x', 'y = b x']);
  let slots = await rowSlots(page);
  check('rows that draw nothing take no color', slots[2] === 0 && slots[3] === 1, JSON.stringify(slots));

  // Enter and Cmd+Enter at the same caret: a row between blue and red, with
  // every color in use once, is neither.
  for (const key of ['Enter', 'ControlOrMeta+Enter']) {
    await load(page, SIX);
    await caretTo(page, 0, 5);
    await page.keyboard.press(key);
    await page.keyboard.type('y = -x');
    slots = await rowSlots(page);
    check(`${key} colors the new row apart from its neighbours`, slots[1] === 2, JSON.stringify(slots));
  }

  // Enter at the start of a row moves that row down; it keeps its color.
  await load(page, ['y = x', 'y = x^2']);
  await caretTo(page, 1, 0);
  await page.keyboard.press('Enter');
  slots = await rowSlots(page);
  check('Enter at a row start keeps the row its color', slots[2] === 1, JSON.stringify(slots));

  // Pasting over the whole document counts none of the rows it replaces.
  await load(page, ['y = x', 'y = x^2', 'y = x^3']);
  await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('#equations')!;
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
    const dt = new DataTransfer();
    dt.setData('text/plain', 'y = sin(x)\ny = cos(x)\ny = tan(x)');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  slots = await rowSlots(page);
  check('a paste over everything colors like a fresh load', JSON.stringify(slots) === '[0,1,2]', JSON.stringify(slots));

  // Shift+Alt+Up: the selected upper row is the copy, in a new color.
  await load(page, ['y = sin(x)', 'y = cos(x)']);
  await caretTo(page, 0, 10);
  await page.keyboard.press('Shift+Alt+ArrowUp');
  await page.keyboard.type(' + 1');
  const rows = await rowTexts(page);
  slots = await rowSlots(page);
  check(
    'duplicating up selects the copy and leaves the original its color',
    JSON.stringify(rows) === JSON.stringify(['y = sin(x) + 1', 'y = sin(x)', 'y = cos(x)']) &&
      JSON.stringify(slots) === '[2,0,1]',
    `${JSON.stringify(rows)} ${JSON.stringify(slots)}`,
  );
});

await scenario('Cmd+Shift+K deletes rows', async () => {
  await load(page, ['a = 1', 'b = 2', 'y = a x + b']);
  await caretTo(page, 1, 0);
  await page.keyboard.press('ControlOrMeta+Shift+K');
  let rows = await rowTexts(page);
  check(
    'deletes the caret row',
    JSON.stringify(rows) === JSON.stringify(['a = 1', 'y = a x + b']),
    JSON.stringify(rows),
  );
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+Shift+K');
  rows = await rowTexts(page);
  check('deleting every row leaves one empty row', rows.length === 1 && rows[0] === '', JSON.stringify(rows));
});

await scenario('Cmd+Enter opens a row below without splitting', async () => {
  await load(page, ['y = sin(x)']);
  await caretTo(page, 0, 4); // mid-line
  await page.keyboard.press('ControlOrMeta+Enter');
  let rows = await rowTexts(page);
  check(
    'the line stays whole and a row opens below',
    rows.length === 2 && rows[0] === 'y = sin(x)' && rows[1] === '',
    JSON.stringify(rows),
  );
  await page.keyboard.type('y = cos(x)');
  check('the caret starts in the new row', (await rowTexts(page))[1] === 'y = cos(x)');
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  rows = await rowTexts(page);
  check(
    'Cmd+Shift+Enter opens a row above',
    rows.length === 3 && rows[1] === '' && rows[2] === 'y = cos(x)',
    JSON.stringify(rows),
  );
});

await scenario('Cmd+Alt+brackets fold and unfold the caret group', async () => {
  await load(page, ['# trig', 'y = sin(x)', 'y = cos(x)']);
  await caretTo(page, 1, 0);
  await page.keyboard.press('ControlOrMeta+Alt+BracketLeft');
  const folded = await visibleRows(page);
  check(
    'fold collapses the group holding the caret',
    JSON.stringify(folded) === JSON.stringify(['# trig']),
    JSON.stringify(folded),
  );
  await page.keyboard.press('ControlOrMeta+Alt+BracketRight');
  const open = await visibleRows(page);
  check('unfold restores it', open.length === 3, JSON.stringify(open));
});

await scenario('shortcut keys inside slider widgets stay native', async () => {
  await load(page, ['a = 1', 'y = sin(a x)']);
  const before = await rowTexts(page);
  await page.evaluate(() => {
    const min = document.querySelector<HTMLInputElement>('.eq-slider input[type=number]')!;
    min.focus();
    for (const init of [
      { key: '/', metaKey: true, ctrlKey: true },
      { key: 'ArrowDown', altKey: true },
      { key: 'K', shiftKey: true, metaKey: true, ctrlKey: true },
    ]) {
      min.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
    }
  });
  const after = await rowTexts(page);
  check(
    'widget-origin shortcuts leave the document alone',
    JSON.stringify(before) === JSON.stringify(after),
    `after=${JSON.stringify(after)}`,
  );
});

await scenario('coordinate point drag persists through the URL', async () => {
  await load(page, ['r = sqrt(x^2+y^2)', 'theta = atan2(y,x)', '(r, theta) = (2, 0)', 'view(x = -4..4, y = -3..3)']);
  await page.mouse.move(733.33, 350);
  await page.mouse.down();
  await page.mouse.move(616.67, 233.33, { steps: 15 });
  await page.mouse.up();
  await page.waitForTimeout(700); // URL writes coalesce during a drag.
  const rows = await rowTexts(page);
  check('drag evaluates radius and angle at the pointer', /1\.4\d*, 0\.7\d*/.test(rows[2] ?? ''), String(rows[2]));
  await page.reload();
  await page.waitForSelector('.eq-line');
  check('coordinate drag survives reload', (await rowTexts(page))[2] === rows[2]);
});

await scenario('coordinate drag rounds the pointer before converting units', async () => {
  await load(page, ['p = x/1000', '(p, y) = (0.002, 0)', 'view(x = -4..4, y = -3..3)']);
  await page.mouse.move(733.33, 350);
  await page.mouse.down();
  await page.mouse.move(616.67, 233.33, { steps: 15 });
  await page.mouse.up();
  const rows = await rowTexts(page);
  check(
    'scaled coordinate follows the pointer without snapping to zero',
    rows[1] === '(p, y) = (0.001, 1)',
    String(rows[1]),
  );
});

await scenario('spiral zoom stays responsive while traces run', async () => {
  await load(page, [
    'r = sqrt(x^2+y^2)',
    'theta = atan2(y,x)',
    '(r, theta) = (3u, 6pi u)',
    'view(x = -4..4, y = -3..3)',
  ]);
  // Wait for actual curve pixels (blue: the definitions above it take no
  // color), not merely an empty responsive grid.
  const hasCurve = () => {
    const c = document.querySelector<HTMLCanvasElement>('#overlay')!;
    const pixels = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] > 100 && pixels[i + 2] > pixels[i] + 60 && pixels[i + 2] > pixels[i + 1] + 30) return true;
    }
    return false;
  };
  await page.waitForFunction(hasCurve, undefined, { timeout: 15000 });
  const longest = await page.evaluate(async () => {
    const durations: number[] = [];
    const observer = new PerformanceObserver(list => durations.push(...list.getEntries().map(e => e.duration)));
    observer.observe({ type: 'longtask' });
    const canvas = document.querySelector('#gl')!;
    for (let i = 0; i < 60; i++) {
      canvas.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: i < 30 ? -60 : 60,
          clientX: 650,
          clientY: 350,
          bubbles: true,
          cancelable: true,
        }),
      );
      await new Promise(r => setTimeout(r, 16));
    }
    await new Promise(r => setTimeout(r, 700));
    observer.disconnect();
    return Math.max(0, ...durations);
  });
  // Generous CI smoke threshold: the previous synchronous trace stalled for
  // over a second. GPU scheduling noise should not fail this regression test.
  check('spiral scrolling has no solver-sized main-thread stalls', longest < 250, `${longest}ms`);
  await page.waitForFunction(hasCurve, undefined, { timeout: 15000 });
  check('spiral remains drawn after scrolling', true);
});

await scenario('shared analysis preserves the running state across unrelated edits', async () => {
  await load(page, ['c=1', "a'=c", 'a(0)=2', 'a', '# notes']);
  const readState = () => Number(document.querySelector('.eq-info')?.textContent?.replace(/^[=≈]\s*/, ''));
  await page.waitForFunction(
    () => Number(document.querySelector('.eq-info')?.textContent?.replace(/^[=≈]\s*/, '')) > 2.2,
  );
  const before = await page.evaluate(readState);
  const replaceRow = async (index: number, text: string) => {
    await page
      .locator('.eq-line')
      .nth(index)
      .evaluate((line, text) => {
        line.textContent = text;
        line.parentElement!.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
      }, text);
  };
  await replaceRow(4, '# edited notes');
  await page.waitForFunction(
    before => Number(document.querySelector('.eq-info')?.textContent?.replace(/^[=≈]\s*/, '')) >= before,
    before,
  );
  check('a comment edit retains the integrated value', (await page.evaluate(readState)) >= before);
  await replaceRow(0, 'c=2');
  await page.waitForFunction(
    before => Number(document.querySelector('.eq-info')?.textContent?.replace(/^[=≈]\s*/, '')) >= before,
    before,
  );
  check('a constant edit retains the integrated value', (await page.evaluate(readState)) >= before);
  await replaceRow(1, "a'=0");
  await page.waitForFunction(() => document.querySelector('.eq-info')?.textContent === '= 2');
  check('a derivative edit restarts from the seed', (await page.evaluate(readState)) === 2);
  await replaceRow(2, 'a(0)=4');
  await page.waitForFunction(() => document.querySelector('.eq-info')?.textContent === '= 4');
  check('an initial-value edit restarts from the new seed', (await page.evaluate(readState)) === 4);
  check('state edits have no row errors', (await page.locator('.eq-line.invalid').count()) === 0);
});

await scenario('regression readouts and slider-driven refitting', async () => {
  await load(page, ['X=[0,1,2]', 'Y=[1,3,5]', 'c=0', 'Y ~ m X + c', 'y=m x+c']);
  const info = page.locator('.eq-info').filter({ hasText: 'observations' });
  await info.waitFor();
  check('fit readout exposes coefficient', (await info.textContent())!.includes('m ≈ 2.6'));
  const slider = page.locator('.eq-slider-range').first();
  await slider.evaluate((el: HTMLInputElement) => {
    el.value = '1';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  check('fixed slider refits the model', (await info.textContent())!.includes('m ≈ 2 ·'));
  check('regression curves have no row errors', (await page.locator('.eq-line.invalid').count()) === 0);
});

await scenario('contextual completion is a single undoable equation edit', async () => {
  await load(page, ['amplitude = 2', 'y = sq']);
  await caretTo(page, 1, 6);
  await page.locator('#syntax-suggestions [role=option]').first().waitFor();
  await page.keyboard.press('Tab');
  check('Tab inserts the function and parentheses', (await rowTexts(page))[1] === 'y = sqrt()');
  await page.keyboard.type('am');
  await page.locator('#syntax-suggestions [role=option]').filter({ hasText: 'amplitude' }).click();
  check('click inserts a defined name into the call', (await rowTexts(page))[1] === 'y = sqrt(amplitude)');
  await page.keyboard.press('ControlOrMeta+z');
  check('undo restores the prefix before completion', (await rowTexts(page))[1] === 'y = sqrt(am)');
});

await scenario('help preserves Enter and Escape and can select with arrows', async () => {
  await load(page, ['y = sq']);
  await caretTo(page, 0, 6);
  await page.locator('#syntax-suggestions [role=option]').first().waitFor();
  await page.keyboard.press('Escape');
  check('Escape dismisses suggestions', await page.locator('#syntax-help').isHidden());
  await page.keyboard.press('Enter');
  check('Enter still inserts an equation row', (await rowTexts(page)).length === 2);
  await page.keyboard.type('sq');
  await page.locator('#syntax-suggestions [role=option]').first().waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  check('explicit arrow selection accepts with Enter', (await rowTexts(page))[1] === 'sqrt()');
});

await scenario('syntax help stays inside a resized mobile viewport', async () => {
  await load(page, ['y=sq']);
  await caretTo(page, 0, 4);
  await page.locator('#syntax-suggestions [role=option]').first().waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => {
    const box = document.querySelector<HTMLElement>('#syntax-help')!;
    const r = box.getBoundingClientRect();
    return !box.hidden && r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
  });
  check('suggestions reposition after a mobile resize', true);
});

await scenario('\\name escapes convert while typing', async () => {
  await load(page, ['y = ']);
  await caretTo(page, 0, 4);
  await page.keyboard.type('2\\pi x');
  check('\\pi becomes π the moment it completes', (await rowTexts(page))[0] === 'y = 2π x');
  await page.keyboard.type(' + \\sin(x)');
  check('\\sin converts on its delimiter', (await rowTexts(page))[0] === 'y = 2π x + sin(x)');
});

await scenario('escape suggestions insert the symbol with Tab', async () => {
  await load(page, ['k = 1', 'g = ']);
  await caretTo(page, 1, 4);
  await page.keyboard.type('\\nab');
  await page.locator('#syntax-suggestions [role=option]').first().waitFor();
  await page.keyboard.press('Tab');
  check('Tab inserts ∇ for \\nab', (await rowTexts(page))[1] === 'g = ∇');
  await page.keyboard.type('(x y)');
  check('the inserted glyph composes into a call', (await rowTexts(page))[1] === 'g = ∇(x y)');
  await page.keyboard.type(' + \\tra');
  await page.locator('#syntax-suggestions [role=option]').filter({ hasText: 'trail' }).click();
  check('a function escape completes with parens', (await rowTexts(page))[1] === 'g = ∇(x y) + trail()');
});

await scenario('\\\\ types a literal backslash', async () => {
  await load(page, ['y = ']);
  await caretTo(page, 0, 4);
  await page.keyboard.type('\\\\');
  check('double backslash collapses to one', (await rowTexts(page))[0] === 'y = \\');
});

await scenario('independent axis scaling persists', async () => {
  await page.setViewportSize({ width: 1000, height: 700 });
  const errors: string[] = [];
  const onConsole = (msg: import('playwright').ConsoleMessage) => {
    if (msg.type() === 'error') errors.push(msg.text());
  };
  page.on('console', onConsole);
  await load(page, ['x^2+y^2=4', '(1,1)', 'y<=sin(x)', '(-y,x)']);
  await page.mouse.move(750, 400);
  await page.keyboard.down('Alt');
  await page.mouse.down();
  await page.mouse.move(820, 450, { steps: 10 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  const rows = await rowTexts(page);
  const view = rows.find(r => r?.startsWith('view('))!;
  check('Alt-drag creates a viewport row with an independent ratio', !!view?.includes('ratio ='), String(rows));
  const ratio = Number(/ratio = ([^)]+)/.exec(view)?.[1]);
  check('axis drag applies both scale factors', Math.abs(ratio - Math.exp(-1.2)) < 1e-5, String(ratio));
  await caretTo(page, 0, 0);
  await page.keyboard.press('ControlOrMeta+z');
  check('one undo removes the newly created viewport row', !(await rowTexts(page)).some(r => r?.startsWith('view(')));
  await page.keyboard.press('ControlOrMeta+Shift+z');
  check('redo restores scaling', (await rowTexts(page)).includes(view));
  await page.mouse.move(800, 500);
  await page.mouse.wheel(0, 40);
  await page.waitForTimeout(350);
  const zoomed = (await rowTexts(page)).find(r => r?.startsWith('view('))!;
  check('wheel zoom preserves ratio', Number(/ratio = ([^)]+)/.exec(zoomed)?.[1]) === ratio);
  await page.waitForFunction(row => decodeURIComponent(location.pathname).includes(row), zoomed);
  await page.reload();
  await page.waitForSelector('.eq-line');
  check('scaled view survives URL reload', (await rowTexts(page)).includes(zoomed));
  check('scaled shaders compile without errors', errors.length === 0, errors.join('\n'));
  page.off('console', onConsole);
});

await scenario('runtime scale sliders update geometry and preserve undo', async () => {
  const rows = ['s=1', 's hull(([-1,1],[-1,1],[-1,1]))', 'camera(-pi/3,0.45,8,(0,0,0))'];
  await load(page, rows);
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    (window as any).hullVertices = [];
    const upload = WebGL2RenderingContext.prototype.bufferData;
    WebGL2RenderingContext.prototype.bufferData = function (...args: any[]) {
      if (args[1] instanceof Float32Array && args[1].length === 72) {
        (window as any).hullVertices.push([...args[1]]);
      }
      return (upload as any).apply(this, args);
    };
    const slider = document.querySelector<HTMLInputElement>('.eq-slider input[type=range]')!;
    for (const value of ['1.5', '2']) {
      slider.value = value;
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(requestAnimationFrame);
    }
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  });
  check('scale slider updates row text', (await rowTexts(page))[0] === 's = 2');
  const vertices = await page.evaluate(() => (window as any).hullVertices as number[][]);
  check(
    'scale slider updates hull vertex buffers',
    vertices.some(v => v.every(c => Math.abs(c) === 2)),
  );
  await caretTo(page, 0, 0);
  await page.keyboard.press('ControlOrMeta+z');
  check('one undo restores the original scale', (await rowTexts(page))[0] === rows[0]);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  check('redo restores the new scale', (await rowTexts(page))[0] === 's = 2');
});

await scenario('camera writeback preserves hull buffers and undo', async () => {
  const camera = 'camera(-pi/3,0.45,8,(0,0,0))';
  await load(page, ['hull(([-1,1],[-1,1],[-1,1]))', camera]);
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    (window as any).hullUploads = 0;
    const upload = WebGL2RenderingContext.prototype.bufferData;
    WebGL2RenderingContext.prototype.bufferData = function (...args: any[]) {
      (window as any).hullUploads++;
      return (upload as any).apply(this, args);
    };
  });
  const box = (await page.locator('#gl').boundingBox())!;
  const x = box.x + box.width * 0.7,
    y = box.y + box.height * 0.5;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 50, y + 20, { steps: 5 });
  await page.waitForTimeout(250); // Exercise the timer writeback while held.
  await page.mouse.move(x + 80, y + 30, { steps: 5 });
  await page.mouse.up(); // Also exercise release's final writeback.
  const moved = (await rowTexts(page))[1]!;
  check('orbit updates the camera row', moved !== camera && moved.startsWith('camera('), moved);
  const uploads = await page.evaluate(() => (window as any).hullUploads);
  check('orbit reuses hull GPU buffers across camera writebacks', uploads === 0, String(uploads));
  await page.waitForFunction(row => decodeURIComponent(location.pathname).includes(row), moved);
  await caretTo(page, 0, 0);
  await page.keyboard.press('ControlOrMeta+z');
  check('one undo restores the camera before the gesture', (await rowTexts(page))[1] === camera);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  check('redo restores the orbited camera', (await rowTexts(page))[1] === moved);
  await page.waitForFunction(row => decodeURIComponent(location.pathname).includes(row), moved);
  await page.reload();
  await page.waitForSelector('.eq-line');
  check('orbited camera survives URL reload', (await rowTexts(page))[1] === moved);
});

await scenario('first visit loads a featured graph, not a lone sine', async () => {
  await page.goto('about:blank');
  await page.goto(ORIGIN + '/');
  await page.waitForSelector('.eq-line');
  const rows = (await rowTexts(page)).filter((r): r is string => r !== null);
  const match = FEATURED.some(g => sameRows(g.eqs, rows));
  check('empty / loads a featured graph', match, JSON.stringify(rows));
  check('empty / stays at / until edited', new URL(page.url()).pathname === '/', page.url());
});

await scenario('random replaces the document and writes a share URL', async () => {
  await page.goto('about:blank');
  await page.goto(ORIGIN + '/');
  await page.waitForSelector('#try-another');
  const before = await rowTexts(page);
  await page.click('#try-another');
  await page.waitForFunction(prev => {
    const now = [...document.querySelectorAll('.eq-line')].map(l => l.textContent);
    return JSON.stringify(now) !== JSON.stringify(prev);
  }, before);
  const after = await rowTexts(page);
  check(
    'random loads a different featured graph',
    FEATURED.some(g =>
      sameRows(
        g.eqs,
        after.filter((r): r is string => r !== null),
      ),
    ),
    JSON.stringify(after),
  );
  await page.waitForFunction(() => location.pathname.startsWith('/g/'));
  check('random writes /g/', new URL(page.url()).pathname.startsWith('/g/'), page.url());
});

await scenario('replacing the document resets the live view', async () => {
  await load(page, ['y = x^2', 'view(x = -0.5..0.5, y = -0.5..0.5)']);
  await page.waitForFunction(() => !!(window as unknown as { __eq?: { view: { upp: number } } }).__eq);
  const tight = await page.evaluate(() => (window as unknown as { __eq: { view: { upp: number } } }).__eq.view.upp);
  await page.click('#examples');
  await page.locator('.exd-search').fill('parabola');
  await page
    .locator('.exd-card')
    .filter({ has: page.locator('.exd-name', { hasText: /^parabola$/ }) })
    .click();
  await page.waitForFunction(() => !decodeURIComponent(location.pathname).includes('view('));
  const open = await page.evaluate(() => (window as unknown as { __eq: { view: { upp: number } } }).__eq.view.upp);
  check('unframed example is not stuck in the previous window', open > tight * 2, `tight=${tight} open=${open}`);
});

await scenario('Fourier example links views and updates reconstruction from its slider', async () => {
  await load(page, ['y = x']);
  await page.click('#examples');
  await page.locator('.exd-search').fill('signal spectrum reconstruction');
  await page
    .locator('.exd-card')
    .filter({ has: page.locator('.exd-name', { hasText: /^signal, spectrum and reconstruction$/ }) })
    .click();
  const snapshot = () =>
    page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const { equations, panels } = (window as any).__eq;
      return {
        field: equations.find((e: any) => e.text.trim() === 'y = reconstruct(f(s), N)')?.gpu?.field ?? '',
        count: document.querySelector<HTMLInputElement>('.eq-slider-range')?.value,
        compiles: (window as any).__glStats.compiles,
        linked:
          panels.length === 3 && panels[1].view.cx === panels[2].view.cx && panels[1].view.upp === panels[2].view.upp,
      };
    });
  const before = await snapshot();
  check('Fourier example aligns the original and reconstructed x axes', before.linked);
  const slider = page.locator('.eq-slider-range').first();
  await slider.evaluate((el: HTMLInputElement) => {
    el.value = '5';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const after = await snapshot();
  check(
    'harmonic slider updates the count without compiling a new shader',
    !!before.field && before.field === after.field && after.count === '5' && after.compiles === before.compiles,
  );
  check('Fourier example has no row errors', (await page.locator('.eq-line.invalid').count()) === 0);
  await page.waitForFunction(() => decodeURIComponent(location.pathname).includes('N = clamp(round(5)'));
  await page.reload();
  await page.waitForSelector('.eq-line');
  const reloaded = await snapshot();
  check(
    'Fourier harmonic choice survives the share URL reload',
    reloaded.field === after.field && reloaded.count === after.count,
    JSON.stringify({ after, reloaded }),
  );
});

await scenario('square wave harmonic dragging retains its render plan across the whole range', async () => {
  await load(page, ['y = x']);
  await page.click('#examples');
  await page.locator('.exd-search').fill('square wave reconstruction');
  await page
    .locator('.exd-card')
    .filter({ has: page.locator('.exd-name', { hasText: /^square wave reconstruction$/ }) })
    .click();
  const sweep = await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const curve = () => (window as any).__eq.equations.find((e: any) => e.text.trim() === 'y = reconstruct(f(s), N)');
    const plan = curve()?.gpu;
    const compiles = (window as any).__glStats.compiles;
    const slider = document.querySelector<HTMLInputElement>('.eq-slider-range')!;
    let retained = !!plan;
    let valid = true;
    for (let n = 0; n <= 48; n++) {
      slider.value = String(n);
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(requestAnimationFrame);
      retained &&= curve()?.gpu === plan;
      valid &&= !document.querySelector('.eq-line.invalid');
    }
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(requestAnimationFrame);
    return { retained, valid, compiles: (window as any).__glStats.compiles - compiles, count: slider.value };
  });
  check('square wave sweep compiles zero shaders', sweep.compiles === 0, JSON.stringify(sweep));
  check('square wave sweep retains its render plan', sweep.retained);
  check('square wave sweep remains valid through 48 harmonics', sweep.valid && sweep.count === '48');
});

await scenario('png button downloads a screenshot', async () => {
  await load(page, ['y = x']);
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.click('#shot')]);
  check('screenshot filename is png', download.suggestedFilename().endsWith('.png'), download.suggestedFilename());
  const path = await download.path();
  const { statSync } = await import('node:fs');
  check('screenshot file is non-empty', !!path && statSync(path).size > 100, String(path && statSync(path).size));
});

await scenario('record button captures a short webm', async () => {
  await load(page, ['y = sin(x - 2t)']);
  const rec = page.locator('#rec');
  if (await rec.isHidden()) {
    check('record control hidden when MediaRecorder is unavailable', true);
    return;
  }
  await rec.click();
  check('recording state is pressed', (await rec.getAttribute('aria-pressed')) === 'true');
  await page.waitForTimeout(800);
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), rec.click()]);
  const name = download.suggestedFilename();
  check('recording filename is video', /\.(webm|mp4)$/.test(name), name);
  const path = await download.path();
  const { statSync } = await import('node:fs');
  check('recording file is non-empty', !!path && statSync(path).size > 100, String(path && statSync(path).size));
});

await browser.close();
server.kill();

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
