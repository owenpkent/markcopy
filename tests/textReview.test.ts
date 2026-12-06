// @vitest-environment node
//
// Markdown comments, the pure half: the shared sidecar code with `media: text`, the
// kit's Markdown export, the add validator and the host message parser. Fixtures under
// tests/fixtures/review/text are written by the okstudio-video-kit (see
// tests/fixtures/review/generate.py text); CI only compares.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  addNoteText,
  loadSidecar,
  markdownName,
  newAudioSidecarText,
  newImageSidecarText,
  newTextSidecarText,
  noteYaml,
  pyQuote,
  removeNoteText,
  updateNoteText,
  restoreNoteText,
  reviewFileError,
  sidecarName,
} from '../src/review/sidecar';
import { reviewMarkdown } from '../src/review/markdown';
import {
  MAX_NOTE_TEXT,
  MAX_QUOTE_CONTEXT,
  MAX_QUOTE_EXACT,
  textReviewAddError,
  textReviewUpdateError,
} from '../src/review/validate';
import { parseMarkdownMessage } from '../src/messages/markdown';

const DIR = join(__dirname, 'fixtures', 'review', 'text');
const fixture = (...parts: string[]) => readFileSync(join(DIR, ...parts), 'utf8');
const CREATED = '2026-01-02T03:04:05';

describe('text sidecar names', () => {
  it('uses the whole file name', () => {
    expect(sidecarName('notes.md', 'text')).toBe('notes.md.review.yaml');
    expect(markdownName('notes.md', 'text')).toBe('notes.md.review.md');
    expect(sidecarName('a.b.markdown', 'text')).toBe('a.b.markdown.review.yaml');
  });
});

