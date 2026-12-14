// The PDF webview (src/webview/pdf.ts) against a fake pdf.js and a jsdom body
// that mirrors src/pdfEditor.ts's html(). jsdom has no layout or canvas, and the
// IntersectionObserver is stubbed to never fire, so no page is ever rasterised:
// that is exactly the state "All Text" has to cope with.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const BODY = `
  <div id="pdf-root"></div>
  <div id="mc-menu" hidden></div>
  <div id="mc-toast" hidden></div>`;

let posted: Array<Record<string, unknown>> = [];
let copied: string[] = [];
let textCalls: number[] = [];

const PAGES = 5;
let pageCount = PAGES;
// Set to hold the next document open until the test lets it through.
let gate: Promise<void> | undefined;

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  OPS: {},
  getDocument: () => ({
    destroy: () => Promise.resolve(),
    promise: (gate ?? Promise.resolve()).then(() => ({
      numPages: pageCount,
      getPage: (n: number) =>
        Promise.resolve({
          getViewport: () => ({ width: 100, height: 100 }),
          getTextContent: () => {
            textCalls.push(n);
            return Promise.resolve({ items: [{ str: `text of page ${n}`, hasEOL: false }] });
          },
        }),
    })),
  }),
}));

beforeEach(async () => {
  vi.resetModules();
  posted = [];
  copied = [];
  textCalls = [];
  pageCount = PAGES;
  gate = undefined;
  document.body.innerHTML = BODY;
  document.body.dataset.workerSrc = 'w.js';
  const mine = posted;
  vi.stubGlobal('acquireVsCodeApi', () => ({
    postMessage: (msg: Record<string, unknown>) => mine.push(msg),
    getState: () => undefined,
    setState: vi.fn(),
  }));
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve({ text: () => Promise.resolve('') })),
  );
  vi.stubGlobal(
    'Worker',
    class {
      terminate(): void {}
    },
  );
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  document.execCommand = vi.fn(() => {
    const ev = new Event('copy', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(ev, 'clipboardData', {
      value: { setData: (_t: string, v: string) => copied.push(v) },
    });
    document.dispatchEvent(ev);
    return true;
  });
  await import('../src/webview/pdf');
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.querySelectorAll('.mc-note').forEach((n) => n.remove());
});

const tick = () => new Promise((r) => setTimeout(r, 0));

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await tick();
}

// Every host that writes this page has to put the worker's address on <body>.
// Dropping it is how the LaTeX preview once lost its worker while the PDF
// editor's tests, which set the attribute themselves, stayed green.
it('refuses to start without data-worker-src on the body', async () => {
  delete document.body.dataset.workerSrc;
  await loadDoc();
  expect(fetch).not.toHaveBeenCalled();
  expect(document.getElementById('pdf-root')?.textContent).toContain('data-worker-src');
});

async function loadDoc(comments: unknown[] = []): Promise<void> {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { type: 'load', data: btoa('x'), comments },
      origin: window.origin,
    }),
  );
  await settle();
}

function rightClick(el: Element): void {
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
}

function menuItem(label: string): HTMLElement {
  const items = Array.from(document.querySelectorAll<HTMLElement>('.mc-menu-item'));
  const hit = items.find((i) => i.textContent?.startsWith(label));
  if (!hit) throw new Error(`no menu item ${label}`);
  return hit;
}

describe('PDF All Text', () => {
  it('copies every page even when none has been rendered', async () => {
    await loadDoc();
    rightClick(document.querySelector('.mc-page')!);
    menuItem('Copy as').click();
    menuItem('All Text').click();
    await settle();
    expect(copied).toHaveLength(1);
    for (let n = 1; n <= PAGES; n++) {
      expect(copied[0]).toContain(`text of page ${n}`);
    }
  });
});

describe('LaTeX compile card', () => {
  it('lets a press on its button through instead of starting a pan', async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'texState',
          state: 'unavailable',
          text: 'Compile main.tex?',
          action: 'Compile',
        },
        origin: window.origin,
      }),
    );
    await settle();
    // Each test imports the webview afresh, and earlier imports still listen and
    // build their own card; the newest card is this test's.
    const button = [...document.querySelectorAll<HTMLButtonElement>('.mc-tex-button')].pop()!;
    expect(button.textContent).toBe('Compile');
    // A pan captures the pointer, which moves the click off the button.
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    expect(document.body.classList.contains('mc-grabbing')).toBe(false);
    button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
    button.click();
    expect(posted).toContainEqual({ type: 'texRecompile' });
  });
});

describe('PDF comment draft across a reload', () => {
  it('saves the draft, not the original text, after the document reloads', async () => {
    await loadDoc();
    // Create and save a comment through the real menu and note editor.
    const page = document.querySelector<HTMLElement>('.mc-page')!;
    rightClick(page);
    menuItem('Add Comment Here').click();
    let area = document.querySelector<HTMLTextAreaElement>('.mc-note-text')!;
    area.value = 'original';
    document.querySelector<HTMLElement>('.mc-note-save')!.click();
    const saved = posted.filter((m) => m.type === 'saveComments').pop()!;
    const [c] = saved.comments as Array<{ id: string; page: number; text: string }>;
    expect(c.text).toBe('original');

    // Reopen it from its pin, then type a draft.
    document.querySelector<HTMLElement>(`.mc-pin[data-id="${c.id}"]`)!.click();
    area = document.querySelector<HTMLTextAreaElement>('.mc-note-text')!;
    area.value = 'my draft';

    // A LaTeX recompile reloads the PDF with freshly deserialised comments.
    await loadDoc([{ ...c }]);
    area = document.querySelector<HTMLTextAreaElement>('.mc-note-text')!;
    expect(area.value).toBe('my draft');
    document.querySelector<HTMLElement>('.mc-note-save')!.click();

    const last = posted.filter((m) => m.type === 'saveComments').pop()!;
    expect(last.comments).toEqual([expect.objectContaining({ id: c.id, text: 'my draft' })]);
  });
});

describe('a PDF that changed on disk', () => {
  // What src/pdfEditor.ts sends: `resume` always, `comments` the first time only.
  async function send(extra: Record<string, unknown> = {}): Promise<void> {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'load', data: btoa('x'), resume: null, ...extra },
        origin: window.origin,
      }),
    );
    await settle();
  }
  const pages = () => document.querySelectorAll('.mc-page').length;
  const label = () => document.getElementById('mc-page-label')?.textContent;

  // jsdom has no layout: 100px pages stacked from the top, the reader `top` px down.
  function layOut(top: number): void {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const n = Number((this as HTMLElement).dataset?.page ?? 1);
      const y = (n - 1) * 100 - top;
      return { top: y, bottom: y + 100, left: 0, right: 100, width: 100, height: 100 } as DOMRect;
    });
  }
  afterEach(() => vi.restoreAllMocks());

  it('replaces the pages and keeps the reader on theirs', async () => {
    await send({ comments: [] });
    expect(pages()).toBe(5);
    layOut(250); // half way down page 3
    pageCount = 7;
    await send();
    expect(pages()).toBe(7);
    expect(label()).toBe('3 / 7');
  });

  it('goes to the last page when the reader was past the new end', async () => {
    await send({ comments: [] });
    Element.prototype.scrollIntoView = vi.fn();
    layOut(450);
    pageCount = 2;
    await send();
    expect(label()).toBe('2 / 2');
  });

  it('keeps the comments it has, including one the host has not read', async () => {
    await send({ comments: [{ id: 'a', page: 1, xPct: 0.5, yPct: 0.5, text: 'first' }] });
    rightClick(document.querySelector('.mc-page')!);
    menuItem('Add Comment Here').click();
    document.querySelector<HTMLTextAreaElement>('.mc-note-text')!.value = 'second';
    document.querySelector<HTMLElement>('.mc-note-save')!.click();
    await send();
    rightClick(document.querySelector('.mc-page')!);
    menuItem('Add Comment Here').click();
    document.querySelector<HTMLTextAreaElement>('.mc-note-text')!.value = 'third';
    document.querySelector<HTMLElement>('.mc-note-save')!.click();
    const last = posted.filter((m) => m.type === 'saveComments').pop()!;
    const texts = (last.comments as Array<{ text: string }>).map((c) => c.text);
    expect(texts).toEqual(['first', 'second', 'third']);
  });

  it('shows only the newest when one load overtakes another', async () => {
    let open = (): void => undefined;
    gate = new Promise((resolve) => (open = resolve));
    await send({ comments: [] });
    gate = undefined;
    await send();
    expect(pages()).toBe(5);
    open();
    await settle();
    expect(pages()).toBe(5);
    expect(document.querySelector('.mc-error')).toBeNull();
  });
});
