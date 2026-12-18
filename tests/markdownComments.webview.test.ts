// Markdown comments in the preview, driven through the real webview bundle
// (src/webview/main.ts) in jsdom: the context menu item, the message it posts, the
// panel, the highlights and the rows for a comment the host sent back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMarkdownIt } from '../src/render';
import { isolatePageScripts } from './webview/pageScripts';

const diagram = vi.hoisted(() => ({
  release: undefined as undefined | (() => void),
}));
vi.mock('mermaid', () => ({
  default: {
    initialize: () => undefined,
    mermaidAPI: { updateSiteConfig: () => undefined },
    render: () =>
      new Promise((resolve) => {
        diagram.release = () => resolve({ svg: '<svg></svg>' });
      }),
  },
}));

let posted: Array<Record<string, unknown>> = [];
let highlightSets: Record<string, Range[]> = {};
const tick = () => new Promise((r) => setTimeout(r, 0));

const HTML =
  '<h1 data-source-line="0" data-source-end="1">Title</h1>' +
  '<p data-source-line="2" data-source-end="4">The quick brown fox jumps over the lazy dog.</p>' +
  '<p data-source-line="5" data-source-end="6">Second paragraph <span data-mc-ignore>chrome</span> ends here.</p>' +
  '<div>Loose text outside any block.</div>';

function host(data: Record<string, unknown>): void {
  window.dispatchEvent(new MessageEvent('message', { origin: window.origin, data }));
}

async function render(extra: Record<string, unknown> = {}, html = HTML): Promise<void> {
  host({
    type: 'render',
    kind: 'markdown',
    html,
    source: 'x',
    docKey: 'file:///a.md',
    docVersion: 1,
    syncScroll: false,
    theme: 'auto',
    styleProfile: 'github',
    mermaidConfig: {},
    math: false,
    comments: true,
    ...extra,
  });
  for (let i = 0; i < 6; i++) await tick();
}

type Listener = [EventTarget, string, EventListenerOrEventListenerObject, unknown];
let listeners: Listener[] = [];
const realWindowAdd = window.addEventListener.bind(window);
const realDocumentAdd = document.addEventListener.bind(document);

isolatePageScripts();

afterEach(() => {
  for (const [target, type, fn, opts] of listeners) {
    target.removeEventListener(type, fn, opts as boolean);
  }
  listeners = [];
  window.getSelection()?.removeAllRanges();
  document.querySelectorAll('.mc-cm').forEach((n) => n.remove());
  document.body.className = '';
});

beforeEach(async () => {
  window.addEventListener = ((type: string, fn: never, opts?: never) => {
    listeners.push([window, type, fn, opts]);
    realWindowAdd(type, fn, opts);
  }) as typeof window.addEventListener;
  document.addEventListener = ((type: string, fn: never, opts?: never) => {
    listeners.push([document, type, fn, opts]);
    realDocumentAdd(type, fn, opts);
  }) as typeof document.addEventListener;
  posted = [];
  highlightSets = {};
  document.body.innerHTML =
    '<div id="content" class="markdown-body"></div>' +
    '<div id="mc-menu" class="mc-menu" role="menu" hidden></div>' +
    '<div id="mc-toast" class="mc-toast" hidden></div>';
  vi.stubGlobal('acquireVsCodeApi', () => ({
    postMessage: (m: Record<string, unknown>) => posted.push(m),
    getState: () => undefined,
    setState: () => undefined,
  }));
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  Element.prototype.scrollIntoView = vi.fn();
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  // The Custom Highlight API, which jsdom lacks: record what is registered.
  vi.stubGlobal('Highlight', function (this: { ranges: Range[] }, ...r: Range[]) {
    this.ranges = r;
  });
  (globalThis as unknown as { CSS: unknown }).CSS = {
    highlights: {
      set: (name: string, h: { ranges: Range[] }) => (highlightSets[name] = h.ranges),
      delete: (name: string) => delete highlightSets[name],
    },
  };
  vi.resetModules();
  await import('../src/webview/main');
});

const para = (n: number) => document.querySelectorAll('#content p')[n];

function select(from: Node, a: number, to: Node, b: number): void {
  window.getSelection()!.setBaseAndExtent(from, a, to, b);
}