describe('text review files', () => {
  const head = 'version: 1\nsource: s.md\nmedia: text\n';
  const note = (extra = '', quote = '  quote: {exact: x}\n') =>
    `${head}notes:\n- id: n1\n  target: source\n${quote}  kind: note\n  done: false\n  created: x\n${extra}`;

  it('loads the kit full text review and renders the kit markdown for it', () => {
    const loaded = loadSidecar(fixture('full.md.review.yaml'));
    expect(loaded.readOnly).toBeNull();
    expect(loaded.media).toBe('text');
    expect(loaded.fps).toBeUndefined();
    expect(loaded.notes).toHaveLength(8);
    expect(loaded.notes[1]).toMatchObject({
      id: 'n2',
      author: 'Dana',
      lines: [12, 14],
      quote: { exact: 'the commented text', prefix: 'before ', suffix: ' after' },
    });
    expect(loaded.notes[2]).toMatchObject({
      quote: { exact: 'First paragraph.\nSecond paragraph, with a comma.' },
    });
    expect(loaded.notes[3]).not.toHaveProperty('lines');
    expect(loaded.notes[3]).toMatchObject({ quote: { exact: 'Café ☃ 😀', suffix: '…' } });
    expect(loaded.notes[4].done).toBe(true);
    expect(reviewMarkdown(loaded.file!)).toBe(fixture('full.md.review.md'));
  });

  it('loads the empty review and renders the kit markdown for it', () => {
    const loaded = loadSidecar(fixture('empty.md.review.yaml'));
    expect(loaded.readOnly).toBeNull();
    expect(loaded.notes).toEqual([]);
    expect(reviewMarkdown(loaded.file!)).toBe(fixture('empty.md.review.md'));
    expect(fixture('empty.md.review.yaml')).toBe(newTextSidecarText('empty.md', 'dddddddddddd'));
  });

  it('puts the lines in the heading and the quote as a blockquote, the kit way', () => {
    const md = fixture('full.md.review.md');
    expect(md).toContain('text, status needs_review, rating 1/5, keywords draft, tone');
    expect(md).toContain('## n1  L3  note');
    expect(md).toContain('## n2  L12-14  note');
    expect(md).toContain('## n4  no lines  note');
    expect(md).toContain('> ```\n> First paragraph.\n> Second paragraph, with a comma.\n> ```\n');
    // Verbatim: no escaping, indent and tabs kept.
    expect(md).toContain('> ```\n> def f(obj):\n>     return obj.value()\n> \t\t  x = 1\n> ```');
    // A blank line is a bare `>`; the fence is one backtick longer than the longest run.
    expect(md).toContain(
      '> ````\n> __init__ and *args, [link](url) # not a heading\n>\n> 1. not a list, run `ls` or ```fence```\n> ````',
    );
    expect(md).not.toMatch(/fps|Pin:|Area:/);
  });

  it('keeps a quote verbatim in a fence, trailing spaces and blank lines included', () => {
    const file = loadSidecar(
      `${head}notes:\n- id: n1\n  target: source\n  quote: {exact: "a  \\n\\nb \\n"}\n  kind: note\n  done: false\n  created: x\n`,
    ).file!;
    // splitlines gives 'a  ', '', 'b ' (no piece after the last break).
    expect(reviewMarkdown(file)).toContain('> ```\n> a  \n>\n> b \n> ```\n');
  });

  it('accepts a text file with or without fps', () => {
    expect(reviewFileError({ version: 1, source: 's.md', media: 'text' })).toBeNull();
    expect(reviewFileError({ version: 1, source: 's.md', media: 'text', fps: 25 })).toBeNull();
  });

  it('enforces the kit text rules on notes', () => {
    expect(loadSidecar(note()).readOnly).toBeNull();
    expect(loadSidecar(note('  lines: [3, 3]\n')).readOnly).toBeNull();
    expect(loadSidecar(note('', '')).readOnly).toBe('notes[0] is missing "quote"');
    expect(loadSidecar(note('  at: 1\n')).readOnly).toBe(
      'notes[0] has "at", which a text review does not use',
    );
    expect(loadSidecar(note('  point: [0.1, 0.2]\n')).readOnly).toBe(
      'notes[0] has "point", which a text review does not use',
    );
    expect(loadSidecar(note('  region: [0.1, 0.2, 0.3, 0.4]\n')).readOnly).toBe(
      'notes[0] has "region", which a text review does not use',
    );
    expect(loadSidecar(note().replace('target: source', 'target: render')).readOnly).toBe(
      'notes[0].target must be source in a text review',
    );
    expect(loadSidecar(note('  drawing: []\n')).readOnly).toBeNull();
    expect(
      loadSidecar(note('  drawing:\n  - tool: line\n    points: [[0, 0], [1, 1]]\n')).readOnly,
    ).toBe('notes[0] has a drawing, which a text review does not use');
  });

  it('enforces the quote and lines rules', () => {
    const bad = (quote: string) => loadSidecar(note('', `  quote: ${quote}\n`)).readOnly;
    expect(bad("{exact: ''}")).toBe('notes[0].quote needs a non-empty exact');
    expect(bad('{prefix: a}')).toBe('notes[0].quote needs a non-empty exact');
    expect(bad('{exact: 3}')).toBe('notes[0].quote.exact must be a string');
    expect(bad('{exact: a, prefix: 1}')).toBe('notes[0].quote.prefix must be a string');
    expect(bad('{exact: a, other: b}')).toMatch(/quote must be an object/);
    expect(bad('plain')).toMatch(/quote must be an object/);
    expect(bad('[a]')).toMatch(/quote must be an object/);
    expect(bad("{exact: a, prefix: '', suffix: ''}")).toBeNull();
    const lines = (l: string) => loadSidecar(note(`  lines: ${l}\n`)).readOnly;
    expect(lines('[0, 1]')).toMatch(/lines must be two whole numbers/);
    expect(lines('[1]')).toMatch(/lines must be two whole numbers/);
    expect(lines('[1, 2, 3]')).toMatch(/lines must be two whole numbers/);
    expect(lines('[1.5, 2]')).toMatch(/lines must be two whole numbers/);
    expect(lines('[a, 2]')).toMatch(/lines must be two whole numbers/);
    expect(lines('[5, 4]')).toBe('notes[0].lines last must be at least first');
    expect(lines('[4, 4]')).toBeNull();
  });

  it('keeps quote and lines for the other media out', () => {
    const video =
      'version: 1\nsource: s.mp4\nfps: 30\nnotes:\n- id: n1\n  target: source\n  at: 1\n';
    const tail = '  kind: note\n  done: false\n  created: x\n';
    expect(loadSidecar(`${video}  quote: {exact: x}\n${tail}`).readOnly).toBe(
      'notes[0] has "quote", which only a text review uses',
    );
    expect(loadSidecar(`${video}  lines: [1, 2]\n${tail}`).readOnly).toBe(
      'notes[0] has "lines", which only a text review uses',
    );
  });

  it('reads the notes of a broken text file as far as they make sense', () => {
    const text = `${head}extra: 1\nnotes:\n- id: n1\n  target: source\n  quote: {exact: x}\n  kind: note\n  done: false\n  created: x\n`;
    const loaded = loadSidecar(text);
    expect(loaded.readOnly).toBe('Unknown field "extra"');
    expect(loaded.notes).toHaveLength(1);
    expect(loaded.notes[0]).toMatchObject({ id: 'n1', quote: { exact: 'x' } });
  });

  it('refuses a field whose name is empty', () => {
    const at = (top: string, quote: string) =>
      `${head}${top}notes:\n- id: n1\n  target: source\n  quote: {${quote}}\n  kind: note\n  done: false\n  created: x\n`;
    expect(loadSidecar(at('', 'exact: x')).readOnly).toBeNull();
    expect(loadSidecar(at(`"": 1\n`, 'exact: x')).readOnly).toBe('Unknown field ""');
    expect(loadSidecar(at('', 'exact: x, "": y')).readOnly).toContain('quote must be an object');
  });
});

