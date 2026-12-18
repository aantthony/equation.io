import { app } from './app-state.ts';
import type { SpecialPoint } from '../lib/special.ts';
import type { GraphAction, graphMenu } from './graph-menu.ts';
import {
  canvas,
  cssColor,
  overlayCtx,
  panelAtClient,
  panelClientRect,
  requestRender,
  type Equation,
  type Panel,
} from './session.ts';
import { theme } from './theme.ts';

const shapes = [
  { name: 'segment', label: 'Segment', shortcut: 's' },
  { name: 'line', label: 'Line', shortcut: 'l' },
  { name: 'circle', label: 'Circle', shortcut: 'c' },
] as const;
export type Shape = (typeof shapes)[number]['name'];
export interface Anchor {
  coords: number[];
  snapped: boolean;
  row?: Equation;
  /** A marker belongs to its curve, never to a deletable point row. */
  derived?: { eq: Equation; pt: SpecialPoint };
}

/** Choose which property to follow when two markers coincide. Only the
 *  captured pick changes, leaving the hover cache and document untouched. */
export function trackingChoices({ derived }: Anchor, groupLabel: string): GraphAction[] {
  if (!derived || app.defs.names.has('roots')) return [];
  const { pt } = derived;
  const { source, alternate } = pt;
  if (!source || !alternate) return [];
  return [pt, alternate].map(marker => ({
    label: marker === pt ? source.kind : marker.lines[0],
    groupLabel,
    checked: marker === pt,
    keepOpen: true,
    run: () => {
      derived.pt = marker;
    },
  }));
}

interface Draft {
  panel: Panel;
  start: Anchor;
  end?: Anchor;
  shape: Shape;
  stage: 'press' | 'drag' | 'choose' | 'place';
}

/** Both drawing gestures keep their preview out of the document until
 *  the user has chosen a shape and two distinct points in the same panel. */
