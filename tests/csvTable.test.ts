import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderCsvHtml } from '../src/csv';
import {
  captureGridState,
  enhanceCsvTables,
  resetColumnWidths,
  restoreGridState,
} from '../src/webview/csvTable';

// jsdom has no layout engine, so every box measures 0x0 and pointer capture is
// missing. Give cells a fixed width and stub capture so the drag logic, which
// is the part worth testing, runs exactly as it does in the webview.
const CELL_PX = 120;

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: CELL_PX,
    height: 20,
    top: 0,
    left: 0,
    right: CELL_PX,
    bottom: 20,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
  (Element.prototype as unknown as Record<string, unknown>).setPointerCapture = vi.fn();
  (Element.prototype as unknown as Record<string, unknown>).releasePointerCapture = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.className = '';
  delete document.body.dataset.mcKind;
});

// A 3-column grid (plus the row-number gutter), built by the real renderer so
// the <col>-per-cell contract between the two modules stays honest.
function grid(csv = 'a,b,c\n1,2,3\n4,5,6'): {
  table: HTMLTableElement;
  cols: HTMLTableColElement[];
  grips: HTMLElement[];
} {
  document.body.dataset.mcKind = 'csv';
  document.body.innerHTML = renderCsvHtml(csv).html;
  enhanceCsvTables(document.body);
  return {
    table: document.querySelector('table') as HTMLTableElement,
    cols: Array.from(document.querySelectorAll('colgroup > col')),
    grips: Array.from(document.querySelectorAll('.mc-csv-grip')),
  };
}

function pointer(type: string, clientX: number): MouseEvent {
  const e = new MouseEvent(type, { bubbles: true, button: 0, clientX });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  return e;
}

function drag(grip: HTMLElement, from: number, to: number): void {
  grip.dispatchEvent(pointer('pointerdown', from));
  grip.dispatchEvent(pointer('pointermove', to));
  grip.dispatchEvent(pointer('pointerup', to));
}

const widthOf = (col: HTMLTableColElement): number => parseFloat(col.style.width);

describe('enhanceCsvTables', () => {
  it('adds one grip per data column and none on the gutter', () => {
    const { grips } = grid();
    expect(grips).toHaveLength(3);
    expect(document.querySelector('.mc-csv-gutter .mc-csv-grip')).toBeNull();
  });

  it('labels the grips for screen readers', () => {
    const { grips } = grid();
    expect(grips[0].getAttribute('role')).toBe('separator');
    expect(grips[0].getAttribute('aria-orientation')).toBe('vertical');
    expect(grips[0].tabIndex).toBe(0);
  });

  it('leaves the table on automatic layout until something is dragged', () => {
    const { table, cols } = grid();
    expect(table.style.tableLayout).toBe('');
    expect(cols.every((c) => c.style.width === '')).toBe(true);
  });

  it('does nothing when the <col> count does not match the cells', () => {
    document.body.innerHTML =
      '<table class="mc-csv"><colgroup><col /></colgroup>' +
      '<thead><tr><th>a</th><th>b</th></tr></thead></table>';
    enhanceCsvTables(document.body);
    expect(document.querySelectorAll('.mc-csv-grip')).toHaveLength(0);
  });
});

describe('column resizing', () => {
  it('freezes the measured widths onto the columns on first drag', () => {
    const { table, cols, grips } = grid();
    grips[0].dispatchEvent(pointer('pointerdown', 100));
    expect(table.style.tableLayout).toBe('fixed');
    expect(table.dataset.mcFrozen).toBe('1');
    expect(cols.map(widthOf)).toEqual([CELL_PX, CELL_PX, CELL_PX, CELL_PX]);
  });

  it('widens the dragged column by the pointer delta', () => {
    const { cols, grips } = grid();
    drag(grips[0], 100, 160);
    // grips[0] resizes the first data column, which is cols[1] (cols[0] is the gutter).
    expect(widthOf(cols[1])).toBe(CELL_PX + 60);
  });

  it('narrows the column when dragged left', () => {
    const { cols, grips } = grid();
    drag(grips[1], 300, 260);
    expect(widthOf(cols[2])).toBe(CELL_PX - 40);
  });

  it('leaves the other columns alone', () => {
    const { cols, grips } = grid();
    drag(grips[1], 300, 380);
    expect([widthOf(cols[0]), widthOf(cols[1]), widthOf(cols[3])]).toEqual([
      CELL_PX,
      CELL_PX,
      CELL_PX,
    ]);
  });

  it('keeps the table width equal to the sum of its columns', () => {
    const { table, cols, grips } = grid();
    drag(grips[0], 100, 190);
    const sum = cols.reduce((total, c) => total + widthOf(c), 0);
    expect(table.style.width).toBe(`${sum}px`);
    expect(sum).toBe(CELL_PX * 4 + 90);
  });

  it('clamps a column to a usable minimum rather than collapsing it', () => {
    const { cols, grips } = grid();
    drag(grips[0], 100, -900);
    expect(widthOf(cols[1])).toBe(44);
  });

  it('ignores a non-primary button', () => {
    const { table, grips } = grid();
    grips[0].dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 2 }));
    expect(table.dataset.mcFrozen).toBeUndefined();
  });

  it('flags the drag on the body so the resize cursor survives leaving the grip', () => {
    const { grips } = grid();
    grips[0].dispatchEvent(pointer('pointerdown', 100));
    expect(document.body.classList.contains('mc-csv-resizing')).toBe(true);
    grips[0].dispatchEvent(pointer('pointerup', 100));
    expect(document.body.classList.contains('mc-csv-resizing')).toBe(false);
  });

  it('stops tracking the pointer once the drag ends', () => {
    const { cols, grips } = grid();
    drag(grips[0], 100, 160);
    grips[0].dispatchEvent(pointer('pointermove', 400));
    expect(widthOf(cols[1])).toBe(CELL_PX + 60);
  });

  it('resizes with the arrow keys', () => {
    const { cols, grips } = grid();
    grips[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(widthOf(cols[1])).toBe(CELL_PX + 16);
    grips[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }),
    );
    expect(widthOf(cols[1])).toBe(CELL_PX + 16 - 64);
  });
});

