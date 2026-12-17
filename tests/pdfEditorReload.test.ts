// @vitest-environment node
//
// A PDF written again while its preview is open (an export to the same file) is
// read again. These pin when, and what is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  read: vi.fn(),
  patterns: [] as Array<{ base: unknown; pattern: string }>,
  fire: {} as Record<'change' | 'create' | 'view' | 'dispose', () => void>,
  disposed: 0,
}));

vi.mock('vscode', () => {
  const listener = () => ({ dispose: () => void host.disposed++ });
  return {
    Uri: {
      joinPath: (base: { path: string }, ...parts: string[]) => [base.path, ...parts].join('/'),
    },
    RelativePattern: class {
      constructor(
        public base: unknown,
        public pattern: string,
      ) {}
    },
    workspace: {
      getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
      onDidChangeConfiguration: listener,
      createFileSystemWatcher: (pattern: { base: unknown; pattern: string }) => {
        host.patterns.push(pattern);
        return {
          onDidChange: (cb: () => void) => ((host.fire.change = cb), listener()),
          onDidCreate: (cb: () => void) => ((host.fire.create = cb), listener()),
          ...listener(),
        };
      },
    },
    window: { showWarningMessage: vi.fn() },
    commands: {},
  };
});
vi.mock('../src/documentFile', () => ({ MAX_PDF_BYTES: 1, readDocument: host.read }));

import { PdfEditorProvider } from '../src/pdfEditor';

const gone = () => Object.assign(new Error('gone'), { code: 'FileNotFound' });

interface Posted {
  type: string;
  data?: string;
  comments?: unknown[];
}

async function open() {
  const posted: Posted[] = [];
  const onDispose: Array<() => void> = [];
  let receive: (msg: unknown) => Promise<void> = async () => undefined;
  const uri = (path: string) => ({
    path,
    toString: () => `file://${path}`,
    with: (change: { path: string }) => uri(change.path),
  });
  const panel = {
    visible: true,
    webview: {
      cspSource: 'x',
      asWebviewUri: () => ({ with: () => 'u', toString: () => 'u' }),
      postMessage: async (msg: Posted) => void posted.push(msg),
      onDidReceiveMessage: (cb: typeof receive) => void (receive = cb),
    },
    onDidDispose: (cb: () => void) => void onDispose.push(cb),
    onDidChangeViewState: (cb: () => void) => ((host.fire.view = cb), { dispose: () => undefined }),
  };
  host.fire.dispose = () => onDispose.forEach((cb) => cb());
  const provider = new PdfEditorProvider({
    extensionUri: { path: '/ext' },
    globalState: { get: () => undefined, update: async () => undefined },
  } as never);
  await provider.resolveCustomEditor({ uri: uri('/out/a[1].pdf') } as never, panel as never);
  await receive({ type: 'ready' });
  return { posted, panel, receive };
}

let content = 'one';

beforeEach(() => {
  vi.useFakeTimers();
  content = 'one';
  host.patterns.length = 0;
  host.disposed = 0;
  host.read.mockReset();
  host.read.mockImplementation(async (uri: { path: string }) => {
    if (uri.path.endsWith('.mccomments.json')) {
      throw gone();
    }
    return Buffer.from(content);
  });
});

afterEach(() => vi.useRealTimers());

const quiet = () => vi.advanceTimersByTimeAsync(400);
const sent = (msg: Posted) => Buffer.from(msg.data ?? '', 'base64').toString();

