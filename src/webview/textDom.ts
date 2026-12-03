// The DOM half of Markdown comments: the displayed text of the rendered document,
// and the way back from a place in that text to a Range on the page. The matching
// itself is pure and lives in src/webview/textAnchor.ts.
//
// The text is read from the rendered nodes, never from the Markdown source, and
// nothing here changes the DOM: no wrapping of a quote in an element, so copy,
// export and edit-in-place see the page exactly as before. A comment is shown with
// the CSS Custom Highlight API (`CSS.highlights`) over Ranges built here.
import type { AnchorBlock, AnchorDoc } from './textAnchor';

/** Subtrees that are not displayed text: viewer chrome, hidden MathML, diagrams, code that will not show. */
const SKIPPED =
  '[data-mc-ignore], .katex-mathml, svg, script, style, template, textarea, pre.mermaid-src';

/** Elements that start a new line of displayed text. */
const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'DD',
  'DETAILS',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'SUMMARY',
  'TABLE',
  'TBODY',
  'TD',
  'TFOOT',
  'TH',
  'THEAD',
  'TR',
  'UL',
]);

/** Whether an element is not displayed (`hidden`, `display: none`), with everything inside it. */
function notDisplayed(el: Element): boolean {
  if (el.hasAttribute('hidden')) {
    return true;
  }
  try {
    return getComputedStyle(el).display === 'none';
  } catch {
    return false;
  }
}

/** Whether `node` is inside content the text skips, or is itself a skipped element. */
export function inSkipped(node: Node | null, root: Node): boolean {
  let n: Node | null = node;
  while (n && n !== root) {
    if (
      n.nodeType === Node.ELEMENT_NODE &&
      ((n as Element).matches(SKIPPED) || notDisplayed(n as Element))
    ) {
      return true;
    }
    n = n.parentNode;
  }
  return false;
}

function blockOf(node: Node, root: Node): Node {
  let n: Node | null = node.parentNode;
  while (n && n !== root) {
    if (n.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((n as Element).tagName)) {
      return n;
    }
    n = n.parentNode;
  }
  return root;
}

const insidePre = (node: Node, root: Node): boolean => {
  for (let n: Node | null = node.parentNode; n && n !== root; n = n.parentNode) {
    if (n.nodeType === Node.ELEMENT_NODE && (n as Element).tagName === 'PRE') {
      return true;
    }
  }
  return false;
};

/** The displayed text of a page, with the way back from an offset in it to the DOM. */
export interface DomText {
  doc: AnchorDoc;
  /** The offset in `doc.text` of a DOM boundary (a text node and an offset, or an element and a child index). */
  offsetAt(container: Node, offset: number): number;
  /** The Range covering `[start, end)` of `doc.text`, or null when it is empty or out of range. */
  rangeFor(start: number, end: number): Range | null;
  /** The text offset a point inside the page maps to, or null when it is not in displayed text. */
  offsetOfPoint(container: Node, offset: number): number | null;
}

interface Piece {
  node: Text;
  /** For each offset in the node, the text offset reached before that character. */
  offs: Int32Array;
}

/**
 * Read the displayed text under `root`. Text nodes are taken in document order;
 * each run of whitespace becomes one character; a block boundary or a `<br>` becomes
 * one `\n` (a line break inside `<pre>` too); and the viewer's own chrome, hidden
 * MathML and diagrams are left out. Blocks are the elements with `data-source-line`,
 * whose lines are the 0-based first line and exclusive end the renderer wrote,
 * returned 1-based and inclusive.
 */