describe('golden text edits against the kit', () => {
  interface Case {
    name: string;
    base: 'empty' | 'full';
    op: 'add' | 'remove' | 'update';
    args: {
      quote?: { exact: string; prefix?: string; suffix?: string };
      lines?: [number, number];
      text?: string;
      id?: string;
      done?: boolean;
    };
  }
  const cases = JSON.parse(fixture('edit', 'cases.json')) as Case[];

  it('covers add, remove and update, context, lines, multi-line and long quotes, and unicode', () => {
    expect(new Set(cases.map((c) => c.op))).toEqual(new Set(['add', 'remove', 'update']));
    expect(cases.some((c) => c.args.quote?.prefix && c.args.quote.suffix)).toBe(true);
    expect(cases.some((c) => c.args.lines !== undefined)).toBe(true);
    expect(cases.some((c) => c.args.quote?.exact.includes('\n'))).toBe(true);
    expect(cases.some((c) => (c.args.quote?.exact.length ?? 0) > 120)).toBe(true);
    expect(cases.some((c) => /[^ -~\n]/.test(c.args.quote?.exact ?? ''))).toBe(true);
  });

  for (const c of cases) {
    it(`${c.name}: the same bytes as the kit`, () => {
      const before = fixture('edit', `${c.name}.before.review.yaml`);
      const after = fixture('edit', `${c.name}.after.review.yaml`);
      let got: string | null;
      if (c.op === 'add') {
        const file = loadSidecar(before).file!;
        got = addNoteText(
          before,
          { text: c.args.text!, quote: c.args.quote, lines: c.args.lines, created: CREATED },
          file,
        ).text;
      } else if (c.op === 'update') {
        got = updateNoteText(before, c.args.id!, { text: c.args.text, done: c.args.done });
      } else {
        got = removeNoteText(before, c.args.id!)?.text ?? null;
      }
      expect(got).toBe(after);
      const loaded = loadSidecar(got!);
      expect(loaded.readOnly).toBeNull();
      expect(loaded.media).toBe('text');
    });
  }

  it('rewrites a wrapped text back to a short one, and leaves a missing note alone', () => {
    // The kit's own file after a long update, taken back to the text it had before.
    const long = fixture('edit', 'update-text-long.after.review.yaml');
    const before = fixture('edit', 'update-text-long.before.review.yaml');
    expect(updateNoteText(long, 'n3', { text: 'Merge these.' })).toBe(before);
    expect(updateNoteText(before, 'n99', { done: true })).toBeNull();
  });

  it('adds a field the note lacks after its last line, and keeps CRLF', () => {
    const bare = `version: 1
source: s.md
media: text
notes:\n- id: n1\n  target: source\n  quote: {exact: x}\n  kind: note\n  created: x\n`;
    const got = updateNoteText(bare, 'n1', { text: 'hi', done: true })!;
    expect(got.endsWith('  created: x\n  text: hi\n  done: true\n')).toBe(true);
    const crlf = bare.replace(/\n/g, '\r\n');
    expect(updateNoteText(crlf, 'n1', { done: true })).toBe(`${crlf}  done: true\r\n`);
    expect(loadSidecar(got).readOnly).toBeNull();
  });

  it('never touches the quote or lines', () => {
    const before = fixture('edit', 'update-both.before.review.yaml');
    const after = updateNoteText(before, 'n3', { text: 'z', done: true })!;
    const q = (t: string) => t.split('\n').filter((l) => /quote|lines:/.test(l));
    expect(q(after)).toEqual(q(before));
  });

  it('a removed note restores to the exact bytes it left', () => {
    for (const c of cases.filter((x) => x.op === 'remove')) {
      const before = fixture('edit', `${c.name}.before.review.yaml`);
      const gone = removeNoteText(before, c.args.id!)!;
      expect(restoreNoteText(gone.text, gone.removed), c.name).toBe(before);
    }
  });

  it('writes the text keys in the kit order: quote and lines after target, no time', () => {
    const lines = noteYaml(
      { id: 'n1', text: 't', created: CREATED, quote: { exact: 'x' }, lines: [2, 3] },
      'text',
    );
    expect(lines.split('\n').map((l) => l.split(':')[0].trim())).toEqual([
      '- id',
      'target',
      'quote',
      'lines',
      'kind',
      'text',
      'done',
      'applied_op',
      'checkpoint',
      'drawing',
      'created',
      '',
    ]);
    expect(lines).toContain('  quote: {exact: x}\n  lines: [2, 3]\n');
  });

  it('writes a flow-context string the way PyYAML does', () => {
    expect(pyQuote({ exact: 'plain words' })).toBe(' {exact: plain words}');
    // A colon, a comma or a bracket rules out plain in a flow mapping.
    expect(pyQuote({ exact: 'a: b' })).toBe(" {exact: 'a: b'}");
    expect(pyQuote({ exact: 'a,b' })).toBe(" {exact: 'a,b'}");
    expect(pyQuote({ exact: 'a [b]' })).toBe(" {exact: 'a [b]'}");
    expect(pyQuote({ exact: 'x', prefix: 'a ', suffix: ' b' })).toBe(
      " {exact: x, prefix: 'a ', suffix: ' b'}",
    );
  });
});

