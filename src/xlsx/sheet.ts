// Reading one worksheet into a bounded grid of display strings.
import { attr, boolAttr, intAttr, walkXml } from '../ooxml/xml';
import { formatCodeFor, formatValue, type Styles } from './styles';

export interface Cell {
  /** Already formatted for display; the renderer only escapes it. */
  text: string;
  /** Right-align numerics the way the CSV grid does. */
  numeric: boolean;
  /** A formula whose cached result the writer did not store. */
  notCalculated?: boolean;
  colspan?: number;
  rowspan?: number;
}

export interface SheetRow {
  cells: (Cell | undefined)[];
  hidden: boolean;
  /**
   * The sheet's own 1-based row number. Rows are sparse: a sheet holding data in
   * rows 1 and 5 stores two <row> elements, so counting them would label the
   * second one "2" and misreport where every value actually sits.
   */
  index: number;
}

export interface Sheet {
  rows: SheetRow[];
  /** Column widths in characters, by 0-based column index. */
  widths: (number | undefined)[];
  hiddenColumns: Set<number>;
  columns: number;
  /** Rows beyond the cap that were counted but not built. */
  dropped: number;
  /** True when a column cap cut the grid short. */
  columnsTruncated: boolean;
}

export interface SheetLimits {
  maxRows: number;
  maxColumns: number;
}

export interface SheetContext {
  styles: Styles;
  sharedStrings: string[];
  date1904: boolean;
  limits: SheetLimits;
}

/** `A1` / `BC12` -> zero-based column index. Returns undefined if unparseable. */
export function columnOf(ref: string): number | undefined {
  let out = 0;
  let seen = 0;
  for (let i = 0; i < ref.length; i++) {
    const code = ref.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      out = out * 26 + (code - 64);
      seen++;
    } else if (code >= 97 && code <= 122) {
      out = out * 26 + (code - 96);
      seen++;
    } else {
      break;
    }
  }
  return seen === 0 ? undefined : out - 1;
}

/**
 * The 1-based inclusive column range a <col> element covers, cut to the first
 * `maxColumns` columns, or undefined when the element describes no column the
 * grid will show.
 *
 * The attributes come straight out of the file and are checked before anything
 * loops over them. `min` was previously taken as written and only `max` was
 * capped, so a negative `min` expanded thousands of columns to the left of A,
 * and a `min` beyond the safe-integer range stalled the extension host for
 * good: `c++` on such a number yields the same number, and `c <= max` never
 * stops being true. Both bounds must be safe positive integers, in order, and
 * the range must reach a column the display cap admits. An absent `min` means
 * column A and an absent `max` means a single column, as before; a bound that
 * is present but not a number is a malformed element and is skipped whole.
 */
export function columnRange(
  attrs: Record<string, string>,
  maxColumns: number,
): [number, number] | undefined {
  const min = attr(attrs, 'min') === undefined ? 1 : intAttr(attrs, 'min');
  const max = attr(attrs, 'max') === undefined ? min : intAttr(attrs, 'max');
  if (
    min === undefined ||
    max === undefined ||
    !Number.isSafeInteger(min) ||
    !Number.isSafeInteger(max) ||
    min < 1 ||
    max < min
  ) {
    return undefined;
  }
  const last = Math.min(max, maxColumns);
  return min > last ? undefined : [min, last];
}

