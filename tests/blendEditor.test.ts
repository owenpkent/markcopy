// @vitest-environment node
//
// The Blender file preview's host side: the package.json contribution, the
// Open in Default App row it keeps (a .blend opens in Blender, as a .docx opens
// in Word), and the render it posts for a real file on disk. vscode is mocked the same way, and for the same
// reason, as in tests/ooxmlEditor.test.ts (read its header for why this file
// needs the node environment).
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const openExternal = vi.hoisted(() => vi.fn());

// What the host reports, which a test changes between runs.
const host = vi.hoisted(() => ({
  trusted: true,
  blenderPath: '',
  /** The tabs of the window, each in a view column. */
  tabs: [] as { input: unknown; group: { viewColumn: number } }[],
  cancel: undefined as undefined | (() => void),
  /** What this window keeps in its workspace state. */
  state: new Map<string, unknown>(),
}));

// Blender is never started by a test: the lookup and the export are replaced.
// The rest of the export (the folder, the record, the rename, the delete command) is the
// real one, run in a folder of the test's own, so what is kept and deleted can
// be checked on disk.
const blender = vi.hoisted(() => ({
  findBlender: vi.fn(),
  exportGlb: vi.fn(),
  root: '',
}));

vi.mock('../src/blendExport', async (importOriginal) => {
  const real = await importOriginal<typeof BlendExport>();
  return {
    ...real,
    findBlender: blender.findBlender,
    exportGlb: blender.exportGlb,
    prepareExport: (source: string, scope: string) =>
      real.prepareExport(source, scope, blender.root),
    acceptExport: (pending: BlendExport.PendingExport, _root: unknown, signal?: AbortSignal) =>
      real.acceptExport(pending, blender.root, signal),
    discardExport: (pending: BlendExport.PendingExport) =>
      real.discardExport(pending, blender.root),
    exportDir: () => blender.root,
    deleteExports: (_root: unknown, keep: (file: string) => boolean) =>
      real.deleteExports(blender.root, keep),
  };
});

// Windows refuses a rename over a file another program has open, which a test
// cannot arrange with a real file. `rename` runs the real one unless a test says so.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  const renameMock = vi.fn((...args: Parameters<typeof actual.rename>) => actual.rename(...args));
  return { ...actual, rename: renameMock, default: { ...actual, rename: renameMock } };
});

// The 3D preview pulls in the video editor and more; only what the page uses of
// it is here. The size check is the preview's own, tested in tests/stlEditor.test.ts.
const stl = vi.hoisted(() => ({
  reload: vi.fn(),
  modelSizeProblem: vi.fn(),
}));
vi.mock('../src/stlEditor', () => ({
  StlEditorProvider: { viewType: 'markcopy.stlPreview', reload: stl.reload },
  modelSizeProblem: stl.modelSizeProblem,
}));

vi.mock('vscode', () => ({
  Uri: {
    parse: (value: string) => ({ scheme: /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1] ?? '' }),
    file: (path: string) => ({
      scheme: 'file',
      path: path.replace(/\\/g, '/'),
      fsPath: path,
      toString: () => `file:///${path.replace(/\\/g, '/')}`,
    }),
    joinPath: (base: { path: string }, ...segments: string[]) => ({
      path: `${base.path}/${segments.join('/')}`,
      fsPath: `${base.path}/${segments.join('/')}`,
    }),
  },
  env: { openExternal },
  workspace: {
    get isTrusted() {
      return host.trusted;
    },
    getConfiguration: vi.fn(() => ({
      get: (key: string, fallback: unknown) =>
        key === 'blend.blenderPath' ? host.blenderPath : fallback,
    })),
    createFileSystemWatcher: vi.fn(() => ({
      onDidChange: vi.fn(() => ({ dispose: () => undefined })),
      onDidCreate: vi.fn(() => ({ dispose: () => undefined })),
      dispose: () => undefined,
    })),
    onDidChangeConfiguration: vi.fn(() => ({ dispose: () => undefined })),
    fs: { stat: vi.fn(), readFile: vi.fn() },
  },
  RelativePattern: class {
    constructor(
      public base: unknown,
      public pattern: string,
    ) {}
  },
  ProgressLocation: { Notification: 15 },
  ViewColumn: { Beside: -2 },
  TabInputCustom: class {
    constructor(
      public uri: unknown,
      public viewType: string,
    ) {}
  },
  TabInputText: class {
    constructor(public uri: unknown) {}
  },
  TabInputTextDiff: class {
    constructor(
      public original: unknown,
      public modified: unknown,
    ) {}
  },
  TabInputNotebook: class {
    constructor(public uri: unknown) {}
  },
  TabInputNotebookDiff: class {
    constructor(
      public original: unknown,
      public modified: unknown,
    ) {}
  },
  commands: { executeCommand: vi.fn() },
  window: {
    setStatusBarMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    withProgress: vi.fn(),
    tabGroups: {
      get all() {
        return [{ tabs: host.tabs }];
      },
      // Nothing may close a tab: a replaced model is shown by the tab that has it.
      close: vi.fn(),
    },
  },
}));

import { DocxEditorProvider } from '../src/docxEditor';
import { BlendEditorProvider, deleteBlenderExports } from '../src/blendEditor';
import { ExeEditorProvider } from '../src/exeEditor';
import { ExportCancelled, acceptExport, prepareExport } from '../src/blendExport';
import { rename } from 'node:fs/promises';
import { runFileInfoTask } from '../src/fileInfoTask';
import { buildBlend } from './blend/fixture';
import type * as vscode from 'vscode';
import type * as BlendExport from '../src/blendExport';
import type * as FsPromises from 'node:fs/promises';

