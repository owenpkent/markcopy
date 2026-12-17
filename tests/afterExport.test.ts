// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  setting: undefined as unknown,
  env: { openExternal: vi.fn(), remoteName: undefined as string | undefined },
  getConfiguration: vi.fn(),
  executeCommand: vi.fn(),
  showInformationMessage: vi.fn(),
  showWarningMessage: vi.fn(),
  showErrorMessage: vi.fn(),
  setStatusBarMessage: vi.fn(),
}));

vi.mock('vscode', () => ({
  commands: { executeCommand: m.executeCommand },
  env: m.env,
  window: {
    showInformationMessage: m.showInformationMessage,
    showWarningMessage: m.showWarningMessage,
    showErrorMessage: m.showErrorMessage,
    setStatusBarMessage: m.setStatusBarMessage,
  },
  workspace: { getConfiguration: m.getConfiguration },
}));

import { openAfterExport } from '../src/afterExport';
import { EXPORT_OPEN_AFTER } from '../src/messages/settings';

const target = { scheme: 'file', path: '/docs/report.pdf' };
const doc = { scheme: 'file', path: '/docs/report.md' };
const run = (note?: string): Promise<void> => openAfterExport(target as never, doc as never, note);

type Item = { title: string; isCloseAffordance?: boolean };
/** The buttons a dialog was shown with: everything after the message and the options. */
const buttons = (show: ReturnType<typeof vi.fn>): Item[] => show.mock.calls[0].slice(2) as Item[];
/** Answer the next dialog with the button of this title. */
const answer = (show: ReturnType<typeof vi.fn>, title: string): void => {
  show.mockImplementationOnce((_text: string, _options: unknown, ...items: Item[]) =>
    Promise.resolve(items.find((item) => item.title === title)),
  );
};

beforeEach(() => {
  vi.resetAllMocks();
  m.setting = undefined;
  m.env.remoteName = undefined;
  m.env.openExternal.mockResolvedValue(true);
  m.getConfiguration.mockImplementation((section: string, scope: unknown) => ({
    get: (key: string, fallback: unknown) =>
      section === 'markcopy' && scope === doc && key === 'export.openAfter'
        ? (m.setting ?? fallback)
        : fallback,
  }));
});

describe('the manifest', () => {
  it('offers the values the code knows, and asks by default', () => {
    const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
      contributes: { configuration: { properties: Record<string, unknown> } };
    };
    expect(
      manifest.contributes.configuration.properties['markcopy.export.openAfter'],
    ).toMatchObject({ enum: [...EXPORT_OPEN_AFTER], default: 'ask' });
  });
});

describe('asking', () => {
  it.each([undefined, 'ask', 'nonsense', 5])(
    'shows a dialog that stays up when the setting is %s',
    async (value) => {
      m.setting = value;
      await run();
      expect(m.showInformationMessage).toHaveBeenCalledOnce();
      expect(m.showInformationMessage.mock.calls[0][0]).toContain('report.pdf');
      expect(m.showInformationMessage.mock.calls[0][1]).toEqual({ modal: true });
      expect(buttons(m.showInformationMessage)).toEqual([
        { title: 'Open in Default App' },
        { title: 'Open in VS Code' },
        { title: 'Show in Folder' },
        { title: 'Close', isCloseAffordance: true },
      ]);
    },
  );

  it('does what the button says', async () => {
    answer(m.showInformationMessage, 'Open in Default App');
    await run();
    expect(m.env.openExternal).toHaveBeenCalledExactlyOnceWith(target);
    expect(m.executeCommand).not.toHaveBeenCalled();

    answer(m.showInformationMessage, 'Open in VS Code');
    await run();
    expect(m.executeCommand).toHaveBeenLastCalledWith('vscode.open', target);

    answer(m.showInformationMessage, 'Show in Folder');
    await run();
    expect(m.executeCommand).toHaveBeenLastCalledWith('revealFileInOS', target);
  });

  it('opens nothing on Close', async () => {
    answer(m.showInformationMessage, 'Close');
    await run();
    expect(m.env.openExternal).not.toHaveBeenCalled();
    expect(m.executeCommand).not.toHaveBeenCalled();
  });

  it('puts what the export warns about in the same dialog', async () => {
    answer(m.showWarningMessage, 'Open in VS Code');
    await run('3 images without alt text');
    expect(m.showWarningMessage).toHaveBeenCalledOnce();
    expect(m.showWarningMessage.mock.calls[0][0]).toContain('3 images without alt text');
    expect(m.showWarningMessage.mock.calls[0][1]).toEqual({ modal: true });
    expect(m.showInformationMessage).not.toHaveBeenCalled();
    expect(m.executeCommand).toHaveBeenCalledExactlyOnceWith('vscode.open', target);
  });

  it.each([
    ['ssh-remote', ['Open in VS Code', 'Close']],
    ['dev-container', ['Open in VS Code', 'Close']],
    ['wsl', ['Open in VS Code', 'Show in Folder', 'Close']],
  ])('offers only what can reach a file on %s', async (remote, titles) => {
    m.env.remoteName = remote;
    await run();
    expect(buttons(m.showInformationMessage).map((item) => item.title)).toEqual(titles);
  });
});

describe('not asking', () => {
  it('opens the default app', async () => {
    m.setting = 'defaultApp';
    await run();
    expect(m.env.openExternal).toHaveBeenCalledExactlyOnceWith(target);
    expect(m.executeCommand).not.toHaveBeenCalled();
    expect(m.setStatusBarMessage).toHaveBeenCalledOnce();
  });

  it('opens a VS Code tab', async () => {
    m.setting = 'vscode';
    await run();
    expect(m.executeCommand).toHaveBeenCalledExactlyOnceWith('vscode.open', target);
    expect(m.env.openExternal).not.toHaveBeenCalled();
  });

  it('only saves', async () => {
    m.setting = 'nothing';
    await run();
    expect(m.env.openExternal).not.toHaveBeenCalled();
    expect(m.executeCommand).not.toHaveBeenCalled();
    expect(m.showInformationMessage).not.toHaveBeenCalled();
    expect(m.setStatusBarMessage).toHaveBeenCalledOnce();
  });

  it.each(['nothing', 'vscode', 'defaultApp'])('still warns when set to %s', async (value) => {
    m.setting = value;
    await run('3 images without alt text');
    expect(m.showWarningMessage).toHaveBeenCalledOnce();
    expect(m.setStatusBarMessage).not.toHaveBeenCalled();
  });

  it('reports a file VS Code cannot open', async () => {
    m.setting = 'vscode';
    m.executeCommand.mockRejectedValue(new Error('too large'));
    await run();
    expect(m.showErrorMessage.mock.calls[0][0]).toContain('too large');
  });
});
