// Where a Markdown comment's quote is in the document now. Pure: no DOM, so it is
// unit-tested directly (tests/textAnchor.test.ts) and fuzz-free by construction.
//
// A comment is stored as a `quote` (the text it is about, with up to 32 characters
// either side) and the source `lines` of its blocks, in the OK Studio review format
// (`media: text`). The quote is the text as the preview displays it, never Markdown
// source, so it survives a rewrite of the syntax and is what another reader of the
// sidecar sees. The page cannot trust that text to be where it was: the document
// is edited. `findQuote` looks for `exact` in the displayed text again and, when
// the text is there more than once, picks the occurrence whose surroundings and
// position agree best with what was stored.
//
// The displayed text (`AnchorDoc.text`) is built by src/webview/textDom.ts: each run
// of whitespace is one character, and a block boundary is one `\n`. Matching treats
// that `\n` as a space, so a quote typed in one paragraph and a quote that spans two
// are both found whatever whitespace the DOM or `selection.toString()` used.

/** A source block's span in the displayed text, and its lines (1-based, inclusive). */
export interface AnchorBlock {
  /** First character of the block in `AnchorDoc.text`. */
  start: number;
  /** One past its last character. */
  end: number;
  first: number;
  last: number;
}

export interface AnchorDoc {
  /** Displayed text: whitespace runs collapsed to one character, `\n` between blocks. */
  text: string;
  blocks: AnchorBlock[];
}

export interface AnchorQuote {
  exact: string;
  prefix?: string;
  suffix?: string;
}

/** `[first, last]`, 1-based inclusive source lines. */
export type AnchorLines = [number, number];

export interface AnchorMatch {
  /** Offsets into `AnchorDoc.text`, `end` exclusive. */
  start: number;
  end: number;
  /** 0 to 2.35: context agreement (0 to 2) plus the lines hint (0 to 0.35). Higher is better. */
  score: number;
}

/** Context kept either side of a quote. */
export const CONTEXT_CHARS = 32;

/** Most occurrences of a short quote considered: a quote of "a" is everywhere. */
const MAX_CANDIDATES = 2000;

const WS = /\s+/g;

/** Whitespace as one space, ends untouched: how stored text is compared. */
const flat = (s: string): string => s.replace(WS, ' ');

/** The same text with `\n` as a space, one character each, so offsets stay put. */
const matchable = (text: string): string => text.replace(/\n/g, ' ');

/** Is `ch` whitespace for the purposes of trimming a quote's edges? */
const isSpace = (ch: string): boolean => /\s/.test(ch);

/**
 * The innermost block holding the character at `pos` (the smallest span, the later
 * one on a tie), or undefined when none does. A nested block, a footnote inside
 * the footnotes section, is more exact than the section around it.
 */
function blockAt(blocks: readonly AnchorBlock[], pos: number): AnchorBlock | undefined {
  let best: AnchorBlock | undefined;
  for (const b of blocks) {
    if (pos >= b.start && pos < b.end && (!best || b.end - b.start <= best.end - best.start)) {
      best = b;
    }
  }
  return best;
}

/**
 * What to store for a selection that covers `[start, end)` of the displayed text:
 * the quote, trimmed of the whitespace the selection picked up at its edges, with
 * context, and the lines from the block at the first character to the block at the
 * last. Null when nothing but whitespace is selected or an end is outside every block.
 */
export function describeSelection(
  doc: AnchorDoc,
  start: number,
  end: number,
): { quote: AnchorQuote; lines: AnchorLines; start: number; end: number } | null {
  const { text } = doc;
  let s = Math.max(0, start);
  let e = Math.min(text.length, end);
  while (s < e && isSpace(text[s])) {
    s++;
  }
  while (e > s && isSpace(text[e - 1])) {
    e--;
  }
  if (e <= s) {
    return null;
  }
  const first = blockAt(doc.blocks, s);
  const last = blockAt(doc.blocks, e - 1);
  if (!first || !last) {
    return null;
  }
  const quote: AnchorQuote = { exact: text.slice(s, e) };
  const prefix = text.slice(Math.max(0, s - CONTEXT_CHARS), s);
  const suffix = text.slice(e, e + CONTEXT_CHARS);
  if (prefix) {
    quote.prefix = prefix;
  }
  if (suffix) {
    quote.suffix = suffix;
  }
  // `start` and `end` are the trimmed offsets, so a caller can read the same span verbatim.
  return { quote, lines: [first.first, Math.max(first.first, last.last)], start: s, end: e };
}

/**
 * How well the stored context agrees with the text beside the occurrence: the
 * run of matching characters counted outward from the quote, over the length of
 * the stored context, so 1 is a full match and 0 none. Whitespace at the outer end
 * of either side is ignored, since a stored prefix may keep a space the text lost.
 */
function agreement(stored: string | undefined, actual: string, side: 'before' | 'after'): number {
  const want = side === 'before' ? flat(stored ?? '').trimStart() : flat(stored ?? '').trimEnd();
  if (!want) {
    return 0;
  }
  // Compare outward from the quote, so the characters nearest it count first.
  const a = side === 'before' ? [...actual].reverse().join('') : actual;
  const w = side === 'before' ? [...want].reverse().join('') : want;
  let n = 0;
  while (n < w.length && n < a.length && w[n] === a[n]) {
    n++;
  }
  return n / w.length;
}