const dir = mkdtempSync(join(tmpdir(), 'markcopy-blend-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeEach(async () => {
  openExternal.mockClear();
  host.trusted = true;
  host.blenderPath = '';
  host.tabs = [];
  host.cancel = undefined;
  host.state = new Map();
  // Every test has an export folder of its own, so no test sees another's models.
  blender.root = join(mkdtempSync(join(dir, 'root-')), 'markcopy-blend');
  stl.reload.mockReset().mockReturnValue(true);
  stl.modelSizeProblem.mockReset().mockReturnValue(undefined);
  const vs = await import('vscode');
  vi.mocked(vs.window.tabGroups.close).mockReset();
  vi.mocked(vs.commands.executeCommand).mockReset();
  vi.mocked(vs.window.showErrorMessage).mockReset().mockResolvedValue(undefined);
  vi.mocked(vs.window.showWarningMessage).mockReset().mockResolvedValue(undefined);
  vi.mocked(vs.window.withProgress)
    .mockReset()
    .mockImplementation(((_options: unknown, task: (...args: unknown[]) => unknown) =>
      task(
        { report: vi.fn() },
        {
          isCancellationRequested: false,
          onCancellationRequested: (cb: () => void) => {
            host.cancel = cb;
            return { dispose: () => undefined };
          },
        },
      )) as unknown as typeof vs.window.withProgress);
  const realFs = await vi.importActual<typeof FsPromises>('node:fs/promises');
  vi.mocked(rename).mockReset().mockImplementation(realFs.rename);
  blender.findBlender.mockReset().mockResolvedValue('/b/blender');
  // Blender's part: the file it writes is the one the export says to write to.
  let exports = 0;
  blender.exportGlb.mockReset().mockImplementation(async ({ output }: { output: string }) => {
    writeFileSync(output, `glTF-${++exports}`);
  });
});

/** A window's context: its workspace state is a store of its own, the test's own unless given. */
function contextFor(store?: Map<string, unknown>): vscode.ExtensionContext {
  const kept = (): Map<string, unknown> => store ?? host.state;
  return {
    extensionUri: { path: '/ext', fsPath: '/ext' },
    workspaceState: {
      get: (key: string) => kept().get(key),
      update: async (key: string, value: unknown) => void kept().set(key, value),
    },
  } as unknown as vscode.ExtensionContext;
}
const fakeContext = contextFor();

function documentAt(fsPath: string, scheme = 'file'): vscode.CustomDocument {
  const path = fsPath.replace(/\\/g, '/');
  return {
    uri: {
      scheme,
      path: path.startsWith('/') ? path : `/${path}`,
      fsPath,
      toString: () => `file:///${path}`,
    },
    dispose: () => undefined,
  } as unknown as vscode.CustomDocument;
}

function createPanel(): {
  panel: vscode.WebviewPanel;
  post: (msg: unknown) => Promise<void>;
  close: () => void;
  posted: () => {
    type: string;
    kind?: string;
    html?: string;
    items?: { id: string; mime: string; base64: string }[];
  }[];
} {
  let handler: ((msg: unknown) => unknown) | undefined;
  let closed: (() => void) | undefined;
  const webview = {
    options: {},
    html: '',
    cspSource: 'vscode-resource:',
    asWebviewUri: (uri: unknown) => uri,
    postMessage: vi.fn(),
    onDidReceiveMessage: (cb: (msg: unknown) => unknown) => {
      handler = cb;
      return { dispose: () => undefined };
    },
  };
  return {
    panel: {
      webview,
      onDidDispose: (cb: () => void) => {
        closed = cb;
        return { dispose: () => undefined };
      },
    } as unknown as vscode.WebviewPanel,
    close: () => closed?.(),
    post: async (msg) => {
      await handler?.(msg);
    },
    posted: () => webview.postMessage.mock.calls.map(([msg]) => msg),
  };
}

describe('package.json: markcopy.blendPreview', () => {
  const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'));
  const editors: {
    viewType: string;
    displayName: string;
    priority: string;
    selector: unknown[];
  }[] = pkg.contributes.customEditors;
  const editor = editors.find((e) => e.viewType === 'markcopy.blendPreview')!;

  it('claims exactly .blend, in lower and upper case', () => {
    const patterns = editor.selector.map((s) => (s as { filenamePattern: string }).filenamePattern);
    expect([...patterns].sort()).toEqual(['*.BLEND', '*.blend']);
  });

  it('is named for what it shows and is the default editor for those files', () => {
    expect(editor.displayName).toBe('MarkCopy Blender File Info');
    expect(editor.priority).toBe('default');
  });

  it('sits after the package and key file previews and before the 3D preview', () => {
    const order = editors.map((e) => e.viewType);
    const blend = order.indexOf('markcopy.blendPreview');
    expect(blend).toBeGreaterThan(order.indexOf('markcopy.packagePreview'));
    expect(blend).toBeGreaterThan(order.indexOf('markcopy.keyFilePreview'));
    expect(blend).toBeLessThan(order.indexOf('markcopy.stlPreview'));
  });

  it('claims no extension another preview claims', () => {
    const claimed = new Map<string, string>();
    for (const e of editors) {
      for (const s of e.selector as { filenamePattern: string }[]) {
        const earlier = claimed.get(s.filenamePattern);
        if (earlier !== undefined) {
          // Two editors may share a pattern only when one of them is an option, not the default.
          expect(
            e.priority === 'option' ||
              editors.find((x) => x.viewType === earlier)?.priority === 'option',
          ).toBe(true);
        }
        claimed.set(s.filenamePattern, e.viewType);
      }
    }
    expect(claimed.get('*.blend')).toBe('markcopy.blendPreview');
  });

  it('matches the view type the provider registers', () => {
    expect(BlendEditorProvider.viewType).toBe('markcopy.blendPreview');
  });

  it('is named in the read command, which is enabled only on the file-information editors', () => {
    const command = pkg.contributes.commands.find(
      (c: { command: string }) => c.command === 'markcopy.fileInfo.read',
    );
    expect(command.enablement).toContain('activeCustomEditorId == markcopy.blendPreview');
    expect(command.enablement).toContain('markcopy.exePreview');
    expect(command.enablement).toContain('markcopy.packagePreview');
  });

  it('is covered by the confirmation setting, which says so', () => {
    const setting = pkg.contributes.configuration.properties['markcopy.fileInfo.confirm'];
    expect(setting.type).toBe('boolean');
    expect(setting.default).toBe(true);
    expect(setting.description).toContain('Blender file');
  });
});

