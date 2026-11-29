// Resolving a cell's style index to a number format code, and applying it.
//
// This is where previews classically go wrong, in two ways:
//
// 1. Resolving `@s` through the wrong table. A cell's `s` indexes `<cellXfs>`,
//    the formatting records. `<cellStyleXfs>` is the named-style table those
//    records may inherit from, and reading it instead silently returns some other
//    workbook's formats.
//
// 2. Deciding date-ness from the format id. The widespread "14-22 and 165-180
//    mean date" heuristic is wrong in both directions: it misses builtins 45, 46,
//    and 47 (elapsed time) and the 27-36 / 50-58 East Asian date blocks, and
//    anything from 164 up is custom, meaning whatever that file says it means. So
//    ids here only ever resolve to a format *code*, and the code decides.
import { attr, intAttr, walkXml } from '../ooxml/xml';
import {
  format as formatNumber,
  getFormatDateInfo,
  isDateFormat,
  tokenize,
  TOKEN_BREAK,
  TOKEN_CONDITION,
  TOKEN_TEXT,
} from 'numfmt';

/** The builtin number formats a file may reference without declaring. */
const BUILTIN_FORMATS: Record<number, string> = {
  0: 'General',
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  12: '# ?/?',
  13: '# ??/??',
  14: 'mm-dd-yy',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'm/d/yy h:mm',
  37: '#,##0 ;(#,##0)',
  38: '#,##0 ;[Red](#,##0)',
  39: '#,##0.00;(#,##0.00)',
  40: '#,##0.00;[Red](#,##0.00)',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mmss.0',
  48: '##0.0E+0',
  49: '@',
};

export interface Styles {
  /** Format code per cellXfs index. */
  codes: string[];
}

export function readStyles(xml: string | undefined): Styles {
  if (xml === undefined) {
    return { codes: [] };
  }

  const custom = new Map<number, string>();
  const codes: string[] = [];
  // `<xf>` appears in both tables, so track which one we are inside. Without
  // this, cellStyleXfs entries land in the array cells index into.
  let inCellXfs = false;

  walkXml(xml, {
    open(name, attrs) {
      if (name === 'numFmt') {
        const id = intAttr(attrs, 'numFmtId');
        const code = attr(attrs, 'formatCode');
        if (id !== undefined && code !== undefined) {
          custom.set(id, code);
        }
      } else if (name === 'cellXfs') {
        inCellXfs = true;
      } else if (name === 'xf' && inCellXfs) {
        const id = intAttr(attrs, 'numFmtId') ?? 0;
        codes.push(custom.get(id) ?? BUILTIN_FORMATS[id] ?? 'General');
      }
    },
    close(name) {
      if (name === 'cellXfs') {
        inCellXfs = false;
      }
    },
  });

  return { codes };
}

/**
 * The format code for a cell's style index.
 *
 * `<numFmts>` may be declared after `<cellXfs>` in the part, so a code captured
 * during the walk above can be a builtin standing in for a custom format. In
 * practice styles.xml always orders them the other way round, and this stays a
 * lookup rather than a second pass.
 */
export function formatCodeFor(styles: Styles, styleIndex: number | undefined): string {
  if (styleIndex === undefined) {
    return 'General';
  }
  return styles.codes[styleIndex] ?? 'General';
}

/**
 * The 1904 date system counts from 1904-01-01 instead of 1899-12-30, which is
 * exactly 1462 days later, so a 1904 serial is its 1900 equivalent minus 1462.
 */
const DATE_1904_OFFSET = 1462;

/**
 * Render a numeric cell the way Excel would display it.
 *
 * Falls back to the plain number whenever the format cannot be applied, which is
 * always better than showing the reader an error where a value should be.
 * numfmt throws on a malformed format code, and workbooks do contain them.
 */
export function formatValue(value: number, code: string, date1904: boolean): string {
  if (code === 'General' || code === '') {
    return generalNumber(value);
  }
  // The 1904 shift applies to serials, and only to serials. A workbook in the
  // 1904 system still holds ordinary numbers, and moving a currency figure by
  // 1462 because the file happens to use that date system would be nonsense.
  // Note this deliberately leaves `leap1900` at its default: the phantom
  // 1900-02-29 is real data in a 1900-system file (Excel wrote it, and serial 60
  // means that day to every reader of the file), so a preview reproduces it
  // rather than silently correcting the value by a day.
  try {
    // The code as the file wrote it goes through the formatter first, whatever
    // happens next. That is the answer when nothing shifts, and it is also the
    // test of the code: a calendar section is formatted on its own below, and a
    // section can be valid inside a code that is not (`yyyy;yyyy;yyyy;yyyy`
    // has a fourth section a number format cannot have). Left unchecked, such
    // a code would display a date where every other reader of the file shows
    // the raw number.
    const text = formatNumber(code, value);
    const calendar = date1904 ? calendarFormatFor(code, value) : undefined;
    const shown = calendar === undefined ? text : formatNumber(calendar, value + DATE_1904_OFFSET);
    return typeof shown === 'string' ? shown : generalNumber(value);
  } catch {
    return generalNumber(value);
  }
}