export function construction(
  menu: ReturnType<typeof graphMenu>,
  pick: (x: number, y: number, immediate: boolean) => Anchor | undefined,
  commit: (panel: Panel, shape: Shape, start: Anchor, end: Anchor) => void,
) {
  let draft: Draft | undefined;
  const hint = document.createElement('div');
  hint.id = 'construction-hint';
  hint.setAttribute('role', 'status');
  hint.hidden = true;
  document.body.append(hint);

  function cancel() {
    if (!draft) return;
    const visible = draft.stage !== 'press';
    draft = undefined;
    canvas.style.cursor = '';
    hint.hidden = true;
    if (visible) requestRender();
  }

  function actions(start: Anchor, end?: Anchor): GraphAction[] {
    const panel = app.cur;
    return shapes.map(({ name, label, shortcut }) => ({
      label,
      shortcut,
      disabled: app.defs.fns.has(name) || (name === 'circle' && app.defs.fns.has('distance')),
      preview: end
        ? () => {
            if (!draft) return;
            draft.shape = name;
            requestRender();
          }
        : undefined,
      run: () => {
        if (end) return commit(panel, name, start, end);
        draft = { panel, start, shape: name, stage: 'place' };
        canvas.style.cursor = 'crosshair';
        const box = panelClientRect();
        hint.textContent =
          label + (name === 'circle' ? ' · Click the rim' : ' · Click the second point') + ' · Esc to cancel';
        hint.style.left = box.left + box.width / 2 + 'px';
        hint.style.top = box.top + box.height - 36 + 'px';
        hint.style.maxWidth = box.width + 'px';
        hint.hidden = false;
        requestRender();
      },
    }));
  }

  function press(x: number, y: number) {
    const start = pick(x, y, true);
    if (start) draft = { panel: app.cur, start, shape: 'segment', stage: 'press' };
  }

  function move(x: number, y: number, immediate = false) {
    if (!draft) return;
    if (draft.stage === 'press') draft.stage = 'drag';
    const box = panelClientRect();
    const inside = x >= box.left && x < box.left + box.width && y >= box.top && y < box.top + box.height;
    const end = inside && panelAtClient(x, y) === draft.panel ? pick(x, y, immediate) : undefined;
    const { start } = draft;
    const distinct = end && (end.coords[0] !== start.coords[0] || end.coords[1] !== start.coords[1]);
    draft.end = distinct && (!end.row || end.row !== start.row) ? end : undefined;
    canvas.style.cursor = end ? 'crosshair' : 'default';
    requestRender();
  }

  function finish(x: number, y: number) {
    if (!draft) return;
    move(x, y, true);
    const { panel, shape, start, end, stage } = draft;
    if (!end) return cancel();
    if (stage === 'place') {
      cancel();
      commit(panel, shape, start, end);
    } else {
      draft.stage = 'choose';
      canvas.style.cursor = '';
      // Leave the endpoint visible beside the shape picker.
      menu.open(
        x,
        y,
        [actions(start, end), trackingChoices(start, 'Track first point'), trackingChoices(end, 'Track second point')],
        { gap: 18, onClose: cancel },
      );
    }
  }

  document.addEventListener(
    'pointerdown',
    e => {
      if (draft?.stage === 'place' && e.target !== canvas) cancel();
    },
    true,
  );
  window.addEventListener('blur', cancel);
  window.addEventListener('resize', cancel);

  function paint(dpr: number) {
    if (!draft || draft.panel !== app.cur || draft.stage === 'press') return;
    const { start, end, shape, panel } = draft;
    // Follow named points even when their coordinates are animated.
    const position = (p: Anchor) => (p.row && panel.pointRows.find(hit => hit.row === p.row)?.pos) ?? p.coords;
    const { x, y, w, h } = panel.layout.rect;
    const { cx, cy, upp, ratio = 1 } = panel.view;
    const scale = 1 / (upp * dpr);
    const ctx = overlayCtx;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(dpr, dpr);
    ctx.beginPath();
    ctx.rect(0, 0, w / dpr, h / dpr);
    ctx.clip();
    ctx.translate(w / (2 * dpr), h / (2 * dpr));
    const [ax, ay] = position(start);
    ctx.translate((ax - cx) * scale, (cy - ay) * scale * ratio);
    const ink = cssColor(theme.palette[0]);
    const mark = (px: number, py: number, snapped: boolean) => {
      ctx.beginPath();
      ctx.arc(px, py, snapped ? 9 : 4, 0, Math.PI * 2);
      ctx.strokeStyle = theme.pointOutline;
      ctx.lineWidth = snapped ? 4 : 3;
      ctx.stroke();
      if (snapped) {
        ctx.strokeStyle = ink;
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        ctx.fillStyle = ink;
        ctx.fill();
      }
    };
    if (end) {
      const [bx, by] = position(end);
      const dx = (bx - ax) * scale;
      const dy = (ay - by) * scale * ratio;
      ctx.strokeStyle = ink;
      ctx.beginPath();
      if (shape === 'circle') {
        ctx.moveTo(0, 0);
        ctx.lineTo(dx, dy);
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        const radius = Math.hypot(dx, dy / ratio);
        ctx.ellipse(0, 0, radius, radius * ratio, 0, 0, Math.PI * 2);
      } else {
        const length = Math.hypot(dx, dy);
        const extra = shape === 'line' && length ? Math.hypot(w, h) / (dpr * length) : 0;
        ctx.moveTo(-extra * dx, -extra * dy);
        ctx.lineTo((1 + extra) * dx, (1 + extra) * dy);
      }
      ctx.lineWidth = 2;
      ctx.stroke();
      mark(dx, dy, end.snapped);
    }
    mark(0, 0, start.snapped);
    ctx.restore();
  }

  return { actions, press, move, finish, cancel, paint, placing: () => draft?.stage === 'place' };
}
