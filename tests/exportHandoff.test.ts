// @vitest-environment node
//
// The three exports in src/extension.ts, up to the point where each hands its
// finished file to openAfterExport (tests/afterExport.test.ts covers the rest).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  openAfterExport: vi.fn(),
  showSaveDialog: vi.fn(),
  showInformationMessage: vi.fn(),
  showErrorMessage: vi.fn(),
  writeFile: vi.fn(async () => undefined),
  copy: vi.fn(async () => undefined),
  renderPdf: vi.fn(async () => undefined),
}));

vi.mock('vscode', () => {
  const uri = (path: string) => ({
    scheme: 'file',
    path,
    fsPath: path,
    toString: () => `file://${path}`,
  });
  return {
    Uri: {
      file: uri,
      joinPath: (base: { path: string }, ...parts: string[]) =>
        uri([base.path, ...parts].join('/')),
    },
    ProgressLocation: { Notification: 15 },
    window: {
      showSaveDialog: m.showSaveDialog,
      showInformationMessage: m.showInformationMessage,
      showErrorMessage: m.showErrorMessage,
      withProgress: (_options: unknown, task: () => Promise<void>) => task(),
    },
    workspace: {
      isTrusted: true,
      getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
      fs: { writeFile: m.writeFile, copy: m.copy, readFile: async () => new Uint8Array() },
    },
    env: {},
    commands: {},
  };
});
vi.mock('../src/afterExport', () => ({
  openAfterExport: m.openAfterExport,
  exportOpenAfter: () => 'ask',
}));
vi.mock('../src/pdfExport', async (original) => ({
  ...(await original<object>()),
  findBrowser: async () => '/browser',
  createProfileDir: async () => '/scratch',
  removeQuietly: async () => undefined,
  renderPdf: m.renderPdf,
}));

import { exportDocx, exportPdf, exportPptx } from '../src/extension';

const doc = { scheme: 'file', path: '/docs/report.md', toString: () => 'file:///docs/report.md' };
const context = { extensionUri: { path: '/ext' }, globalStorageUri: { fsPath: '/storage' } };
const IMAGE =
  '<p><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" alt="" /></p>';

const EXPORTS: Array<[string, (body: string) => Promise<void>]> = [
  ['pdf', (body) => exportPdf(context as never, doc as never, body)],
  ['docx', (body) => exportDocx(doc as never, body)],
  ['pptx', (body) => exportPptx(doc as never, body)],
];

beforeEach(() => {
  vi.clearAllMocks();
  // A question nobody answers: an export that waited for it would never finish.
  m.openAfterExport.mockReturnValue(new Promise(() => undefined));
});

describe.each(EXPORTS)('%s export', (ext, run) => {
  const target = { scheme: 'file', path: `/out/report.${ext}`, fsPath: `/out/report.${ext}` };

  it('hands over the saved file, and takes the next export while the question is up', async () => {
    m.showSaveDialog.mockResolvedValue(target);
    await run('<p>Text</p>');
    await run('<p>Text</p>');
    expect(m.showErrorMessage).not.toHaveBeenCalled();
    expect(m.showInformationMessage).not.toHaveBeenCalled(); // "already in progress"
    expect(m.openAfterExport).toHaveBeenCalledTimes(2);
    expect(m.openAfterExport.mock.calls[0].slice(0, 2)).toEqual([target, doc]);
  });

  it('opens nothing when the save dialog is cancelled', async () => {
    m.showSaveDialog.mockResolvedValue(undefined);
    await run('<p>Text</p>');
    expect(m.openAfterExport).not.toHaveBeenCalled();
  });

  it('opens nothing when the file could not be written', async () => {
    m.showSaveDialog.mockResolvedValue(target);
    (ext === 'pdf' ? m.copy : m.writeFile).mockRejectedValue(new Error('disk full'));
    await run('<p>Text</p>');
    (ext === 'pdf' ? m.copy : m.writeFile).mockResolvedValue(undefined);
    expect(m.showErrorMessage).toHaveBeenCalledOnce();
    expect(m.openAfterExport).not.toHaveBeenCalled();
  });
});

it.each(EXPORTS.slice(1))('%s passes on the missing alt text', async (ext, run) => {
  m.showSaveDialog.mockResolvedValue({ scheme: 'file', path: `/out/report.${ext}` });
  await run(IMAGE);
  expect(m.openAfterExport.mock.calls[0][2]).toContain('alt text');
});
