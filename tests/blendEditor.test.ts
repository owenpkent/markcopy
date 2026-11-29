// @vitest-environment node
//
// The Blender file preview's host side: the package.json contribution, the
// Open in Default App row it keeps (a .blend opens in Blender, as a .docx opens
// in Word), and the render it posts for a real file on disk. vscode is mocked the same way, and for the same
// reason, as in tests/ooxmlEditor.test.ts (read its header for why this file
// needs the node environment).
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const openExternal = vi.hoisted(() => vi.fn());

// What the host reports, which a test changes between runs.
const host = vi.hoisted(() => ({
  trusted: true,
  blenderPath: '',
  tabs: [] as { input: unknown }[],
  tabsChanged: undefined as undefined | (() => void),
  cancel: undefined as undefined | (() => void),
}));

// Blender is never started by a test: the lookup and the export are replaced.
const blender = vi.hoisted(() => ({
  findBlender: vi.fn(),
  prepareExport: vi.fn(),
  exportGlb: vi.fn(),
  removeExport: vi.fn(),
}));

vi.mock('../src/blendExport', async (importOriginal) => ({
  ...(await importOriginal<typeof BlendExport>()),
  ...blender,
}));

// The 3D preview pulls in the video editor and more; only its view type is used.
vi.mock('../src/stlEditor', () => ({ StlEditorProvider: { viewType: 'markcopy.stlPreview' } }));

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
  commands: { executeCommand: vi.fn() },
  window: {
    setStatusBarMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    withProgress: vi.fn(),
    tabGroups: {
      get all() {
        return [{ tabs: host.tabs }];
      },
      onDidChangeTabs: vi.fn((listener: () => void) => {
        host.tabsChanged = listener;
        return {
          dispose: () => {
            host.tabsChanged = undefined;
          },
        };
      }),
    },
  },
}));

import { DocxEditorProvider } from '../src/docxEditor';
import { BlendEditorProvider } from '../src/blendEditor';
import { ExeEditorProvider } from '../src/exeEditor';
import { ExportCancelled } from '../src/blendExport';
import { runFileInfoTask } from '../src/fileInfoTask';
import { buildBlend } from './blend/fixture';
import type * as vscode from 'vscode';
import type * as BlendExport from '../src/blendExport';

const dir = mkdtempSync(join(tmpdir(), 'markcopy-blend-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeEach(async () => {
  openExternal.mockClear();
  host.trusted = true;
  host.blenderPath = '';
  host.tabs = [];
  host.tabsChanged = undefined;
  host.cancel = undefined;
  const vs = await import('vscode');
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
  blender.findBlender.mockReset().mockResolvedValue('/b/blender');
  // A real folder and file under the test's own temp folder, as the product makes
  // one under the system's, so what is reused and deleted can be checked on disk.
  blender.prepareExport
    .mockReset()
    .mockImplementation(async (name: string) =>
      join(mkdtempSync(join(dir, 'export-')), name.replace(/\.blend$/i, '.glb')),
    );
  blender.exportGlb.mockReset().mockImplementation(async ({ output }: { output: string }) => {
    writeFileSync(output, 'glTF');
  });
  blender.removeExport
    .mockReset()
    .mockImplementation(async (file: string) =>
      rmSync(dirname(file), { recursive: true, force: true }),
    );
});

