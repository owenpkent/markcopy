// Two copies at once: only the newest one may write to the clipboard or report.
//
// Most copies wait on something (a picture to decode, Turndown to load, a capture to
// finish). These hold one open, make a newer copy, then let the first one finish.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, type Harness } from '../webview/harness';

let finishCapture: ((blob: Blob | null) => void) | undefined;
let captures = 0;
vi.mock('html-to-image', () => ({
  toBlob: () =>
    new Promise<Blob | null>((resolve) => {
      captures++;
      finishCapture = resolve;
    }),
  toPng: () => Promise.resolve(''),
}));

const DOC_KEY = 'file:///deck';
const PIC = { id: 'm1', mime: 'image/png', base64: 'QUJD' };
const IMG = '<img data-mc-media="m1" alt="photo">';
const PAGE =
  `<section class="mc-pptx-slide" data-source-line="0"><h2>Slow</h2><p>${IMG}</p>` +
  `<table id="slow"><thead><tr><th>Slow</th></tr></thead><tbody><tr><td>${IMG}</td></tr></tbody></table></section>` +
  '<section class="mc-pptx-slide" data-source-line="1"><h2>Fast</h2>' +
  '<table id="fast"><thead><tr><th>a</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table></section>';

let h: Harness;
let set = 0;
let finishDecoding: (() => void) | undefined;
let execCommand: typeof document.execCommand;
let clipboard: Clipboard;

beforeAll(async () => {
  h = await boot();
  // Loaded on the first Markdown copy otherwise, which can outlast settle() and let a
  // test that expects no write pass before the write.
  await Promise.all([import('turndown'), import('turndown-plugin-gfm')]);
  execCommand = document.execCommand;
  clipboard = navigator.clipboard;
  let n = 0;
  URL.createObjectURL = () => `blob:https://webview.test/${++n}`;
  URL.revokeObjectURL = () => undefined;
});

beforeEach(async () => {
  finishDecoding = undefined;
  finishCapture = undefined;
  // jsdom has no decoder. This one waits to be told, then fails, which sends the
  // picture out as it is.
  vi.stubGlobal(
    'createImageBitmap',
    () =>
      new Promise((_resolve, reject) => {
        finishDecoding = () => reject(new Error('not decodable'));
      }),
  );
  vi.stubGlobal('ClipboardItem', class {});
  const mediaSet = `${DOC_KEY}#${++set}`;
  await h.render({ html: PAGE, kind: 'pptx', docKey: DOC_KEY, mediaSet });
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { type: 'media', docKey: DOC_KEY, mediaSet, items: [PIC] },
      origin: window.origin,
    }),
  );
  await h.settle();
  h.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.execCommand = execCommand;
  setClipboard(clipboard);
  delete (navigator.clipboard as { write?: unknown }).write;
  window.getSelection()?.removeAllRanges();
});

function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value });
}

const toastText = (): string | null | undefined => document.getElementById('mc-toast')?.textContent;

/** Start a copy and leave it waiting. Not awaited: the test holds it open. */
async function hold(target: string, ...path: string[]): Promise<void> {
  void h.rightClick(h.find(target)).click(...path);
  await vi.waitFor(() => expect(finishDecoding ?? finishCapture).toBeDefined());
}

/** A browser that refuses execCommand('copy') and so fires no copy event. */
function refuseExecCommand(): void {
  document.execCommand = () => false;
}

const SLOW: [string, string, string[]][] = [
  ['a slide as Markdown', 'section', ['Copy as', 'Markdown']],
  ['a slide as rich text', 'section', ['Copy Block']],
  ['a table as Markdown', '#slow', ['Copy as', 'Markdown']],
  ['a table as rich text', '#slow', ['Copy Table']],
];

describe.each(SLOW)('a copy of %s that finishes late', (_name, target, path) => {
  it('lands when nothing newer was copied', async () => {
    await hold(target, ...path);
    finishDecoding?.();
    await vi.waitFor(() => expect(h.clips).toHaveLength(1));
    expect(h.lastClip()?.html ?? h.lastClip()?.plain).toContain('data:image/png;base64,QUJD');
  });

  it.each([
    ['through the copy event', false],
    ['through the fallback', true],
  ])('gives way to a newer CSV copy written %s', async (_route, refuse) => {
    await hold(target, ...path);
    if (refuse) {
      refuseExecCommand();
    }
    await h.rightClick(h.find('#fast')).click('Copy as', 'CSV');
    expect(h.clips).toEqual([{ html: null, plain: 'a\r\n1' }]);
    const posted = h.posted.length;
    finishDecoding?.();
    await h.settle();
    expect(h.clips).toHaveLength(1);
    // Nor does it say "Copied" for something that was not.
    expect(h.posted).toHaveLength(posted);
  });

  it.each(['copy', 'cut'])("gives way to the browser's own %s", async (type) => {
    await hold(target, ...path);
    document.dispatchEvent(new Event(type, { bubbles: true }));
    finishDecoding?.();
    await h.settle();
    expect(h.clips).toHaveLength(0);
    expect(h.posted).toHaveLength(0);
  });
});