describe('Open in Default App', () => {
  it('is honoured by the Blender preview, whose default app is Blender', async () => {
    const provider = new BlendEditorProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
    const { panel, post } = createPanel();
    await provider.resolveCustomEditor(documentAt(join(dir, 'scene.blend')), panel);

    await post({ type: 'openExternal' });

    expect(openExternal).toHaveBeenCalledTimes(1);
  });

  it('is still refused by the executable preview', async () => {
    const provider = new ExeEditorProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
    const { panel, post } = createPanel();
    await provider.resolveCustomEditor(documentAt(join(dir, 'tool.exe')), panel);

    await post({ type: 'openExternal' });

    expect(openExternal).not.toHaveBeenCalled();
  });

  it('is still honoured by the Word preview', async () => {
    const provider = new DocxEditorProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
    const { panel, post } = createPanel();
    await provider.resolveCustomEditor(documentAt(join(dir, 'report.docx')), panel);

    await post({ type: 'openExternal' });

    expect(openExternal).toHaveBeenCalledTimes(1);
  });

  it('leaves Reveal in the file manager to the shared router', async () => {
    const vs = await import('vscode');
    const execute = vi.mocked(vs.commands.executeCommand);
    execute.mockClear();
    const provider = new BlendEditorProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
    const { panel, post } = createPanel();
    await provider.resolveCustomEditor(documentAt(join(dir, 'scene.blend')), panel);

    await post({ type: 'revealInOS' });

    expect(execute).toHaveBeenCalledWith('revealFileInOS', expect.anything());
  });
});