function menuLabels(target: Element = para(0)): string[] {
  target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  return Array.from(document.querySelectorAll('#mc-menu [role^="menuitem"]')).map(
    (el) => el.textContent ?? '',
  );
}

function clickMenu(label: string): void {
  const row = Array.from(
    document.querySelectorAll<HTMLElement>('#mc-menu [role^="menuitem"]'),
  ).find((el) => el.textContent === label);
  row!.click();
}

const state = (notes: unknown[], extra: Record<string, unknown> = {}) => ({
  type: 'review',
  docKey: 'file:///a.md',
  sidecar: 'a.md.review.yaml',
  notes,
  readOnly: null,
  restorable: null,
  added: null,
  ...extra,
});

const note = (id: string, exact: string, text = 'a note', extra: Record<string, unknown> = {}) => ({
  id,
  text,
  kind: 'note',
  done: false,
  created: '2026-01-02T03:04:05',
  quote: { exact },
  ...extra,
});

describe('a multi-line selection in a fenced code block', () => {
  it('keeps the indentation in the saved quote, and the comment anchors on the page', async () => {
    const source = 'Intro\n\n```py\nif enabled:\n    save()\n```\n';
    await render({ source }, createMarkdownIt().render(source));
    host(state([]));
    const code = document.querySelector('pre code')!;
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
    const first = nodes.find((n) => /if/.test(n.data))!;
    const last = nodes.filter((n) => /save/.test(n.data)).pop()!;
    select(first, first.data.indexOf('if'), last, last.data.indexOf('save()') + 'save()'.length);
    menuLabels(code as Element);
    clickMenu('Add Comment');
    const field = document.querySelector('.mc-cm textarea') as HTMLTextAreaElement;
    field.value = 'Guard this';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const add = posted.find((m) => m.type === 'reviewAdd') as { quote: { exact: string } };
    expect(add.quote.exact).toBe('if enabled:\n    save()');
    // The host saved it as sent: the card is placed (not under "Text not found") and coloured.
    host(state([note('n1', add.quote.exact, 'Guard this', { quote: add.quote, lines: [4, 6] })]));
    expect(document.querySelector('.mc-cm-lost')).toBeNull();
    expect(highlightSets['mc-comments'].map((r) => r.toString())).toEqual([
      'if enabled:\n    save()',
    ]);
  });
});

describe('a <details> that is opened or closed without a render', () => {
  it('reads the text again, so a folded answer never lands in the next quote', async () => {
    const html =
      '<details open data-source-line="0" data-source-end="2"><summary>Question</summary>' +
      '<p>FOLDEDANSWER text</p></details>' +
      '<p data-source-line="3" data-source-end="4">After the details block.</p>';
    await render({}, html);
    host(state([]));
    const after = () => document.querySelectorAll('#content > p')[0].firstChild as Text;
    // The index is built while it is open.
    select(after(), 6, after(), 9);
    expect(menuLabels(after().parentElement!)).toContain('Add Comment');
    window.getSelection()!.removeAllRanges();
    // The reader folds it: no render, only the event (which does not bubble).
    const details = document.querySelector('details')!;
    details.removeAttribute('open');
    details.dispatchEvent(new Event('toggle'));
    select(after(), 6, after(), 9);
    menuLabels(after().parentElement!);
    clickMenu('Add Comment');
    const field = document.querySelector('.mc-cm textarea') as HTMLTextAreaElement;
    field.value = 'Note';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const add = posted.find((m) => m.type === 'reviewAdd') as {
      quote: { exact: string; prefix?: string };
    };
    expect(add.quote.exact).toBe('the');
    expect(add.quote.prefix ?? '').not.toContain('FOLDED');
    expect(add.quote.prefix).toBe('Question\nAfter ');
  });
});

