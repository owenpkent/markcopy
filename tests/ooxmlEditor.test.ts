// @vitest-environment node
//
// Regression coverage for the openLink branch of the shared message router in
// src/ooxmlEditor.ts: the same "Search Google" row and link click the
// Markdown/CSV preview offers (tests/e2e/searchAndLinks.e2e.test.ts) reaches a
// sheet or deck through this router instead of src/webview/main.ts's own click
// handler, and PR review asked that the two paths not drift apart.
//
// vscode is mocked because resolveCustomEditor touches a dozen of its
// surfaces (webview options, workspace config, a file watcher, a
// config-change listener) that would otherwise need a real extension host.
// Each stand-in is just enough to let resolveCustomEditor run without
// throwing; none of it models VS Code's actual behavior beyond that. See
// tests/externalLink.test.ts for why this file also needs the node
// environment: under jsdom, Vite's client import-analysis tries to resolve
// the bare "vscode" specifier for real before Vitest's mock registry gets a
// chance to redirect it, and fails since no such package exists on disk.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const openExternal = vi.hoisted(() => vi.fn());

vi.mock('vscode', () => {
  class RelativePattern {
    constructor(
      public base: unknown,
      public pattern: string,
    ) {}
  }
  return {
    Uri: {
      // Same minimal stand-in as tests/externalLink.test.ts: derive the
      // scheme from the string, throw for anything with none at all.
      parse: (value: string) => {
        const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1];
        if (!scheme) {
          throw new Error(`cannot parse a URI with no scheme: ${value}`);
        }
        return { scheme: scheme.toLowerCase() };
      },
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
    },
    RelativePattern,
    commands: { executeCommand: vi.fn() },
    window: { setStatusBarMessage: vi.fn() },
  };
});

import { OoxmlEditorProvider, batchMedia, type OoxmlSession } from '../src/ooxmlEditor';
import { DocxEditorProvider } from '../src/docxEditor';
import { PptxEditorProvider } from '../src/pptxEditor';
import { XlsxEditorProvider } from '../src/xlsxEditor';
import * as vsMock from 'vscode';
import type * as vscode from 'vscode';

/** A message handler captured off a fake webview, and the fake panel it came from. */
function createPanel(): {
  panel: vscode.WebviewPanel;
  post: (msg: unknown) => Promise<void>;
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
  const panel = {
    webview,
    onDidDispose: () => ({ dispose: () => undefined }),
  };
  return {
    panel: panel as unknown as vscode.WebviewPanel,
    post: async (msg: unknown) => {
      await handler?.(msg);
    },
  };
}

/** Minimal concrete subclass: renders nothing, adds no message types of its own. */
class TestEditorProvider extends OoxmlEditorProvider {
  protected readonly viewType = 'markcopy.testPreview';
  protected readonly kind = 'test';
  protected readonly redrawSettings = ['markcopy.test'];
  public readonly sessionHandleMessage = vi.fn();

  protected createSession(): OoxmlSession {
    return { render: async () => ({ html: '' }), handleMessage: this.sessionHandleMessage };
  }

  protected errorHtml(): string {
    return 'error';
  }
}

const fakeContext = {
  extensionUri: { path: '/ext', fsPath: '/ext' },
} as unknown as vscode.ExtensionContext;

const fakeDocument = {
  uri: {
    path: '/workspace/deck.pptx',
    fsPath: '/workspace/deck.pptx',
    toString: () => 'file:///workspace/deck.pptx',
  },
  dispose: () => undefined,
} as unknown as vscode.CustomDocument;

/** A freshly resolved provider, ready to receive messages. */
async function resolvedProvider(): Promise<{
  provider: TestEditorProvider;
  post: (msg: unknown) => Promise<void>;
}> {
  const provider = new TestEditorProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
  const { panel, post } = createPanel();
  await provider.resolveCustomEditor(fakeDocument, panel);
  return { provider, post };
}

beforeEach(() => {
  openExternal.mockClear();
});

