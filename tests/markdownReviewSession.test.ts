// @vitest-environment node
//
// Host-side coverage for src/markdownReview.ts (Markdown comments) on the shared
// session in src/review/session.ts, against an in-memory vscode.workspace.fs.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { posix } from 'node:path';

const files = vi.hoisted(() => new Map<string, string>());
const hooks = vi.hoisted(() => ({
  change: undefined as undefined | (() => void),
  patterns: [] as Array<{ base: { path: string }; pattern: string }>,
  disposed: 0,
  setting: false,
  afterSnapshot: undefined as undefined | (() => Promise<void> | void),
}));
const clipboard = vi.hoisted(() => ({ text: undefined as string | undefined }));
const failWrites = vi.hoisted(() => ({ on: false }));
const reads = vi.hoisted(() => ({ count: 0 }));

vi.mock('vscode', () => {
  const asUri = (path: string) => ({ path, fsPath: path, toString: () => path });
  const notFound = (path: string) =>
    Object.assign(new Error(`ENOENT ${path}`), { code: 'FileNotFound' });
  return {
    Uri: {
      joinPath: (base: { path: string }, ...segments: string[]) =>
        asUri(posix.join(base.path, ...segments)),
    },
    RelativePattern: class {
      constructor(
        public base: { path: string },
        public pattern: string,
      ) {
        hooks.patterns.push({ base, pattern });
      }
    },
    env: {
      clipboard: {
        writeText: async (t: string) => {
          clipboard.text = t;
        },
      },
    },
    workspace: {
      getConfiguration: () => ({
        get: (_k: string, fallback: boolean) => hooks.setting || fallback,
      }),
      fs: {
        readFile: async (uri: { path: string }) => {
          reads.count++;
          const text = files.get(uri.path);
          if (text === undefined) {
            throw notFound(uri.path);
          }
          // A change landing while the read is in flight: the bytes returned are the old ones.
          const hook = hooks.afterSnapshot;
          hooks.afterSnapshot = undefined;
          await hook?.();
          return Buffer.from(text, 'utf8');
        },
        writeFile: async (uri: { path: string }, bytes: Uint8Array) => {
          if (failWrites.on) {
            throw new Error('disk full');
          }
          files.set(uri.path, Buffer.from(bytes).toString('utf8'));
        },
        rename: async (from: { path: string }, to: { path: string }) => {
          const text = files.get(from.path);
          if (text === undefined) {
            throw notFound(from.path);
          }
          files.delete(from.path);
          files.set(to.path, text);
        },
        delete: async (uri: { path: string }) => {
          files.delete(uri.path);
        },
        stat: async (uri: { path: string }) => {
          if (!files.has(uri.path)) {
            throw notFound(uri.path);
          }
          return { size: Buffer.byteLength(files.get(uri.path)!, 'utf8') };
        },
      },
      createFileSystemWatcher: () => ({
        onDidChange: (cb: () => void) => {
          hooks.change = cb;
          return { dispose: () => undefined };
        },
        onDidCreate: () => ({ dispose: () => undefined }),
        onDidDelete: () => ({ dispose: () => undefined }),
        dispose: () => {
          hooks.disposed++;
        },
      }),
    },
  };
});

import type * as vscode from 'vscode';
import { MarkdownReviewSession } from '../src/markdownReview';
import { loadSidecar, newTextSidecarText, newAudioSidecarText } from '../src/review/sidecar';
import { reviewMarkdown } from '../src/review/markdown';
import { MAX_TEXT_NOTES, MAX_TEXT_SIDECAR_BYTES } from '../src/review/validate';

const DOC = '/docs/notes.md';
const SIDECAR = '/docs/notes.md.review.yaml';
const MARKDOWN = '/docs/notes.md.review.md';

type Posted = Record<string, unknown>;

function make() {
  const posted: Posted[] = [];
  const webview = {
    postMessage: vi.fn(async (m: Posted) => {
      posted.push(m);
      return true;
    }),
  } as unknown as vscode.Webview;
  const source = { path: DOC, fsPath: DOC, toString: () => 'file://' + DOC } as vscode.Uri;
  const session = new MarkdownReviewSession(source, webview);
  const last = () =>
    posted.filter((m) => m.type === 'review').at(-1) as Posted & {
      notes: Array<Posted>;
      readOnly: string | null;
      added: string | null;
      sidecar: string | null;
      docKey: string;
    };
  const errors = () => posted.filter((m) => m.type === 'reviewError');
  return { session, posted, last, errors };
}