describe('switching documents', () => {
  it("clears the old document's cards at once, and a Delete cannot reach the new one", async () => {
    await render({ docKey: 'file:///a.md' });
    host(state([note('n1', 'Title', 'A one')], { docKey: 'file:///a.md' }));
    (document.querySelector('.mc-cm-card') as HTMLElement).click();
    expect(document.querySelector('.mc-cm-delete')).not.toBeNull();
    const del = document.querySelector('.mc-cm-delete') as HTMLElement;
    // Document B draws (its comments are still being read): A's panel is gone.
    await render({ docKey: 'file:///b.md' });
    expect(document.querySelector('.mc-cm-card')).toBeNull();
    expect(document.querySelector('.mc-cm-delete')).toBeNull();
    expect(document.querySelector('.mc-cm-edit')).toBeNull();
    expect(document.querySelector('.mc-cm')?.hasAttribute('hidden') ?? true).toBe(true);
    // Even the old button, held from before, can only name document A (the host drops it).
    del.click();
    expect(posted.filter((m) => m.type === 'reviewDelete')).toEqual([
      { type: 'reviewDelete', docKey: 'file:///a.md', id: 'n1' },
    ]);
    posted = posted.filter((m) => m.type !== 'reviewDelete');
    // The delayed read for B arrives with its own n1: only now are there actions.
    host(state([note('n1', 'Title', 'B one')], { docKey: 'file:///b.md' }));
    expect(document.querySelector('.mc-cm-text')!.textContent).toBe('B one');
    (document.querySelector('.mc-cm-card') as HTMLElement).click();
    (document.querySelector('.mc-cm-delete') as HTMLElement).click();
    expect(posted.filter((m) => m.type === 'reviewDelete')).toEqual([
      { type: 'reviewDelete', docKey: 'file:///b.md', id: 'n1' },
    ]);
  });

  it('drops a draft and an open editor with the document', async () => {
    await render({ docKey: 'file:///a.md' });
    host(state([note('n1', 'Title')], { docKey: 'file:///a.md' }));
    (document.querySelector('.mc-cm-card') as HTMLElement).click();
    Array.from(document.querySelectorAll<HTMLElement>('.mc-cm-btn'))
      .find((b) => b.textContent === 'Edit')!
      .click();
    expect(document.querySelector('.mc-cm-edit')).not.toBeNull();
    await render({ docKey: 'file:///b.md' });
    host(state([note('n1', 'Title')], { docKey: 'file:///b.md' }));
    expect(document.querySelector('.mc-cm-edit')).toBeNull();
    expect(document.querySelector('.mc-cm-card--selected')).toBeNull();
  });
});

describe('a render that is superseded', () => {
  it('does not start comments for its document when a newer render finished first', async () => {
    const a = host;
    a({
      type: 'render',
      kind: 'markdown',
      html: '<p data-source-line="0" data-source-end="1">Doc A</p><pre class="mermaid-src">graph TD</pre>',
      source: 'x',
      docKey: 'file:///a.md',
      docVersion: 1,
      syncScroll: false,
      theme: 'auto',
      styleProfile: 'github',
      mermaidConfig: {},
      math: false,
      comments: true,
    });
    for (let i = 0; i < 20 && !diagram.release; i++) await tick();
    expect(diagram.release).toBeDefined();
    // Document B draws completely while A's diagram is still drawing.
    await render({ docKey: 'file:///b.md' }, HTML);
    host(state([note('n1', 'Title')], { docKey: 'file:///b.md' }));
    expect(document.querySelector('.mc-cm-card')).not.toBeNull();
    const readies = () => posted.filter((m) => m.type === 'reviewReady').map((m) => m.docKey);
    expect(readies()).toEqual(['file:///b.md']);
    // A's diagram finishes late: it must not reset the panel or announce A.
    diagram.release!();
    for (let i = 0; i < 10; i++) await tick();
    expect(readies()).toEqual(['file:///b.md']);
    expect(document.querySelector('.mc-cm-card')).not.toBeNull();
    expect(document.querySelector('#content')!.textContent).toContain('Title');
  });
});

describe('Add Comment in a fenced code block', () => {
  it('is offered inside a top-level fence rendered by the real renderer, with its lines', async () => {
    const source = 'Intro text\n\n```ts\nconst answer = 42;\nconst more = 1;\n```\n\nOutro\n';
    const html = createMarkdownIt().render(source);
    await render({ source }, html);
    host(state([]));
    const code = document.querySelector('pre code')!;
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let node: Node | null = walker.nextNode();
    while (node && !/answer/.test(node.textContent ?? '')) {
      node = walker.nextNode();
    }
    if (!node) throw new Error('no text node');
    const at = (node.textContent ?? '').indexOf('answer');
    select(node, at, node, at + 'answer'.length);
    expect(menuLabels(code as Element)).toContain('Add Comment');
    clickMenu('Add Comment');
    const field = document.querySelector('.mc-cm textarea') as HTMLTextAreaElement;
    field.value = 'Name this better';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const add = posted.find((m) => m.type === 'reviewAdd') as {
      quote: { exact: string };
      lines: number[];
    };
    expect(add.quote.exact).toBe('answer');
    expect(add.lines).toEqual([3, 6]);
  });
});