describe('resetColumnWidths', () => {
  it('hands sizing back to the browser', () => {
    const { table, cols, grips } = grid();
    drag(grips[0], 100, 200);
    resetColumnWidths(table);
    expect(cols.every((c) => c.style.width === '')).toBe(true);
    expect(table.style.tableLayout).toBe('');
    expect(table.style.width).toBe('');
    expect(table.dataset.mcFrozen).toBeUndefined();
  });

  it('leaves the grips working afterwards', () => {
    const { table, cols, grips } = grid();
    drag(grips[0], 100, 200);
    resetColumnWidths(table);
    drag(grips[0], 100, 150);
    expect(widthOf(cols[1])).toBe(CELL_PX + 50);
  });
});

// A redraw replaces the grid outright, which is what `grid()` does when called
// a second time: new wrapper, new table, new <col> elements.
describe('grid state across a redraw', () => {
  const wrapOf = (): HTMLElement => document.querySelector('.mc-csv-wrap') as HTMLElement;

  it('puts the scroll position back on the new wrapper', () => {
    grid();
    wrapOf().scrollTop = 480;
    wrapOf().scrollLeft = 96;
    const state = captureGridState(document.body);

    grid('a,b,c\n1,2,3\n4,5,changed');
    expect(wrapOf().scrollTop).toBe(0);
    expect(restoreGridState(document.body, state)).toBe(true);
    expect(wrapOf().scrollTop).toBe(480);
    expect(wrapOf().scrollLeft).toBe(96);
  });

  it('puts resized column widths back, and leaves the table on fixed layout', () => {
    const before = grid();
    drag(before.grips[0], 100, 200);
    const widths = before.cols.map((c) => c.style.width);
    const state = captureGridState(document.body);

    const after = grid('a,b,c\n1,2,3\n4,5,changed');
    expect(after.table.style.tableLayout).toBe('');
    restoreGridState(document.body, state);
    expect(after.cols.map((c) => c.style.width)).toEqual(widths);
    expect(after.table.style.tableLayout).toBe('fixed');
    expect(after.table.dataset.mcFrozen).toBe('1');
    expect(parseFloat(after.table.style.width)).toBe(
      after.cols.reduce((sum, c) => sum + widthOf(c), 0),
    );
    // And a later drag carries on from the restored width, not a fresh measure.
    drag(after.grips[0], 100, 150);
    expect(widthOf(after.cols[1])).toBe(CELL_PX + 100 + 50);
  });

  it('leaves a grid nobody resized on automatic layout', () => {
    grid();
    const state = captureGridState(document.body);
    expect(state?.widths).toBeUndefined();
    const after = grid();
    expect(restoreGridState(document.body, state)).toBe(false);
    expect(after.table.style.tableLayout).toBe('');
    expect(after.cols.every((c) => c.style.width === '')).toBe(true);
  });

  it('drops the widths when the column count changed, and still restores the scroll', () => {
    const before = grid();
    drag(before.grips[0], 100, 200);
    wrapOf().scrollTop = 200;
    const state = captureGridState(document.body);

    const after = grid('a,b,c,d\n1,2,3,4'); // a column was inserted
    expect(restoreGridState(document.body, state)).toBe(true);
    expect(after.table.style.tableLayout).toBe('');
    expect(after.cols.every((c) => c.style.width === '')).toBe(true);
    expect(wrapOf().scrollTop).toBe(200);
  });

  // At markcopy.csv.maxColumns the grid shows the same number of columns
  // whatever is inserted or deleted, so the count on screen says nothing: the
  // new column pushes one off the right edge, or a hidden one moves in.
  describe('in a grid cut off at the column limit', () => {
    function capped(csv: string): { table: HTMLTableElement; cols: HTMLTableColElement[] } {
      document.body.dataset.mcKind = 'csv';
      document.body.innerHTML = renderCsvHtml(csv, { maxColumns: 2 }).html;
      enhanceCsvTables(document.body);
      return {
        table: document.querySelector('table') as HTMLTableElement,
        cols: Array.from(document.querySelectorAll('colgroup > col')),
      };
    }
    const widen = (): void => {
      const grip = document.querySelector('.mc-csv-grip') as HTMLElement;
      drag(grip, 100, 200);
      wrapOf().scrollTop = 200;
    };

    it('drops the widths when a column is inserted, though as many are still shown', () => {
      const before = capped('A,B,C\n1,2,3');
      widen();
      const state = captureGridState(document.body);

      const after = capped(',A,B,C\n,1,2,3'); // inserted to the left of A
      expect(after.cols).toHaveLength(before.cols.length);
      expect(restoreGridState(document.body, state)).toBe(true);
      expect(after.table.style.tableLayout).toBe('');
      expect(after.cols.every((c) => c.style.width === '')).toBe(true);
      expect(wrapOf().scrollTop).toBe(200);
    });

    it('drops the widths when a column is deleted and a hidden one takes its place', () => {
      const before = capped('A,B,C\n1,2,3');
      widen();
      const state = captureGridState(document.body);

      const after = capped('B,C\n2,3'); // A deleted; C moves into view
      expect(after.cols).toHaveLength(before.cols.length);
      restoreGridState(document.body, state);
      expect(after.cols.every((c) => c.style.width === '')).toBe(true);
    });

    it('keeps the widths across an edit that leaves the columns where they were', () => {
      const before = capped('A,B,C\n1,2,3');
      widen();
      const widths = before.cols.map((c) => c.style.width);
      const state = captureGridState(document.body);

      const after = capped('A,B,C\n1,2,changed');
      restoreGridState(document.body, state);
      expect(after.cols.map((c) => c.style.width)).toEqual(widths);
    });
  });

  it('has nothing to capture or restore without a grid', () => {
    document.body.innerHTML = '<p>Not a grid.</p>';
    expect(captureGridState(document.body)).toBeUndefined();
    expect(restoreGridState(document.body, { scrollTop: 10, scrollLeft: 0 })).toBe(false);
  });
});

