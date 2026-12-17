// Shared context-menu engine for both webviews (Markdown preview and PDF
// preview). Both surfaces render into the `#mc-menu` div their host HTML
// provides; nested submenu panels are created on demand and appended to
// <body>, so the top level of each menu stays short while every action remains
// reachable one level down.

// A plain clickable action ('item'), a nested panel ('submenu'), a group
// heading ('label', not interactive), a horizontal rule ('divider'), or a
// radio/checkbox setting toggle that renders a leading checkmark when active.
//
// An item may be `disabled`, for an action that belongs on the menu but cannot
// run right now: it stays visible and stays reachable by keyboard, so the reason
// it is greyed can be read off the row rather than discovered by clicking it.
export type MenuEntry =
  | { kind: 'item'; label: string; run: () => void | Promise<void>; disabled?: boolean }
  | { kind: 'submenu'; label: string; entries: MenuEntry[] }
  | { kind: 'label'; label: string }
  | { kind: 'divider' }
  | {
      kind: 'radio' | 'checkbox';
      label: string;
      checked: boolean;
      run: () => void;
      disabled?: boolean;
    };

let restoringFocus = false;

/**
 * True only while a menu hands the keyboard back to the element that opened it.
 * A focus handler uses this to tell that restoration from the reader choosing
 * to focus the element (a focus event's relatedTarget is null for it, since the
 * menu row that held focus is already gone).
 */
export function isRestoringFocus(): boolean {
  return restoringFocus;
}

export interface MenuController {
  /**
   * Open the menu with `entries` at a document-relative position. With
   * `keepFocus` the focus stays where it is, for a menu over a text field:
   * several fields commit or discard what they hold on blur, so a menu that took
   * the focus would end the edit it was opened to paste into.
   */
  show(pageX: number, pageY: number, entries: MenuEntry[], options?: { keepFocus?: boolean }): void;
  /** Close the menu and every open submenu. */
  hide(): void;
  /** Whether `node` is inside one of this menu's open panels, root or submenu. */
  owns(node: EventTarget | Node | null): boolean;
  /** Whether any panel is on screen. */
  isOpen(): boolean;
  /**
   * Call `listener` every time the menu closes completely; returns a function
   * that removes it again.
   *
   * Anything that stays open underneath the menu needs this. While the menu
   * holds the keyboard, no further blur is coming, so the close is the only
   * moment such a thing can learn whether the reader came back to it or moved
   * on. The open CSV cell editor is the case this exists for.
   */
  onClose(listener: () => void): () => void;
}

// Grace period before a submenu closes once the pointer leaves the row that
// opened it. The path from a row to its panel is diagonal, so it clips the rows
// in between; closing on the first of those would dismiss the panel the user is
// on their way to.
const HOVER_CLOSE_MS = 150;

// Ids exist only to wire aria-controls/aria-labelledby. Each webview builds one
// menu, but the counter is module-level so two controllers could never mint the
// same id.
let panelSeq = 0;

// The current row of a menu that does not hold the focus.
const ACTIVE = 'mc-menu-item--active';

// Gap kept between a panel and the edge of the window, so its border and
// shadow stay in view.
const EDGE = 4;

/**
 * The visible area of the webview. clientWidth/clientHeight of the root element
 * leave out a scrollbar along the edge, which window.innerWidth/innerHeight
 * count, so a menu opened near the bottom of a scrolling page no longer tucks
 * its last rows under the horizontal scrollbar.
 */
function viewport(): { width: number; height: number } {
  const doc = document.documentElement;
  return {
    width: doc.clientWidth || window.innerWidth,
    height: doc.clientHeight || window.innerHeight,
  };
}

/**
 * Cap a panel at the window's height (it scrolls past that) and at its width
 * (its labels are cut short past that), and read its size from the top-left
 * corner, where nothing narrows it.
 *
 * The width matters as much as the height now that panels are position:
 * fixed. A panel wider than a narrow split pane used to run off the right
 * edge, and the page could be scrolled to bring the rest into view; a fixed
 * panel stays where it is however the page scrolls, so what does not fit in
 * the window cannot be reached at all. The cap is handed to the stylesheet as
 * a custom property, because the panel's minimum width has to give way to it
 * as well: a minimum wins over a maximum, so capping max-width alone would
 * leave a 220px panel in a 200px window.
 */