describe('Add Comment in the Markdown preview', () => {
  it('tells the host a Markdown document was drawn, once per document', async () => {
    await render();
    expect(posted.filter((m) => m.type === 'reviewReady')).toEqual([
      { type: 'reviewReady', docKey: 'file:///a.md' },
    ]);
    await render();
    expect(posted.filter((m) => m.type === 'reviewReady')).toHaveLength(1);
    await render({ docKey: 'file:///b.md' });
    expect(posted.filter((m) => m.type === 'reviewReady')).toHaveLength(2);
  });

  it('offers nothing when the host says the document cannot have comments, or for a CSV', async () => {
    await render({ comments: false });
    expect(posted.some((m) => m.type === 'reviewReady')).toBe(false);
    select(para(0).firstChild!, 4, para(0).firstChild!, 9);
    expect(menuLabels()).not.toContain('Add Comment');
    expect(menuLabels()).not.toContain('Show Comments');
    await render({ kind: 'csv', docKey: 'file:///c.csv' });
    expect(posted.some((m) => m.type === 'reviewReady')).toBe(false);
  });

  it('shows Add Comment for a selection inside the document, and Show Comments to open the panel', async () => {
    await render();
    select(para(0).firstChild!, 4, para(0).firstChild!, 9);
    const labels = menuLabels();
    expect(labels).toContain('Add Comment');
    expect(labels).toContain('Show Comments');
  });

  it('hides it with nothing selected, outside a block, in viewer chrome, or across them', async () => {
    await render();
    expect(menuLabels()).not.toContain('Add Comment');
    const loose = document.querySelector('#content > div')!.firstChild!;
    select(loose, 0, loose, 5);
    expect(menuLabels(loose.parentElement!)).not.toContain('Add Comment');
    const chrome = para(1).querySelector('[data-mc-ignore]')!.firstChild!;
    select(chrome, 0, chrome, 3);
    expect(menuLabels()).not.toContain('Add Comment');
    // One end in a block, the other outside every block.
    select(para(0).firstChild!, 4, loose, 5);
    expect(menuLabels()).not.toContain('Add Comment');
  });

  it('opens the panel with a focused draft, and sends the quote, context and 1-based lines on Enter', async () => {
    await render();
    select(para(0).firstChild!, 4, para(0).firstChild!, 15);
    menuLabels();
    clickMenu('Add Comment');
    const panel = document.querySelector<HTMLElement>('.mc-cm')!;
    expect(panel.hidden).toBe(false);
    expect(document.body.classList.contains('mc-cm-open')).toBe(true);
    const field = panel.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(document.activeElement).toBe(field);
    expect(panel.querySelector('.mc-cm-draftquote')!.textContent).toBe('“quick brown”');
    field.value = 'Use a different animal';
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    const add = posted.find((m) => m.type === 'reviewAdd')!;
    expect(add).toEqual({
      type: 'reviewAdd',
      docKey: 'file:///a.md',
      text: 'Use a different animal',
      quote: {
        exact: 'quick brown',
        prefix: 'Title\nThe ',
        suffix: ' fox jumps over the lazy dog.\nSe',
      },
      lines: [3, 4],
    });
  });

  it('cancels a draft with Escape, and gives it back when the host could not save it', async () => {
    await render();
    select(para(0).firstChild!, 4, para(0).firstChild!, 9);
    menuLabels();
    clickMenu('Add Comment');
    const field = document.querySelector<HTMLTextAreaElement>('.mc-cm textarea')!;
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.querySelector<HTMLElement>('.mc-cm-composer')!.hidden).toBe(true);
    expect(posted.some((m) => m.type === 'reviewAdd')).toBe(false);

    select(para(0).firstChild!, 4, para(0).firstChild!, 9);
    menuLabels();
    clickMenu('Add Comment');
    field.value = 'keep me';
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    expect(field.value).toBe('');
    host({ type: 'reviewError', message: 'Could not save', failed: 'add' });
    expect(field.value).toBe('keep me');
    expect(document.querySelector<HTMLElement>('.mc-cm-composer')!.hidden).toBe(false);
  });
});

