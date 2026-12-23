// Copy as > Markdown on a slide with nothing selected. A deck has no source text, so
// the action used to slice an empty string, write it to the clipboard and say "Copied".
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDeckHtml } from '../../src/pptx/read';
import { createMarkdownIt } from '../../src/render';
import type * as ooxmlMedia from '../../src/webview/ooxmlMedia';
import {
  buildPptx,
  paraXml,
  runXml,
  spShape,
  tableFrameXml,
  tcXml,
  txBodyXml,
  xfrmXml,
} from '../pptx/fixture';
import { boot, type Harness } from '../webview/harness';

// The real check with a small budget, so passing it does not take a 256 MB string.
const budget = vi.hoisted(() => ({ chars: undefined as number | undefined }));
vi.mock('../../src/webview/ooxmlMedia', async (importOriginal) => {
  const real = await importOriginal<typeof ooxmlMedia>();
  return {
    ...real,
    inlinedMediaFits: (root: ParentNode) => real.inlinedMediaFits(root, budget.chars),
  };
});

const SAMPLE = renderDeckHtml(readFileSync(join(__dirname, '../../sample.pptx'))).html;

let h: Harness;

beforeAll(async () => {
  h = await boot();
  let n = 0;
  URL.createObjectURL = () => `blob:https://webview.test/${++n}`;
  URL.revokeObjectURL = () => undefined;
});

beforeEach(async () => {
  h.reset();
  await h.render({ html: SAMPLE, kind: 'pptx' });
});

const slides = (): HTMLElement[] =>
  Array.from(h.content().querySelectorAll<HTMLElement>('section.mc-pptx-slide'));

/** Right-click a slide away from its text and tables, and copy it as Markdown. */
async function copySlide(slide: HTMLElement): Promise<string | undefined> {
  h.reset();
  await h.rightClick(slide).click('Copy as', 'Markdown');
  return h.lastClip()?.plain;
}

describe('Copy as > Markdown on a slide', () => {
  it('copies every slide of the sample, title included', async () => {
    expect(slides()).toHaveLength(6);
    for (const slide of slides()) {
      const title = slide.querySelector('h1, h2')?.textContent?.trim();
      const md = await copySlide(slide);
      expect(title).toBeTruthy();
      expect(md).toContain(title);
    }
  });

  it('takes only the slide that was clicked', async () => {
    const [first, second] = slides();
    const md = await copySlide(second);
    expect(md).toContain(second.querySelector('h1, h2')?.textContent?.trim());
    expect(md).not.toContain(first.querySelector('h1, h2')?.textContent?.trim());
  });

  it('leaves out the slide number, which the viewer draws', async () => {
    const slide = slides()[1];
    slide.querySelector('.mc-pptx-number')!.textContent = 'NUMBERLABEL';
    const md = await copySlide(slide);
    expect(md).toContain(slide.querySelector('h1, h2')?.textContent?.trim());
    expect(md).not.toContain('NUMBERLABEL');
    // The page itself keeps it: the copy works on a clone.
    expect(slide.querySelector('.mc-pptx-number')).not.toBeNull();
  });

  it('includes the speaker notes shown under the slide', async () => {
    const txBody = (text: string): string =>
      txBodyXml(paraXml({ bullet: 'none', runs: runXml(text) }));
    const shape = spShape({
      xfrm: xfrmXml(0, 0, 1000000, 1000000),
      txBody: txBody('On the slide'),
    });
    const notes = spShape({ ph: { type: 'body' }, txBody: txBody('Say this') });
    const deck = buildPptx({ slides: [{ spTree: shape, notes }] });
    await h.render({ html: renderDeckHtml(deck).html, kind: 'pptx' });
    const md = await copySlide(slides()[0]);
    expect(md).toContain('On the slide');
    expect(md).toContain('Say this');
  });

  it('says there is nothing to copy for an empty slide, and leaves the clipboard alone', async () => {
    await h.render({
      html: '<section class="mc-pptx-slide" data-source-line="0"><div class="mc-pptx-canvas"></div></section>',
      kind: 'pptx',
    });
    h.reset();
    const menu = h.rightClick(slides()[0]);
    await menu.click('Copy as', 'Markdown');
    expect(h.clips).toHaveLength(0);
    expect(document.getElementById('mc-toast')?.textContent).toBe('Nothing to copy');
  });
});

