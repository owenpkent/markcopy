// The DOM half of Markdown comments (src/webview/textDom.ts) in jsdom: the displayed
// text read from rendered HTML, and the Range for an offset in it.
import { describe, it, expect } from 'vitest';
import { readDisplayedText } from '../src/webview/textDom';
import { describeSelection, findQuote } from '../src/webview/textAnchor';

function page(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.replaceChildren(root);
  return root;
}

describe('readDisplayedText', () => {
  it('collapses whitespace, separates blocks with a newline, and numbers lines 1-based', () => {
    const root = page(
      '<h1 data-source-line="0" data-source-end="1">Title  here</h1>\n' +
        '<p data-source-line="2" data-source-end="4">First line\nsecond <b>bold</b>text.</p>\n' +
        '<ul data-source-line="5" data-source-end="7"><li>one</li>\n<li>two</li></ul>',
    );
    const dom = readDisplayedText(root);
    expect(dom.doc.text).toBe('Title here\nFirst line second boldtext.\none\ntwo');
    expect(dom.doc.blocks.map((b) => [b.first, b.last])).toEqual([
      [1, 1],
      [3, 4],
      [6, 7],
    ]);
    const [h, p] = dom.doc.blocks;
    expect(dom.doc.text.slice(h.start, h.end).trim()).toBe('Title here');
    expect(dom.doc.text.slice(p.start, p.end).trim()).toBe('First line second boldtext.');
  });

  it('treats a block with no end as one line, and <br> as a line break', () => {
    const root = page('<p data-source-line="3">a<br>b</p>');
    const dom = readDisplayedText(root);
    expect(dom.doc.text).toBe('a\nb');
    expect(dom.doc.blocks[0]).toMatchObject({ first: 4, last: 4 });
  });

  it('leaves out viewer chrome, hidden MathML, diagrams and text fields', () => {
    const root = page(
      '<div data-source-line="0" data-source-end="1">Shown ' +
        '<span data-mc-ignore>chrome</span>' +
        '<span class="katex-mathml">annotation</span>' +
        '<svg><text>diagram</text></svg>' +
        '<textarea>editing</textarea>' +
        '<pre class="mermaid-src">graph</pre>text</div>',
    );
    expect(readDisplayedText(root).doc.text).toBe('Shown text');
  });

  it('leaves out hidden subtrees, so they never reach a quote or its context', () => {
    const root = page(
      '<p data-source-line="0" data-source-end="1">before <span hidden>SECRET</span>' +
        '<span style="display: none">gone <b>too</b></span>after, and <em>more</em> text.</p>',
    );
    const dom = readDisplayedText(root);
    expect(dom.doc.text).toBe('before after, and more text.');
    // A selection across the hidden span, and the context beside it.
    const from = dom.doc.text.indexOf('before');
    const picked = describeSelection(dom.doc, from, dom.doc.text.indexOf('and'));
    expect(picked?.quote.exact).toBe('before after,');
    const inner = describeSelection(
      dom.doc,
      dom.doc.text.indexOf('after'),
      dom.doc.text.indexOf(','),
    );
    expect(inner?.quote).toMatchObject({ exact: 'after', prefix: 'before ' });
    expect(JSON.stringify(picked)).not.toMatch(/SECRET|gone/);
    // The range's ends sit in shown text (it spans the hidden span, which is not displayed).
    const r = dom.rangeFor(from, from + 'before after'.length)!;
    expect(r.startContainer.textContent).toBe('before ');
    expect(r.endContainer.textContent).toBe('after, and ');
  });

  it('leaves out visibility: hidden text and a closed details body, quote and context', () => {
    const root = page(
      '<p data-source-line="0" data-source-end="1">one <span style="visibility: hidden">HIDDEN</span>two ' +
        '<span style="visibility: hidden"><b style="visibility: visible">shown</b></span> three</p>' +
        '<details data-source-line="2" data-source-end="5"><summary>Title</summary>' +
        'direct <em>CLOSEDBODY</em></details>' +
        '<details open data-source-line="6" data-source-end="8"><summary>Open</summary>openbody</details>',
    );
    const dom = readDisplayedText(root);
    expect(dom.doc.text).not.toMatch(/HIDDEN|CLOSEDBODY|direct/);
    expect(dom.doc.text).toContain('one two');
    expect(dom.doc.text).toContain('shown');
    expect(dom.doc.text).toContain('Title');
    expect(dom.doc.text).toContain('openbody');
    const at = dom.doc.text.indexOf('two');
    const d = describeSelection(dom.doc, at, at + 3)!;
    expect(d.quote).toMatchObject({ exact: 'two', prefix: 'one ' });
  });

  it('shows text in a display: contents element that checkVisibility reports as not visible', () => {
    (Element.prototype as unknown as { checkVisibility: unknown }).checkVisibility = function (
      this: Element,
    ) {
      // As Chromium: an element with no box of its own is not "visible".
      return getComputedStyle(this).display !== 'contents' && !this.classList.contains('gone');
    };
    try {
      const root = page(
        '<p data-source-line="0" data-source-end="1">a <span style="display: contents">shown <b>too</b></span> ' +
          '<span class="gone">GONE</span> <span style="display: contents; visibility: hidden">HID</span> z</p>' +
          '<div class="gone"><span style="display: contents">inside</span></div>',
      );
      expect(readDisplayedText(root).doc.text).toBe('a shown too z');
    } finally {
      delete (Element.prototype as unknown as { checkVisibility?: unknown }).checkVisibility;
    }
  });

  it('keeps a <br> inside a code block as a line break in the quote, and it anchors', () => {
    const root = page(
      '<div data-source-line="0" data-source-end="3"><ul><li><pre>first<br>second</pre></li></ul></div>',
    );
    const dom = readDisplayedText(root);
    expect(dom.doc.text).toBe('first\nsecond');
    const d = describeSelection(dom.doc, 0, dom.doc.text.length)!;
    const exact = dom.verbatim(d.start, d.end);
    expect(exact).toBe('first\nsecond');
    const found = findQuote(dom.doc, { exact: exact! });
    expect(found && [found.start, found.end]).toEqual([d.start, d.end]);
    // A trailing space before the break, and two lines of code around it.
    const spaced = readDisplayedText(
      page('<pre data-source-line="0" data-source-end="2">a <br>b</pre>'),
    );
    const sd = describeSelection(spaced.doc, 0, spaced.doc.text.length)!;
    expect(spaced.verbatim(sd.start, sd.end)).toBe('a \nb');
  });

  it('keeps each <br> in a code quote at its place, with the indent after it, and it anchors', () => {
    const rows: [string, string][] = [
      ['if ok:<br>    run()', 'if ok:\n    run()'],
      ['first<br><br>second', 'first\n\nsecond'],
      ['a<br>  b<br>c', 'a\n  b\nc'],
      ['<div>first</div><div>second</div>', 'first\nsecond'],
      ['<div>a</div>b<br>c', 'a\nb\nc'],
      ['<div>first\n</div><div>second</div>', 'first\nsecond'],
      ['x<div>y</div><br>z', 'x\ny\nz'],
    ];
    for (const [html, want] of rows) {
      const root = page(`<pre data-source-line="0" data-source-end="3">${html}</pre>`);
      const dom = readDisplayedText(root);
      const d = describeSelection(dom.doc, 0, dom.doc.text.length)!;
      const exact = dom.verbatim(d.start, d.end);
      expect(exact, html).toBe(want);
      const found = findQuote(dom.doc, { exact: exact! });
      expect(found && [found.start, found.end], html).toEqual([d.start, d.end]);
    }
  });

  it('judges text by its own visibility: a visible override inside a hidden parent shows', () => {
    const html =
      '<p data-source-line="0" data-source-end="1">a <span style="visibility: hidden">' +
      '<i>nested</i><b style="display: contents; visibility: visible">shown </b>' +
      '<u style="visibility: visible">also</u></span> z</p>';
    const want = 'a shown also z';
    expect(readDisplayedText(page(html)).doc.text).toBe(want);
    // As Chromium answers: no box means not visible, and the visibility option is honoured.
    (Element.prototype as unknown as { checkVisibility: unknown }).checkVisibility = function (
      this: Element,
      options?: { visibilityProperty?: boolean },
    ) {
      const style = getComputedStyle(this);
      if (style.display === 'contents') return false;
      return !(options?.visibilityProperty && style.visibility === 'hidden');
    };
    try {
      expect(readDisplayedText(page(html)).doc.text).toBe(want);
    } finally {
      delete (Element.prototype as unknown as { checkVisibility?: unknown }).checkVisibility;
    }
  });

  it('builds a code quote from the visible text only, with its original spacing', () => {
    const root = page(
      '<pre data-source-line="0" data-source-end="3"><code>if ok:\n    first <span hidden>omitted</span>last\n</code></pre>',
    );
    const dom = readDisplayedText(root);
    expect(dom.doc.text.trim()).toBe('if ok:\nfirst last');
    const d = describeSelection(dom.doc, 0, dom.doc.text.trimEnd().length)!;
    expect(dom.verbatim(d.start, d.end)).toBe('if ok:\n    first last');
  });

  it('uses the browser checkVisibility when there is one', () => {
    const calls: Element[] = [];
    (Element.prototype as unknown as { checkVisibility: unknown }).checkVisibility = function (
      this: Element,
    ) {
      calls.push(this);
      return !this.classList.contains('gone');
    };
    try {
      const root = page(
        '<p data-source-line="0" data-source-end="1">keep <span class="gone">GONE</span> this</p>',
      );
      expect(readDisplayedText(root).doc.text).toBe('keep this');
      expect(calls.length).toBeGreaterThan(0);
    } finally {
      delete (Element.prototype as unknown as { checkVisibility?: unknown }).checkVisibility;
    }
  });

  it('gives a code block selection back as written, indentation and all, and still anchors it', () => {
    const root = page(
      '<pre data-source-line="0" data-source-end="4"><code>if enabled:\n    save()\n</code></pre>',
    );
    const dom = readDisplayedText(root);
    expect(dom.doc.text.trim()).toBe('if enabled:\nsave()');
    const text = dom.doc.text;
    const d = describeSelection(dom.doc, 0, text.trimEnd().length)!;
    expect(dom.verbatim(d.start, d.end)).toBe('if enabled:\n    save()');
    // A quote kept verbatim still finds its place: matching collapses the spacing.
    const found = findQuote(dom.doc, { exact: 'if enabled:\n    save()' });
    expect(found && [found.start, found.end]).toEqual([d.start, d.end]);
    // Not in a code block: no verbatim form.
    const para = page('<p data-source-line="0" data-source-end="1">a  b</p>');
    const pd = readDisplayedText(para);
    expect(pd.verbatim(0, 3)).toBeNull();
  });

  it('keeps line breaks inside a code block', () => {
    const root = page('<pre data-source-line="0" data-source-end="3"><code>a\nb\n</code></pre>');
    expect(readDisplayedText(root).doc.text.trim()).toBe('a\nb');
  });

  it('maps an offset range to a DOM range across inline elements and blocks', () => {
    const root = page(
      '<p data-source-line="0" data-source-end="1">Hello <em>big</em> world</p>' +
        '<p data-source-line="2" data-source-end="3">Next block</p>',
    );
    const dom = readDisplayedText(root);
    const at = dom.doc.text.indexOf('big');
    expect(dom.rangeFor(at, at + 3)!.toString()).toBe('big');
    const m = findQuote(dom.doc, { exact: 'world\nNext' })!;
    const range = dom.rangeFor(m.start, m.end)!;
    expect(range.startContainer.textContent).toBe(' world');
    expect(range.endContainer.textContent).toBe('Next block');
    expect(range.toString()).toBe(' worldNext block'.slice(1, 6) + 'Next');
    expect(dom.rangeFor(5, 5)).toBeNull();
    expect(dom.rangeFor(0, 9999)).toBeNull();
  });

  it('turns a selection into a quote and lines, and the quote back into the same range', () => {
    const root = page(
      '<p data-source-line="4" data-source-end="5">Alpha beta gamma delta.</p>' +
        '<p data-source-line="6" data-source-end="7">Epsilon zeta.</p>',
    );
    const dom = readDisplayedText(root);
    const a = root.querySelectorAll('p')[0].firstChild!;
    const b = root.querySelectorAll('p')[1].firstChild!;
    const start = dom.offsetAt(a, 6);
    const end = dom.offsetAt(b, 7);
    const d = describeSelection(dom.doc, start, end)!;
    expect(d.quote.exact).toBe('beta gamma delta.\nEpsilon');
    expect(d.lines).toEqual([5, 7]);
    const m = findQuote(dom.doc, d.quote, d.lines)!;
    const range = dom.rangeFor(m.start, m.end)!;
    expect(range.startContainer).toBe(a);
    expect(range.startOffset).toBe(6);
    expect(range.endContainer).toBe(b);
    expect(range.endOffset).toBe(7);
  });

  it('maps an element boundary, and refuses a point in skipped content', () => {
    const root = page(
      '<p data-source-line="0" data-source-end="1">One <span data-mc-ignore>x</span>two</p>',
    );
    const dom = readDisplayedText(root);
    const p = root.querySelector('p')!;
    expect(dom.offsetAt(p, 0)).toBe(0);
    expect(dom.offsetAt(p, p.childNodes.length)).toBe(dom.doc.text.length);
    expect(dom.offsetOfPoint(root.querySelector('span')!.firstChild!, 0)).toBeNull();
    expect(dom.offsetOfPoint(p.firstChild!, 1)).toBe(1);
  });
});