describe('the comments panel and highlights', () => {
  it('opens for a sidecar with comments, in document order, with the lost ones last', async () => {
    await render();
    host(
      state([
        note('n1', 'no longer here', 'gone'),
        note('n2', 'lazy dog', 'second', { lines: [3, 4], author: 'Dana', done: true }),
        note('n3', 'Title', 'first'),
      ]),
    );
    const panel = document.querySelector<HTMLElement>('.mc-cm')!;
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector('.mc-cm-count')!.textContent).toBe('3 comments');
    const ids = Array.from(panel.querySelectorAll('.mc-cm-card')).map((c) =>
      c.getAttribute('data-id'),
    );
    expect(ids).toEqual(['n3', 'n2', 'n1']);
    expect(panel.querySelector('.mc-cm-lost')!.textContent).toBe('Text not found');
    const second = panel.querySelectorAll('.mc-cm-card')[1];
    expect(second.textContent).toContain('Dana');
    expect(second.textContent).toContain('Done');
    expect(second.textContent).toContain('lines 3-4');
    expect(second.textContent).toContain('second');
    // The lost one keeps its data on screen.
    expect(panel.querySelectorAll('.mc-cm-card')[2].textContent).toContain('no longer here');
  });

  it('puts note text in the panel as text, never as markup', async () => {
    await render();
    host(state([note('n1', 'Title', '<img src=x onerror=alert(1)><b>bold</b>')]));
    const card = document.querySelector('.mc-cm-card')!;
    expect(card.querySelector('img, b')).toBeNull();
    expect(card.textContent).toContain('<img src=x onerror=alert(1)><b>bold</b>');
  });

  it('highlights every found comment and the selected one apart, without touching the page', async () => {
    await render();
    const before = document.getElementById('content')!.innerHTML;
    host(state([note('n1', 'quick brown'), note('n2', 'lazy dog'), note('n3', 'vanished')]));
    expect(highlightSets['mc-comments'].map((r) => r.toString())).toEqual([
      'quick brown',
      'lazy dog',
    ]);
    expect(highlightSets['mc-comment-active']).toBeUndefined();
    expect(document.getElementById('content')!.innerHTML).toBe(before);
    (document.querySelectorAll('.mc-cm-card')[1] as HTMLElement).click();
    expect(highlightSets['mc-comment-active'].map((r) => r.toString())).toEqual(['lazy dog']);
    expect(highlightSets['mc-comments'].map((r) => r.toString())).toEqual(['quick brown']);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('keeps working without the highlight API', async () => {
    delete (globalThis as { CSS?: unknown }).CSS;
    vi.stubGlobal('Highlight', undefined);
    await render();
    host(state([note('n1', 'quick brown')]));
    expect(document.querySelectorAll('.mc-cm-card')).toHaveLength(1);
  });

  it('highlights again after the document is redrawn', async () => {
    await render();
    host(state([note('n1', 'quick brown')]));
    await render({}, HTML.replace('quick brown', 'quick  brown'));
    expect(highlightSets['mc-comments'].map((r) => r.toString())).toEqual(['quick  brown']);
    await render({}, HTML.replace('quick brown fox', 'slow red fox'));
    expect(highlightSets['mc-comments']).toBeUndefined();
    expect(document.querySelector('.mc-cm-lost')).not.toBeNull();
  });

  it('selects a comment when its text is clicked', async () => {
    await render();
    host(state([note('n1', 'quick brown'), note('n2', 'lazy dog')]));
    const text = para(0).firstChild!;
    (document as unknown as Record<string, unknown>).caretPositionFromPoint = () => ({
      offsetNode: text,
      offset: 'The quick brown fox jumps over the '.length + 2,
    });
    para(0).dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 1, clientY: 1 }));
    expect(document.querySelector('.mc-cm-card--selected')!.getAttribute('data-id')).toBe('n2');
    expect(highlightSets['mc-comment-active'].map((r) => r.toString())).toEqual(['lazy dog']);
  });

  it('deletes and restores through the host, and shows read-only files without editing', async () => {
    await render();
    host(state([note('n1', 'Title')], { restorable: 'n9' }));
    (document.querySelector('.mc-cm-card') as HTMLElement).click();
    (document.querySelector('.mc-cm-delete') as HTMLElement).click();
    expect(posted.find((m) => m.type === 'reviewDelete')).toEqual({
      type: 'reviewDelete',
      docKey: 'file:///a.md',
      id: 'n1',
    });
    const restore = Array.from(document.querySelectorAll<HTMLElement>('.mc-cm-btn')).find((b) =>
      /^Restore n9/.test(b.textContent ?? ''),
    )!;
    restore.click();
    expect(posted.some((m) => m.type === 'reviewRestore')).toBe(true);
    host(state([note('n1', 'Title')], { readOnly: 'Unknown field "x"' }));
    expect(document.querySelector('.mc-cm-banner')!.textContent).toContain('Read-only');
    expect(document.querySelector('.mc-cm-delete')).toBeNull();
    select(para(0).firstChild!, 4, para(0).firstChild!, 9);
    expect(menuLabels()).not.toContain('Add Comment');
  });

  it('marks a comment done and open again from the selected card', async () => {
    await render();
    host(state([note('n1', 'Title'), note('n2', 'lazy dog', 'b', { done: true })]));
    expect(document.querySelector('.mc-cm-donebox')).toBeNull();
    (document.querySelector('.mc-cm-card[data-id="n1"]') as HTMLElement).click();
    const box = document.querySelector('.mc-cm-donebox input') as HTMLInputElement;
    expect(box.checked).toBe(false);
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    expect(posted.filter((m) => m.type === 'reviewUpdate')).toEqual([
      { type: 'reviewUpdate', docKey: 'file:///a.md', id: 'n1', done: true },
    ]);
    (document.querySelector('.mc-cm-card[data-id="n2"]') as HTMLElement).click();
    const done = document.querySelector('.mc-cm-donebox input') as HTMLInputElement;
    expect(done.checked).toBe(true);
    done.checked = false;
    done.dispatchEvent(new Event('change', { bubbles: true }));
    expect(posted.at(-1)).toEqual({
      type: 'reviewUpdate',
      docKey: 'file:///a.md',
      id: 'n2',
      done: false,
    });
  });

  it('edits the text in place: Enter saves, Escape cancels, nothing is sent for no change', async () => {
    await render();
    host(state([note('n1', 'Title', 'old text')]));
    (document.querySelector('.mc-cm-card') as HTMLElement).click();
    const edit = () =>
      Array.from(document.querySelectorAll<HTMLElement>('.mc-cm-btn')).find(
        (b) => b.textContent === 'Edit',
      )!;
    edit().click();
    let field = document.querySelector('.mc-cm-edit textarea') as HTMLTextAreaElement;
    expect(field.value).toBe('old text');
    expect(document.activeElement).toBe(field);
    expect(document.querySelector('.mc-cm-text')).toBeNull();
    field.value = 'typed then dropped';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.querySelector('.mc-cm-edit')).toBeNull();
    expect(document.querySelector('.mc-cm-text')!.textContent).toBe('old text');
    expect(posted.some((m) => m.type === 'reviewUpdate')).toBe(false);

    edit().click();
    field = document.querySelector('.mc-cm-edit textarea') as HTMLTextAreaElement;
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(posted.some((m) => m.type === 'reviewUpdate')).toBe(false);

    edit().click();
    field = document.querySelector('.mc-cm-edit textarea') as HTMLTextAreaElement;
    field.value = '  new <b>text</b>  ';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(posted.filter((m) => m.type === 'reviewUpdate')).toEqual([
      { type: 'reviewUpdate', docKey: 'file:///a.md', id: 'n1', text: 'new <b>text</b>' },
    ]);
    expect(document.querySelector('.mc-cm-edit')).toBeNull();
    // The host's state brings the new text, which is shown as text, never markup.
    host(state([note('n1', 'Title', 'new <b>text</b>')]));
    expect(document.querySelector('.mc-cm-text')!.textContent).toBe('new <b>text</b>');
    expect(document.querySelector('.mc-cm-text b')).toBeNull();
  });

  it('sends nothing for an untouched multi-line or padded comment, and keeps its line breaks when changed', async () => {
    await render();
    const multi = 'Line one.\n\nLine two: more.';
    host(state([note('n1', 'Title', multi), note('n2', 'lazy dog', '  padded  ')]));
    const open = (id: string) => {
      (document.querySelector(`.mc-cm-card[data-id="${id}"]`) as HTMLElement).click();
      Array.from(document.querySelectorAll<HTMLElement>('.mc-cm-btn'))
        .find((b) => b.textContent === 'Edit')!
        .click();
      return document.querySelector('.mc-cm-edit textarea') as HTMLTextAreaElement;
    };
    const enter = (f: HTMLTextAreaElement) =>
      f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    let field = open('n1');
    expect(field.value).toBe(multi);
    enter(field);
    field = open('n2');
    expect(field.value).toBe('  padded  ');
    enter(field);
    expect(posted.some((m) => m.type === 'reviewUpdate')).toBe(false);
    field = open('n1');
    field.value = `${multi} Added.  `;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    enter(field);
    expect(posted.filter((m) => m.type === 'reviewUpdate')).toEqual([
      { type: 'reviewUpdate', docKey: 'file:///a.md', id: 'n1', text: `${multi} Added.` },
    ]);
  });

  it('does not overwrite a newer change made elsewhere when Enter saves an untouched editor', async () => {
    await render();
    host(state([note('n1', 'Title', 'old text')]));
    (document.querySelector('.mc-cm-card') as HTMLElement).click();
    Array.from(document.querySelectorAll<HTMLElement>('.mc-cm-btn'))
      .find((b) => b.textContent === 'Edit')!
      .click();
    // Another window changes the note while this editor is open.
    host(state([note('n1', 'Title', 'newer text from window B')]));
    const field = document.querySelector('.mc-cm-edit textarea') as HTMLTextAreaElement;
    expect(field.value).toBe('old text');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(posted.some((m) => m.type === 'reviewUpdate')).toBe(false);
    expect(document.querySelector('.mc-cm-text')!.textContent).toBe('newer text from window B');
  });

  it('leaves the editor when another comment is selected, and offers no edit when read-only', async () => {
    await render();
    host(state([note('n1', 'Title'), note('n2', 'lazy dog')]));
    (document.querySelector('.mc-cm-card[data-id="n1"]') as HTMLElement).click();
    Array.from(document.querySelectorAll<HTMLElement>('.mc-cm-btn'))
      .find((b) => b.textContent === 'Edit')!
      .click();
    expect(document.querySelector('.mc-cm-edit')).not.toBeNull();
    (document.querySelector('.mc-cm-card[data-id="n2"]') as HTMLElement).click();
    expect(document.querySelector('.mc-cm-edit')).toBeNull();
    host(state([note('n1', 'Title')], { readOnly: 'Unknown field "x"' }));
    expect(document.querySelector('.mc-cm-donebox')).toBeNull();
    expect(
      Array.from(document.querySelectorAll('.mc-cm-btn')).some((b) => b.textContent === 'Edit'),
    ).toBe(false);
  });

  it('ignores a state for another document, and closes with the close button', async () => {
    await render();
    host(state([note('n1', 'Title')], { docKey: 'file:///other.md' }));
    expect(document.querySelector('.mc-cm')).toBeNull();
    host(state([note('n1', 'Title')]));
    (document.querySelector('.mc-cm-close') as HTMLElement).click();
    expect(document.querySelector<HTMLElement>('.mc-cm')!.hidden).toBe(true);
    expect(document.body.classList.contains('mc-cm-open')).toBe(false);
    expect(highlightSets['mc-comments']).toBeUndefined();
    // A later sidecar change does not pull it back.
    host(state([note('n1', 'Title'), note('n2', 'lazy dog')]));
    expect(document.querySelector<HTMLElement>('.mc-cm')!.hidden).toBe(true);
    // The menu toggle does.
    select(para(0).firstChild!, 4, para(0).firstChild!, 9);
    menuLabels();
    clickMenu('Show Comments');
    expect(document.querySelector<HTMLElement>('.mc-cm')!.hidden).toBe(false);
  });
});
