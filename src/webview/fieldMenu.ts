// The right-click menu over a text field: Cut, Copy, Paste and Select All.
//
// Every preview sets `preventDefaultContextMenuItems`, which also removes VS
// Code's own Cut, Copy and Paste, and VS Code suppresses the browser's menu in a
// webview. So a field has only the rows MarkCopy gives it.

import type { MenuController, MenuEntry } from './menu';

type Field = HTMLInputElement | HTMLTextAreaElement;

const FIELDS =
  'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="number"]';

/** The text field a right-click landed in, if any. */
function fieldAt(target: EventTarget | null): Field | null {
  return (target as Element | null)?.closest?.<Field>(FIELDS) ?? null;
}

/**
 * Open the field menu if `e` landed in a text field. Returns whether it did, so
 * a preview's `contextmenu` handler can stop there. `fail` reports a clipboard
 * that could not be read.
 */
export function showFieldMenu(
  e: MouseEvent,
  menu: MenuController,
  fail: (message: string) => void,
): boolean {
  const field = fieldAt(e.target);
  if (!field) {
    return false;
  }
  e.preventDefault();
  if (document.activeElement !== field) {
    field.focus();
  }
  menu.show(e.pageX, e.pageY, fieldEntries(field, fail), { keepFocus: true });
  return true;
}

function fieldEntries(field: Field, fail: (message: string) => void): MenuEntry[] {
  const locked = field.readOnly || field.disabled;
  // A number input does not say what is selected in it (null), so its rows stay on.
  const none = field.selectionStart !== null && field.selectionStart === field.selectionEnd;
  return [
    { kind: 'item', label: 'Cut', disabled: locked || none, run: () => cutFrom(field) },
    {
      kind: 'item',
      label: 'Copy',
      disabled: none,
      run: () => {
        field.focus();
        document.execCommand('copy');
      },
    },
    { kind: 'item', label: 'Paste', disabled: locked, run: () => pasteInto(field, fail) },
    { kind: 'divider' },
    {
      kind: 'item',
      label: 'Select All',
      disabled: field.value === '',
      run: () => {
        field.focus();
        field.select();
      },
    },
  ];
}

/** Move the field's selection to the clipboard, as one undoable edit. */
export function cutFrom(field: Field): void {
  field.focus();
  document.execCommand('cut');
}

/** Paste the clipboard's text over the field's selection, as one undoable edit. */
export async function pasteInto(field: Field, fail: (message: string) => void): Promise<void> {
  field.focus();
  let text: string | undefined;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    text = undefined;
  }
  // Reading takes a moment, or longer behind a permission prompt. If the reader
  // has left the field since, the paste is dropped: both ways in below act on
  // whatever holds the focus, and taking it back could close what they moved to.
  if (document.activeElement !== field || field.readOnly || field.disabled) {
    return;
  }
  if (text === undefined) {
    // The async clipboard is refused in some hosts, where this may still be allowed.
    if (!document.execCommand('paste')) {
      fail('Could not read the clipboard');
    }
    return;
  }
  if (!text) {
    return;
  }
  // The field's own paste handling first (noteField.ts makes a note one line).
  const paste = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', {
    value: { getData: (type: string) => (type === 'text/plain' ? text : '') },
  });
  if (field.dispatchEvent(paste)) {
    insertText(field, text);
  }
}

/** Type `text` over the focused field's selection as one undoable edit. */
export function insertText(field: Field, text: string): void {
  // execCommand is the one insertion Chromium puts on the field's undo stack.
  if (
    typeof document.execCommand === 'function' &&
    document.execCommand('insertText', false, text)
  ) {
    return;
  }
  // Without it (a test DOM), the text still goes in; there is no undo stack to keep.
  field.setRangeText(text, field.selectionStart ?? 0, field.selectionEnd ?? 0, 'end');
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