const fakeContext = {
  extensionUri: { path: '/ext', fsPath: '/ext' },
} as unknown as vscode.ExtensionContext;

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
    options: { scheme?: string } = {},
  ) {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    const provider = new BlendEditorProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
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

    it('exports with the Blender found and opens the model beside the page', async () => {
      const page = await openPage('click-ok.blend');
      await page.post({ type: 'viewIn3d' });

      expect(blender.exportGlb).toHaveBeenCalledTimes(1);
      const call = blender.exportGlb.mock.calls[0][0];
      expect(call).toMatchObject({ blender: '/b/blender', input: page.path });
      expect(call.output.endsWith('click-ok.glb')).toBe(true);
      const window = await windowApi();
      expect(vi.mocked(window.withProgress).mock.calls[0][0]).toEqual({
        location: 15,
        title: 'Blender is exporting click-ok.blend for the 3D view',
        cancellable: true,
      });
      const [open] = await opened();
      expect(open[1].fsPath).toBe(call.output);
      expect(open[2]).toBe('markcopy.stlPreview');
      expect(open[3]).toEqual({ viewColumn: -2, preview: false });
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

    it('shows an unchanged file its export again instead of exporting twice', async () => {
      const page = await openPage('click-reuse.blend');
      await page.post({ type: 'viewIn3d' });
      await page.post({ type: 'viewIn3d' });

      expect(blender.exportGlb).toHaveBeenCalledTimes(1);
      const [first, second] = await opened();
      expect(second[1]).toBe(first[1]);
    });

    // What a file with a library exports can change with the library alone.
    // The file's own size and date do not move, so they cannot vouch for the
    // model made last time.
    it('exports a file that draws on a library afresh every time, changed or not', async () => {
      const page = await openPage(
        'click-library.blend',
        buildBlend({
          blocks: [
            { code: 'OB', name: 'Cube' },
            { code: 'LI', path: '//assets/cube.blend', linked: 1 },
          ],
        }),
      );
      await page.post({ type: 'viewIn3d' });
      await page.post({ type: 'viewIn3d' });

      expect(blender.exportGlb).toHaveBeenCalledTimes(2);
      const [first, second] = await opened();
      expect(second[1]).not.toBe(first[1]);
    });

    // A cache file (an Alembic mesh, say) is named by path and has no library.
    // Replacing it on disk changes the export just the same.
    it('exports a file that names any other file afresh every time, not only one with a library', async () => {
      const page = await openPage(
        'click-cache.blend',
        buildBlend({
          blocks: [
            { code: 'OB', name: 'Cube' },
            { code: 'IM', name: 'Driver', path: '//textures/height.png' },
          ],
        }),
      );
      expect(page.html()).toContain('height.png');
      await page.post({ type: 'viewIn3d' });
      await page.post({ type: 'viewIn3d' });
      expect(blender.exportGlb).toHaveBeenCalledTimes(2);
    });

    it('exports again when the file has changed', async () => {
      const page = await openPage('click-changed.blend');
      await page.post({ type: 'viewIn3d' });
      const later = new Date(Date.now() + 60_000);
      utimesSync(page.path, later, later);
      await page.post({ type: 'viewIn3d' });
      expect(blender.exportGlb).toHaveBeenCalledTimes(2);
    });

    it('exports again when the earlier export is gone from the disk', async () => {
      const page = await openPage('click-gone.blend');
      await page.post({ type: 'viewIn3d' });
      rmSync(blender.exportGlb.mock.calls[0][0].output);
      await page.post({ type: 'viewIn3d' });
      expect(blender.exportGlb).toHaveBeenCalledTimes(2);
    });

    it('does nothing but clean up when the reader cancels', async () => {
      blender.exportGlb.mockImplementation(
        ({ output, signal }: { output: string; signal: AbortSignal }) =>
          new Promise<void>((_resolve, reject) => {
            writeFileSync(output, 'partial');
            signal.addEventListener('abort', () => reject(new ExportCancelled()));
          }),
      );
      const page = await openPage('click-cancel.blend');
      const click = page.post({ type: 'viewIn3d' });
      await flush();
      host.cancel?.();
      await click;
      await flush();

      const window = await windowApi();
      expect(window.showErrorMessage).not.toHaveBeenCalled();
      expect(await opened()).toEqual([]);
      expect(blender.removeExport).toHaveBeenCalledTimes(1);
      expect(existsSync(blender.exportGlb.mock.calls[0][0].output)).toBe(false);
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
      blender.exportGlb.mockRejectedValueOnce(
        new Error('Blender could not export this file: Error: boom'),
      );
      const window = await windowApi();
      vi.mocked(window.showErrorMessage).mockResolvedValueOnce('Try Again' as never);
      const page = await openPage('click-fail.blend');

      await page.post({ type: 'viewIn3d' });
      await flush();

      expect(window.showErrorMessage).toHaveBeenCalledWith(
        'Blender could not export this file: Error: boom',
        'Try Again',
      );
      expect(blender.removeExport).toHaveBeenCalledTimes(1);
      // Try Again ran the handler once more, and that one worked.
      expect(blender.exportGlb).toHaveBeenCalledTimes(2);
      expect(await opened()).toHaveLength(1);
    });

    it('does not try again unless asked', async () => {
      blender.exportGlb.mockRejectedValue(new Error('Blender exited with code 1.'));
      const page = await openPage('click-fail-2.blend');
      await page.post({ type: 'viewIn3d' });
      await flush();
      expect(blender.exportGlb).toHaveBeenCalledTimes(1);
    });
  });

  describe('cleaning up', () => {
    const tabFor = async (glb: string) => {
      const vs = await import('vscode');
      return { input: new vs.TabInputCustom(vs.Uri.file(glb), 'markcopy.stlPreview') };
    };

    it('deletes the model when no tab shows it any more', async () => {
      const page = await openPage('clean-tab.blend');
      await page.post({ type: 'viewIn3d' });
      const glb = blender.exportGlb.mock.calls[0][0].output;
      host.tabs = [await tabFor(glb)];

      host.tabsChanged?.();
      await flush();
      expect(blender.removeExport).not.toHaveBeenCalled();

      host.tabs = [];
      host.tabsChanged?.();
      await flush();
      expect(blender.removeExport).toHaveBeenCalledWith(glb);
      expect(existsSync(glb)).toBe(false);
      // Deleted once: a later tab change finds nothing more to do.
      host.tabsChanged?.();
      await flush();
      expect(blender.removeExport).toHaveBeenCalledTimes(1);
    });

    it('keeps a model whose tab is open when the page that made it closes', async () => {
      const page = await openPage('clean-page-open.blend');
      await page.post({ type: 'viewIn3d' });
      const glb = blender.exportGlb.mock.calls[0][0].output;
      host.tabs = [await tabFor(glb)];

      page.close();
      await flush();

      expect(blender.removeExport).not.toHaveBeenCalled();
      expect(existsSync(glb)).toBe(true);
    });

    it('deletes a model no tab shows when the page that made it closes', async () => {
      const page = await openPage('clean-page-closed.blend');
      await page.post({ type: 'viewIn3d' });
      const glb = blender.exportGlb.mock.calls[0][0].output;

      page.close();
      await flush();

      expect(blender.removeExport).toHaveBeenCalledWith(glb);
    });

    it('does not export again for a page that has been closed and opened anew', async () => {
      const first = await openPage('clean-reopen.blend');
      await first.post({ type: 'viewIn3d' });
      const glb = blender.exportGlb.mock.calls[0][0].output;
      host.tabs = [await tabFor(glb)];
      first.close();
      await flush();

      // The provider is shared, so a new page for the same file finds the export.
      const document = documentAt(first.path);
      const { panel, post } = createPanel();
      await first.provider.resolveCustomEditor(document, panel);
      await post({ type: 'viewIn3d' });

      expect(blender.exportGlb).toHaveBeenCalledTimes(1);
      expect(await opened()).toHaveLength(2);
    });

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

    it('deletes what is left, and stops listening, when the provider is disposed', async () => {
      const page = await openPage('clean-dispose.blend');
      await page.post({ type: 'viewIn3d' });
      const glb = blender.exportGlb.mock.calls[0][0].output;

      page.provider.dispose();
      await flush();

      expect(blender.removeExport).toHaveBeenCalledWith(glb);
      expect(host.tabsChanged).toBeUndefined();
    });

    it('does not start listening to tabs until there is an export', async () => {
      await openPage('clean-lazy.blend');
      expect(host.tabsChanged).toBeUndefined();
    });
  });
});
