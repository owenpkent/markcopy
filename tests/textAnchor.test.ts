// @vitest-environment node
//
// The pure matcher for Markdown comments (src/webview/textAnchor.ts): finding a
// stored quote again after the document has changed.
import { describe, it, expect } from 'vitest';
import {
  CONTEXT_CHARS,
  describeSelection,
  findQuote,
  inDocumentOrder,
  snippet,
  type AnchorBlock,
  type AnchorDoc,
} from '../src/webview/textAnchor';

/** A document from paragraphs: each is a block on its own source lines, joined by `\n`. */
function docOf(paras: Array<string | { text: string; first: number; last: number }>): AnchorDoc {
  let text = '';
  const blocks: AnchorBlock[] = [];
  let line = 1;
  for (const p of paras) {
    const t = typeof p === 'string' ? p : p.text;
    const first = typeof p === 'string' ? line : p.first;
    const last = typeof p === 'string' ? line : p.last;
    if (text) {
      text += '\n';
    }
    blocks.push({ start: text.length, end: text.length + t.length, first, last });
    text += t;
    line = last + 2;
  }
  return { text, blocks };
}

const slice = (doc: AnchorDoc, m: { start: number; end: number } | null) =>
  m ? doc.text.slice(m.start, m.end) : null;

describe('findQuote', () => {
  it('finds a quote that occurs once, with or without context', () => {
    const doc = docOf(['The quick brown fox jumps over the lazy dog.']);
    const m = findQuote(doc, { exact: 'brown fox' });
    expect(slice(doc, m)).toBe('brown fox');
    expect(m?.start).toBe(10);
    expect(findQuote(doc, { exact: 'brown fox', prefix: 'quick ', suffix: ' jumps' })?.start).toBe(
      10,
    );
  });

  it('returns null when the text is gone or the quote is empty', () => {
    const doc = docOf(['The quick brown fox.']);
    expect(findQuote(doc, { exact: 'brown cat' })).toBeNull();
    expect(findQuote(doc, { exact: '' })).toBeNull();
    expect(findQuote(doc, { exact: '   ' })).toBeNull();
    expect(findQuote(docOf([]), { exact: 'x' })).toBeNull();
  });

  it('treats whitespace in the quote as the page does: any run is one space', () => {
    const doc = docOf(['one two three four']);
    // The page text collapses runs, so a quote written with a newline or a double
    // space (selection.toString() of wrapped text) still matches.
    expect(slice(doc, findQuote(doc, { exact: 'two  three' }))).toBe('two three');
  });

  it('matches a stored newline against a block boundary or a space', () => {
    const doc = docOf(['First paragraph.', 'Second paragraph.']);
    expect(doc.text).toBe('First paragraph.\nSecond paragraph.');
    // Stored with a newline (the page's own separator), with a space, or with a blank line.
    for (const exact of [
      'paragraph.\nSecond',
      'paragraph. Second',
      'paragraph.\n\nSecond',
      'paragraph.\r\nSecond',
    ]) {
      expect(findQuote(doc, { exact })?.start, JSON.stringify(exact)).toBe(6);
    }
  });

  it('chooses between repeats by the text around them', () => {
    const doc = docOf(['Yes, it works.', 'Maybe. Yes, it fails.', 'No. Yes, it ends.']);
    const quote = (prefix: string, suffix: string) => ({ exact: 'Yes', prefix, suffix });
    const at = (prefix: string, suffix: string) => findQuote(doc, quote(prefix, suffix))!.start;
    expect(at('', ', it works')).toBe(doc.text.indexOf('Yes, it works'));
    expect(at('Maybe. ', ', it fails')).toBe(doc.text.indexOf('Yes, it fails'));
    expect(at('No. ', ', it ends')).toBe(doc.text.indexOf('Yes, it ends'));
    // Only the prefix, or only the suffix, is enough.
    expect(at('No. ', '')).toBe(doc.text.indexOf('Yes, it ends'));
    expect(at('', ', it fails')).toBe(doc.text.indexOf('Yes, it fails'));
  });

  it('still finds the right repeat when the text around it was edited', () => {
    const before = docOf(['Alpha beta gamma. Yes. Delta epsilon zeta.', 'Other Yes here.']);
    const stored = describeSelection(
      before,
      before.text.indexOf('Yes.'),
      before.text.indexOf('Yes.') + 3,
    )!;
    // The sentence after it changed, and the one before gained words.
    const after = docOf(['Alpha beta big gamma. Yes. Something else entirely.', 'Other Yes here.']);
    const m = findQuote(after, stored.quote, stored.lines)!;
    expect(m.start).toBe(after.text.indexOf('Yes.'));
    expect(m.start).toBeLessThan(after.text.indexOf('Other'));
  });

  it('uses the lines hint when there is no context to tell repeats apart', () => {
    const doc = docOf(['Todo.', 'Todo.', 'Todo.']);
    // Blocks are on source lines 1, 3 and 5.
    expect(findQuote(doc, { exact: 'Todo.' }, [3, 3])!.start).toBe(6);
    expect(findQuote(doc, { exact: 'Todo.' }, [5, 5])!.start).toBe(12);
    expect(findQuote(doc, { exact: 'Todo.' }, [1, 1])!.start).toBe(0);
    // Nearest to the hint when none is inside it.
    expect(findQuote(doc, { exact: 'Todo.' }, [4, 4])!.start).toBe(6);
    expect(findQuote(doc, { exact: 'Todo.' }, [99, 99])!.start).toBe(12);
    // No hint at all: the first one.
    expect(findQuote(doc, { exact: 'Todo.' })!.start).toBe(0);
  });

  it('lets context outrank the lines hint, because lines shift when text is added above', () => {
    const doc = docOf(['Intro.', 'Note: Todo. After one.', 'Note: Todo. After two.']);
    const m = findQuote(doc, { exact: 'Todo.', prefix: 'Note: ', suffix: ' After two.' }, [3, 3])!;
    expect(m.start).toBe(doc.text.lastIndexOf('Todo.'));
    // The hint points at the first, but the stored context is the second's.
    const m2 = findQuote(doc, { exact: 'Todo.', prefix: 'Note: ', suffix: ' After two.' }, [3, 3])!;
    expect(m2.start).toBe(doc.text.lastIndexOf('Todo.'));
  });

  it('breaks a tie on context with the lines hint', () => {
    const doc = docOf(['Same ending. Todo.', 'Same ending. Todo.']);
    expect(findQuote(doc, { exact: 'Todo.', prefix: 'Same ending. ' }, [3, 3])!.start).toBe(
      doc.text.lastIndexOf('Todo.'),
    );
    expect(findQuote(doc, { exact: 'Todo.', prefix: 'Same ending. ' }, [1, 1])!.start).toBe(
      doc.text.indexOf('Todo.'),
    );
  });

  it('finds a quote that spans blocks, and one inside a nested block', () => {
    const doc = docOf(['Heading', 'Body text that follows.']);
    const m = findQuote(doc, { exact: 'Heading\nBody text' })!;
    expect(slice(doc, m)).toBe('Heading\nBody text');
    const nested = {
      text: 'List item one\nitem two',
      blocks: [
        { start: 0, end: 22, first: 1, last: 2 },
        { start: 14, end: 22, first: 3, last: 3 },
      ],
    };
    expect(findQuote(nested, { exact: 'item' }, [3, 3])!.start).toBe(14);
  });

  it('ignores context whitespace at the outer edge, and a context longer than the text', () => {
    const doc = docOf(['Start of the text. Then the quote here.']);
    const m = findQuote(doc, { exact: 'quote', prefix: '  Then the ', suffix: ' here.   ' })!;
    expect(m.score).toBeCloseTo(2, 5);
    // A prefix that reaches before the start of the document agrees as far as it goes.
    const head = findQuote(doc, { exact: 'Start', prefix: 'something before ' })!;
    expect(head.start).toBe(0);
    expect(head.score).toBe(0);
  });

  it('scores a partly changed context between none and full', () => {
    const doc = docOf(['abcdef QUOTE ghijkl']);
    const full = findQuote(doc, { exact: 'QUOTE', prefix: 'abcdef ', suffix: ' ghijkl' })!;
    const part = findQuote(doc, { exact: 'QUOTE', prefix: 'xxcdef ', suffix: ' ghijkl' })!;
    const none = findQuote(doc, { exact: 'QUOTE', prefix: 'zzz', suffix: 'zzz' })!;
    expect(full.score).toBeGreaterThan(part.score);
    expect(part.score).toBeGreaterThan(none.score);
    expect(none.score).toBe(0);
  });

  it('does not hang on a quote that is everywhere', () => {
    const doc = docOf(['a '.repeat(50_000).trim()]);
    const started = Date.now();
    const m = findQuote(doc, { exact: 'a' }, [1, 1]);
    expect(m).not.toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('is case and punctuation exact', () => {
    const doc = docOf(['Hello, World.']);
    expect(findQuote(doc, { exact: 'hello, world.' })).toBeNull();
    expect(findQuote(doc, { exact: 'Hello World' })).toBeNull();
    expect(findQuote(doc, { exact: 'Hello, World.' })).not.toBeNull();
  });

  it('works on unicode and astral characters', () => {
    const doc = docOf(['Café ☃ \u{1F600} done']);
    expect(slice(doc, findQuote(doc, { exact: '☃ \u{1F600}' }))).toBe('☃ \u{1F600}');
  });
});

describe('describeSelection', () => {
  const doc = docOf([
    'Intro paragraph that goes on for a while before the point.',
    { text: 'The second block has the commented words in it.', first: 3, last: 5 },
    'Closing line.',
  ]);

  it('takes exact, 32 characters either side, and the lines of the block', () => {
    const s = doc.text.indexOf('commented words');
    const d = describeSelection(doc, s, s + 'commented words'.length)!;
    expect(d.quote.exact).toBe('commented words');
    expect(d.quote.prefix).toBe(doc.text.slice(s - CONTEXT_CHARS, s));
    expect(d.quote.suffix).toBe(' in it.\nClosing line.');
    expect(d.lines).toEqual([3, 5]);
  });

  it('caps the context at 32 characters', () => {
    const s = doc.text.indexOf('the point');
    const d = describeSelection(doc, s, s + 9)!;
    expect(d.quote.prefix).toHaveLength(CONTEXT_CHARS);
    expect(d.quote.suffix).toBe(doc.text.slice(s + 9, s + 9 + CONTEXT_CHARS));
    expect(d.quote.suffix).toHaveLength(CONTEXT_CHARS);
    expect(d.lines).toEqual([1, 1]);
  });

  it('spans blocks: the first block start to the last block end', () => {
    const s = doc.text.indexOf('the point');
    const e = doc.text.indexOf('commented') + 'commented'.length;
    const d = describeSelection(doc, s, e)!;
    expect(d.lines).toEqual([1, 5]);
    expect(d.quote.exact).toBe('the point.\nThe second block has the commented');
  });

  it('trims whitespace the selection picked up, and leaves out empty context', () => {
    const d = describeSelection(doc, 0, 12)!;
    expect(d.quote.exact).toBe('Intro paragr');
    expect(d.quote.prefix).toBeUndefined();
    const s = doc.text.indexOf('Closing');
    const tail = describeSelection(doc, s - 1, doc.text.length + 5)!;
    expect(tail.quote.exact).toBe('Closing line.');
    expect(tail.quote.suffix).toBeUndefined();
  });

  it('refuses whitespace only, an empty range, and a range outside every block', () => {
    expect(describeSelection(doc, 10, 10)).toBeNull();
    const gap = docOf(['ab', 'cd']);
    expect(describeSelection(gap, 2, 3)).toBeNull();
    const loose: AnchorDoc = { text: 'abc def', blocks: [{ start: 0, end: 3, first: 1, last: 1 }] };
    expect(describeSelection(loose, 4, 7)).toBeNull();
    expect(describeSelection(loose, 0, 7)).toBeNull();
  });

  it('round-trips: the quote it makes is found where it was taken', () => {
    for (const [a, b] of [
      ['Intro', 'paragraph'],
      ['second block', 'words'],
      ['Closing', 'line.'],
    ]) {
      const s = doc.text.indexOf(a);
      const e = doc.text.indexOf(b, s) + b.length;
      const d = describeSelection(doc, s, e)!;
      const m = findQuote(doc, d.quote, d.lines)!;
      expect([m.start, m.end]).toEqual([s, e]);
    }
  });
});

describe('inDocumentOrder and snippet', () => {
  it('orders by position and puts the lost ones last in their own order', () => {
    const placed = [
      { note: 'c', match: null },
      { note: 'b', match: { start: 20, end: 25, score: 1 } },
      { note: 'a', match: { start: 5, end: 9, score: 1 } },
      { note: 'd', match: null },
      { note: 'e', match: { start: 5, end: 9, score: 1 } },
    ];
    expect(inDocumentOrder(placed).map((p) => p.note)).toEqual(['a', 'e', 'b', 'c', 'd']);
  });

  it('flattens whitespace and cuts long text', () => {
    expect(snippet('  a\n  b\t c  ')).toBe('a b c');
    expect(snippet('x'.repeat(100))).toHaveLength(80);
    expect(snippet('x'.repeat(100)).endsWith('…')).toBe(true);
    expect(snippet('short')).toBe('short');
  });
});

describe('findQuote past the candidate cap', () => {
  // 3,000 paragraphs that all hold "x", then the one that was commented, far past 2,000.
  const paragraphs = Array.from({ length: 3000 }, (_, i) => `para ${i} x end`);
  const text = paragraphs.join('\n');
  const blocks = paragraphs.map((p, i) => {
    const start = paragraphs.slice(0, i).reduce((n, q) => n + q.length + 1, 0);
    return { start, end: start + p.length, first: i + 1, last: i + 1 };
  });
  const doc = { text, blocks };
  const at = (i: number) => blocks[i].start + `para ${i} `.length;

  it('finds the occurrence by its context beyond the cap', () => {
    const i = 2900;
    const m = findQuote(doc, { exact: 'x', prefix: `para ${i} `, suffix: ' end\npara 2901' });
    expect(m?.start).toBe(at(i));
  });

  it('finds it by the lines hint when no context was stored', () => {
    const i = 2800;
    const m = findQuote(doc, { exact: 'x' }, [i + 1, i + 1]);
    expect(m?.start).toBe(at(i));
  });

  it('still returns the earliest on a tie with nothing to go on', () => {
    expect(findQuote(doc, { exact: 'x' })?.start).toBe(at(0));
  });
});

describe('findQuote for a quote that crosses blocks, past the cap', () => {
  // 2,050 identical pairs of paragraphs; the comment is on both paragraphs of the last pair.
  const paragraphs: string[] = [];
  for (let i = 0; i < 2050; i++) {
    paragraphs.push('alpha', 'beta');
  }
  const blocks: { start: number; end: number; first: number; last: number }[] = [];
  let pos = 0;
  paragraphs.forEach((p, i) => {
    blocks.push({ start: pos, end: pos + p.length, first: i * 2 + 1, last: i * 2 + 1 });
    pos += p.length + 1;
  });
  const doc = { text: paragraphs.join('\n'), blocks };

  it('round-trips the saved note to the same offsets on the unchanged document', () => {
    const start = blocks[4098].start;
    const end = blocks[4099].end;
    const saved = describeSelection(doc, start, end)!;
    expect(saved.quote.exact).toBe('alpha\nbeta');
    const m = findQuote(doc, saved.quote, saved.lines);
    expect(m && [m.start, m.end]).toEqual([start, end]);
  });
});