describe('textReviewAddError', () => {
  const ok = { type: 'reviewAdd', text: 'x', quote: { exact: 'the text' } };

  it('accepts a quote, context, lines and empty note text', () => {
    expect(textReviewAddError(ok)).toBeNull();
    expect(textReviewAddError({ ...ok, text: '' })).toBeNull();
    expect(
      textReviewAddError({ ...ok, quote: { exact: 'a', prefix: 'b', suffix: 'c' }, lines: [1, 3] }),
    ).toBeNull();
    expect(textReviewAddError({ ...ok, lines: [4, 4] })).toBeNull();
  });

  it('refuses a missing, empty or malformed quote', () => {
    for (const quote of [
      undefined,
      null,
      'x',
      [],
      {},
      { exact: '' },
      { exact: 3 },
      { exact: 'a', prefix: 3 },
      { exact: 'a', suffix: {} },
      { exact: 'a', other: 'b' },
    ]) {
      expect(textReviewAddError({ ...ok, quote }), JSON.stringify(quote)).not.toBeNull();
    }
  });

  it('caps the lengths of the quote and the text', () => {
    const exact = (n: number) => ({ exact: 'x'.repeat(n) });
    expect(textReviewAddError({ ...ok, quote: exact(MAX_QUOTE_EXACT) })).toBeNull();
    expect(textReviewAddError({ ...ok, quote: exact(MAX_QUOTE_EXACT + 1) })).toMatch(/commented/);
    expect(
      textReviewAddError({ ...ok, quote: { exact: 'a', prefix: 'p'.repeat(MAX_QUOTE_CONTEXT) } }),
    ).toBeNull();
    expect(
      textReviewAddError({
        ...ok,
        quote: { exact: 'a', suffix: 's'.repeat(MAX_QUOTE_CONTEXT + 1) },
      }),
    ).toMatch(/around/);
    expect(textReviewAddError({ ...ok, text: 'x'.repeat(MAX_NOTE_TEXT) })).toBeNull();
    expect(textReviewAddError({ ...ok, text: 'x'.repeat(MAX_NOTE_TEXT + 1) })).toMatch(/note text/);
    expect(textReviewAddError({ ...ok, text: 5 })).toMatch(/note text/);
  });

  it('refuses bad lines', () => {
    for (const lines of [
      [0, 1],
      [2, 1],
      [1],
      [1, 2, 3],
      [1.5, 2],
      ['1', 2],
      [Number.NaN, 2],
      [1, Infinity],
      [1, 10_000_001],
      'L1-2',
      {},
      null,
    ]) {
      expect(textReviewAddError({ ...ok, lines }), JSON.stringify(lines)).toMatch(/source lines/);
    }
  });

  it('refuses any other key and non-objects', () => {
    for (const extra of [
      { at: 1 },
      { point: [0, 0] },
      { target: 'render' },
      { done: true },
      { '': 1 },
    ]) {
      expect(textReviewAddError({ ...ok, ...extra })).toMatch(/unexpected field/);
    }
    for (const bad of [null, undefined, 3, 'x', []]) {
      expect(textReviewAddError(bad)).toBe('That comment is not valid');
    }
  });
});