export function readDisplayedText(root: HTMLElement): DomText {
  const pieces: Piece[] = [];
  const charNode: number[] = [];
  const charOff: number[] = [];
  const out: string[] = [];
  let length = 0;
  let pendingBreak = false;
  let prevBlock: Node | null = null;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(n) {
      if (
        n.nodeType === Node.ELEMENT_NODE &&
        ((n as Element).matches(SKIPPED) || notDisplayed(n as Element))
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      if ((n as Element).tagName === 'BR') {
        pendingBreak = true;
      }
      continue;
    }
    const node = n as Text;
    const data = node.data;
    const block = blockOf(node, root);
    const pre = insidePre(node, root);
    const offs = new Int32Array(data.length + 1);
    const index = pieces.length;
    for (let i = 0; i < data.length; i++) {
      offs[i] = length;
      const ch = data[i];
      if (/\s/.test(ch)) {
        const last = length > 0 ? out[length - 1] : '';
        // A whitespace character in a code block that is a line break is kept as one.
        const sep = pre && (ch === '\n' || ch === '\r') ? '\n' : ' ';
        if (last === '' || last === ' ' || last === '\n') {
          if (sep === '\n' && last === ' ') {
            out[length - 1] = '\n';
          }
          continue;
        }
        out.push(sep);
      } else {
        // The first character of a node in another block (or after a `<br>`) opens a new line.
        if (
          length > 0 &&
          (pendingBreak || (prevBlock !== null && block !== prevBlock)) &&
          out[length - 1] !== '\n'
        ) {
          if (out[length - 1] === ' ') {
            out[length - 1] = '\n';
          } else {
            // The break sits at the end of the previous text, owned by no character here.
            charNode.push(charNode[length - 1] ?? index);
            charOff.push((charOff[length - 1] ?? -1) + 1);
            out.push('\n');
            length++;
            offs[i] = length;
          }
        }
        pendingBreak = false;
        prevBlock = block;
        out.push(ch);
      }
      charNode.push(index);
      charOff.push(i);
      length++;
    }
    offs[data.length] = length;
    pieces.push({ node, offs });
    if (/\S/.test(data)) {
      prevBlock = block;
    }
  }

  // Blocks, from the elements the renderer marked with their source lines.
  const nodeIndex = new Map<Node, number>(pieces.map((p, i) => [p.node, i]));

  /** The index of the first piece at or after the boundary, via document order. */
  function pieceAtOrAfter(container: Node, offset: number): number {
    const probe = document.createRange();
    probe.setStart(container, offset);
    probe.collapse(true);
    let lo = 0;
    let hi = pieces.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      // comparePoint: -1 when the node start is before the boundary, 0 or 1 otherwise.
      if (probe.comparePoint(pieces[mid].node, 0) < 0) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  function offsetAt(container: Node, offset: number): number {
    const own = nodeIndex.get(container);
    if (own !== undefined) {
      const offs = pieces[own].offs;
      return offs[Math.min(Math.max(offset, 0), offs.length - 1)];
    }
    const at = pieceAtOrAfter(container, offset);
    return at >= pieces.length ? length : pieces[at].offs[0];
  }

  const blocks: AnchorBlock[] = [];
  for (const el of root.querySelectorAll<HTMLElement>('[data-source-line]')) {
    const line = Number(el.dataset.sourceLine);
    if (!Number.isInteger(line) || line < 0 || inSkipped(el, root)) {
      continue;
    }
    const endExclusive = Number(el.dataset.sourceEnd);
    const first = line + 1;
    // A block with no end (a footnote) is one line; the end is exclusive and 0-based,
    // which is the 1-based inclusive last line.
    const last = Number.isInteger(endExclusive) && endExclusive > line ? endExclusive : first;
    const start = offsetAt(el, 0);
    const end = offsetAt(el, el.childNodes.length);
    if (end > start) {
      blocks.push({ start, end, first, last });
    }
  }

  const text = out.join('');
  return {
    doc: { text, blocks },
    offsetAt,
    offsetOfPoint(container, offset) {
      if (inSkipped(container, root) || !root.contains(container)) {
        return null;
      }
      return offsetAt(container, offset);
    },
    rangeFor(start, end) {
      if (start < 0 || end > length || end <= start) {
        return null;
      }
      const a = pieces[charNode[start]];
      const b = pieces[charNode[end - 1]];
      if (!a || !b) {
        return null;
      }
      const range = document.createRange();
      range.setStart(a.node, charOff[start]);
      range.setEnd(b.node, Math.min(charOff[end - 1] + 1, b.node.length));
      return range;
    },
  };
}