describe('a table whose columns do not match its cells', () => {
  // Whether to warn depends on where the table came from (the preview kind),
  // never on the counts.
  function native(kind: string, mutate: () => void): HTMLTableElement {
    document.body.dataset.mcKind = kind;
    document.body.innerHTML = renderCsvHtml('a,b,c\n1,2,3').html;
    mutate();
    enhanceCsvTables(document.body);
    return document.querySelector('table.mc-csv') as HTMLTableElement;
  }

  it.each(['csv', 'xlsx'])('in a %s preview, a lost <col> is reported', (kind) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const table = native(kind, () => document.querySelector('colgroup > col:last-child')?.remove());
    expect(table.querySelectorAll('.mc-csv-grip').length).toBe(0);
    expect(table.dataset.mcResize).toBe('off');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('column resizing is off');
    expect(String(warn.mock.calls[0][0])).toContain('3 <col>');
  });

  it.each(['csv', 'xlsx'])('in a %s preview, a missing colgroup is reported', (kind) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const table = native(kind, () => document.querySelector('colgroup')?.remove());
    expect(table.querySelectorAll('.mc-csv-grip').length).toBe(0);
    expect(table.dataset.mcResize).toBe('off');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('0 <col>');
  });

  it('in a Markdown preview, a fragment with no colgroup is skipped silently', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const table = native('markdown', () => document.querySelector('colgroup')?.remove());
    expect(table.querySelectorAll('.mc-csv-grip').length).toBe(0);
    expect(table.dataset.mcResize).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('in a Markdown preview, a copied selection that kept its <col> elements but lost cells is silent', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const table = native('markdown', () => {
      document.querySelector('thead tr th:last-child')?.remove();
      document.querySelector('tbody tr td:last-child')?.remove();
    });
    expect(table.querySelectorAll('col').length).toBe(4);
    expect(table.querySelectorAll('.mc-csv-grip').length).toBe(0);
    expect(table.dataset.mcResize).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('says nothing for a table that matches', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { table } = grid();
    expect(table.dataset.mcResize).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });
});