describe('the Markdown preview message parser, for comments', () => {
  it('takes docKey off a note edit and keeps the rest as raw', () => {
    const add = {
      type: 'reviewAdd',
      docKey: 'file:///a.md',
      text: 't',
      quote: { exact: 'x' },
      lines: [1, 1],
    };
    expect(parseMarkdownMessage(add)).toEqual({
      type: 'reviewAdd',
      docKey: 'file:///a.md',
      raw: { type: 'reviewAdd', text: 't', quote: { exact: 'x' }, lines: [1, 1] },
    });
    expect(parseMarkdownMessage({ type: 'reviewDelete', docKey: 'k', id: 'n1' })).toEqual({
      type: 'reviewDelete',
      docKey: 'k',
      raw: { type: 'reviewDelete', id: 'n1' },
    });
    expect(parseMarkdownMessage({ type: 'reviewRestore', docKey: 'k' })).toEqual({
      type: 'reviewRestore',
      docKey: 'k',
      raw: { type: 'reviewRestore' },
    });
  });

  it('passes the commands through and refuses a message with no document', () => {
    for (const type of ['reviewReady', 'reviewEnable', 'reviewCopy']) {
      expect(parseMarkdownMessage({ type, docKey: 'k', junk: 1 })).toEqual({ type, docKey: 'k' });
      expect(parseMarkdownMessage({ type })).toBeUndefined();
      expect(parseMarkdownMessage({ type, docKey: 5 })).toBeUndefined();
    }
    expect(parseMarkdownMessage({ type: 'reviewAdd', text: 'x' })).toBeUndefined();
  });
});

