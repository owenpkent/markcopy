// Two copies at once: only the newest one may write to the clipboard or report.
//
// Most copies wait on something (a picture to decode, Turndown to load, a capture to
// finish). These hold one open, make a newer copy, then let the first one finish.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, type Harness } from '../webview/harness';

let finishCapture: ((blob: Blob | null) => void) | undefined;
vi.mock('html-to-image', () => ({
  toBlob: () =>
    new Promise<Blob | null>((resolve) => {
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

beforeAll(async () => {
  h = await boot();
  // Loaded on the first Markdown copy otherwise, which can outlast settle() and let a
  // test that expects no write pass before the write.
  await Promise.all([import('turndown'), import('turndown-plugin-gfm')]);
  execCommand = document.execCommand;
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
  vi.unstubAllGlobals();
  document.execCommand = execCommand;
  delete (navigator.clipboard as { write?: unknown }).write;
});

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