/** Whether a format code makes its value a date or time, per the code itself. */
export function isDateCode(code: string): boolean {
  try {
    return isDateFormat(code);
  } catch {
    return false;
  }
}

/**
 * Whether a format code shows a calendar date: a year, a month or a day.
 *
 * Narrower than `isDateCode` on purpose. numfmt counts an elapsed format such
 * as `[h]:mm:ss` as a date format, but its value is a length of time, not a
 * point on a calendar, and the two date systems agree on it. Moving one by the
 * 1904 offset turned a 36 hour duration into 35124 hours. A clock format
 * (`h:mm`) has no calendar part either, and drops whole days anyway.
 *
 * Reads one section only: `getFormatDateInfo` looks at the first section of
 * whatever it is given, so a caller with a multi-section code passes the
 * section it means.
 */
function isCalendarCode(code: string): boolean {
  const info = getFormatDateInfo(code);
  return info.year || info.month || info.day;
}

/** One `;`-separated section of a format code, split into its condition and the rest. */
interface FormatSection {
  /** `[<1]` and the like, verbatim; empty when the section has none. */
  condition: string;
  /** Everything else, verbatim: what the section prints. */
  body: string;
  /** True for a text section (`@`), which a number never selects. */
  text: boolean;
}

function sectionsOf(code: string): FormatSection[] {
  const sections: FormatSection[] = [{ condition: '', body: '', text: false }];
  // Tokenized rather than split on `;`, which also turns up inside a quoted
  // literal ("a;b") and after a backslash.
  for (const token of tokenize(code)) {
    const section = sections[sections.length - 1];
    if (token.type === TOKEN_BREAK) {
      sections.push({ condition: '', body: '', text: false });
    } else if (token.type === TOKEN_CONDITION) {
      section.condition += token.raw;
    } else {
      section.body += token.raw;
      section.text ||= token.type === TOKEN_TEXT;
    }
  }
  return sections;
}

/**
 * The format to show a 1904 serial with once it has been shifted, or undefined
 * when the value is not shown as a calendar date and must not be shifted.
 *
 * A format code can hold several sections and the value picks one, by sign or
 * by a condition: `[<1]h:mm;yyyy-mm-dd` shows the first six hours of a day as
 * a time and anything later as a date. So the question is not whether the code
 * has a calendar part but whether the section this value lands in has one, and
 * the value that decides is the one stored in the file, before any shift.
 *
 * Which section that is gets asked of numfmt rather than worked out here: each
 * section's body is swapped for its own index as a literal, its condition
 * kept, and the stored value formatted with the result. A value no section
 * accepts answers with something other than an index and is left alone.
 *
 * The section comes back without its condition. The shifted serial is 1462
 * days on from the value that chose it, and testing the condition a second
 * time against that would send it to a different section.
 */
function calendarFormatFor(code: string, value: number): string | undefined {
  try {
    const sections = sectionsOf(code);
    if (sections.length === 1) {
      return isCalendarCode(code) ? code : undefined;
    }
    const probe = sections
      .map((section, i) => (section.text ? '@' : `${section.condition}"${i}"`))
      .join(';');
    const answer = formatNumber(probe, value);
    // A negative value can come back with its sign in front of the index.
    const index = typeof answer === 'string' ? /^-?(\d)$/.exec(answer)?.[1] : undefined;
    const active = index === undefined ? undefined : sections[Number(index)];
    return active !== undefined && isCalendarCode(active.body) ? active.body : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A number under the `General` format.
 *
 * Excel's General is a width-sensitive algorithm involving the column width,
 * which a preview that re-flows columns cannot reproduce and should not pretend
 * to. JavaScript's own shortest-round-trip output is the honest approximation,
 * except for exponent formatting, where `1e+21` is not something a reader expects
 * in a cell.
 */
function generalNumber(value: number): string {
  return Number.isFinite(value) ? String(value) : '';
}