describe('when the browser refuses the copy event', () => {
  // Text (CSV) is written in the click; Markdown and rich text after a wait.
  const COPIES: [string, string[]][] = [
    ['CSV', ['Copy as', 'CSV']],
    ['Markdown', ['Copy as', 'Markdown']],
    ['rich text', ['Copy Table']],
  ];

  it.each(COPIES)('%s says it worked only once the fallback has', async (_name, path) => {
    let finishWrite: () => void = () => undefined;
    const writeText = vi.fn(() => new Promise<void>((resolve) => (finishWrite = resolve)));
    setClipboard({ writeText });
    refuseExecCommand();
    void h.rightClick(h.find('#fast')).click(...path);
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    await h.settle();
    expect(h.posted).toHaveLength(0);
    finishWrite();
    await vi.waitFor(() => expect(h.posted).toHaveLength(1));
    expect(toastText()).toMatch(/^Copied/);
  });

  it.each(COPIES)('%s says it failed when the fallback does', async (_name, path) => {
    setClipboard({ writeText: () => Promise.reject(new Error('refused')) });
    refuseExecCommand();
    await h.rightClick(h.find('#fast')).click(...path);
    expect(toastText()).toBe('Copy failed');
  });

  it.each(COPIES)('%s says it failed when there is no fallback', async (_name, path) => {
    setClipboard(undefined);
    refuseExecCommand();
    await h.rightClick(h.find('#fast')).click(...path);
    expect(toastText()).toBe('Copy failed');
  });

  it('still reports when the event fired but the browser said no', async () => {
    document.execCommand = (command) => {
      execCommand.call(document, command);
      return false;
    };
    await h.rightClick(h.find('#fast')).click('Copy as', 'CSV');
    await h.settle();
    expect(toastText()).toBe('Copied');
  });
});

describe('a selection copied as rich text while its picture is decoded', () => {
  function select(from: Node, to: Node): void {
    const range = document.createRange();
    range.setStartBefore(from);
    range.setEndAfter(to);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  }

  beforeEach(async () => {
    // jsdom drops the selection whenever something takes the focus, as the menu does.
    // Browsers keep it.
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(() => undefined);
    select(h.find('h2'), h.find('p'));
    await hold('h2', 'Copy Selection');
  });

  it('leaves nothing behind in the page for a newer copy to pick up', async () => {
    void h.rightClick(h.find('#fast')).click('Copy Whole Document');
    await h.settle();
    finishDecoding?.();
    await vi.waitFor(() => expect(h.clips).toHaveLength(1));
    const page = document.createElement('div');
    page.innerHTML = h.lastClip()?.html ?? '';
    expect(Array.from(page.querySelectorAll('h2')).map((el) => el.textContent)).toEqual([
      'Slow',
      'Fast',
    ]);
  });

  it('keeps both flavors from the selection it started with', async () => {
    const other = h.content().querySelectorAll('h2')[1];
    select(other, other);
    finishDecoding?.();
    await vi.waitFor(() => expect(h.clips).toHaveLength(1));
    expect(h.lastClip()?.html).toContain('Slow');
    expect(h.lastClip()?.html).not.toContain('Fast');
    expect(h.lastClip()?.plain).toContain('Slow');
    expect(h.lastClip()?.plain).not.toContain('Fast');
  });
});

describe('copying a picture of a table', () => {
  function clipboardWrite(write: () => Promise<void>): void {
    (navigator.clipboard as unknown as { write: () => Promise<void> }).write = write;
  }

  it('is dropped when a newer copy is made during the capture', async () => {
    const write = vi.fn(() => Promise.resolve());
    clipboardWrite(write);
    await hold('#fast', 'Copy as', 'PNG');
    await h.rightClick(h.find('#fast')).click('Copy as', 'CSV');
    finishCapture?.(new Blob(['x']));
    await h.settle();
    expect(write).not.toHaveBeenCalled();
    expect(toastText()).toBe('Copied');
  });

  it('does not report over a newer copy made while the browser was writing it', async () => {
    let finishWrite: () => void = () => undefined;
    const write = vi.fn(() => new Promise<void>((resolve) => (finishWrite = resolve)));
    clipboardWrite(write);
    await hold('#fast', 'Copy as', 'PNG');
    finishCapture?.(new Blob(['x']));
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
    await h.rightClick(h.find('#fast')).click('Copy as', 'CSV');
    finishWrite();
    await h.settle();
    expect(toastText()).toBe('Copied');
  });

  it('keeps the page ready for the second capture when the first one ends', async () => {
    clipboardWrite(() => Promise.resolve());
    await hold('#fast', 'Copy as', 'PNG');
    const finishFirst = finishCapture;
    const started = captures;
    void h.rightClick(h.find('#fast')).click('Copy as', 'PNG');
    await vi.waitFor(() => expect(captures).toBe(started + 1));
    finishFirst?.(new Blob(['x']));
    await h.settle();
    expect(h.find('#fast').className).toContain('mc-force-light');
    finishCapture?.(new Blob(['x']));
    await h.settle();
    expect(h.find('#fast').className).not.toContain('mc-');
    expect(toastText()).toBe('Copied as PNG');
  });

  it('says it worked, or that it failed', async () => {
    clipboardWrite(() => Promise.resolve());
    await hold('#fast', 'Copy as', 'PNG');
    finishCapture?.(new Blob(['x']));
    await h.settle();
    expect(toastText()).toBe('Copied as PNG');

    finishCapture = undefined;
    clipboardWrite(() => Promise.reject(new Error('refused')));
    await hold('#fast', 'Copy as', 'PNG');
    finishCapture?.(new Blob(['x']));
    await h.settle();
    expect(toastText()).toBe('Copy failed');
    // The capture leaves no trace on the page either way.
    expect(h.find('#fast').className).not.toContain('mc-');
  });
});