describe('BlendEditorProvider render', () => {
  async function messagesFor(content: Uint8Array | string, name: string) {
    const path = join(dir, name);
    writeFileSync(path, content);
    const provider = new BlendEditorProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
    // Read in this process: there is no bundled worker script under test.
    provider.reader = (request) => runFileInfoTask(request);
    const { panel, post, posted } = createPanel();
    await provider.resolveCustomEditor(documentAt(path), panel);
    // The page opens waiting; the reader's click is what reads the file.
    await post({ type: 'ready' });
    await post({ type: 'readFile' });
    // Let any media message that follows the render be posted.
    await new Promise((resolve) => setTimeout(resolve, 20));
    return posted();
  }

  const renders = (messages: Awaited<ReturnType<typeof messagesFor>>) =>
    messages.filter((m) => m.type === 'render');

  it('opens on a confirmation page that has read nothing', async () => {
    const path = join(dir, 'waiting.blend');
    writeFileSync(path, buildBlend({ blocks: [{ code: 'OB', name: 'NotYet' }] }));
    const provider = new BlendEditorProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
    const reader = vi.fn();
    provider.reader = reader;
    const { panel, post, posted } = createPanel();
    await provider.resolveCustomEditor(documentAt(path), panel);
    await post({ type: 'ready' });

    const [first] = renders(posted());
    expect(first.kind).toBe('blend');
    expect(first.html).toContain('Blender file');
    expect(first.html).not.toContain('NotYet');
    expect(reader).not.toHaveBeenCalled();
  });

  it('posts the file details, with the SHA-256 of the bytes on disk', async () => {
    const bytes = buildBlend({
      global: { subversion: 3, buildHash: 'cafe1234' },
      blocks: [
        { code: 'OB', name: 'Cube' },
        { code: 'ME', name: 'CubeMesh', vertices: 8, edges: 12, faces: 6 },
      ],
    });

    const messages = await messagesFor(bytes, 'scene.blend');

    const render = renders(messages)[1];
    expect(renders(messages)).toHaveLength(2);
    expect(render.kind).toBe('blend');
    expect(render.html).toContain('<h1>scene.blend</h1>');
    expect(render.html).toContain('Blender 4.5 (file version 405, subversion 3)');
    expect(render.html).toContain('cafe1234');
    expect(render.html).toContain('<td>CubeMesh</td><td>8</td><td>12</td><td>6</td>');
    expect(render.html).toContain(createHash('sha256').update(bytes).digest('hex'));
    expect(render.html).toContain(`(${bytes.length.toLocaleString('en-US')} bytes)`);
  });

  it('reads a compressed file through the same path', async () => {
    const { gzipBlend } = await import('./blend/fixture');
    const bytes = gzipBlend(buildBlend({ blocks: [{ code: 'OB', name: 'Packed' }] }));

    const render = renders(await messagesFor(bytes, 'packed.blend'))[1];

    expect(render.html).toContain('Packed');
    expect(render.html).toContain('<td>gzip, ');
  });

  it('posts the thumbnail as a PNG media message after the render', async () => {
    const messages = await messagesFor(
      buildBlend({ thumbnail: { width: 8, height: 8 } }),
      'thumb.blend',
    );
    const types = messages.map((m) => m.type);
    expect(types.indexOf('media')).toBeGreaterThan(types.lastIndexOf('render'));
    const media = messages.filter((m) => m.type === 'media');
    expect(media).toHaveLength(1);
    expect(media[0].items).toHaveLength(1);
    const [item] = media[0].items!;
    expect(item).toMatchObject({ id: 'm1', mime: 'image/png' });
    expect(Array.from(Buffer.from(item.base64, 'base64').subarray(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    expect(renders(messages).at(-1)?.html).toContain('data-mc-media="m1"');
  });

  it('posts no media message for a file without a thumbnail', async () => {
    const messages = await messagesFor(buildBlend(), 'plain.blend');
    expect(messages.some((m) => m.type === 'media')).toBe(false);
    expect(renders(messages).at(-1)?.html).not.toContain('<img');
  });

  it('reports a file that is not a Blender file instead of failing to open', async () => {
    const messages = await messagesFor(
      'this is plain text, not a Blender file, and long enough to pass any size check\n',
      'notreally.blend',
    );
    const render = renders(messages)[1];
    expect(render.kind).toBe('blend');
    expect(render.html).toContain('MarkCopy could not preview this file');
    expect(render.html).toContain('it is not a Blender file.');
  });

  it('reports a file that is not there', async () => {
    const provider = new BlendEditorProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
    provider.reader = (request) => runFileInfoTask(request);
    const { panel, post, posted } = createPanel();
    await provider.resolveCustomEditor(documentAt(join(dir, 'missing.blend')), panel);
    await post({ type: 'ready' });
    await post({ type: 'readFile' });
    expect(renders(posted())[1].html).toContain('MarkCopy could not preview this file');
  });
});

describe('View in 3D', () => {
  const OBJECTS = () => buildBlend({ blocks: [{ code: 'OB', name: 'Cube' }] });

  /** Open a page on a real file and read it, the way a reader's click does. */
  async function openPage(
    name: string,
    bytes: Uint8Array = OBJECTS(),
    options: { scheme?: string; state?: Map<string, unknown>; provider?: BlendEditorProvider } = {},
  ) {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    const provider =
      options.provider ??
      new BlendEditorProvider(
        options.state ? contextFor(options.state) : fakeContext,
        vi.fn(),
        vi.fn(),
        vi.fn(),
      );
    provider.reader = (request) => runFileInfoTask(request);
    const { panel, post, posted, close } = createPanel();
    const document = documentAt(path, options.scheme);
    await provider.resolveCustomEditor(document, panel);
    await post({ type: 'ready' });
    await post({ type: 'readFile' });
    const html = () =>
      posted()
        .filter((m) => m.type === 'render')
        .at(-1)?.html ?? '';
    return { provider, post, posted, close, path, html };
  }

  const BUTTON = 'data-mc-action="view-3d"';
  const NO_BLENDER_NOTE = 'Install Blender, or set markcopy.blend.blenderPath';
  const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

  async function commands() {
    const vs = await import('vscode');
    return vi.mocked(vs.commands.executeCommand);
  }
  async function windowApi() {
    return (await import('vscode')).window;
  }
  const opened = async () =>
    (await commands()).mock.calls.filter(([command]) => command === 'vscode.openWith');
  /** A tab showing a model in the 3D preview, in a view column. */
  const modelTab = async (glb: string, viewColumn = 1, viewType = 'markcopy.stlPreview') => {
    const vs = await import('vscode');
    return {
      input: new vs.TabInputCustom(vs.Uri.file(glb), viewType),
      group: { viewColumn },
    };
  };

  describe('the button on the page', () => {
    it('is offered when a Blender is found', async () => {
      const page = await openPage('offer-ready.blend');
      expect(page.html()).toContain(BUTTON);
      expect(page.html()).not.toContain(NO_BLENDER_NOTE);
    });

    it('is replaced by a note on installing Blender when none is found', async () => {
      blender.findBlender.mockResolvedValue(undefined);
      const page = await openPage('offer-none.blend');
      expect(page.html()).not.toContain(BUTTON);
      expect(page.html()).toContain(NO_BLENDER_NOTE);
    });

    it('is not offered, and no Blender is looked for, in an untrusted workspace', async () => {
      host.trusted = false;
      const page = await openPage('offer-untrusted.blend');
      expect(page.html()).not.toContain(BUTTON);
      expect(page.html()).not.toContain(NO_BLENDER_NOTE);
      expect(blender.findBlender).not.toHaveBeenCalled();
    });

    it('is not offered for a file that is not on this machine', async () => {
      const vs = await import('vscode');
      const bytes = OBJECTS();
      vi.mocked(vs.workspace.fs.stat).mockResolvedValue({ size: bytes.length } as never);
      vi.mocked(vs.workspace.fs.readFile).mockResolvedValue(bytes);
      const page = await openPage('offer-remote.blend', bytes, { scheme: 'vscode-remote' });
      expect(page.html()).toContain('Cube');
      expect(page.html()).not.toContain(BUTTON);
      expect(page.html()).not.toContain(NO_BLENDER_NOTE);
      expect(blender.findBlender).not.toHaveBeenCalled();
    });

    it('is not offered for a file holding no objects', async () => {
      const page = await openPage(
        'offer-empty.blend',
        buildBlend({ blocks: [{ code: 'ME', name: 'Lonely', vertices: 1, edges: 0, faces: 0 }] }),
      );
      expect(page.html()).toContain('Lonely');
      expect(page.html()).not.toContain(BUTTON);
      expect(page.html()).not.toContain(NO_BLENDER_NOTE);
    });

    // A scene whose objects all come from a library has no object block of its
    // own: only a library and a placeholder for each thing linked from it.
    it('is offered for a file whose objects are all linked from a library', async () => {
      const page = await openPage(
        'offer-linked.blend',
        buildBlend({ blocks: [{ code: 'LI', path: '//assets/cube.blend', linked: 2 }] }),
      );
      expect(page.html()).toContain('cube.blend');
      expect(page.html()).toContain(BUTTON);
    });

    it('is not offered for a library nothing is linked from', async () => {
      const page = await openPage(
        'offer-unused-library.blend',
        buildBlend({ blocks: [{ code: 'LI', path: '//assets/unused.blend' }] }),
      );
      expect(page.html()).toContain('unused.blend');
      expect(page.html()).not.toContain(BUTTON);
    });

    it('is not offered when only part of the file was read', async () => {
      // Cut a file off in the middle of its blocks: the walk then ends early.
      const whole = buildBlend({
        blocks: [
          { code: 'OB', name: 'Cube' },
          { code: 'ME', name: 'Mesh', vertices: 8, edges: 12, faces: 6 },
        ],
      });
      const page = await openPage('offer-partial.blend', whole.subarray(0, whole.length - 40));
      expect(page.html()).not.toContain(BUTTON);
    });

    it('looks for Blender once per setting value and not again on a redraw', async () => {
      const page = await openPage('offer-cache.blend');
      await page.post({ type: 'ready' });
      expect(blender.findBlender).toHaveBeenCalledTimes(1);
    });

    it('is drawn again by the setting, which the page lists among those it follows', () => {
      const provider = new BlendEditorProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
      expect((provider as unknown as { redrawSettings: string[] }).redrawSettings).toContain(
        'markcopy.blend.blenderPath',
      );
    });
  });

  describe('clicking it', () => {
    it('does nothing in an untrusted workspace', async () => {
      const page = await openPage('click-untrusted.blend');
      host.trusted = false;
      await page.post({ type: 'viewIn3d' });
      expect(blender.exportGlb).not.toHaveBeenCalled();
      expect(await opened()).toEqual([]);
    });

    it('does nothing for a file that is not on this machine', async () => {
      const vs = await import('vscode');
      const bytes = OBJECTS();
      vi.mocked(vs.workspace.fs.stat).mockResolvedValue({ size: bytes.length } as never);
      vi.mocked(vs.workspace.fs.readFile).mockResolvedValue(bytes);
      const page = await openPage('click-remote.blend', bytes, { scheme: 'vscode-remote' });
      await page.post({ type: 'viewIn3d' });
      expect(blender.exportGlb).not.toHaveBeenCalled();
    });

    it('warns, with a way to the setting, when there is no Blender', async () => {
      blender.findBlender.mockResolvedValue(undefined);
      const window = await windowApi();
      vi.mocked(window.showWarningMessage).mockResolvedValue('Open Settings' as never);
      const page = await openPage('click-none.blend');

      await page.post({ type: 'viewIn3d' });
      await flush();

      expect(window.showWarningMessage).toHaveBeenCalledWith(
        'MarkCopy could not find Blender. Install Blender, or set markcopy.blend.blenderPath to the full path of blender.',
        'Open Settings',
      );
      expect(await commands()).toHaveBeenCalledWith(
        'workbench.action.openSettings',
        'markcopy.blend.blenderPath',
      );
      expect(blender.exportGlb).not.toHaveBeenCalled();
    });

    it('exports into a file beside the model, and shows the model beside the page', async () => {
      const page = await openPage('click-ok.blend');
      await page.post({ type: 'viewIn3d' });

      expect(blender.exportGlb).toHaveBeenCalledTimes(1);
      const call = blender.exportGlb.mock.calls[0][0];
      expect(call).toMatchObject({ blender: '/b/blender', input: page.path });
      // Blender never writes to the model itself.
      expect(basename(call.output)).toMatch(/^\.incoming-[a-f0-9]{16}\.glb$/);
      const window = await windowApi();
      expect(vi.mocked(window.withProgress).mock.calls[0][0]).toEqual({
        location: 15,
        title: 'Blender is exporting click-ok.blend for the 3D view',
        cancellable: true,
      });
      const [open] = await opened();
      expect(basename(open[1].fsPath)).toBe('click-ok.glb');
      expect(dirname(open[1].fsPath)).toBe(dirname(call.output));
      expect(readFileSync(open[1].fsPath, 'utf8')).toBe('glTF-1');
      expect(existsSync(call.output)).toBe(false);
      expect(open[2]).toBe('markcopy.stlPreview');
      expect(open[3]).toEqual({ viewColumn: -2, preview: false });
      expect(stl.reload).toHaveBeenCalledWith(open[1]);
    });

    it('uses the path from the setting, without looking for another', async () => {
      host.blenderPath = '/custom/blender';
      blender.findBlender.mockImplementation(async (configured: string) => configured);
      const page = await openPage('click-setting.blend');
      await page.post({ type: 'viewIn3d' });
      expect(blender.exportGlb.mock.calls[0][0].blender).toBe('/custom/blender');
    });

    it('ignores a second click while an export runs', async () => {
      let finish: () => void = () => undefined;
      blender.exportGlb.mockImplementation(
        ({ output }: { output: string }) =>
          new Promise<void>((resolve) => {
            finish = () => {
              writeFileSync(output, 'glTF');
              resolve();
            };
          }),
      );
      const page = await openPage('click-twice.blend');
      const first = page.post({ type: 'viewIn3d' });
      await flush();
      await page.post({ type: 'viewIn3d' });
      expect(blender.exportGlb).toHaveBeenCalledTimes(1);
      finish();
      await first;
      expect(await opened()).toHaveLength(1);
    });

    // Whether an earlier model is still current cannot be told from the file:
    // a library, a cache or a Geometry Nodes import can change it while the
    // .blend stays byte for byte the same. So every click exports.
    it('exports again on a second click, to the same model path, in the same tab', async () => {
      const page = await openPage('click-again.blend');
      await page.post({ type: 'viewIn3d' });
      const [first] = await opened();
      host.tabs = [await modelTab(first[1].fsPath)];

      await page.post({ type: 'viewIn3d' });
      expect(blender.exportGlb).toHaveBeenCalledTimes(2);
      const [, second] = await opened();
      expect(second[1].fsPath).toBe(first[1].fsPath);
      expect((await windowApi()).tabGroups.close).not.toHaveBeenCalled();
      expect(stl.reload).toHaveBeenCalledTimes(2);
      expect(stl.reload).toHaveBeenLastCalledWith(second[1]);
      expect(readFileSync(first[1].fsPath, 'utf8')).toBe('glTF-2');
    });

    describe('after a reload', () => {
      // A reloaded window remembers nothing: a new provider, and a tab that
      // VS Code restored showing the model of an export made before.
      it('opens in the view column of the tab that already shows the model, and deletes nothing', async () => {
        const before = await openPage('click-reload.blend');
        await before.post({ type: 'viewIn3d' });
        const model = (await opened())[0][1].fsPath;
        before.provider.dispose();
        before.close();

        host.tabs = [await modelTab(model, 3)];
        const after = await openPage('click-reload.blend');
        await after.post({ type: 'viewIn3d' });

        const second = (await opened())[1];
        expect(second[1].fsPath).toBe(model);
        expect(second[3]).toEqual({ viewColumn: 3, preview: false });
        expect(readFileSync(model, 'utf8')).toBe('glTF-2');
        expect((await windowApi()).tabGroups.close).not.toHaveBeenCalled();
      });

      // The window keeps its scope in the workspace state, which VS Code gives
      // back after a reload: the same model path, not a new one.
      it('gets the same model path back from a new provider with the same workspace state', async () => {
        const before = await openPage('click-reload-scope.blend');
        await before.post({ type: 'viewIn3d' });
        const model = (await opened())[0][1].fsPath;
        expect(host.state.get('markcopy.blend.exportScope')).toMatch(/^[a-f0-9]{8,64}$/);

        const kept = new Map(host.state);
        const after = await openPage('click-reload-scope.blend', OBJECTS(), { state: kept });
        await after.post({ type: 'viewIn3d' });
        expect((await opened())[1][1].fsPath).toBe(model);
        expect(kept.get('markcopy.blend.exportScope')).toBe(
          host.state.get('markcopy.blend.exportScope'),
        );
      });

      it('opens beside the page when no tab shows the model', async () => {
        const before = await openPage('click-reload-none.blend');
        await before.post({ type: 'viewIn3d' });
        // A tab for another model, and for the model in another kind of editor.
        const model = (await opened())[0][1].fsPath;
        host.tabs = [await modelTab(join(dir, 'other.glb'), 4), await modelTab(model, 5, 'x')];
        const after = await openPage('click-reload-none.blend');
        await after.post({ type: 'viewIn3d' });
        expect((await opened())[1][3]).toEqual({ viewColumn: -2, preview: false });
      });
    });

    describe('two windows', () => {
      // Each window has a model of its own, so a slower export from one can
      // never land on top of a newer one from the other.
      it('gives each window its own model, and neither overwrites the other, in whatever order they finish', async () => {
        let releaseFirst: () => void = () => undefined;
        let started = 0;
        blender.exportGlb.mockImplementation(({ output }: { output: string }) => {
          const mine = ++started;
          if (mine === 1) {
            return new Promise<void>((resolve) => {
              releaseFirst = () => {
                writeFileSync(output, 'from the first window');
                resolve();
              };
            });
          }
          writeFileSync(output, 'from the second window');
          return Promise.resolve();
        });
        const first = await openPage('two-windows.blend', OBJECTS(), { state: new Map() });
        const second = await openPage('two-windows.blend', OBJECTS(), { state: new Map() });

        const slow = first.post({ type: 'viewIn3d' });
        await flush();
        await second.post({ type: 'viewIn3d' });
        releaseFirst();
        await slow;

        const opens = await opened();
        expect(opens).toHaveLength(2);
        const [secondModel, firstModel] = [opens[0][1].fsPath, opens[1][1].fsPath];
        expect(firstModel).not.toBe(secondModel);
        expect(readFileSync(secondModel, 'utf8')).toBe('from the second window');
        expect(readFileSync(firstModel, 'utf8')).toBe('from the first window');
      });

      it('makes one scope when two first exports start at once in one window', async () => {
        const state = new Map<string, unknown>();
        const writes = vi.spyOn(state, 'set');
        const provider = new BlendEditorProvider(contextFor(state), vi.fn(), vi.fn(), vi.fn());
        const a = await openPage('scope-once-a.blend', OBJECTS(), { provider });
        const b = await openPage('scope-once-b.blend', OBJECTS(), { provider });

        await Promise.all([a.post({ type: 'viewIn3d' }), b.post({ type: 'viewIn3d' })]);

        expect(writes).toHaveBeenCalledTimes(1);
        expect(writes.mock.calls[0][0]).toBe('markcopy.blend.exportScope');
        const [one, two] = await opened();
        expect(dirname(dirname(one[1].fsPath))).toBe(dirname(dirname(two[1].fsPath)));
      });
    });

    it('stops quietly, with the earlier model intact, when cancelled while the model is being put in place', async () => {
      const page = await openPage('click-cancel-rename.blend');
      await page.post({ type: 'viewIn3d' });
      const model = (await opened())[0][1].fsPath;
      vi.mocked(rename).mockImplementationOnce(async () => {
        host.cancel?.();
        throw Object.assign(new Error('EBUSY: busy'), { code: 'EBUSY' });
      });

      await page.post({ type: 'viewIn3d' });
      await flush();

      expect(readFileSync(model, 'utf8')).toBe('glTF-1');
      expect(readdirSync(dirname(model)).sort()).toEqual([
        '.markcopy-export.json',
        'click-cancel-rename.glb',
      ]);
      expect(await opened()).toHaveLength(1);
      expect(stl.reload).toHaveBeenCalledTimes(1);
      expect((await windowApi()).showErrorMessage).not.toHaveBeenCalled();
    });

    // Another window may be showing the model, and this one cannot know.
    describe('another window', () => {
      it('keeps the model on disk when this window disposes, closes the page, or changes its tabs', async () => {
        const page = await openPage('click-other-window.blend');
        await page.post({ type: 'viewIn3d' });
        const model = (await opened())[0][1].fsPath;

        host.tabs = [await modelTab(model)];
        host.tabs = [];
        page.close();
        page.provider.dispose();
        await flush();

        expect(readFileSync(model, 'utf8')).toBe('glTF-1');
        expect((await windowApi()).tabGroups.close).not.toHaveBeenCalled();
      });
    });

    it.runIf(process.platform === 'win32')(
      'reuses a tab whose address spells the same path another way, and gives it that address',
      async () => {
        const page = await openPage('click-spelling.blend');
        await page.post({ type: 'viewIn3d' });
        const model = (await opened())[0][1].fsPath;
        const vs = await import('vscode');
        const lowered = model[0].toLowerCase() + model.slice(1);
        const raised = model[0].toUpperCase() + model.slice(1);
        const tabUri = vs.Uri.file(model === lowered ? raised : lowered);
        host.tabs = [
          {
            input: new vs.TabInputCustom(tabUri, 'markcopy.stlPreview'),
            group: { viewColumn: 2 },
          },
        ];

        await page.post({ type: 'viewIn3d' });

        const second = (await opened())[1];
        expect(second[1]).toBe(tabUri);
        expect(second[3]).toEqual({ viewColumn: 2, preview: false });
        expect(stl.reload).toHaveBeenLastCalledWith(tabUri);
      },
    );

    describe('a replacement the viewer would refuse', () => {
      it('keeps the earlier model, deletes the new file, and shows the reason', async () => {
        const page = await openPage('click-big.blend');
        await page.post({ type: 'viewIn3d' });
        const model = (await opened())[0][1].fsPath;
        const message =
          'click-big.glb is 300 MiB, above MarkCopy’s 256 MiB limit for GLB previews.';
        stl.modelSizeProblem.mockReturnValueOnce(message);

        await page.post({ type: 'viewIn3d' });
        await flush();

        expect((await windowApi()).showErrorMessage).toHaveBeenCalledWith(message, 'Try Again');
        expect(stl.modelSizeProblem).toHaveBeenLastCalledWith('click-big.glb', 6, 'GLB');
        expect(readFileSync(model, 'utf8')).toBe('glTF-1');
        expect(readdirSync(dirname(model)).sort()).toEqual([
          '.markcopy-export.json',
          'click-big.glb',
        ]);
        expect(await opened()).toHaveLength(1);
        expect(stl.reload).toHaveBeenCalledTimes(1);
      });
    });

    it('removes the file it was writing and leaves the earlier model alone when the reader cancels', async () => {
      const page = await openPage('click-cancel.blend');
      await page.post({ type: 'viewIn3d' });
      const model = (await opened())[0][1].fsPath;
      blender.exportGlb.mockImplementation(
        ({ output, signal }: { output: string; signal: AbortSignal }) =>
          new Promise<void>((_resolve, reject) => {
            writeFileSync(output, 'partial');
            signal.addEventListener('abort', () => reject(new ExportCancelled()));
          }),
      );
      const click = page.post({ type: 'viewIn3d' });
      await flush();
      host.cancel?.();
      await click;
      await flush();

      const window = await windowApi();
      expect(window.showErrorMessage).not.toHaveBeenCalled();
      expect(await opened()).toHaveLength(1);
      expect(existsSync(blender.exportGlb.mock.calls[1][0].output)).toBe(false);
      expect(readFileSync(model, 'utf8')).toBe('glTF-1');
    });

    it('can export again after a cancel', async () => {
      blender.exportGlb.mockRejectedValueOnce(new ExportCancelled());
      const page = await openPage('click-recancel.blend');
      await page.post({ type: 'viewIn3d' });
      await page.post({ type: 'viewIn3d' });
      expect(blender.exportGlb).toHaveBeenCalledTimes(2);
      expect(await opened()).toHaveLength(1);
    });

    it('shows a failure with Try Again, deletes the partial output, and tries again on request', async () => {
      blender.exportGlb.mockImplementationOnce(async ({ output }: { output: string }) => {
        writeFileSync(output, 'partial');
        throw new Error('Blender could not export this file: Error: boom');
      });
      const window = await windowApi();
      vi.mocked(window.showErrorMessage).mockResolvedValueOnce('Try Again' as never);
      const page = await openPage('click-fail.blend');

      await page.post({ type: 'viewIn3d' });
      // Try Again runs the handler once more on its own. Wait until that export has
      // opened its model, so it cannot finish late and land in the next test.
      await vi.waitFor(async () => expect(await opened()).toHaveLength(1));

      expect(window.showErrorMessage).toHaveBeenCalledWith(
        'Blender could not export this file: Error: boom',
        'Try Again',
      );
      expect(existsSync(blender.exportGlb.mock.calls[0][0].output)).toBe(false);
      // Try Again ran the handler once more, and that one worked.
      expect(blender.exportGlb).toHaveBeenCalledTimes(2);
    });

    it('leaves the earlier model whole when a later export fails', async () => {
      const page = await openPage('click-fail-later.blend');
      await page.post({ type: 'viewIn3d' });
      const model = (await opened())[0][1].fsPath;
      blender.exportGlb.mockImplementationOnce(async ({ output }: { output: string }) => {
        writeFileSync(output, 'partial');
        throw new Error('Blender exited with code 1.');
      });

      await page.post({ type: 'viewIn3d' });
      await flush();

      expect(readFileSync(model, 'utf8')).toBe('glTF-1');
      expect(readdirSync(dirname(model)).sort()).toEqual([
        '.markcopy-export.json',
        'click-fail-later.glb',
      ]);
    });

    it('does not try again unless asked', async () => {
      blender.exportGlb.mockRejectedValue(new Error('Blender exited with code 1.'));
      const page = await openPage('click-fail-2.blend');
      await page.post({ type: 'viewIn3d' });
      await flush();
      expect(blender.exportGlb).toHaveBeenCalledTimes(1);
    });
  });

  describe('the delete command during an export', () => {
    it('keeps the model this window is about to publish', async () => {
      const page = await openPage('cmd-running.blend');
      await page.post({ type: 'viewIn3d' });
      const model = join(
        blender.root,
        readdirSync(blender.root)[0],
        readdirSync(join(blender.root, readdirSync(blender.root)[0]))[0],
        'cmd-running.glb',
      );
      expect(existsSync(model)).toBe(true);

      let release: () => void = () => undefined;
      blender.exportGlb.mockImplementationOnce(
        ({ output }: { output: string }) =>
          new Promise<void>((resolve) => {
            release = () => {
              writeFileSync(output, 'glTF-new');
              resolve();
            };
          }),
      );
      const click = page.post({ type: 'viewIn3d' });
      await vi.waitFor(() => expect(page.provider.exportingModels()).toEqual([model]));
      const vs = await import('vscode');
      vi.mocked(vs.window.showWarningMessage).mockResolvedValue('Delete' as never);
      vi.mocked(vs.window.showInformationMessage).mockResolvedValue(undefined);

      await deleteBlenderExports(page.provider);

      expect(existsSync(model)).toBe(true);
      release();
      await click;
      expect(page.provider.exportingModels()).toEqual([]);
    });

    it('does not publish a model until a cleanup running in this window is done', async () => {
      const page = await openPage('cmd-first.blend');
      const vs = await import('vscode');
      vi.mocked(vs.window.showWarningMessage).mockResolvedValue('Delete' as never);
      vi.mocked(vs.window.showInformationMessage).mockResolvedValue(undefined);
      // A model from an earlier export gives the cleanup something to do.
      await page.post({ type: 'viewIn3d' });
      const model = (await opened())[0][1].fsPath;
      expect(existsSync(model)).toBe(true);
      host.tabs = [];

      // Hold the cleanup before it deletes anything.
      let releaseCleanup: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        releaseCleanup = resolve;
      });
      let cleanupStarted = false;
      const original = page.provider.duringCleanup.bind(page.provider);
      vi.spyOn(page.provider, 'duringCleanup').mockImplementation((fn) =>
        original(async () => {
          cleanupStarted = true;
          await gate;
          return fn();
        }),
      );

      const cleanup = deleteBlenderExports(page.provider);
      await vi.waitFor(() => expect(cleanupStarted).toBe(true));
      expect(page.provider.isCleaning()).toBe(true);

      blender.exportGlb.mockImplementationOnce(async ({ output }: { output: string }) => {
        writeFileSync(output, 'glTF-during');
      });
      const openedBefore = (await opened()).length;
      const click = page.post({ type: 'viewIn3d' });
      await flush();
      await flush();
      // Blender has run, but nothing is in place and nothing is opened.
      expect(blender.exportGlb).toHaveBeenCalledTimes(2);
      expect(readFileSync(model, 'utf8')).toBe('glTF-1');
      expect((await opened()).length).toBe(openedBefore);

      releaseCleanup();
      await cleanup;
      await click;

      expect(existsSync(model)).toBe(true);
      expect(readFileSync(model, 'utf8')).toBe('glTF-during');
      expect(page.provider.isCleaning()).toBe(false);
    });

    it('says so, and deletes nothing, when a cleanup is already running', async () => {
      const page = await openPage('cmd-twice.blend');
      const vs = await import('vscode');
      vi.mocked(vs.window.showWarningMessage).mockResolvedValue('Delete' as never);
      const info = vi.mocked(vs.window.showInformationMessage).mockResolvedValue(undefined);
      let release: () => void = () => undefined;
      const first = page.provider.duringCleanup(
        () =>
          new Promise<number>((resolve) => {
            release = () => resolve(1);
          }),
      );
      info.mockClear();

      await deleteBlenderExports(page.provider);

      expect(String(info.mock.calls[0][0])).toMatch(/already deleting/);
      expect(vi.mocked(vs.window.showWarningMessage)).not.toHaveBeenCalled();
      release();
      expect(await first).toBe(1);
    });
  });

  describe('closing', () => {
    it('stops an export under way when the page closes', async () => {
      let signalSeen: AbortSignal | undefined;
      blender.exportGlb.mockImplementation(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise<void>((_resolve, reject) => {
            signalSeen = signal;
            signal.addEventListener('abort', () => reject(new ExportCancelled()));
          }),
      );
      const page = await openPage('clean-running.blend');
      const click = page.post({ type: 'viewIn3d' });
      await flush();

      page.close();
      await click;

      expect(signalSeen?.aborted).toBe(true);
      expect(await opened()).toEqual([]);
    });

    it('stops an export under way on deactivation', async () => {
      let signalSeen: AbortSignal | undefined;
      blender.exportGlb.mockImplementation(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise<void>((_resolve, reject) => {
            signalSeen = signal;
            signal.addEventListener('abort', () => reject(new ExportCancelled()));
          }),
      );
      const page = await openPage('clean-dispose-running.blend');
      const click = page.post({ type: 'viewIn3d' });
      await flush();

      page.provider.dispose();
      await click;

      expect(signalSeen?.aborted).toBe(true);
    });
  });
});

describe('deleteBlenderExports', () => {
  const SCOPE = '0123456789abcdef01234567';

  /** An export made the way the page makes one. */
  async function exported(name: string): Promise<string> {
    const pending = await prepareExport(join(dir, name), SCOPE, blender.root);
    writeFileSync(pending.incoming, 'glTF');
    await acceptExport(pending, blender.root);
    return pending.model;
  }
  const tabFor = async (path: string, viewType = 'markcopy.stlPreview') => {
    const vs = await import('vscode');
    return {
      input: new vs.TabInputCustom(vs.Uri.file(path), viewType),
      group: { viewColumn: 1 },
    };
  };
  const confirm = async (answer: string | undefined) => {
    const vs = await import('vscode');
    vi.mocked(vs.window.showWarningMessage)
      .mockReset()
      .mockResolvedValue(answer as never);
    vi.mocked(vs.window.showInformationMessage).mockReset().mockResolvedValue(undefined);
    return vs;
  };

  it('warns first, in a modal, and deletes nothing when it is cancelled', async () => {
    const model = await exported('cmd-cancel.blend');
    const vs = await confirm(undefined);

    await deleteBlenderExports();

    const [message, options, button] = vi.mocked(vs.window.showWarningMessage).mock
      .calls[0] as unknown as [string, { modal: boolean; detail: string }, string];
    expect(message).toContain('Delete');
    expect(options.modal).toBe(true);
    expect(options.detail).toMatch(/other VS Code window/);
    expect(options.detail).toMatch(/View in 3D/);
    expect(button).toBe('Delete');
    expect(existsSync(model)).toBe(true);
    expect(vi.mocked(vs.window.showInformationMessage)).not.toHaveBeenCalled();
  });

  it('deletes the exports once confirmed, keeps a model a tab shows, and says what it did', async () => {
    const gone = await exported('cmd-gone.blend');
    const shown = await exported('cmd-shown.blend');
    host.tabs = [await tabFor(shown)];
    const vs = await confirm('Delete');

    await deleteBlenderExports();

    expect(existsSync(gone)).toBe(false);
    expect(existsSync(shown)).toBe(true);
    const said = String(vi.mocked(vs.window.showInformationMessage).mock.calls[0][0]);
    expect(said).toMatch(/Deleted 1 exported 3D model/);
    expect(said).toMatch(/MB/);
    expect(said).toMatch(/1 kept because it is open or busy here/);
    expect(said).not.toMatch(/left alone/);
  });

  it('says a model is left alone, not in use, when it is not the file MarkCopy exported', async () => {
    const replaced = await exported('cmd-replaced.blend');
    writeFileSync(replaced, 'my own file');
    const vs = await confirm('Delete');

    await deleteBlenderExports();

    expect(existsSync(replaced)).toBe(true);
    const said = String(vi.mocked(vs.window.showInformationMessage).mock.calls[0][0]);
    expect(said).toMatch(/1 left alone because it is not the file MarkCopy exported/);
    expect(said).not.toMatch(/open or busy/);
  });

  it('says so, in its own words, when no fingerprint was ever recorded', async () => {
    const model = await exported('cmd-unrecorded.blend');
    const recordPath = join(dirname(model), '.markcopy-export.json');
    const { size, mtimeMs, ino, ...bare } = JSON.parse(readFileSync(recordPath, 'utf8'));
    expect([size, mtimeMs, ino]).toHaveLength(3);
    writeFileSync(recordPath, JSON.stringify(bare));
    const vs = await confirm('Delete');

    await deleteBlenderExports();

    expect(existsSync(model)).toBe(true);
    const said = String(vi.mocked(vs.window.showInformationMessage).mock.calls[0][0]);
    expect(said).toMatch(/1 left alone because MarkCopy could not record which file it exported/);
    expect(said).not.toMatch(/changed or replaced/);
  });

  it('keeps a model open in the text editor, in a diff, or in a notebook tab', async () => {
    const vs = await import('vscode');
    const text = await exported('cmd-text.blend');
    const left = await exported('cmd-left.blend');
    const right = await exported('cmd-right.blend');
    const note = await exported('cmd-note.blend');
    const gone = await exported('cmd-gone2.blend');
    const tab = (input: unknown) => ({ input, group: { viewColumn: 1 } });
    host.tabs = [
      tab(new vs.TabInputText(vs.Uri.file(text))),
      tab(new vs.TabInputTextDiff(vs.Uri.file(left), vs.Uri.file(right))),
      tab(new vs.TabInputNotebook(vs.Uri.file(note), 'x')),
      // Not a file on this machine: never matches a path.
      tab(new vs.TabInputText({ scheme: 'untitled', fsPath: gone })),
    ];
    await confirm('Delete');

    await deleteBlenderExports();

    for (const kept of [text, left, right, note]) {
      expect(existsSync(kept)).toBe(true);
    }
    expect(existsSync(gone)).toBe(false);
  });

  it('says there is nothing to delete, without asking, when there is no export folder', async () => {
    const vs = await confirm('Delete');

    await deleteBlenderExports();

    expect(vi.mocked(vs.window.showWarningMessage)).not.toHaveBeenCalled();
    expect(String(vi.mocked(vs.window.showInformationMessage).mock.calls[0][0])).toMatch(
      /nothing|no exported/i,
    );
  });
});
