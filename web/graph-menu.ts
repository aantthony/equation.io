/** Keyboard hints and bindings for actions on the graph or in its context menu. */
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const shortcuts = {
  p: 'P',
  s: 'S',
  l: 'L',
  c: 'C',
  Delete: mac ? '⌫' : 'Delete',
  '+': '+',
  '-': '−',
  '0': '0',
  '1': '1',
  r: 'R',
  g: 'G',
  a: 'A',
  n: 'N',
  'Shift+ArrowRight': mac ? '⇧→' : 'Shift+→',
  'Shift+ArrowDown': mac ? '⇧↓' : 'Shift+↓',
};

type Shortcut = keyof typeof shortcuts;

export interface GraphAction {
  shortcut: Shortcut;
  label: string;
  detail?: string;
  checked?: boolean;
  disabled?: boolean;
  preview?: () => void;
  run: () => void;
}

function shortcutKey(e: KeyboardEvent): Shortcut | undefined {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  let key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.shiftKey && key !== '+') key = 'Shift+' + key;
  if (key === '=') key = '+';
  if (key === 'Backspace') key = 'Delete';
  return Object.hasOwn(shortcuts, key) ? (key as Shortcut) : undefined;
}

export function graphMenu(canvas: HTMLCanvasElement) {
  const menu = document.createElement('div');
  menu.id = 'graph-menu';
  menu.tabIndex = -1;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Graph actions');
  menu.hidden = true;
  document.body.append(menu);
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-haspopup', 'menu');
  canvas.setAttribute('aria-controls', menu.id);
  canvas.setAttribute('aria-expanded', 'false');
  let shown: GraphAction[][] = [];
  let onClose: (() => void) | undefined;

  function close() {
    if (menu.hidden) return;
    if (menu.contains(document.activeElement)) canvas.focus({ preventScroll: true });
    menu.hidden = true;
    shown = [];
    menu.replaceChildren();
    canvas.setAttribute('aria-expanded', 'false');
    onClose?.();
    onClose = undefined;
  }

  function choose(action: GraphAction) {
    if (action.disabled) return;
    close();
    action.run();
  }

  // While the menu is open, use the original pick. Moving across the menu
  // may have put the pointer over a different point or even another panel.
  function shortcut(e: KeyboardEvent, actions: (key: Shortcut) => GraphAction[][]) {
    const key = shortcutKey(e);
    if (!key) return false;
    e.preventDefault();
    if (!e.repeat || key === '+' || key === '-') {
      const action = actions(key)
        .flat()
        .find(item => item.shortcut === key);
      if (action) choose(action);
    }
    return true;
  }

  document.addEventListener(
    'pointerdown',
    e => {
      if (!menu.contains(e.target as Node)) close();
    },
    true,
  );
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  menu.addEventListener('contextmenu', e => e.preventDefault());
  menu.addEventListener('keydown', e => {
    if (shortcut(e, () => shown)) return;
    const items = [...menu.querySelectorAll<HTMLButtonElement>('button:enabled')];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Tab') return close();
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    } else if (e.key === 'Home') items[0]?.focus();
    else if (e.key === 'End') items.at(-1)?.focus();
    else if (e.key === 'ArrowDown') items[(index + 1) % items.length]?.focus();
    else if (e.key === 'ArrowUp') items[(index + items.length - 1) % items.length]?.focus();
    else return;
    e.preventDefault();
  });

  function open(x: number, y: number, groups: GraphAction[][], options: { gap?: number; onClose?: () => void } = {}) {
    close();
    onClose = options.onClose;
    shown = groups;
    for (const group of groups) {
      if (!group.length) continue;
      if (menu.childElementCount) menu.append(document.createElement('hr'));
      const container = group[0].checked === undefined ? menu : document.createElement('div');
      if (container !== menu) {
        container.setAttribute('role', 'group');
        container.setAttribute('aria-label', 'Grid mode');
        menu.append(container);
      }
      for (const action of group) {
        const button = document.createElement('button');
        button.type = 'button';
        button.tabIndex = -1;
        button.disabled = !!action.disabled;
        button.setAttribute('role', action.checked === undefined ? 'menuitem' : 'menuitemradio');
        if (action.checked !== undefined) button.setAttribute('aria-checked', String(action.checked));
        button.append(action.label);
        if (action.detail) {
          const hint = document.createElement('span');
          hint.textContent = hint.title = action.detail;
          button.append(hint);
        }
        const key = action.shortcut;
        const kbd = document.createElement('kbd');
        kbd.textContent = shortcuts[key];
        kbd.setAttribute('aria-hidden', 'true');
        button.setAttribute(
          'aria-keyshortcuts',
          key === '+' ? 'Shift+= =' : key === 'Delete' ? 'Delete Backspace' : key,
        );
        button.append(kbd);
        button.addEventListener('click', () => choose(action));
        if (action.preview && !action.disabled) {
          button.addEventListener('pointerenter', () => button.focus({ preventScroll: true }));
          button.addEventListener('focus', action.preview);
        }
        container.append(button);
      }
    }
    menu.hidden = false;
    canvas.setAttribute('aria-expanded', 'true');
    const gap = options.gap ?? 0;
    const place = (at: number, size: number, limit: number) =>
      Math.max(6, Math.min(limit - size - 6, at + gap + size + 6 <= limit ? at + gap : at - gap - size));
    menu.style.left = `${place(x, menu.offsetWidth, innerWidth)}px`;
    menu.style.top = `${place(y, menu.offsetHeight, innerHeight)}px`;
    (menu.querySelector<HTMLButtonElement>('button:enabled') ?? menu).focus({ preventScroll: true });
  }

  return { open, close, shortcut, isOpen: () => !menu.hidden };
}