describe('a PDF changed on disk', () => {
  it('watches that one file, whatever its name holds', async () => {
    await open();
    expect(host.patterns).toHaveLength(1);
    expect(host.patterns[0].pattern).toBe('a[[]1[]].pdf');
  });

  it.each(['change', 'create'] as const)('is sent again after a %s', async (event) => {
    const { posted } = await open();
    expect(posted).toHaveLength(1);
    expect(posted[0].comments).toEqual([]);
    content = 'two';
    host.fire[event]();
    await quiet();
    expect(posted).toHaveLength(2);
    expect(sent(posted[1])).toBe('two');
    // The page keeps its own comments.
    expect(posted[1]).not.toHaveProperty('comments');
  });

  it('is read once for a burst of events', async () => {
    const { posted } = await open();
    content = 'two';
    for (let i = 0; i < 20; i++) {
      host.fire.change();
      await vi.advanceTimersByTimeAsync(50);
    }
    await quiet();
    expect(posted).toHaveLength(2);
  });

  it('waits for a hidden tab to be shown', async () => {
    const { posted, panel } = await open();
    panel.visible = false;
    content = 'two';
    host.fire.change();
    await quiet();
    expect(posted).toHaveLength(1);
    panel.visible = true;
    host.fire.view();
    await quiet();
    expect(sent(posted[1])).toBe('two');
    // Shown again with nothing new: nothing is read.
    host.fire.view();
    await quiet();
    expect(posted).toHaveLength(2);
  });

  it('waits for a newer write to end when the tab is shown during it', async () => {
    const { posted, panel } = await open();
    const reads = host.read.mock.calls.length;
    panel.visible = false;
    host.fire.change();
    await quiet();
    content = 'half';
    host.fire.change();
    await vi.advanceTimersByTimeAsync(5);
    panel.visible = true;
    host.fire.view();
    await vi.advanceTimersByTimeAsync(290);
    expect(host.read).toHaveBeenCalledTimes(reads);
    content = 'whole';
    await vi.advanceTimersByTimeAsync(10);
    expect(posted.slice(1).map(sent)).toEqual(['whole']);
  });

  it('is read again when it changed during the read', async () => {
    const { posted } = await open();
    let finish = (): void => undefined;
    host.read.mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve(Buffer.from('two')))),
    );
    host.fire.change();
    await quiet();
    content = 'three';
    host.fire.change();
    await quiet();
    finish();
    await quiet();
    expect(posted.slice(1).map(sent)).toEqual(['two', 'three']);
  });

  it('keeps the page when the file is gone for a moment, and reports other failures', async () => {
    const { posted } = await open();
    host.read.mockRejectedValueOnce(gone());
    host.fire.change();
    await quiet();
    expect(posted).toHaveLength(1);
    host.read.mockRejectedValueOnce(new Error('over the size limit'));
    host.fire.change();
    await quiet();
    expect(posted[1].type).toBe('loadError');
  });

  it('leaves the page alone when the bytes are the same', async () => {
    const { posted } = await open();
    host.fire.change();
    await quiet();
    expect(host.read).toHaveBeenCalledTimes(3); // the file, its comments, the file again
    expect(posted).toHaveLength(1);
    // Nor does that stop it from following the next real change, or a change back.
    for (content of ['two', 'one']) {
      host.fire.change();
      await quiet();
    }
    expect(posted.slice(1).map(sent)).toEqual(['two', 'one']);
  });

  it('sends the same bytes again when an error message took their place', async () => {
    const { posted } = await open();
    host.read.mockRejectedValueOnce(new Error('locked'));
    host.fire.change();
    await quiet();
    host.fire.change();
    await quiet();
    expect(posted.map((msg) => msg.type)).toEqual(['load', 'loadError', 'load']);
    expect(sent(posted[2])).toBe('one');
  });

  it('sends the same bytes again when the page could not show them', async () => {
    const { posted, receive } = await open();
    await receive({ type: 'loadFailed' });
    host.fire.create();
    await quiet();
    expect(posted.map(sent)).toEqual(['one', 'one']);
  });

  it('gives a page that starts over its comments again', async () => {
    const { posted, receive } = await open();
    await receive({ type: 'ready' });
    expect(posted[1].comments).toEqual([]);
  });

  it('gives its comments to a page that starts over during a reload', async () => {
    const saved = [{ id: 'a', page: 1, xPct: 0.5, yPct: 0.5, text: 'kept' }];
    const { posted, panel, receive } = await open();
    const read = host.read.getMockImplementation()!;
    let finish = (): void => undefined;
    host.read.mockImplementation(async (uri: { path: string }) => {
      if (uri.path.endsWith('.mccomments.json')) {
        return Buffer.from(JSON.stringify(saved));
      }
      return read(uri);
    });
    host.read.mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve(Buffer.from('for the old page')))),
    );
    host.fire.change();
    await quiet();
    // Not shown yet: a page that is starting needs its document all the same.
    panel.visible = false;
    await receive({ type: 'ready' });
    finish();
    await quiet();
    expect(posted).toHaveLength(2);
    expect(sent(posted[1])).toBe('one');
    expect(posted[1].comments).toEqual(saved);
  });

  it('stops when the tab closes', async () => {
    const { posted } = await open();
    host.fire.change();
    host.fire.dispose();
    await quiet();
    expect(posted).toHaveLength(1);
    expect(host.disposed).toBeGreaterThanOrEqual(3);
  });
});
