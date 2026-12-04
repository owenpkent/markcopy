// What a CSV grid keeps when the preview redraws it.
//
// Every cell edit ends in a redraw, and so does every change made in the text
// editor. A redraw replaces the grid outright, including the wrapper that
// scrolls it, so the reader's place and the column widths they set have to be
// carried across by hand. The carrying is in csvTable.ts and has its own tests;
// what is checked here is that the real render path does it, and only when it
// should, which nothing but driving the actual bundle proves.
import { describe, it, expect, beforeAll, vi } from 'vitest';

beforeAll(async () => {
  // main.ts calls these at module scope, so both have to exist before it loads.
  document.body.innerHTML =
    '<div id="content" class="markdown-body"></div>' +
    '<div id="mc-menu" class="mc-menu" role="menu" hidden></div>' +
    '<div id="mc-toast" class="mc-toast" hidden></div>';
  (globalThis as Record<string, unknown>).acquireVsCodeApi = () => ({
    postMessage: () => undefined,
    getState: () => undefined,
    setState: () => undefined,
  });
  (Element.prototype as unknown as Record<string, unknown>).scrollIntoView = vi.fn();
  await import('../src/webview/main');
});

/** A CSV grid the way src/csv.ts emits one: gutter col, gutter cells, data. */
const grid = (qty: string): string =>
  '<div class="mc-csv-wrap"><table class="mc-csv">' +
  '<colgroup><col class="mc-csv-gutter-col" /><col /><col /></colgroup>' +
  '<thead><tr>' +
  '<th class="mc-csv-gutter" data-mc-ignore="1" aria-hidden="true"></th>' +
  '<th>Name</th><th>Qty</th>' +
  '</tr></thead><tbody><tr>' +
  '<th class="mc-csv-gutter" data-mc-ignore="1" scope="row">1</th>' +
  `<td>Widget</td><td>${qty}</td>` +
  '</tr></tbody></table></div>';

async function render(html: string, kind: string, docKey: string): Promise<void> {
  window.dispatchEvent(
    new MessageEvent('message', {
      origin: window.origin,
      data: {
        type: 'render',
        kind,
        html,
        source: 'Name,Qty\nWidget,3',
        docKey,
        docVersion: 1,
        syncScroll: false,
        theme: 'auto',
        styleProfile: 'github',
        mermaidConfig: {},
        math: false,
      },
    }),
  );
  await new Promise((r) => setTimeout(r, 0));
}

const wrap = (): HTMLElement => document.querySelector('.mc-csv-wrap') as HTMLElement;
const table = (): HTMLTableElement => document.querySelector('table.mc-csv') as HTMLTableElement;
const cols = (): HTMLTableColElement[] => Array.from(document.querySelectorAll('colgroup > col'));

/** Leave the grid the way a reader would: scrolled, with a column dragged wider. */
function scrollAndResize(): string[] {
  wrap().scrollTop = 300;
  wrap().scrollLeft = 40;
  const widths = ['44px', '220px', '90px'];
  cols().forEach((col, i) => (col.style.width = widths[i]));
  table().style.tableLayout = 'fixed';
  table().dataset.mcFrozen = '1';
  return widths;
}

describe('a CSV grid across a redraw', () => {
  it('keeps its scroll position and column widths when the same file redraws', async () => {
    await render(grid('3'), 'csv', 'file:///a.csv');
    const before = wrap();
    const widths = scrollAndResize();

    await render(grid('4'), 'csv', 'file:///a.csv');
    // A new grid, not the old one left in place.
    expect(wrap()).not.toBe(before);
    expect(table().textContent).toContain('4');
    expect(wrap().scrollTop).toBe(300);
    expect(wrap().scrollLeft).toBe(40);
    expect(cols().map((c) => c.style.width)).toEqual(widths);
    expect(table().style.tableLayout).toBe('fixed');
  });

  it('starts a different file at the top, on automatic widths', async () => {
    await render(grid('3'), 'csv', 'file:///a.csv');
    scrollAndResize();

    await render(grid('3'), 'csv', 'file:///b.csv');
    expect(wrap().scrollTop).toBe(0);
    expect(wrap().scrollLeft).toBe(0);
    expect(cols().every((c) => c.style.width === '')).toBe(true);
    expect(table().style.tableLayout).toBe('');
  });

  it('does not carry one sheet of a workbook onto the next', async () => {
    // A workbook redraws under the same document to show another sheet.
    await render(grid('3'), 'xlsx', 'file:///book.xlsx');
    scrollAndResize();

    await render(grid('9'), 'xlsx', 'file:///book.xlsx');
    expect(wrap().scrollTop).toBe(0);
    expect(cols().every((c) => c.style.width === '')).toBe(true);
  });
});
