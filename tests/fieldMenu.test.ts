import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { showFieldMenu } from '../src/webview/fieldMenu';
import { createMenu, type MenuController } from '../src/webview/menu';
import { createNoteField } from '../src/webview/noteField';

let menu: MenuController;
let fail: ReturnType<typeof vi.fn<(message: string) => void>>;
let execCommand: ReturnType<typeof vi.fn<(command: string) => boolean>>;

const rows = () => [...document.querySelectorAll<HTMLElement>('#mc-menu .mc-menu-item')];
const row = (label: string) => rows().find((r) => r.textContent === label)!;
const isDisabled = (label: string) => row(label).getAttribute('aria-disabled') === 'true';

function clipboard(readText: () => Promise<string>): void {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } });
}

function rightClick(target: Element): { handled: boolean; event: MouseEvent } {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  let handled = false;
  const listen = (e: MouseEvent): void => {
    handled = showFieldMenu(e, menu, fail);
  };
  document.addEventListener('contextmenu', listen, { once: true });
  target.dispatchEvent(event);
  return { handled, event };
}

/** Press and click a row, as a pointer does: the press is what moves the focus. */
function press(el: HTMLElement): boolean {
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  el.dispatchEvent(down);
  el.click();
  return down.defaultPrevented;
}

function add<T extends HTMLElement>(el: T): T {
  document.body.append(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = '<div id="mc-menu" class="mc-menu" role="menu" hidden></div>';
  menu = createMenu(document.getElementById('mc-menu') as HTMLDivElement);
  fail = vi.fn();
  // jsdom has no execCommand; refusing it sends an insertion down the fallback.
  execCommand = vi.fn(() => false);
  (document as unknown as Record<string, unknown>).execCommand = execCommand;
  clipboard(() => Promise.resolve('pasted'));
});

afterEach(() => {
  menu.hide();
});

describe('showFieldMenu', () => {
  it('leaves anything but a text field to the preview', () => {
    for (const html of ['<p></p>', '<input type="range">', '<input type="checkbox">']) {
      const host = add(document.createElement('div'));
      host.innerHTML = html;
      const { handled, event } = rightClick(host.firstElementChild!);
      expect(handled).toBe(false);
      expect(event.defaultPrevented).toBe(false);
      expect(menu.isOpen()).toBe(false);
    }
  });

  it('offers the text rows over a field', () => {
    const { handled, event } = rightClick(add(document.createElement('textarea')));
    expect(handled).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(rows().map((r) => r.textContent)).toEqual(['Cut', 'Copy', 'Paste', 'Select All']);
  });

  it('turns off the rows that have nothing to act on', () => {
    const field = add(document.createElement('textarea'));
    rightClick(field);
    expect(isDisabled('Cut')).toBe(true);
    expect(isDisabled('Copy')).toBe(true);
    expect(isDisabled('Paste')).toBe(false);
    expect(isDisabled('Select All')).toBe(true);

    field.value = 'words';
    field.select();
    rightClick(field);
    expect(isDisabled('Cut')).toBe(false);
    expect(isDisabled('Copy')).toBe(false);

    field.readOnly = true;
    rightClick(field);
    expect(isDisabled('Cut')).toBe(true);
    expect(isDisabled('Copy')).toBe(false);
    expect(isDisabled('Paste')).toBe(true);
  });

  it('never blurs the field, from the right-click to the pasted text', async () => {
    const field = add(document.createElement('textarea'));
    field.value = 'one two three';
    field.focus();
    field.setSelectionRange(4, 7);
    const blur = vi.fn();
    field.addEventListener('blur', blur);
    rightClick(field);
    expect(document.activeElement).toBe(field);
    // The browser would move the focus to the row on the press; this is what stops it.
    expect(press(row('Paste'))).toBe(true);
    await vi.waitFor(() => expect(field.value).toBe('one pasted three'));
    expect(menu.isOpen()).toBe(false);
    expect(blur).not.toHaveBeenCalled();
  });

  it('tells the field its text changed', async () => {
    const field = add(document.createElement('textarea'));
    const input = vi.fn();
    field.addEventListener('input', input);
    rightClick(field);
    press(row('Paste'));
    await vi.waitFor(() => expect(input).toHaveBeenCalledTimes(1));
  });

  it('pastes into a note as one line', async () => {
    clipboard(() => Promise.resolve('line one\r\nline two'));
    const field = add(createNoteField());
    rightClick(field);
    press(row('Paste'));
    await vi.waitFor(() => expect(field.value).toBe('line one line two'));
  });

  it('does not type into a field that a render replaced meanwhile', async () => {
    let give: (text: string) => void = () => {};
    clipboard(() => new Promise((resolve) => (give = resolve)));
    const field = add(document.createElement('textarea'));
    rightClick(field);
    press(row('Paste'));
    field.remove();
    const other = add(document.createElement('textarea'));
    other.focus();
    give('late');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(field.value).toBe('');
    expect(other.value).toBe('');
    expect(execCommand).not.toHaveBeenCalledWith('insertText', false, 'late');
  });

  it('says so when the clipboard cannot be read either way', async () => {
    clipboard(() => Promise.reject(new Error('denied')));
    rightClick(add(document.createElement('textarea')));
    press(row('Paste'));
    await vi.waitFor(() => expect(fail).toHaveBeenCalledWith('Could not read the clipboard'));
    expect(execCommand).toHaveBeenCalledWith('paste');
  });

  it('cuts, copies and selects in the field', () => {
    const field = add(document.createElement('textarea'));
    field.value = 'words';
    rightClick(field);
    press(row('Select All'));
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 5]);
    rightClick(field);
    press(row('Copy'));
    expect(execCommand).toHaveBeenLastCalledWith('copy');
    rightClick(field);
    press(row('Cut'));
    expect(execCommand).toHaveBeenLastCalledWith('cut');
  });

  describe('keys', () => {
    let field: HTMLTextAreaElement;
    let seen: string[];
    const key = (k: string): void => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }),
      );
    };

    beforeEach(() => {
      field = add(document.createElement('textarea'));
      seen = [];
      field.addEventListener('keydown', (e) => {
        seen.push(e.key);
        e.stopPropagation(); // as the note fields do
      });
      rightClick(field);
    });

    it('closes on Escape without the field discarding its text', () => {
      key('Escape');
      expect(menu.isOpen()).toBe(false);
      expect(seen).toEqual([]);
      key('Escape');
      expect(seen).toEqual(['Escape']);
    });

    it('walks the rows with the arrows and runs one with Enter', async () => {
      for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown']) {
        key(k);
      }
      expect(row('Paste').classList.contains('mc-menu-item--active')).toBe(true);
      expect(document.activeElement).toBe(field);
      key('Enter');
      await vi.waitFor(() => expect(field.value).toBe('pasted'));
      expect(seen).toEqual([]);
    });

    it('does not send the note on an Enter that only closes the menu', () => {
      key('Enter');
      expect(menu.isOpen()).toBe(false);
      expect(seen).toEqual([]);
    });

    it('lets typing through, and closes', () => {
      key('Control');
      expect(menu.isOpen()).toBe(true);
      key('v');
      expect(menu.isOpen()).toBe(false);
      expect(seen).toEqual(['Control', 'v']);
    });
  });
});
