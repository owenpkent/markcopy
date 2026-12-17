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
// Set to leave every read of a page's text unanswered, as pdf.js does once the worker
// under it is gone.
let textStalls = false;
// Page sizes where they differ from 100, by page number.
let pageSizes: Record<number, number> = {};
// The canvases pdf.js was asked to paint.
let painted: HTMLCanvasElement[] = [];

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  OPS: {},
  getDocument: () => ({
    destroy: () => Promise.resolve(),
    promise: (gate ?? Promise.resolve()).then(() => ({
      numPages: pageCount,
      getPage: (n: number) =>
        Promise.resolve({
          getViewport: () => ({ width: pageSizes[n] ?? 100, height: pageSizes[n] ?? 100 }),
          render: ({ canvas }: { canvas: HTMLCanvasElement }) => {
            painted.push(canvas);
            return { promise: Promise.resolve(), cancel: () => undefined };
          },
          getTextContent: () => {
            textCalls.push(n);
            if (textStalls) return new Promise(() => undefined);
            return Promise.resolve({ items: [{ str: `text of page ${n}`, hasEOL: false }] });
          },
        }),
    })),
  }),
}));

// Each test imports the webview afresh, and a copy left running from an earlier test
// answers the same messages and writes to the same toolbar: its 120 ms zoom timer once
// changed the page number under the next test. So what a copy adds is recorded and undone.
let undo: Array<() => void> = [];
function recordWhatTheWebviewAdds(): void {
  for (const target of [window, document]) {
    const add = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(
      (type: string, listener: unknown, options?: unknown) => {
        add(type, listener as EventListener, options as AddEventListenerOptions);
        undo.push(() =>
          target.removeEventListener(
            type,
            listener as EventListener,
            options as EventListenerOptions,
          ),
        );
      },
    );
  }
  let live = true;
  const pending = new Map<unknown, () => void>();
  const { setTimeout: later, clearTimeout: cancel, requestAnimationFrame: nextFrame } = window;
  vi.stubGlobal('setTimeout', (callback: () => void, ms?: number) => {
    const run = (): void => {
      pending.delete(id);
      callback();
    };
    const id = later(run, ms);
    pending.set(id, run);
    return id;
  });
  vi.stubGlobal('clearTimeout', (id: number) => {
    pending.delete(id);
    cancel(id);
  });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    nextFrame((time) => live && callback(time)),
  );
  // Timers are run early, not dropped: jsdom's animation frames are on one of them, and
  // none would come again.
  undo.push(() => {
    live = false;
    for (const [id, run] of pending) {
      cancel(id as number);
      run();
    }
  });
}