/** The gap in lines between two ranges: 0 when they touch or overlap. */
function lineGap(a: AnchorLines, b: AnchorLines): number {
  if (a[1] < b[0]) {
    return b[0] - a[1];
  }
  if (b[1] < a[0]) {
    return a[0] - b[1];
  }
  return 0;
}

/** Positions of `needle` in `hay`, at most `MAX_CANDIDATES` of them, in `[from, to)`. */
function occurrences(hay: string, needle: string, from = 0, to = hay.length): number[] {
  const found: number[] = [];
  for (
    let at = hay.indexOf(needle, from);
    at >= 0 && at + needle.length <= to && found.length < MAX_CANDIDATES;
    at = hay.indexOf(needle, at + 1)
  ) {
    found.push(at);
  }
  return found;
}

/**
 * The occurrences of `exact` worth scoring, earliest first. A quote that is everywhere is
 * capped, so the likely ones are collected before the capped scan: those with the stored
 * context beside them, and those inside the blocks of the stored lines. Without this the
 * right occurrence of a short quote far into a long document would never be scored.
 */
function candidates(
  hay: string,
  doc: AnchorDoc,
  exact: string,
  quote: AnchorQuote,
  lines: AnchorLines | undefined,
): number[] {
  const all = new Set<number>(occurrences(hay, exact));
  if (all.size >= MAX_CANDIDATES) {
    const before = flat(quote.prefix ?? '').slice(-CONTEXT_CHARS);
    const after = flat(quote.suffix ?? '').slice(0, CONTEXT_CHARS);
    for (const [pre, post] of [
      [before, after],
      [before, ''],
      ['', after],
    ]) {
      if (pre || post) {
        for (const at of occurrences(hay, pre + exact + post)) {
          all.add(at + pre.length);
        }
      }
    }
    if (lines) {
      // One window over all the hinted blocks, so a quote that crosses blocks is inside it.
      let from = Infinity;
      let to = -1;
      for (const b of doc.blocks) {
        if (b.last >= lines[0] && b.first <= lines[1]) {
          from = Math.min(from, b.start);
          to = Math.max(to, b.end);
        }
      }
      if (to >= 0) {
        for (const at of occurrences(hay, exact, from, to)) {
          all.add(at);
        }
      }
    }
  }
  return [...all].sort((a, b) => a - b);
}

/**
 * The best occurrence of `quote.exact` in the document, or null when the text is
 * gone. Occurrences are scored on how much of the stored prefix and suffix sit
 * beside them (each 0 to 1), plus a lines hint: 0.25 when the occurrence's blocks
 * overlap the stored `lines`, and up to 0.1 more the nearer they are. Context
 * therefore decides between repeats; the hint settles what context cannot (no
 * context stored, or the same context twice) and breaks near ties. The earliest
 * occurrence wins an exact tie.
 */
export function findQuote(
  doc: AnchorDoc,
  quote: AnchorQuote,
  lines?: AnchorLines,
): AnchorMatch | null {
  const exact = flat(quote.exact).trim();
  if (!exact) {
    return null;
  }
  const hay = matchable(doc.text);
  let best: AnchorMatch | null = null;
  for (const at of candidates(hay, doc, exact, quote, lines)) {
    const end = at + exact.length;
    let score =
      agreement(quote.prefix, hay.slice(Math.max(0, at - CONTEXT_CHARS * 2), at), 'before') +
      agreement(quote.suffix, hay.slice(end, end + CONTEXT_CHARS * 2), 'after');
    if (lines) {
      const first = blockAt(doc.blocks, at);
      const last = blockAt(doc.blocks, end - 1);
      if (first && last) {
        const gap = lineGap([first.first, Math.max(first.first, last.last)], lines);
        score += gap === 0 ? 0.25 + 0.1 : 0.1 / (1 + gap);
      }
    }
    if (!best || score > best.score) {
      best = { start: at, end, score };
    }
  }
  return best;
}

/** One note's place for ordering: where it was found, or null when it was not. */
export interface Placed<T> {
  note: T;
  match: AnchorMatch | null;
}

/**
 * Notes in document order, then the ones whose text was not found, in their
 * original order. Two notes on the same text keep their original order.
 */
export function inDocumentOrder<T>(placed: readonly Placed<T>[]): Placed<T>[] {
  const found = placed
    .map((p, i) => ({ p, i }))
    .filter((x) => x.p.match !== null)
    .sort(
      (a, b) =>
        (a.p.match as AnchorMatch).start - (b.p.match as AnchorMatch).start ||
        (a.p.match as AnchorMatch).end - (b.p.match as AnchorMatch).end ||
        a.i - b.i,
    )
    .map((x) => x.p);
  return [...found, ...placed.filter((p) => p.match === null)];
}

/** A short single-line snippet of a quote for the panel: whitespace flattened, cut at `max`. */
export function snippet(exact: string, max = 80): string {
  const s = flat(exact).trim();
  const chars = [...s];
  return chars.length <= max ? s : `${chars.slice(0, max - 1).join('')}…`;
}