function measure(
  panel: HTMLDivElement,
  view: { width: number; height: number },
): { width: number; height: number } {
  panel.style.setProperty('--mc-menu-max', `${Math.max(0, view.width - 2 * EDGE)}px`);
  panel.style.maxHeight = `${Math.max(0, view.height - 2 * EDGE)}px`;
  panel.style.left = '0px';
  panel.style.top = '0px';
  return { width: panel.offsetWidth, height: panel.offsetHeight };
}

/**
 * Give each row whose label is cut short a tooltip with the whole of it. A
 * label is only cut when the window is narrower than the menu wants to be, and
 * then the tooltip is the one place the rest of it can be read.
 */
function titleCutLabels(panel: HTMLDivElement): void {
  for (const row of panel.querySelectorAll<HTMLElement>('.mc-menu-item')) {
    const label = row.querySelector<HTMLElement>('.mc-menu-label') ?? row;
    if (label.scrollWidth > label.clientWidth) {
      row.title = label.textContent ?? '';
    } else {
      row.removeAttribute('title');
    }
  }
}

/**
 * Where a panel of `size` starts along one axis of length `limit`: at `start`
 * when it fits there, ending at `flipTo` when it fits on that side instead, and
 * otherwise as far from the start as the window allows.
 */
export function fit(start: number, size: number, limit: number, flipTo: number): number {
  if (start + size <= limit - EDGE) return Math.max(EDGE, start);
  // The flipped panel ends at `flipTo`, which is the pointer, and the pointer
  // may itself be inside the gap kept at the far edge.
  const end = Math.min(flipTo, limit - EDGE);
  if (end - size >= EDGE) return end - size;
  return Math.max(EDGE, limit - size - EDGE);
}