beforeEach(async () => {
  vi.resetModules();
  recordWhatTheWebviewAdds();
  posted = [];
  copied = [];
  textCalls = [];
  pageCount = PAGES;
  gate = undefined;
  textStalls = false;
  pageSizes = {};
  painted = [];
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
  undo.forEach((step) => step());
  undo = [];
  vi.restoreAllMocks();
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
    // One card: a copy of the webview left over from an earlier test would add its own.
    const buttons = document.querySelectorAll<HTMLButtonElement>('.mc-tex-button');
    expect(buttons).toHaveLength(1);
    const button = buttons[0];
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

  // jsdom has no layout, so this is one: square pages of 100px (or what pageSizes says)
  // times the zoom, stacked from the top and moved by a scroll offset that is kept
  // within the pages there are.
  // A page no longer in the document has no size, as in a browser.
  let offset = { top: 0, left: 0 };
  const view = () => document.scrollingElement ?? document.documentElement;
  const laidOut = () => Array.from(document.querySelectorAll<HTMLElement>('.mc-page'));
  const sizeOf = (el: HTMLElement) => parseFloat(el.style.width) || 0;
  function scrollTo(top: number, left = 0): void {
    view().scrollTop = top;
    view().scrollLeft = left;
  }
  let emptied: MutationObserver;
  beforeEach(() => {
    offset = { top: 0, left: 0 };
    // As soon as the pages go, not only when something next asks for the offset.
    emptied = new MutationObserver(() => {
      if (!laidOut().length) offset = { top: 0, left: 0 };
    });
    emptied.observe(document.getElementById('pdf-root')!, { childList: true });
    // An emptied page cannot stay scrolled: the browser moves it back to the top.
    const clamp = (value: number) => (laidOut().length ? Math.max(0, value) : 0);
    for (const axis of ['Top', 'Left'] as const) {
      const key = axis.toLowerCase() as 'top' | 'left';
      Object.defineProperty(view(), `scroll${axis}`, {
        configurable: true,
        get: () => (offset[key] = clamp(offset[key])),
        set: (value: number) => (offset[key] = clamp(value)),
      });
    }
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const el = this as HTMLElement;
      const size = el.isConnected && el.classList.contains('mc-page') ? sizeOf(el) : 0;
      const above = size ? laidOut().slice(0, Number(el.dataset.page) - 1) : [];
      const top = size ? above.reduce((sum, p) => sum + sizeOf(p), 0) - view().scrollTop : 0;
      const left = size ? -view().scrollLeft : 0;
      return {
        top,
        left,
        bottom: top + size,
        right: left + size,
        width: size,
        height: size,
      } as DOMRect;
    });
    Element.prototype.scrollIntoView = function (this: Element) {
      view().scrollTop += this.getBoundingClientRect().top;
    };
  });
  afterEach(() => {
    emptied.disconnect();
    vi.restoreAllMocks();
    Reflect.deleteProperty(view(), 'scrollTop');
    Reflect.deleteProperty(view(), 'scrollLeft');
  });
  const savedPositions = () => posted.filter((msg) => msg.type === 'savePosition');
  const fail = (): void =>
    void window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'loadError', message: 'locked' },
        origin: window.origin,
      }),
    );

  it('replaces the pages and keeps the exact spot and zoom', async () => {
    await send({ comments: [], resume: { page: 1, y: 0, zoom: 2, fitWidth: false } });
    expect(pages()).toBe(5);
    scrollTo(450, 60); // a quarter of the way down page 3, scrolled right
    pageCount = 7;
    await send();
    expect(pages()).toBe(7);
    expect(sizeOf(laidOut()[0])).toBe(200);
    expect(view().scrollTop).toBe(450);
    expect(view().scrollLeft).toBe(60);
  });

  it('names the same page in the toolbar, the one at mid-view', async () => {
    await send({ comments: [] });
    const half = window.innerHeight / 2;
    scrollTo(420 - half); // page 5 is at mid-view and an earlier one at the top
    window.dispatchEvent(new Event('scroll'));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const before = label();
    expect(before).toBe('5 / 5');
    await send();
    expect(label()).toBe(before);
  });

  it('keeps fit width on the page at mid-view when the one at the top is wider', async () => {
    pageSizes = { 1: 800, 2: 400 };
    Object.defineProperty(view(), 'clientWidth', { configurable: true, value: 432 });
    try {
      await send({ comments: [] });
      scrollTo(790); // the last of page 1 at the top, page 2 at mid-view
      window.dispatchEvent(new Event('scroll'));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      document.getElementById('mc-fit-width')!.click();
      expect([label(), sizeOf(laidOut()[1])]).toEqual(['2 / 5', 400]);
      await send();
      expect([label(), sizeOf(laidOut()[1])]).toEqual(['2 / 5', 400]);
      expect(view().scrollTop).toBe(790);
    } finally {
      Reflect.deleteProperty(view(), 'clientWidth');
    }
  });

  it('is not thrown off by a wheel tick while the pages are rebuilt', async () => {
    await send({ comments: [] });
    scrollTo(250);
    let open = (): void => undefined;
    gate = new Promise((resolve) => (open = resolve));
    await send();
    window.dispatchEvent(new Event('wheel'));
    open();
    await settle();
    expect(view().scrollTop).toBe(250);
  });

  it('resumes where the reader was after a read that failed', async () => {
    await send({ comments: [] });
    scrollTo(150);
    fail();
    expect(document.querySelector('.mc-error')).not.toBeNull();
    // The document behind the message is gone too, so nothing can be copied from it.
    rightClick(document.querySelector('.mc-error')!);
    menuItem('Copy as').click();
    menuItem('All Text').click();
    await settle();
    expect(copied).toEqual([]);
    const last = savedPositions().pop();
    expect(last).toMatchObject({ page: 2, y: 0.5 });
    // Nothing is left to scroll: the message must not be reported as a place.
    const count = savedPositions().length;
    window.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('pagehide'));
    expect(savedPositions()).toHaveLength(count);
    const { page, y, zoom, fitWidth } = last as Record<string, unknown>;
    await send({ resume: { page, y, zoom, fitWidth } });
    expect(view().scrollTop).toBe(150);
  });

  // Holds the next document open and returns what lets it through.
  function hold(): () => Promise<void> {
    let open = (): void => undefined;
    gate = new Promise((resolve) => (open = resolve));
    return async () => {
      open();
      await settle();
    };
  }
  // What the host resends as the place to resume: the last one it was told.
  const resume = () => {
    const { page, y, zoom, fitWidth } = savedPositions().pop() as Record<string, unknown>;
    return { page, y, zoom, fitWidth };
  };

  it('is not thrown off by a wheel tick while it recovers from a failed read', async () => {
    await send({ comments: [] });
    scrollTo(150, 20);
    fail();
    const open = hold();
    await send({ resume: resume() });
    window.dispatchEvent(new Event('wheel'));
    await open();
    expect(view().scrollTop).toBe(150);
    expect(view().scrollLeft).toBe(20);
  });

  it('is not thrown off by a wheel tick when a second reload overtakes the first', async () => {
    await send({ comments: [] });
    scrollTo(150);
    const open = hold();
    await send();
    await send({ resume: resume() });
    window.dispatchEvent(new Event('wheel'));
    await open();
    expect(view().scrollTop).toBe(150);
  });

  it('keeps a zoom chosen while it recovers from a failed read', async () => {
    await send({ comments: [] });
    scrollTo(150);
    fail();
    const open = hold();
    await send({ resume: resume() });
    document.querySelector<HTMLElement>('#mc-toolbar [data-act="in"]')!.click();
    await open();
    const size = sizeOf(laidOut()[0]);
    expect(size).toBeGreaterThan(100);
    expect(view().scrollTop).toBeCloseTo(1.5 * size);
  });

  it('shows only the message when a read fails while a reload is still opening', async () => {
    await send({ comments: [] });
    scrollTo(150);
    const open = hold();
    await send();
    fail();
    await open();
    expect(document.querySelector('.mc-error')).not.toBeNull();
    expect(pages()).toBe(0);
    await send({ resume: resume() });
    expect(document.querySelector('.mc-error')).toBeNull();
    expect(view().scrollTop).toBe(150);
  });

  it.each(['All Text', 'Page 1 Text'])('says so when a reload cuts %s short', async (item) => {
    await send({ comments: [] });
    rightClick(laidOut()[0]);
    menuItem('Copy as').click();
    textStalls = true;
    menuItem(item).click();
    await settle();
    textStalls = false;
    await send();
    expect(copied).toEqual([]);
    expect(document.getElementById('mc-toast')!.textContent).toContain('Copy it again');
    // Said once, and the next copy works.
    rightClick(laidOut()[0]);
    menuItem('Copy as').click();
    menuItem(item).click();
    await settle();
    expect(copied).toHaveLength(1);
    await send();
    expect(document.getElementById('mc-toast')!.textContent).toBe('Loaded 5 pages');
  });

  it('tells the host when it could not show the document, and only then', async () => {
    const failures = () => posted.filter((msg) => msg.type === 'loadFailed').length;
    await send({ comments: [] });
    expect(failures()).toBe(0);
    // Not just once: the pages of earlier tests still listen, and ask for it too.
    const script = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockRejectedValue(new Error('offline'));
    await send();
    vi.mocked(fetch).mockImplementation(script);
    expect(document.querySelector('.mc-error')!.textContent).toContain('offline');
    expect(failures()).toBe(1);
    await send();
    expect(pages()).toBe(5);
    expect(failures()).toBe(1);
  });

  it('says a copy was cut short even when the new document does not open', async () => {
    const said = () => document.getElementById('mc-toast')!.textContent;
    await send({ comments: [] });
    rightClick(laidOut()[0]);
    menuItem('Copy as').click();
    textStalls = true;
    menuItem('All Text').click();
    await settle();
    gate = Promise.reject(new Error('not a PDF'));
    await send();
    expect(document.querySelector('.mc-error')!.textContent).toContain('not a PDF');
    expect(said()).toContain('Copy it again');
    gate = undefined;
    await send();
    expect(said()).toBe('Loaded 5 pages');
    expect(copied).toEqual([]);
  });

  it('starts at the top after a failed read of a document left there', async () => {
    await send({ comments: [] });
    fail();
    await send();
    expect(view().scrollTop).toBe(0);
    expect(label()).toBe('1 / 5');
  });

  it.each(['save', 'delete'])('can %s a note whose page is gone', async (action) => {
    await send({ comments: [] });
    rightClick(laidOut()[4]);
    menuItem('Add Comment Here').click();
    document.querySelector<HTMLTextAreaElement>('.mc-note-text')!.value = 'on page 5';
    pageCount = 2;
    await send();
    document.querySelector<HTMLElement>(`.mc-note-${action}`)!.click();
    await settle();
    expect(document.querySelector('.mc-error')).toBeNull();
    expect(document.querySelector('.mc-note')).toBeNull();
    expect(pages()).toBe(2);
    const last = posted.filter((msg) => msg.type === 'saveComments').pop()!;
    expect(last.comments).toHaveLength(action === 'save' ? 1 : 0);
  });

  describe('with the menu open', () => {
    function rightClickAt(el: Element, x: number, y: number): void {
      el.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }),
      );
    }

    it('puts a comment where the reader right-clicked', async () => {
      await send({ comments: [] });
      rightClickAt(laidOut()[1], 25, 140);
      const item = menuItem('Add Comment Here');
      await send();
      item.click();
      document.querySelector<HTMLTextAreaElement>('.mc-note-text')!.value = 'here';
      document.querySelector<HTMLElement>('.mc-note-save')!.click();
      const last = posted.filter((msg) => msg.type === 'saveComments').pop()!;
      expect(last.comments).toEqual([
        expect.objectContaining({ page: 2, xPct: 0.25, yPct: 0.4, text: 'here' }),
      ]);
    });

    it('copies the new page, not an empty canvas, when it is not painted yet', async () => {
      const copiedCanvases: HTMLCanvasElement[] = [];
      HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as never;
      HTMLCanvasElement.prototype.toBlob = function (this: HTMLCanvasElement, done) {
        copiedCanvases.push(this);
        done(new Blob(['x']));
      };
      vi.stubGlobal('ClipboardItem', class {});
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { write: () => Promise.resolve() },
      });
      try {
        await send({ comments: [] });
        rightClickAt(laidOut()[1], 25, 140);
        const png = menuItem('Copy Page 2 as PNG');
        await send();
        png.click();
        await settle();
        expect(document.getElementById('mc-toast')!.textContent).toBe('Copied page as PNG');
        expect(copiedCanvases).toHaveLength(1);
        expect(painted).toContain(copiedCanvases[0]);
      } finally {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    });

    it('does nothing harmful for a page that is gone', async () => {
      await send({ comments: [] });
      rightClickAt(laidOut()[4], 25, 440);
      const add = menuItem('Add Comment Here');
      menuItem('Copy as').click();
      const text = menuItem('Page 5 Text');
      pageCount = 2;
      await send();
      add.click();
      text.click();
      await settle();
      expect(document.querySelector('.mc-note')).toBeNull();
      expect(document.querySelector('.mc-error')).toBeNull();
      expect(copied).toEqual([]);
    });
  });

  it('goes to the last page when the reader was past the new end', async () => {
    await send({ comments: [] });
    scrollTo(450);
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
