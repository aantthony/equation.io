/** Keyboard hints and bindings for actions on the graph or in its context menu. */
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const shortcuts = {
  Undo: mac ? '⌘Z' : 'Ctrl+Z',
  Redo: mac ? '⇧⌘Z' : 'Ctrl+Shift+Z',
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

const ariaKeys: Partial<Record<Shortcut, string>> = {
  Undo: 'Meta+Z Control+Z',
  Redo: 'Meta+Shift+Z Control+Shift+Z Control+Y Meta+Y',
  '+': 'Shift+= =',
  Delete: 'Delete Backspace',
};

export function historyKey(e: KeyboardEvent): 'Undo' | 'Redo' | undefined {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.isComposing) return;
  const key = e.key.toLowerCase();
  if (key === 'z') return e.shiftKey ? 'Redo' : 'Undo';
  if (key === 'y' && !e.shiftKey) return 'Redo';
}

export interface GraphAction {
  shortcut?: Shortcut;
  label: string;
  detail?: string;
  checked?: boolean;
  groupLabel?: string;
  /** A radio choice that configures the next command in this menu. */
  keepOpen?: boolean;
  disabled?: boolean;
  preview?: () => void;
  run: () => void;
}

interface Submenu {
  label: string;
  disabled?: boolean;
  submenu: GraphAction[][];
}

export type GraphItem = GraphAction | Submenu;