export function readSheet(xml: string, ctx: SheetContext): Sheet {
  const rows: SheetRow[] = [];
  const widths: (number | undefined)[] = [];
  const hiddenColumns = new Set<number>();
  const merges: { top: number; left: number; bottom: number; right: number }[] = [];

  let dropped = 0;
  let columns = 0;
  let columnsTruncated = false;

  // Row in progress.
  let cells: (Cell | undefined)[] = [];
  let rowHidden = false;
  let inRow = false;
  let rowIndex = 0;

  // Cell in progress.
  let col = -1;
  let type = 'n';
  let styleIndex: number | undefined;
  let value = '';
  let inlineText = '';
  let hasFormula = false;
  let hasValue = false;
  let inV = false;
  let inT = false;
  let inIs = false;

  const finishCell = (): void => {
    if (col < 0 || col >= ctx.limits.maxColumns) {
      if (col >= ctx.limits.maxColumns) {
        columnsTruncated = true;
      }
      return;
    }
    const cell = buildCell({
      type,
      styleIndex,
      value,
      inlineText,
      hasFormula,
      hasValue,
      ctx,
    });
    if (cell !== undefined) {
      cells[col] = cell;
      if (col + 1 > columns) {
        columns = col + 1;
      }
    }
  };

  walkXml(xml, {
    open(name, attrs) {
      switch (name) {
        case 'col': {
          // `min`/`max` are an inclusive 1-based range, not a single column, and
          // a single <col> routinely spans hundreds of them.
          const range = columnRange(attrs, ctx.limits.maxColumns);
          if (range === undefined) {
            break;
          }
          const [min, max] = range;
          const width = Number(attr(attrs, 'width'));
          const hidden = boolAttr(attrs, 'hidden');
          for (let c = min; c <= max; c++) {
            if (Number.isFinite(width)) {
              widths[c - 1] = width;
            }
            if (hidden) {
              hiddenColumns.add(c - 1);
            }
          }
          break;
        }
        case 'row': {
          inRow = true;
          cells = [];
          rowHidden = boolAttr(attrs, 'hidden');
          // `r` is optional; without it the row is one past the last seen.
          rowIndex = intAttr(attrs, 'r') ?? rowIndex + 1;
          // Implicit cell positions count from the start of their own row. Left
          // alone, the cursor would carry over and a second row of cells with
          // no `r` would start one past where the first row ended.
          col = -1;
          break;
        }
        case 'c': {
          const ref = attr(attrs, 'r');
          // A cell without an `r` is legal and some writers omit it: position is
          // then implicit, one past the previous cell.
          col = ref === undefined ? col + 1 : (columnOf(ref) ?? col + 1);
          type = attr(attrs, 't') ?? 'n';
          styleIndex = intAttr(attrs, 's');
          value = '';
          inlineText = '';
          hasFormula = false;
          hasValue = false;
          break;
        }
        case 'f':
          hasFormula = true;
          break;
        case 'v':
          inV = true;
          hasValue = true;
          break;
        case 'is':
          inIs = true;
          break;
        case 't':
          inT = true;
          break;
        case 'mergeCell': {
          const range = attr(attrs, 'ref') ?? '';
          const [from, to] = range.split(':');
          if (from && to) {
            const left = columnOf(from);
            const right = columnOf(to);
            const top = Number.parseInt(from.replace(/^[A-Za-z]+/, ''), 10) - 1;
            const bottom = Number.parseInt(to.replace(/^[A-Za-z]+/, ''), 10) - 1;
            if (
              left !== undefined &&
              right !== undefined &&
              Number.isFinite(top) &&
              Number.isFinite(bottom)
            ) {
              merges.push({ top, left, bottom, right });
            }
          }
          break;
        }
      }
    },
    text(text) {
      if (inV) {
        value += text;
      } else if (inIs && inT) {
        inlineText += text;
      }
    },
    close(name) {
      switch (name) {
        case 'v':
          inV = false;
          break;
        case 'is':
          inIs = false;
          break;
        case 't':
          inT = false;
          break;
        case 'c':
          finishCell();
          col = Math.max(col, 0);
          break;
        case 'row': {
          inRow = false;
          if (rows.length < ctx.limits.maxRows) {
            rows.push({ cells, hidden: rowHidden, index: rowIndex });
          } else {
            dropped++;
          }
          cells = [];
          break;
        }
      }
    },
  });

  // A final row with no closing tag (a truncated file) still has content worth
  // showing.
  if (inRow && cells.length > 0 && rows.length < ctx.limits.maxRows) {
    rows.push({ cells, hidden: rowHidden, index: rowIndex });
  }

  // A merge routinely reaches past the last cell holding a value, because the
  // cells it covers are empty by definition: a title merged across A1:C1 stores
  // one cell. The grid is widened to the ranges so those columns exist, or the
  // clamp in applyMerges would cut the merge back to the content and drop the
  // span. The column cap still applies, so a range naming the whole sheet widens
  // the grid to the cap and no further.
  for (const m of merges) {
    const right = Math.min(m.right, ctx.limits.maxColumns - 1);
    if (right + 1 > columns) {
      columns = right + 1;
    }
    if (m.right > ctx.limits.maxColumns - 1) {
      columnsTruncated = true;
    }
  }

  applyMerges(rows, merges, columns, hiddenColumns);

  return { rows, widths, hiddenColumns, columns, dropped, columnsTruncated };
}

