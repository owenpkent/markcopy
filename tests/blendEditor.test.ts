// @vitest-environment node
//
// The Blender file preview's host side: the package.json contribution, the
// Open in Default App row it keeps (a .blend opens in Blender, as a .docx opens
// in Word), and the render it posts for a real file on disk. vscode is mocked the same way, and for the same
// reason, as in tests/ooxmlEditor.test.ts (read its header for why this file
// needs the node environment).
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const openExternal = vi.hoisted(() => vi.fn());

vi.mock('vscode', () => ({
  Uri: {
    parse: (value: string) => ({ scheme: /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1] ?? '' }),
    joinPath: (base: { path: string }, ...segments: string[]) => ({
      path: `${base.path}/${segments.join('/')}`,
      fsPath: `${base.path}/${segments.join('/')}`,
    }),
  },
  env: { openExternal },
  workspace: {
    getConfiguration: vi.fn(() => ({
      get: (_key: string, fallback: unknown) => fallback,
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
  commands: { executeCommand: vi.fn() },
  window: { setStatusBarMessage: vi.fn() },
}));

import { DocxEditorProvider } from '../src/docxEditor';
import { BlendEditorProvider } from '../src/blendEditor';
import { ExeEditorProvider } from '../src/exeEditor';
import { runFileInfoTask } from '../src/fileInfoTask';
import { buildBlend } from './blend/fixture';
import type * as vscode from 'vscode';

const dir = mkdtempSync(join(tmpdir(), 'markcopy-blend-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
  openExternal.mockClear();
});

const fakeContext = {
  extensionUri: { path: '/ext', fsPath: '/ext' },
} as unknown as vscode.ExtensionContext;

function documentAt(fsPath: string): vscode.CustomDocument {
  const path = fsPath.replace(/\\/g, '/');
  return {
    uri: {
      scheme: 'file',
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
  posted: () => {
    type: string;
    kind?: string;
    html?: string;
    items?: { id: string; mime: string; base64: string }[];
  }[];
} {
  let handler: ((msg: unknown) => unknown) | undefined;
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
      onDidDispose: () => ({ dispose: () => undefined }),
    } as unknown as vscode.WebviewPanel,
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