/** The rows of every table in `md`, as MarkCopy's own Markdown preview shows them. */
function tableRows(md: string | undefined): string[][] {
  const page = document.createElement('div');
  page.innerHTML = createMarkdownIt().render(md ?? '');
  return Array.from(page.querySelectorAll('tr')).map((tr) =>
    Array.from(tr.children).map((cell) => cell.textContent?.trim() ?? ''),
  );
}

describe('a table on a copied slide', () => {
  const tc = (paragraphs: string): string => `<a:tc>${txBodyXml(paragraphs)}</a:tc>`;
  const text = (value: string): string => tcXml({ text: value });

  async function copyTableSlide(rows: string[], firstRow = true): Promise<string | undefined> {
    const tblXml =
      `<a:tbl><a:tblPr${firstRow ? ' firstRow="1"' : ''}/>` +
      '<a:tblGrid><a:gridCol w="500000"/><a:gridCol w="500000"/></a:tblGrid>' +
      rows.map((row) => `<a:tr h="100000">${row}</a:tr>`).join('') +
      '</a:tbl>';
    const xfrm = '<p:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="500000"/></p:xfrm>';
    const deck = buildPptx({ slides: [{ spTree: tableFrameXml({ xfrm, tblXml }) }] });
    await h.render({ html: renderDeckHtml(deck).html, kind: 'pptx' });
    return copySlide(slides()[0]);
  }

  it('keeps the value beside a cell with a pipe in it', async () => {
    const md = await copyTableSlide([
      text('Name') + text('Value'),
      text('Red | Blue') + text('73'),
    ]);
    expect(tableRows(md)).toEqual([
      ['Name', 'Value'],
      ['Red | Blue', '73'],
    ]);
  });

  it('keeps every column under a merged heading', async () => {
    const md = await copyTableSlide([
      tcXml({ gridSpan: 2, text: 'Merged' }) + tcXml({ hMerge: true }),
      text('left') + text('right'),
    ]);
    expect(tableRows(md)).toEqual([
      ['Merged', ''],
      ['left', 'right'],
    ]);
  });

  it('keeps a cell with a line break, paragraphs or bullets on one row', async () => {
    const para = (value: string): string => paraXml({ bullet: 'none', runs: runXml(value) });
    const bullet = (value: string): string => paraXml({ bullet: 'char', runs: runXml(value) });
    const md = await copyTableSlide([
      text('What') + text('Value'),
      tc(paraXml({ bullet: 'none', runs: runXml('one') + '<a:br/>' + runXml('two') })) + text('1'),
      tc(para('three') + para('four')) + text('2'),
      tc(bullet('five') + bullet('six')) + text('3'),
    ]);
    expect(tableRows(md)).toEqual([
      ['What', 'Value'],
      ['one two', '1'],
      ['three four', '2'],
      ['five six', '3'],
    ]);
  });

  it('copies a table that has no heading row as a table', async () => {
    const md = await copyTableSlide([text('a') + text('b'), text('c') + text('d')], false);
    expect(tableRows(md)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('copies the values in the sample table', async () => {
    const slide = slides()[2];
    const shown = Array.from(slide.querySelectorAll('tr')).map((tr) =>
      Array.from(tr.children).map((cell) => cell.textContent?.trim()),
    );
    expect(shown.length).toBeGreaterThan(1);
    expect(tableRows(await copySlide(slide))).toEqual(shown);
  });
});

describe('a slide with pictures', () => {
  const DOC_KEY = 'file:///deck';
  const PIC = { id: 'm1', mime: 'image/png', base64: 'QUJD' };
  const slide = (line: number, body: string): string =>
    `<section class="mc-pptx-slide" data-source-line="${line}">${body}</section>`;
  let set = 0;
  let finishDecoding: (() => void) | undefined;

  /** Start a copy that then waits on its picture. Not awaited: the test holds it open. */
  async function startSlowCopy(...path: string[]): Promise<void> {
    void h.rightClick(slides()[0]).click(...path);
    await vi.waitFor(() => expect(finishDecoding).toBeDefined());
  }

  async function show(html: string): Promise<void> {
    const mediaSet = `${DOC_KEY}#${++set}`;
    await h.render({ html, kind: 'pptx', docKey: DOC_KEY, mediaSet });
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'media', docKey: DOC_KEY, mediaSet, items: [PIC] },
        origin: window.origin,
      }),
    );
    await h.settle();
    h.reset();
  }

  beforeEach(() => {
    finishDecoding = undefined;
    // jsdom has no decoder. This one waits to be told, then fails, which sends the
    // picture out as it is.
    vi.stubGlobal(
      'createImageBitmap',
      () =>
        new Promise((_resolve, reject) => {
          finishDecoding = () => reject(new Error('not decodable'));
        }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    budget.chars = undefined;
  });

  const SLOW = slide(0, '<h2>Slow</h2><p><img data-mc-media="m1" alt="photo"></p>');
  const FAST = slide(1, '<h2>Fast</h2>');
  const COPIES: [string, string[]][] = [
    ['Markdown', ['Copy as', 'Markdown']],
    ['rich text', ['Copy Block']],
  ];

  it.each(COPIES)('a slow %s copy does not replace a newer one', async (_name, path) => {
    await show(SLOW + FAST);
    await startSlowCopy(...path);
    expect(h.clips).toHaveLength(0);
    await h.rightClick(slides()[1]).click('Copy as', 'Markdown');
    expect(h.lastClip()?.plain).toBe('## Fast');
    const posted = h.posted.length;
    finishDecoding?.();
    await h.settle();
    expect(h.clips).toHaveLength(1);
    // Nor does it say "Copied" for something that was not.
    expect(h.posted).toHaveLength(posted);
  });

  it('a slow copy does not replace what Ctrl+C took in the meantime', async () => {
    await show(SLOW);
    await startSlowCopy('Copy as', 'Markdown');
    document.dispatchEvent(new Event('copy', { bubbles: true }));
    finishDecoding?.();
    await h.settle();
    expect(h.clips).toHaveLength(0);
  });

  it('a slow copy still lands when nothing newer was copied', async () => {
    await show(SLOW);
    await startSlowCopy('Copy as', 'Markdown');
    finishDecoding?.();
    await h.settle();
    expect(h.lastClip()?.plain).toContain('![photo](data:image/png;base64,QUJD)');
  });

  it('says so when the pictures come to more than a copy can hold', async () => {
    const pictures = (n: number): string =>
      slide(0, '<h2>Many</h2>' + '<p><img data-mc-media="m1" alt="photo"></p>'.repeat(n));
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('not decodable')));
    // Room for two copies of the picture. It is one file, but every use of it is written out.
    budget.chars = 'data:image/png;base64,QUJD'.length * 2;
    await show(pictures(2));
    await h.rightClick(slides()[0]).click('Copy as', 'Markdown');
    expect(h.clips).toHaveLength(1);
    await show(pictures(3));
    await h.rightClick(slides()[0]).click('Copy as', 'Markdown');
    expect(h.clips).toHaveLength(0);
    expect(document.getElementById('mc-toast')?.textContent).toBe(
      'Too many large pictures to copy as Markdown',
    );
  });
});

describe('Copy as > Markdown on a Markdown block', () => {
  it('still returns the source as written', async () => {
    await h.render({ html: '<p data-source-line="0">a <em>b</em></p>', source: 'a _b_\n' });
    await h.rightClick(h.find('p')).click('Copy as', 'Markdown');
    expect(h.lastClip()?.plain).toBe('a _b_');
  });
});