function buildCell(o: {
  type: string;
  styleIndex: number | undefined;
  value: string;
  inlineText: string;
  hasFormula: boolean;
  hasValue: boolean;
  ctx: SheetContext;
}): Cell | undefined {
  const { ctx } = o;

  // A formula with no cached <v>. openpyxl and xlsxwriter write these: the file
  // holds the formula but no result, because nothing has recalculated it. Showing
  // an empty cell would read as data loss, so say what it is.
  if (o.hasFormula && !o.hasValue && o.type !== 'inlineStr') {
    return { text: '', numeric: false, notCalculated: true };
  }

  switch (o.type) {
    case 's': {
      // Shared string: the value is an *index* into the table.
      const index = Number.parseInt(o.value, 10);
      const text = Number.isFinite(index) ? (ctx.sharedStrings[index] ?? '') : '';
      return text === '' ? undefined : { text, numeric: false };
    }
    case 'inlineStr':
      return o.inlineText === '' ? undefined : { text: o.inlineText, numeric: false };
    case 'str':
      // The classic trap: `t="str"` is a formula's *string result*, held verbatim
      // in <v>. It is not an index into anything, and treating it as one (because
      // it looks like `s`) renders an unrelated string or nothing at all.
      return o.value === '' ? undefined : { text: o.value, numeric: false };
    case 'b':
      return { text: o.value === '1' ? 'TRUE' : 'FALSE', numeric: false };
    case 'e':
      // An error value (#REF!, #DIV/0!) is already its display text.
      return o.value === '' ? undefined : { text: o.value, numeric: false };
    default: {
      if (o.value === '') {
        return undefined;
      }
      const num = Number(o.value);
      if (!Number.isFinite(num)) {
        return { text: o.value, numeric: false };
      }
      const code = formatCodeFor(ctx.styles, o.styleIndex);
      return { text: formatValue(num, code, ctx.date1904), numeric: true };
    }
  }
}

/**
 * Turn merge ranges into colspan/rowspan, blanking the cells they cover.
 *
 * `undefined` means "no cell here"; a covered cell is set to `null`-like absence
 * by being removed, and the renderer skips those positions. The anchor keeps the
 * value, which is where Excel stores it.
 */
function applyMerges(
  rows: SheetRow[],
  merges: { top: number; left: number; bottom: number; right: number }[],
  columns: number,
  hiddenColumns: ReadonlySet<number>,
): void {
  // A merge ref names absolute sheet rows, but `rows` holds only the <row>
  // elements the file actually contains. A sheet whose data starts at row 3, or
  // that has a gap anywhere above the merge, or that hit the row cap, makes the
  // two disagree, and indexing `rows` by sheet row number then lands the merge on
  // the wrong row: the anchor gets a span it should not have, and the cells the
  // merge blanks are real values somewhere else in the sheet. `index` is the
  // 1-based sheet row, so the map is keyed 0-based to match the parsed refs.
  const positionOf = new Map<number, number>();
  rows.forEach((row, i) => positionOf.set(row.index - 1, i));

  for (const m of merges) {
    const top = positionOf.get(m.top);
    if (top === undefined || m.left >= columns) {
      continue;
    }
    // Ranges come from the file, so one can name the whole sheet (A1:XFD1048576).
    // Clamping to the grid that was actually built is what keeps the loops below
    // bounded: unclamped, a single <mergeCell> covers 16384 columns on every row
    // and allocates a covered-position entry for each one.
    const right = Math.max(m.left, Math.min(m.right, columns - 1));
    let bottom = top;
    while (bottom + 1 < rows.length && rows[bottom + 1].index - 1 <= m.bottom) {
      bottom++;
    }

    // Spans are counted in rendered rows and columns rather than sheet ones: the
    // renderer drops hidden rows and columns before it emits anything, so a
    // sheet-range count would overshoot the table (three fields for an A:C merge
    // whose B is hidden, with only two columns shown). The merged value lives at
    // the first visible position of the range, the way Excel shows it, so a merge
    // anchored in a hidden row or column keeps its value. A range with nothing
    // visible has nothing to render and is left alone.
    const visibleRows: number[] = [];
    for (let r = top; r <= bottom; r++) {
      if (!rows[r].hidden) {
        visibleRows.push(r);
      }
    }
    const visibleCols: number[] = [];
    for (let c = m.left; c <= right; c++) {
      if (!hiddenColumns.has(c)) {
        visibleCols.push(c);
      }
    }
    if (visibleRows.length === 0 || visibleCols.length === 0) {
      continue;
    }
    const anchorR = visibleRows[0];
    const anchorC = visibleCols[0];

    const value = rows[top].cells[m.left] ?? { text: '', numeric: false };
    value.colspan = visibleCols.length;
    value.rowspan = visibleRows.length;

    for (let r = top; r <= bottom; r++) {
      for (let c = m.left; c <= right; c++) {
        rows[r].cells[c] = undefined;
        // Mark the position as covered so the renderer emits no <td> for it.
        covered(rows[r]).add(c);
      }
    }
    rows[anchorR].cells[anchorC] = value;
    covered(rows[anchorR]).delete(anchorC);
  }
}

const COVERED = new WeakMap<SheetRow, Set<number>>();

export function covered(row: SheetRow): Set<number> {
  let set = COVERED.get(row);
  if (set === undefined) {
    set = new Set();
    COVERED.set(row, set);
  }
  return set;
}