beforeEach(() => {
  files.clear();
  hooks.change = undefined;
  hooks.patterns.length = 0;
  hooks.disposed = 0;
  hooks.setting = false;
  hooks.afterSnapshot = undefined;
  clipboard.text = undefined;
  failWrites.on = false;
  reads.count = 0;
});

const add = (extra: Record<string, unknown> = {}) => ({
  type: 'reviewAdd',
  text: 'Fix this',
  quote: { exact: 'the text', prefix: 'before ', suffix: ' after' },
  lines: [3, 4],
  ...extra,
});

describe('MarkdownReviewSession', () => {
  it('stays off with no sidecar, and turns on when one exists, watching it by its full name', async () => {
    const quiet = make();
    await quiet.session.onReady();
    expect(quiet.posted).toEqual([]);
    files.set(SIDECAR, newTextSidecarText('notes.md', 'aaaaaaaaaaaa'));
    const { session, last } = make();
    await session.onReady();
    expect(last()).toMatchObject({
      docKey: 'file://' + DOC,
      sidecar: 'notes.md.review.yaml',
      notes: [],
      readOnly: null,
    });
    expect(hooks.patterns[0].pattern).toBe('notes.md.review.yaml');
  });

  it('the first add creates a text sidecar and the Markdown, with the quote and lines', async () => {
    const { session, last } = make();
    await session.enable();
    await session.add(add());
    const yaml = files.get(SIDECAR)!;
    expect(yaml).toMatch(
      /^version: 1\nid: '?[0-9a-f]{12}'?\nsource: notes\.md\nmedia: text\nnext_note_id: 2\n/,
    );
    expect(yaml).not.toContain('fps');
    expect(yaml).toContain(
      "  quote: {exact: the text, prefix: 'before ', suffix: ' after'}\n  lines: [3, 4]\n",
    );
    const loaded = loadSidecar(yaml);
    expect(loaded.readOnly).toBeNull();
    expect(files.get(MARKDOWN)).toBe(reviewMarkdown(loaded.file!));
    expect(files.get(MARKDOWN)).toContain('## n1  L3-4  note');
    expect(last()).toMatchObject({ added: 'n1', notes: [{ id: 'n1', lines: [3, 4] }] });
  });

  it('leaves out empty context and takes a note with no lines', async () => {
    const { session } = make();
    await session.enable();
    await session.add({
      type: 'reviewAdd',
      text: '',
      quote: { exact: 'x', prefix: '', suffix: '' },
    });
    expect(files.get(SIDECAR)).toContain('  quote: {exact: x}\n  kind: note\n');
  });

  it('refuses a bad add with the page waiting for it, and writes nothing', async () => {
    const { session, errors } = make();
    await session.enable();
    for (const bad of [
      add({ quote: { exact: '' } }),
      add({ lines: [5, 2] }),
      add({ at: 3 }),
      add({ text: 'x'.repeat(10_001) }),
      add({ quote: { exact: 'x'.repeat(5000) } }),
    ]) {
      await session.add(bad);
    }
    expect(errors()).toHaveLength(5);
    expect(errors().every((e) => e.failed === 'add')).toBe(true);
    expect(files.has(SIDECAR)).toBe(false);
  });

  it('deletes and restores a comment through the shared queue', async () => {
    const { session, last } = make();
    await session.enable();
    await session.add(add());
    await session.add(add({ quote: { exact: 'two' } }));
    const two = files.get(SIDECAR)!;
    await session.delete({ type: 'reviewDelete', id: 'n1' });
    expect(last().notes.map((n) => n.id)).toEqual(['n2']);
    await session.restore({ type: 'reviewRestore' });
    expect(files.get(SIDECAR)).toBe(two);
  });

  it('updates a comment through the same queue: the text and done, nothing else', async () => {
    const { session, last, errors } = make();
    await session.enable();
    await session.add(add());
    await session.add(add({ quote: { exact: 'two' } }));
    const before = files.get(SIDECAR)!;
    await session.update({ type: 'reviewUpdate', id: 'n1', done: true });
    expect(last().notes.map((n) => [n.id, n.done])).toEqual([
      ['n1', true],
      ['n2', false],
    ]);
    await session.update({ type: 'reviewUpdate', id: 'n2', text: 'Rewritten: with a colon' });
    expect(last().notes[1].text).toBe('Rewritten: with a colon');
    // Undone and restored, the file is the one it was: only those two values changed.
    await session.update({ type: 'reviewUpdate', id: 'n1', done: false });
    await session.update({ type: 'reviewUpdate', id: 'n2', text: 'Fix this' });
    expect(files.get(SIDECAR)).toBe(before);
    expect(errors()).toHaveLength(0);
    // The derived Markdown follows the edit.
    await session.update({ type: 'reviewUpdate', id: 'n1', text: 'Now this' });
    expect(files.get(MARKDOWN)).toContain('Now this');
  });

  it('refuses a bad update and writes nothing', async () => {
    const { session, errors } = make();
    await session.enable();
    await session.add(add());
    const before = files.get(SIDECAR)!;
    for (const bad of [
      { type: 'reviewUpdate', id: 'n9', done: true },
      { type: 'reviewUpdate', id: 'n1' },
      { type: 'reviewUpdate', id: 'n1', done: 'yes' },
      { type: 'reviewUpdate', id: 'n1', quote: { exact: 'changed' } },
      { type: 'reviewUpdate', id: 'n1', text: 'x'.repeat(10_001) },
    ]) {
      await session.update(bad);
    }
    expect(errors()).toHaveLength(5);
    expect(files.get(SIDECAR)).toBe(before);
  });

  it('opens a text sidecar of another kind as read-only, and the reverse', async () => {
    files.set(SIDECAR, newAudioSidecarText('notes.md', 'aaaaaaaaaaaa'));
    const { session, last } = make();
    await session.enable();
    expect(last().readOnly).toBe('Not a text review (this file is for an audio)');
  });

  it('refuses a sidecar over the size limit as read-only', async () => {
    files.set(SIDECAR, 'x'.repeat(MAX_TEXT_SIDECAR_BYTES + 1));
    const { session, last } = make();
    await session.enable();
    expect(last().readOnly).toMatch(/larger than MarkCopy reads/);
  });

  it('refuses an oversized sidecar from its size, without reading it', async () => {
    files.set(SIDECAR, 'x'.repeat(MAX_TEXT_SIDECAR_BYTES + 1));
    const { session, last } = make();
    await session.onReady();
    expect(last().readOnly).toMatch(/larger than MarkCopy reads \(1 MiB\)/);
    expect(reads.count).toBe(0);
  });

  it('counts bytes, not characters: a multibyte file over 1 MiB is refused', async () => {
    // Under the limit in UTF-16 units, over it in UTF-8 bytes.
    const snowmen = '\u2603'.repeat(Math.floor(MAX_TEXT_SIDECAR_BYTES / 3) + 10);
    expect(snowmen.length).toBeLessThan(MAX_TEXT_SIDECAR_BYTES);
    files.set(SIDECAR, snowmen);
    const { session, last } = make();
    await session.enable();
    expect(last().readOnly).toMatch(/larger than MarkCopy reads/);
    expect(reads.count).toBe(0);
  });

  it('reads the sidecar twice when the page is ready: to see it, and for the first post', async () => {
    files.set(SIDECAR, newTextSidecarText('notes.md', 'aaaaaaaaaaaa'));
    const { session, last } = make();
    await session.onReady();
    expect(last().sidecar).toBe('notes.md.review.yaml');
    // Not a third time: the first post's read is made after the watcher is registered.
    expect(reads.count).toBe(2);
  });

  it('refuses a change that would push the sidecar past the limit, and keeps the file readable', async () => {
    const base = newTextSidecarText('notes.md', 'aaaaaaaaaaaa');
    // 16 bytes under the limit, padded with a YAML comment the reader ignores.
    const room = MAX_TEXT_SIDECAR_BYTES - 16 - Buffer.byteLength(base, 'utf8');
    const padded = `# ${'p'.repeat(room - 3)}\n${base}`;
    expect(Buffer.byteLength(padded, 'utf8')).toBe(MAX_TEXT_SIDECAR_BYTES - 16);
    files.set(SIDECAR, padded);
    const { session, last, errors } = make();
    await session.enable();
    expect(last().readOnly).toBeNull();
    await session.add(add());
    expect(errors()).toHaveLength(1);
    expect(errors()[0]).toMatchObject({ failed: 'add' });
    expect(String(errors()[0].message)).toMatch(/larger than MarkCopy reads/);
    // Nothing was written: not the sidecar, not the Markdown, and it still reads.
    expect(files.get(SIDECAR)).toBe(padded);
    expect(files.has(MARKDOWN)).toBe(false);
    await session.enable();
    expect(last().readOnly).toBeNull();
    // An update that grows it is refused the same way.
    await session.update({ type: 'reviewUpdate', id: 'n1', text: 'x' });
    expect(files.get(SIDECAR)).toBe(padded);
  });

  it('shows a note that arrives while the first read is still pending', async () => {
    const { session, last } = make();
    files.set(SIDECAR, newTextSidecarText('notes.md', 'aaaaaaaaaaaa'));
    const { session: other } = make();
    await other.enable();
    await other.add(add());
    const withNote = files.get(SIDECAR)!;
    files.set(SIDECAR, newTextSidecarText('notes.md', 'aaaaaaaaaaaa'));
    // The page's first read gets the empty file; the note is written (and the watcher fires)
    // before that read returns.
    hooks.afterSnapshot = async () => {
      files.set(SIDECAR, withNote);
      hooks.change?.();
    };
    await session.onReady();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(last().notes.map((n) => n.id)).toEqual(['n1']);
  });

  it('keeps a note a watcher post found while the startup post was still reading', async () => {
    const { session: writer } = make();
    files.set(SIDECAR, newTextSidecarText('notes.md', 'aaaaaaaaaaaa'));
    const empty = files.get(SIDECAR)!;
    await writer.enable();
    await writer.add(add());
    const withNote = files.get(SIDECAR)!;
    files.set(SIDECAR, empty);
    const { session, last } = make();
    // Read 1 (does a sidecar exist) is quick. Read 2 (the startup post) returns the old bytes
    // late: while it is in flight the note appears, and the watcher's own post reads it.
    hooks.afterSnapshot = async () => {
      hooks.afterSnapshot = async () => {
        files.set(SIDECAR, withNote);
        hooks.change?.();
        for (let i = 0; i < 20; i++) await Promise.resolve();
      };
    };
    await session.onReady();
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(last().notes.map((n) => n.id)).toEqual(['n1']);
  });

  it('stops adding at the note limit', async () => {
    let yaml = newTextSidecarText('notes.md', 'aaaaaaaaaaaa').replace('notes: []\n', 'notes:\n');
    for (let i = 1; i <= MAX_TEXT_NOTES; i++) {
      yaml += `- id: n${i}\n  target: source\n  quote: {exact: x}\n  kind: note\n  done: false\n  created: x\n`;
    }
    files.set(SIDECAR, yaml);
    const { session, errors } = make();
    await session.enable();
    await session.add(add());
    expect(errors().at(-1)?.message).toMatch(/comments/);
    expect(files.get(SIDECAR)).toBe(yaml);
  });

  it('copies the Markdown to the clipboard and answers with a toast', async () => {
    const { session, posted } = make();
    await session.enable();
    await session.add(add());
    await session.copy();
    expect(clipboard.text).toBe(files.get(MARKDOWN));
    expect(posted.at(-1)).toMatchObject({
      type: 'toast',
      message: expect.stringContaining('notes.md.review.md'),
    });
  });

  it('reloads when the file changes and disposes its watcher', async () => {
    files.set(SIDECAR, newTextSidecarText('notes.md', 'aaaaaaaaaaaa'));
    const { session, last } = make();
    await session.onReady();
    files.set(
      SIDECAR,
      newTextSidecarText('notes.md', 'aaaaaaaaaaaa').replace(
        'notes: []\n',
        'notes:\n- id: n1\n  target: source\n  quote: {exact: x}\n  kind: note\n  done: false\n  created: x\n',
      ),
    );
    hooks.change!();
    await new Promise((r) => setTimeout(r, 0));
    expect(last().notes).toHaveLength(1);
    session.dispose();
    expect(hooks.disposed).toBe(1);
  });
});