export function createMenu(root: HTMLDivElement): MenuController {
  // Every panel currently on screen, shallowest first. panels[0] is `root`
  // while the menu is open, and the array is empty while it is closed, so a
  // panel's depth is its index.
  const panels: HTMLDivElement[] = [];
  // The submenu row a panel was opened from, so closing can un-expand it.
  const anchorOf = new WeakMap<HTMLDivElement, HTMLElement>();
  // A hover-out close waiting on HOVER_CLOSE_MS, if one is queued.
  let pendingClose: number | undefined;
  // Whatever held the keyboard when the menu opened, so closing can hand it
  // back. A menu is a detour, not a destination.
  let invoker: HTMLElement | undefined;
  // Whether the open menu leaves the focus where it was (see `show`).
  let keepFocus = false;
  // Where the current row is announced, when the focused field cannot name it.
  let announcer: HTMLElement | undefined;
  const closeListeners = new Set<() => void>();

  function owns(node: EventTarget | Node | null): boolean {
    return panels.some((panel) => panel === node || panel.contains(node as Node | null));
  }

  function cancelPendingClose(): void {
    if (pendingClose !== undefined) {
      window.clearTimeout(pendingClose);
      pendingClose = undefined;
    }
  }

  function scheduleClose(depth: number): void {
    cancelPendingClose();
    pendingClose = window.setTimeout(() => {
      pendingClose = undefined;
      closeFrom(depth);
    }, HOVER_CLOSE_MS);
  }

  // Tear down every panel from `depth` down. closeFrom(0) closes the whole menu.
  function closeFrom(depth: number): void {
    // An explicit close supersedes whatever the pointer had queued.
    cancelPendingClose();
    // Both read before the teardown: taking a panel out of the document blurs
    // whatever inside it held the focus, so afterwards there is no telling
    // whether the menu was what had it.
    const wasOpen = panels.length > 0;
    const heldFocus = owns(document.activeElement);
    while (panels.length > depth) {
      const panel = panels.pop() as HTMLDivElement;
      const anchor = anchorOf.get(panel);
      if (anchor) {
        anchor.setAttribute('aria-expanded', 'false');
        // The panel it pointed at is about to leave the document.
        anchor.removeAttribute('aria-controls');
      }
      if (panel === root) {
        root.hidden = true;
        root.innerHTML = '';
      } else {
        panel.remove();
      }
    }
    if (depth > 0 || !wasOpen) {
      return; // a submenu closing, or a close of something already closed
    }

    // Hand the keyboard back to whoever opened the menu, so the reader ends up
    // where they were rather than on <body> with nothing focused. Only when the
    // menu is what holds the focus: a click elsewhere closes the menu too, and
    // the browser has already given that click's target the focus by now.
    const returnTo = invoker;
    invoker = undefined;
    if (keepFocus) {
      keepFocus = false;
      returnTo?.removeAttribute('aria-activedescendant');
      returnTo?.removeAttribute('aria-controls');
      announcer?.remove();
      announcer = undefined;
    }
    if (heldFocus && returnTo?.isConnected) {
      restoringFocus = true;
      try {
        returnTo.focus();
      } finally {
        restoringFocus = false;
      }
    }
    // Walked over a copy: a listener watching one interaction unsubscribes
    // itself as it runs, and must not disturb the walk doing so.
    for (const listener of [...closeListeners]) {
      listener();
    }
  }

  function rows(panel: HTMLDivElement | undefined): HTMLElement[] {
    return panel ? Array.from(panel.querySelectorAll<HTMLElement>('.mc-menu-item')) : [];
  }

  function focusFirst(panel: HTMLDivElement | undefined): void {
    rows(panel)[0]?.focus();
  }

  function moveFocus(panel: HTMLDivElement, current: HTMLElement, delta: number): void {
    const list = rows(panel);
    if (list.length === 0) return;
    const next = (list.indexOf(current) + delta + list.length) % list.length;
    list[next].focus();
  }

  // Does the panel at `depth` already belong to this row?
  function isOpenFor(anchor: HTMLElement, depth: number): boolean {
    const panel = panels[depth];
    return !!panel && anchorOf.get(panel) === anchor;
  }

  function wirePanel(panel: HTMLDivElement): void {
    // Panel chrome (the padding, the dividers, the group headings) has no click
    // behavior of its own. Keep those clicks from reaching the surface's own
    // document handlers, so a slightly-off click does nothing.
    panel.addEventListener('click', (ev) => ev.stopPropagation());
    // Reaching any panel means the pointer was travelling towards it, not away.
    panel.addEventListener('mouseenter', cancelPendingClose);
    // A press on a row would otherwise take the focus on its way to the click.
    panel.addEventListener('mousedown', (ev) => {
      if (keepFocus) ev.preventDefault();
    });
  }
  wirePanel(root);

  // Dismissal lives here rather than in each webview, so a surface cannot ship
  // a menu that never closes. A click outside every panel closes it; capture
  // phase, so it is shut before the surface's own handlers see the click. The
  // click is still delivered, and by now the browser has moved the focus to its
  // target (see closeFrom).
  document.addEventListener(
    'click',
    (ev) => {
      if (panels.length > 0 && !owns(ev.target)) closeFrom(0);
    },
    true,
  );
  // Escape reaches the document only from the top-level panel: a submenu row
  // stops it after stepping back out. Stopped here too, so the keys a surface
  // binds don't also act on the press that closed the menu.
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && panels.length > 0) {
      ev.stopImmediatePropagation();
      closeFrom(0);
    }
  });
  // Make a row current without focusing it: a class for the eye, and
  // aria-activedescendant on the focused field for a screen reader, which then
  // reads the row out as if it had the focus, disabled state included. A number
  // field may not point at a row outside itself, so there it is announced instead.
  function setActive(row: HTMLElement): void {
    for (const other of rows(root)) {
      other.classList.toggle(ACTIVE, other === row);
    }
    panelSeq += 1;
    row.id ||= `mc-menu-row-${panelSeq}`;
    if (announcer) {
      const off = row.getAttribute('aria-disabled') === 'true';
      announcer.textContent = `${row.textContent}${off ? ', unavailable' : ''}`;
    } else {
      invoker?.setAttribute('aria-activedescendant', row.id);
    }
    row.scrollIntoView?.({ block: 'nearest' });
  }

  // A menu that left the focus in a field gets no keys of its own, so it takes
  // them on the way down, before the field reads Escape as "discard" or Enter as
  // "send". Any key that is not the menu's closes it and goes on to the field.
  window.addEventListener(
    'keydown',
    (ev) => {
      if (!keepFocus || panels.length === 0) return;
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(ev.key)) return;
      const list = rows(root);
      const at = list.findIndex((row) => row.classList.contains(ACTIVE));
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        const down = ev.key === 'ArrowDown';
        const next = at < 0 ? (down ? 0 : list.length - 1) : at + (down ? 1 : -1);
        setActive(list[(next + list.length) % list.length]);
      } else if ((ev.key === 'Enter' || ev.key === ' ') && at >= 0) {
        list[at].click();
      } else {
        closeFrom(0);
        if (ev.key !== 'Escape' && ev.key !== 'Enter') return;
      }
      ev.preventDefault();
      ev.stopImmediatePropagation();
    },
    true,
  );
  // Focus leaving the webview (a click into the editor, another panel, another
  // window) closes it, as a native menu does.
  window.addEventListener('blur', () => closeFrom(0));

  function openSubmenu(anchor: HTMLElement, entries: MenuEntry[], depth: number): void {
    const parent = panels[depth - 1];
    if (!parent) return;
    const panel = document.createElement('div');
    panel.className = 'mc-menu mc-menu--sub';
    panel.setAttribute('role', 'menu');
    // The panel hangs off <body> rather than off the row that opened it, so
    // nothing connects the two structurally. Name each end for the other, or a
    // screen reader announces "Copy as, submenu, expanded" and then finds no
    // submenu to move into.
    panelSeq += 1;
    panel.id = `mc-submenu-${panelSeq}`;
    if (!anchor.id) anchor.id = `mc-submenu-anchor-${panelSeq}`;
    panel.setAttribute('aria-labelledby', anchor.id);
    anchor.setAttribute('aria-controls', panel.id);
    anchor.setAttribute('aria-expanded', 'true');
    wirePanel(panel);
    document.body.appendChild(panel);
    panels.push(panel);
    anchorOf.set(panel, anchor);
    render(panel, entries, depth);

    // Sit just inside the parent's right edge (so the diagonal mouse path from
    // the row to the panel doesn't leave the menu), flipping to the left and
    // riding up from the bottom edge when the viewport runs out.
    const row = anchor.getBoundingClientRect();
    const box = parent.getBoundingClientRect();
    const view = viewport();
    const size = measure(panel, view);
    const left = fit(box.right - 4, size.width, view.width, box.left + 4);
    const top = Math.max(EDGE, Math.min(row.top - 4, view.height - size.height - EDGE));
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    titleCutLabels(panel);
  }

  function rowFor(entry: MenuEntry, depth: number): HTMLElement {
    if (entry.kind === 'divider') {
      const el = document.createElement('div');
      el.className = 'mc-menu-divider';
      el.setAttribute('role', 'separator');
      return el;
    }
    if (entry.kind === 'label') {
      const el = document.createElement('div');
      el.className = 'mc-menu-group-label';
      el.textContent = entry.label;
      return el;
    }

    const el = document.createElement('div');
    el.tabIndex = 0;
    if (entry.kind === 'radio' || entry.kind === 'checkbox') {
      el.className = 'mc-menu-item mc-menu-item--check';
      el.setAttribute('role', entry.kind === 'radio' ? 'menuitemradio' : 'menuitemcheckbox');
      el.setAttribute('aria-checked', String(entry.checked));
      const check = document.createElement('span');
      check.className = 'mc-menu-check';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = entry.checked ? '✓' : '';
      const text = document.createElement('span');
      text.className = 'mc-menu-label';
      text.textContent = entry.label;
      el.append(check, text);
      if (entry.disabled) {
        el.classList.add('mc-menu-item--disabled');
        el.setAttribute('aria-disabled', 'true');
      }
    } else if (entry.kind === 'submenu') {
      el.className = 'mc-menu-item mc-menu-item--submenu';
      el.setAttribute('role', 'menuitem');
      el.setAttribute('aria-haspopup', 'true');
      el.setAttribute('aria-expanded', 'false');
      const text = document.createElement('span');
      text.className = 'mc-menu-label';
      text.textContent = entry.label;
      const arrow = document.createElement('span');
      arrow.className = 'mc-menu-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '▸';
      el.append(text, arrow);
    } else {
      el.className = 'mc-menu-item';
      el.setAttribute('role', 'menuitem');
      el.textContent = entry.label;
      if (entry.kind === 'item' && entry.disabled) {
        // aria-disabled rather than removing it from the tab order: a row that
        // cannot be reached cannot explain itself either. The click handler
        // below is what actually holds the action back.
        el.classList.add('mc-menu-item--disabled');
        el.setAttribute('aria-disabled', 'true');
      }
    }

    // Hovering a submenu row opens its panel. Hovering any other row queues the
    // dismissal of whatever was open, on a delay so the pointer can cut the
    // corner into the panel it is heading for (see HOVER_CLOSE_MS). Keyboard
    // focus only closes: submenus are opened deliberately with ArrowRight or
    // Enter, so arrowing past a submenu row doesn't spray panels across the
    // screen.
    el.addEventListener('mouseenter', () => {
      cancelPendingClose();
      if (entry.kind !== 'submenu') {
        scheduleClose(depth + 1);
        return;
      }
      // Coming back to the row that opened the current panel shouldn't rebuild it.
      if (isOpenFor(el, depth + 1)) return;
      closeFrom(depth + 1);
      openSubmenu(el, entry.entries, depth + 1);
    });
    el.addEventListener('focus', () => closeFrom(depth + 1));

    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      cancelPendingClose();
      if (entry.kind === 'submenu') {
        // Hover may already have opened this panel; keep it rather than
        // flickering it away and building the very same rows again.
        if (!isOpenFor(el, depth + 1)) {
          closeFrom(depth + 1);
          openSubmenu(el, entry.entries, depth + 1);
        }
        focusFirst(panels[depth + 1]);
        return;
      }
      if (entry.disabled) {
        // Nothing to run, and the menu stays open: closing it would read as the
        // action having been taken.
        return;
      }
      closeFrom(0);
      void entry.run();
    });

    el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        el.click();
      } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        ev.stopPropagation();
        moveFocus(panels[depth], el, ev.key === 'ArrowDown' ? 1 : -1);
      } else if (ev.key === 'ArrowRight' && entry.kind === 'submenu') {
        ev.preventDefault();
        ev.stopPropagation();
        el.click();
      } else if (ev.key === 'ArrowLeft' || ev.key === 'Escape') {
        // Step back out of a submenu; at the top level, Escape falls through to
        // the document handler that closes the menu.
        if (depth === 0 && ev.key === 'Escape') return;
        ev.preventDefault();
        ev.stopPropagation();
        if (depth === 0) return;
        const parentRow = anchorOf.get(panels[depth]);
        closeFrom(depth);
        parentRow?.focus();
      }
    });
    return el;
  }

  function render(panel: HTMLDivElement, entries: MenuEntry[], depth: number): void {
    panel.innerHTML = '';
    for (const entry of entries) {
      panel.appendChild(rowFor(entry, depth));
    }
  }

  return {
    show(pageX, pageY, entries, options) {
      // Read before closeFrom, which hands the focus back when a menu is
      // already open and would otherwise decide this for us.
      const opener = document.activeElement;
      closeFrom(0);
      invoker = opener instanceof HTMLElement && opener !== document.body ? opener : undefined;
      keepFocus = options?.keepFocus ?? false;
      panels.push(root);
      render(root, entries, 0);
      root.hidden = false;
      // Panels are position: fixed, so they place in viewport coordinates and
      // no scrolled or overflow-clipped ancestor can hide part of one. Open
      // below and to the right of the pointer, flip to the other side where
      // that runs off the window, and pin to the edge where neither side fits.
      const view = viewport();
      const size = measure(root, view);
      const x = pageX - window.scrollX;
      const y = pageY - window.scrollY;
      root.style.left = `${fit(x, size.width, view.width, x)}px`;
      root.style.top = `${fit(y, size.height, view.height, y)}px`;
      titleCutLabels(root);
      if (keepFocus) {
        if (invoker instanceof HTMLInputElement && invoker.type === 'number') {
          // In the page before it has anything to say, or it goes unheard.
          announcer = document.createElement('div');
          announcer.className = 'mc-sr-only';
          announcer.setAttribute('aria-live', 'assertive');
          document.body.append(announcer);
        } else {
          root.id ||= 'mc-menu';
          invoker?.setAttribute('aria-controls', root.id);
        }
        return;
      }
      // The arrow keys only drive the menu once something inside it holds
      // focus, and most actions now sit one level down, so hand the keyboard
      // the first row instead of making the user Tab in blind. Focusing a
      // non-editable element leaves the document's text selection alone, which
      // the "Copy Selection" actions read at click time.
      focusFirst(root);
    },
    hide() {
      closeFrom(0);
    },
    owns,
    isOpen() {
      return panels.length > 0;
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
  };
}

/**
 * The row label that reveals the open file in the OS file manager, worded the
 * way VS Code words its own command on each platform. Takes the two navigator
 * strings so it can be tested without a browser.
 */
export function revealLabel(
  platform: string = typeof navigator === 'undefined' ? '' : navigator.platform || '',
  userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent || '',
): string {
  if (/mac|iphone|ipad/i.test(platform) || /Macintosh|Mac OS X/i.test(userAgent)) {
    return 'Reveal in Finder';
  }
  if (/win/i.test(platform) || /Windows/i.test(userAgent)) {
    return 'Reveal in File Explorer';
  }
  return 'Open Containing Folder';
}