describe('OoxmlEditorProvider message router: openLink', () => {
  it('opens an external web link exactly as posted', async () => {
    const { post } = await resolvedProvider();
    const href = 'https://www.google.com/search?q=AT%26T';

    await post({ type: 'openLink', href });

    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith(href);
  });

  it('does not open a vscode: link', async () => {
    const { post } = await resolvedProvider();

    await post({ type: 'openLink', href: 'vscode:extension/x.y' });

    expect(openExternal).not.toHaveBeenCalled();
  });

  it('does not open a non-string href', async () => {
    const { post } = await resolvedProvider();

    await post({ type: 'openLink', href: 42 });

    expect(openExternal).not.toHaveBeenCalled();
  });

  it('never forwards a well-formed openLink message to the session handler', async () => {
    const { provider, post } = await resolvedProvider();

    await post({ type: 'openLink', href: 'https://example.com' });
    await post({ type: 'openLink', href: 'vscode:extension/x.y' });

    expect(provider.sessionHandleMessage).not.toHaveBeenCalled();
  });
});

describe('OoxmlEditorProvider file watcher', () => {
  it('escapes glob metacharacters so a bracketed file name watches itself', async () => {
    const vs = await import('vscode');
    const watch = vi.mocked(vs.workspace.createFileSystemWatcher);
    watch.mockClear();
    const provider = new TestEditorProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
    const { panel } = createPanel();
    const bracketed = {
      uri: {
        path: '/workspace/deck [1].pptx',
        fsPath: '/workspace/deck [1].pptx',
        toString: () => 'file:///workspace/deck%20%5B1%5D.pptx',
      },
      dispose: () => undefined,
    } as unknown as vscode.CustomDocument;
    await provider.resolveCustomEditor(bracketed, panel);
    const pattern = watch.mock.calls[0]?.[0] as { pattern: string } | undefined;
    expect(pattern?.pattern).toBe('deck [[]1[]].pptx');
  });
});

describe('batchMedia', () => {
  const item = (id: string, size: number) => ({ id, mime: 'image/png', base64: 'x'.repeat(size) });

  it('groups items up to the byte limit per message, in order', () => {
    const batches = batchMedia([item('m1', 3), item('m2', 3), item('m3', 3), item('m4', 1)], 6);
    expect(batches.map((b) => b.map((i) => i.id))).toEqual([
      ['m1', 'm2'],
      ['m3', 'm4'],
    ]);
  });

  it('sends an item larger than the limit on its own rather than dropping it', () => {
    const batches = batchMedia([item('m1', 1), item('m2', 10), item('m3', 1)], 4);
    expect(batches.map((b) => b.map((i) => i.id))).toEqual([['m1'], ['m2'], ['m3']]);
  });

  it('sends nothing for a file with no images', () => {
    expect(batchMedia([])).toEqual([]);
  });
});

// The hooks a session gets from the base: a way to draw again for its own
// reasons (the file-information pages draw once the reader has said yes), and a
// call when the tab closes (they forget the page then).
describe('OoxmlEditorProvider session hooks', () => {
  class HookProvider extends TestEditorProvider {
    public redraw: (() => Promise<void>) | undefined;
    public renders = 0;
    public readonly disposed = vi.fn();
    protected override createSession(
      _document?: vscode.CustomDocument,
      redraw?: () => Promise<void>,
    ): OoxmlSession {
      this.redraw = redraw;
      return {
        render: async () => ({ html: `render ${++this.renders}` }),
        dispose: this.disposed,
      };
    }
  }

  async function open(): Promise<{
    provider: HookProvider;
    panel: vscode.WebviewPanel;
    close: () => void;
  }> {
    const provider = new HookProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
    const { panel } = createPanel();
    let close = (): void => undefined;
    (panel as unknown as { onDidDispose: (cb: () => void) => unknown }).onDidDispose = (cb) => {
      close = cb;
      return { dispose: () => undefined };
    };
    await provider.resolveCustomEditor(fakeDocument, panel);
    return { provider, panel, close: () => close() };
  }

  it('hands the session a redraw that renders and posts again', async () => {
    const { provider, panel } = await open();
    expect(provider.redraw).toBeTypeOf('function');

    await provider.redraw!();
    await provider.redraw!();

    const renders = vi
      .mocked(panel.webview.postMessage)
      .mock.calls.map(([msg]) => msg as { type: string; html?: string })
      .filter((msg) => msg.type === 'render');
    expect(renders.map((m) => m.html)).toEqual(['render 1', 'render 2']);
  });

  it('calls session.dispose exactly once, when the panel is disposed', async () => {
    const { provider, close } = await open();
    expect(provider.disposed).not.toHaveBeenCalled();

    close();

    expect(provider.disposed).toHaveBeenCalledTimes(1);
  });
});