describe('textReviewUpdateError', () => {
  const ids = ['n1', 'n2'];
  const ok = { type: 'reviewUpdate', id: 'n1', done: true };

  it('accepts done, text or both for a note in the file', () => {
    expect(textReviewUpdateError(ok, ids)).toBeNull();
    expect(textReviewUpdateError({ type: 'reviewUpdate', id: 'n2', text: '' }, ids)).toBeNull();
    expect(
      textReviewUpdateError({ type: 'reviewUpdate', id: 'n2', text: 'x', done: false }, ids),
    ).toBeNull();
  });

  it('refuses an unknown id, nothing to change, a wrong type or a long text', () => {
    expect(textReviewUpdateError({ ...ok, id: 'n9' }, ids)).toMatch(/no longer/);
    expect(textReviewUpdateError({ ...ok, id: 5 }, ids)).toMatch(/no longer/);
    expect(textReviewUpdateError({ type: 'reviewUpdate', id: 'n1' }, ids)).toMatch(/nothing/);
    expect(textReviewUpdateError({ ...ok, done: 'yes' }, ids)).toMatch(/true or false/);
    expect(textReviewUpdateError({ ...ok, done: undefined, text: 5 }, ids)).toMatch(/characters/);
    expect(
      textReviewUpdateError({ ...ok, done: undefined, text: 'x'.repeat(MAX_NOTE_TEXT + 1) }, ids),
    ).toMatch(/characters/);
    expect(textReviewUpdateError('n1', ids)).toMatch(/not valid/);
  });

  it('refuses a field that would change the quote, lines or anything else', () => {
    for (const extra of [
      '',
      'quote',
      'lines',
      'kind',
      'at',
      'point',
      'region',
      'drawing',
      'created',
    ]) {
      expect(textReviewUpdateError({ ...ok, [extra]: null }, ids), extra).toMatch(/unexpected/);
    }
  });

  it('is parsed with its docKey and the page object', () => {
    expect(
      parseMarkdownMessage({ type: 'reviewUpdate', docKey: 'k', id: 'n1', done: true }),
    ).toEqual({
      type: 'reviewUpdate',
      docKey: 'k',
      raw: { type: 'reviewUpdate', id: 'n1', done: true },
    });
    expect(parseMarkdownMessage({ type: 'reviewUpdate', id: 'n1', done: true })).toBeUndefined();
  });
});

describe('review fixes: initial files and huge quotes', () => {
  it('writes media directly, so a file named like a media line cannot change it', () => {
    const text = newTextSidecarText('media: image.md', 'aaaaaaaaaaaa');
    const lines = text.split('\n');
    expect(lines[3]).toBe('media: text');
    expect(lines.filter((l) => l.startsWith('media:'))).toEqual(['media: text']);
    expect(lines[2]).toContain('media: image.md');
    const loaded = loadSidecar(text);
    expect(loaded.media).toBe('text');
    expect(loaded.file?.source).toBe('media: image.md');
    // Audio and image too, whatever the name says.
    expect(newAudioSidecarText('media: image.mp3', 'a').split('\n')[3]).toBe('media: audio');
    expect(newImageSidecarText('media: image.png', 'a').split('\n')[3]).toBe('media: image');
  });

  it('exports a quote of 200,000 lines or backtick runs without a stack or argument error', () => {
    for (const exact of ['x\n'.repeat(200_000), '`\n'.repeat(200_000), 'a ` '.repeat(200_000)]) {
      const text = `${'version: 1\nsource: s.md\nmedia: text\n'}notes:\n- id: n1\n  target: source\n  quote: {exact: x}\n  kind: note\n  done: false\n  created: x\n`;
      const file = loadSidecar(text).file!;
      file.notes![0].quote = { exact };
      const md = reviewMarkdown(file);
      expect(md.startsWith('# Review notes: s.md')).toBe(true);
      expect(md.length).toBeGreaterThan(exact.length / 2);
    }
  });
});

describe('updateNoteText keeps a block scalar header comment', () => {
  const doc = (textLines: string) =>
    `version: 1\nsource: s.md\nmedia: text\nnotes:\n- id: n1\n  target: source\n  quote: {exact: x}\n  kind: note\n${textLines}  done: false\n  created: x\n`;

  it('moves the comment after the new value and leaves every other byte alone', () => {
    const before = doc('  text: |- # reviewer rationale\n    old line one\n    old line two\n');
    const got = updateNoteText(before, 'n1', { text: 'New text' })!;
    expect(got).toBe(doc('  text: New text # reviewer rationale\n'));
    expect(loadSidecar(got).notes[0]).toMatchObject({ text: 'New text' });
    // A folded scalar, and the comment kept after a wrapped (multi-line) new value.
    const folded = doc('  text: >- # why\n    old\n');
    expect(updateNoteText(folded, 'n1', { text: 'x'.repeat(100) })).toContain(' # why\n  done');
    // Done alone does not touch the text or its comment.
    expect(updateNoteText(before, 'n1', { done: true })).toBe(
      before.replace('done: false', 'done: true'),
    );
  });

  it('refuses rather than drop a comment it cannot carry', () => {
    const before = doc('  text: # why\n    old\n');
    expect(() => updateNoteText(before, 'n1', { text: 'New' })).toThrow(/comment/);
  });
});
