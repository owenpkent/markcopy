import { describe, it, expect } from 'vitest';
import {
  classifyLink,
  localImageRef,
  previewKind,
  autoPreviewKind,
  isTexDocument,
} from '../src/preview-utils';

describe('localImageRef', () => {
  it('leaves remote and inline URIs untouched', () => {
    for (const src of [
      'https://example.com/a.png',
      'http://example.com/a.png',
      'data:image/png;base64,iVBORw0KGgo=',
      'blob:https://x/y',
      'vscode-webview://abc/def.png',
      'mailto:me@example.com',
      '//cdn.example.com/a.png',
      '#section',
      '',
    ]) {
      expect(localImageRef(src), src).toBeNull();
    }
  });

  it('flags a relative path for resolution', () => {
    expect(localImageRef('media/foo.png')).toEqual({
      path: 'media/foo.png',
      suffix: '',
      absolute: false,
    });
    expect(localImageRef('./img/x.png')).toMatchObject({ absolute: false });
    expect(localImageRef('../up.png')).toMatchObject({ absolute: false });
  });

  it('recognizes POSIX and Windows absolute paths', () => {
    expect(localImageRef('/abs/x.png')).toMatchObject({ absolute: true, path: '/abs/x.png' });
    expect(localImageRef('C:\\Users\\me\\x.png')).toMatchObject({
      absolute: true,
      path: 'C:\\Users\\me\\x.png',
    });
    // A single-letter drive must not be mistaken for a URL scheme.
    expect(localImageRef('C:/Users/me/x.png')).not.toBeNull();
  });

  it('splits off query and fragment as a re-appendable suffix', () => {
    expect(localImageRef('img.png?v=2')).toMatchObject({ path: 'img.png', suffix: '?v=2' });
    expect(localImageRef('img.png#frag')).toMatchObject({ path: 'img.png', suffix: '#frag' });
    expect(localImageRef('a.png?x=1#f')).toMatchObject({ path: 'a.png', suffix: '?x=1#f' });
  });

  it('trims surrounding whitespace', () => {
    expect(localImageRef('  x.png  ')).toMatchObject({ path: 'x.png' });
  });

  // markdown-it percent-escapes a destination before the host sees it, so
  // these are the spellings a file with a space or an accent arrives in.
  it('percent-decodes the path, since it names a file on disk', () => {
    expect(localImageRef('my%20photo.png')).toMatchObject({ path: 'my photo.png' });
    expect(localImageRef('img/caf%C3%A9.png')).toMatchObject({ path: 'img/café.png' });
    expect(localImageRef('a%2520b.png')).toMatchObject({ path: 'a%20b.png' });
  });

  it('decodes after splitting the suffix, so an escaped ? or # stays in the name', () => {
    expect(localImageRef('what%3F.png?v=2')).toEqual({
      path: 'what?.png',
      suffix: '?v=2',
      absolute: false,
    });
    expect(localImageRef('c%23.png#frag')).toMatchObject({ path: 'c#.png', suffix: '#frag' });
  });

  it('sees an absolute Windows path through its escaped backslashes', () => {
    expect(localImageRef('C:%5CUsers%5Cme%5Cx.png')).toMatchObject({
      absolute: true,
      path: 'C:\\Users\\me\\x.png',
    });
  });

  it('keeps a path whose percent sign is not an escape', () => {
    expect(localImageRef('100%.png')).toMatchObject({ path: '100%.png' });
    expect(localImageRef('bad%zz.png')).toMatchObject({ path: 'bad%zz.png' });
  });
});