describe('OoxmlEditorProvider settings redraw', () => {
  it('lists markcopy.wrapCode for the Word, PowerPoint and Excel previews', () => {
    for (const Provider of [DocxEditorProvider, PptxEditorProvider, XlsxEditorProvider]) {
      const provider = new Provider(fakeContext, vi.fn(), vi.fn(), vi.fn());
      expect((provider as unknown as { redrawSettings: string[] }).redrawSettings).toContain(
        'markcopy.wrapCode',
      );
    }
  });

  it('posts a new render carrying the changed value when a listed setting changes', async () => {
    const workspace = vi.mocked(vsMock.workspace);
    let wrap = true;
    workspace.getConfiguration.mockImplementation(
      () =>
        ({
          get: (key: string, fallback: unknown) => (key === 'wrapCode' ? wrap : fallback),
        }) as unknown as vscode.WorkspaceConfiguration,
    );
    let onConfig: ((e: vscode.ConfigurationChangeEvent) => void) | undefined;
    workspace.onDidChangeConfiguration.mockImplementation(((
      cb: (e: vscode.ConfigurationChangeEvent) => void,
    ) => {
      onConfig = cb;
      return { dispose: () => undefined };
    }) as never);

    // The test provider's own list stands in for a real one's: what is pinned
    // here is that a listed key leads to a fresh render with the new value.
    const provider = new TestEditorProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
    (provider as unknown as { redrawSettings: string[] }).redrawSettings.push('markcopy.wrapCode');
    const { panel, post } = createPanel();
    await provider.resolveCustomEditor(fakeDocument, panel);
    await post({ type: 'ready' });
    const posted = vi.mocked(panel.webview.postMessage);
    const renders = () =>
      posted.mock.calls
        .map(([msg]) => msg as { type: string; wrapCode?: boolean })
        .filter((msg) => msg.type === 'render');
    await vi.waitFor(() => expect(renders()).toHaveLength(1));
    expect(renders()[0].wrapCode).toBe(true);

    wrap = false;
    onConfig?.({ affectsConfiguration: (key: string) => key === 'markcopy.wrapCode' });
    await vi.waitFor(() => expect(renders()).toHaveLength(2));
    expect(renders()[1].wrapCode).toBe(false);

    // A key no surface draws from costs nothing.
    onConfig?.({ affectsConfiguration: (key: string) => key === 'markcopy.csv.delimiter' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(renders()).toHaveLength(2);

    // What to do after an export only shows in the menu: the page is told, not redrawn.
    onConfig?.({
      affectsConfiguration: (key: string) => key === 'markcopy.export.openAfter',
    });
    expect(posted).toHaveBeenLastCalledWith({ type: 'exportOpenAfter', value: 'ask' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(renders()).toHaveLength(2);
  });

  it('reinstalls the CSP when the remote image setting changes', async () => {
    const workspace = vi.mocked(vsMock.workspace);
    let allowRemoteImages = false;
    workspace.getConfiguration.mockImplementation(
      () =>
        ({
          get: (key: string, fallback: unknown) =>
            key === 'allowRemoteImages' ? allowRemoteImages : fallback,
        }) as unknown as vscode.WorkspaceConfiguration,
    );
    let onConfig: ((e: vscode.ConfigurationChangeEvent) => void) | undefined;
    workspace.onDidChangeConfiguration.mockImplementation(((
      cb: (e: vscode.ConfigurationChangeEvent) => void,
    ) => {
      onConfig = cb;
      return { dispose: () => undefined };
    }) as never);
    const provider = new TestEditorProvider(fakeContext, vi.fn(), vi.fn(), vi.fn());
    const { panel, post } = createPanel();
    await provider.resolveCustomEditor(fakeDocument, panel);
    expect(panel.webview.html).toContain('img-src vscode-resource: data: blob:;');

    const change = { affectsConfiguration: (key: string) => key === 'markcopy.allowRemoteImages' };
    allowRemoteImages = true;
    onConfig?.(change);
    expect(panel.webview.html).toContain('img-src vscode-resource: data: blob: https:;');
    await post({ type: 'ready' });
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'render' }),
    );

    allowRemoteImages = false;
    onConfig?.(change);
    expect(panel.webview.html).toContain('img-src vscode-resource: data: blob:;');
  });
});