function shortcutKey(e: KeyboardEvent): Shortcut | undefined {
  if (e.ctrlKey || e.metaKey) return historyKey(e);
  if (e.altKey || e.isComposing) return;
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
  let shown: GraphItem[][] = [];
  let onClose: (() => void) | undefined;
  const popup = document.createElement('div');
  popup.id = 'graph-submenu';
  popup.setAttribute('role', 'menu');
  let trigger: HTMLButtonElement | undefined;
  let triggerScroll = 0;
  let hoverTimer: number | undefined;

  function collapse() {
    clearTimeout(hoverTimer);
    if (!trigger) return;
    trigger.setAttribute('aria-expanded', 'false');
    if (popup.contains(document.activeElement)) trigger.focus({ preventScroll: true });
    popup.remove();
    popup.replaceChildren();
    trigger = undefined;
  }

  function close() {
    if (menu.hidden) return;
    collapse();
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
  function shortcut(e: KeyboardEvent, actions: (key: Shortcut) => GraphItem[][]) {
    const key = shortcutKey(e);
    if (!key) return false;
    e.preventDefault();
    if (!e.repeat || key === '+' || key === '-') {
      const action = actions(key)
        .flat()
        .flatMap(item => ('submenu' in item ? (item.disabled ? [] : item.submenu.flat()) : [item]))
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
  menu.addEventListener('scroll', () => {
    if (menu.scrollTop !== triggerScroll) collapse();
  });
  popup.addEventListener('pointerenter', () => clearTimeout(hoverTimer));
  menu.addEventListener('contextmenu', e => e.preventDefault());
  menu.addEventListener('keydown', e => {
    if (shortcut(e, () => shown)) return;
    clearTimeout(hoverTimer);
    const level = popup.contains(document.activeElement) ? popup : menu;
    const items = [...level.querySelectorAll<HTMLButtonElement>('button:enabled')].filter(
      item => item.closest('[role="menu"]') === level,
    );
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Tab') return close();
    if (e.key === 'Escape' || (e.key === 'ArrowLeft' && trigger)) {
      e.stopPropagation();
      if (trigger) collapse();
      else close();
    } else if (e.key === 'ArrowRight' && items[index]?.hasAttribute('aria-haspopup')) {
      items[index].click();
    } else {
      if (level === menu) collapse();
      if (e.key === 'Home') items[0]?.focus();
      else if (e.key === 'End') items.at(-1)?.focus();
      else if (e.key === 'ArrowDown') items[(index + 1) % items.length]?.focus();
      else if (e.key === 'ArrowUp') items[(index + items.length - 1) % items.length]?.focus();
      else return;
    }
    e.preventDefault();
  });

  function expand(button: HTMLButtonElement, item: Submenu) {
    clearTimeout(hoverTimer);
    if (trigger === button) return;
    collapse();
    trigger = button;
    triggerScroll = menu.scrollTop;
    button.setAttribute('aria-expanded', 'true');
    button.focus({ preventScroll: true });
    popup.setAttribute('aria-label', item.label);
    fill(popup, item.submenu);
    menu.append(popup);
    const box = button.getBoundingClientRect();
    const w = popup.offsetWidth;
    popup.style.maxHeight = '';
    if (box.right + w + 6 <= innerWidth || box.left >= w + 6) {
      popup.style.left = `${box.right + w + 6 <= innerWidth ? box.right : box.left - w}px`;
      popup.style.top = `${Math.max(6, Math.min(box.top - 5, innerHeight - popup.offsetHeight - 6))}px`;
    } else {
      // Never open over the trigger: the click following hover would
      // accidentally activate a command on a narrow screen.
      const above = box.top - 6;
      const below = innerHeight - box.bottom - 6;
      popup.style.left = menu.style.left;
      popup.style.maxHeight = `${Math.max(above, below)}px`;
      popup.style.top = `${above > below ? box.top - popup.offsetHeight : box.bottom}px`;
    }
  }

  function fill(level: HTMLElement, groups: GraphItem[][]) {
    for (const group of groups) {
      if (!group.length) continue;
      if (level.childElementCount) level.append(document.createElement('hr'));
      let container = level;
      const first = group[0];
      if ('checked' in first && first.checked !== undefined) {
        container = document.createElement('div');
        container.setAttribute('role', 'group');
        container.setAttribute('aria-label', first.groupLabel ?? (level === menu ? 'Grid mode' : 'Link Axes'));
        if (first.groupLabel) {
          const heading = document.createElement('div');
          heading.className = 'menu-heading';
          heading.textContent = first.groupLabel;
          container.append(heading);
        }
        level.append(container);
      }
      for (const action of group) {
        const button = document.createElement('button');
        button.type = 'button';
        button.tabIndex = -1;
        button.disabled = !!action.disabled;
        button.append(action.label);
        container.append(button);
        if (level === menu) {
          button.addEventListener('pointerenter', e => {
            if (e.pointerType === 'touch') return;
            clearTimeout(hoverTimer);
            const show = () => {
              if ('submenu' in action && !button.disabled) expand(button, action);
              else collapse();
            };
            // Allow diagonal movement across a sibling on the way into the popup.
            if (trigger && trigger !== button) hoverTimer = window.setTimeout(show, 160);
            else show();
          });
        }
        if ('submenu' in action) {
          button.setAttribute('role', 'menuitem');
          button.setAttribute('aria-haspopup', 'menu');
          button.setAttribute('aria-expanded', 'false');
          button.addEventListener('click', () => {
            expand(button, action);
            popup.querySelector<HTMLButtonElement>('button:enabled')?.focus();
          });
          continue;
        }
        button.setAttribute('role', action.checked === undefined ? 'menuitem' : 'menuitemradio');
        if (action.checked !== undefined) button.setAttribute('aria-checked', String(action.checked));
        if (action.detail) {
          const hint = document.createElement('span');
          hint.textContent = hint.title = action.detail;
          button.append(hint);
        }
        const key = action.shortcut;
        if (key) {
          const kbd = document.createElement('kbd');
          kbd.textContent = shortcuts[key];
          kbd.setAttribute('aria-hidden', 'true');
          button.setAttribute('aria-keyshortcuts', ariaKeys[key] ?? key);
          button.append(kbd);
        }
        button.addEventListener('click', () => {
          if (!action.keepOpen) return choose(action);
          for (const option of container.querySelectorAll('[role="menuitemradio"]'))
            option.setAttribute('aria-checked', String(option === button));
          action.run();
        });
        if (action.preview && !action.disabled) {
          button.addEventListener('pointerenter', () => button.focus({ preventScroll: true }));
          button.addEventListener('focus', action.preview);
        }
      }
    }
  }

  function open(x: number, y: number, groups: GraphItem[][], options: { gap?: number; onClose?: () => void } = {}) {
    close();
    onClose = options.onClose;
    shown = groups;
    fill(menu, groups);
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