describe('classifyLink', () => {
  it('returns null for an empty href', () => {
    expect(classifyLink('')).toBeNull();
    expect(classifyLink('   ')).toBeNull();
  });

  it('classifies pure in-page anchors as fragments', () => {
    expect(classifyLink('#features')).toEqual({ kind: 'fragment', fragment: 'features' });
    expect(classifyLink('#a%20b')).toEqual({ kind: 'fragment', fragment: 'a b' });
  });

  it('treats remote, mailto, and protocol-relative links as external', () => {
    expect(classifyLink('https://example.com/x')).toEqual({
      kind: 'external',
      href: 'https://example.com/x',
    });
    expect(classifyLink('mailto:me@example.com')).toMatchObject({ kind: 'external' });
    expect(classifyLink('//cdn.example.com/x')).toEqual({
      kind: 'external',
      href: 'https://cdn.example.com/x',
    });
  });

  it('resolves relative Markdown links, splitting off the fragment', () => {
    expect(classifyLink('docs/COPY-MATRIX.md')).toEqual({
      kind: 'local',
      path: 'docs/COPY-MATRIX.md',
      absolute: false,
      fragment: '',
      markdown: true,
    });
    expect(classifyLink('other.md#section')).toMatchObject({
      kind: 'local',
      path: 'other.md',
      fragment: 'section',
      markdown: true,
    });
    expect(classifyLink('../guide.markdown')).toMatchObject({ kind: 'local', markdown: true });
  });

  it('flags non-Markdown local targets so the host opens them in VS Code', () => {
    expect(classifyLink('report.pdf')).toMatchObject({ kind: 'local', markdown: false });
    expect(classifyLink('diagram.png')).toMatchObject({ kind: 'local', markdown: false });
  });

  it('recognizes absolute local paths and percent-decodes the path', () => {
    expect(classifyLink('/abs/notes.md')).toMatchObject({ absolute: true, path: '/abs/notes.md' });
    expect(classifyLink('C:/Users/me/notes.md')).toMatchObject({ absolute: true, markdown: true });
    expect(classifyLink('my%20notes.md')).toMatchObject({ path: 'my notes.md', markdown: true });
    // Decoded once, not twice: `%2520` is a literal `%20` in the file name.
    expect(classifyLink('a%2520b.md')).toMatchObject({ path: 'a%20b.md' });
  });
});

describe('previewKind', () => {
  it('maps the language ids MarkCopy renders', () => {
    expect(previewKind('markdown')).toBe('markdown');
    expect(previewKind('mdx')).toBe('markdown');
    expect(previewKind('csv')).toBe('csv');
    expect(previewKind('tsv')).toBe('csv');
  });

  it('returns undefined for anything else', () => {
    expect(previewKind('typescript')).toBeUndefined();
    expect(previewKind('plaintext')).toBeUndefined();
  });

  // Another extension (or files.associations) can claim .csv, which would
  // otherwise leave "Open Rich Preview" inert on an obvious spreadsheet.
  it('falls back to the file extension', () => {
    expect(previewKind('plaintext', '/a/b/data.csv')).toBe('csv');
    expect(previewKind('plaintext', '/a/b/data.TSV')).toBe('csv');
    expect(previewKind('plaintext', '/a/b/notes.markdown')).toBe('markdown');
    expect(previewKind('plaintext', '/a/b/main.ts')).toBeUndefined();
  });

  it('prefers the language id over the extension', () => {
    expect(previewKind('markdown', '/a/b/weird.csv')).toBe('markdown');
  });
});

describe('autoPreviewKind', () => {
  const base = {
    enabled: true,
    languageId: 'markdown',
    scheme: 'file',
    docKey: 'file:///a.md',
    dismissed: new Set<string>(),
  };

  it('opens for an on-disk markdown file when enabled', () => {
    expect(autoPreviewKind(base)).toBe('markdown');
  });

  it('is suppressed when the setting is off', () => {
    expect(autoPreviewKind({ ...base, enabled: false })).toBeUndefined();
  });

  it('ignores documents MarkCopy cannot render', () => {
    expect(autoPreviewKind({ ...base, languageId: 'plaintext' })).toBeUndefined();
  });

  it('opens for CSV and TSV documents too', () => {
    expect(autoPreviewKind({ ...base, languageId: 'csv' })).toBe('csv');
    expect(autoPreviewKind({ ...base, languageId: 'tsv' })).toBe('csv');
  });

  it('falls back to the file extension when the language id is not ours', () => {
    expect(autoPreviewKind({ ...base, languageId: 'plaintext', path: '/a/data.csv' })).toBe('csv');
  });

  it('ignores non-file schemes (untitled, output, git, etc.)', () => {
    expect(autoPreviewKind({ ...base, scheme: 'untitled' })).toBeUndefined();
  });

  it('does not reopen a document the user dismissed', () => {
    expect(autoPreviewKind({ ...base, dismissed: new Set([base.docKey]) })).toBeUndefined();
  });
});

describe('isTexDocument', () => {
  it('recognizes the built-in latex language id', () => {
    expect(isTexDocument('latex')).toBe(true);
  });

  it('recognizes the extensions even when something remapped the language', () => {
    // A files.associations entry or another extension can take the `latex` id
    // away; the preview should not go inert just because of that.
    for (const path of ['/p/main.tex', '/p/MAIN.TEX', '/p/doc.ltx', '/p/doc.latex']) {
      expect(isTexDocument('plaintext', path)).toBe(true);
    }
  });

  it('leaves other documents alone', () => {
    expect(isTexDocument('markdown', '/p/readme.md')).toBe(false);
    expect(isTexDocument('plaintext', '/p/notes.txt')).toBe(false);
    // A .tex in the middle of a name is not a LaTeX file.
    expect(isTexDocument('plaintext', '/p/context.md')).toBe(false);
  });
});
