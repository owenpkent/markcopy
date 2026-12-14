// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  setting: 'defaultApp' as unknown,
  executeCommand: vi.fn(),
  openExternal: vi.fn(),
  showInformationMessage: vi.fn(),
  showWarningMessage: vi.fn(),
  showErrorMessage: vi.fn(),
  setStatusBarMessage: vi.fn(),
}));

vi.mock('vscode', () => ({
  commands: { executeCommand: m.executeCommand },
  env: { openExternal: m.openExternal },
  window: {
    showInformationMessage: m.showInformationMessage,
    showWarningMessage: m.showWarningMessage,
    showErrorMessage: m.showErrorMessage,
    setStatusBarMessage: m.setStatusBarMessage,
  },
  workspace: {
    getConfiguration: () => ({
      get: (key: string, fallback: unknown) =>
        key === 'export.openAfter' ? (m.setting ?? fallback) : fallback,
    }),
  },
}));

import { openAfterExport } from '../src/afterExport';

const target = { scheme: 'file', path: '/docs/report.pdf' };
const doc = { scheme: 'file', path: '/docs/report.md' };
const run = (): Promise<void> => openAfterExport(target as never, doc as never);

beforeEach(() => {
  vi.resetAllMocks();
  m.setting = undefined;
  m.openExternal.mockResolvedValue(true);
});

describe('openAfterExport', () => {
  it.each([undefined, 'ask', 'nonsense', 5])('asks when the setting is %s', async (value) => {
    m.setting = value;
    await run();
    expect(m.showInformationMessage).toHaveBeenCalledOnce();
    expect(m.openExternal).not.toHaveBeenCalled();
    expect(m.executeCommand).not.toHaveBeenCalled();
  });

  it('opens the default app', async () => {
    m.setting = 'defaultApp';
    await run();
    expect(m.openExternal).toHaveBeenCalledExactlyOnceWith(target);
    expect(m.executeCommand).not.toHaveBeenCalled();
    expect(m.showWarningMessage).not.toHaveBeenCalled();
    expect(m.setStatusBarMessage).toHaveBeenCalledOnce();
  });

  it('puts what the export warns about in the question, not beside it', async () => {
    m.setting = 'ask';
    m.showWarningMessage.mockResolvedValueOnce('Open in VS Code');
    await openAfterExport(target as never, doc as never, '3 images without alt text');
    expect(m.showWarningMessage).toHaveBeenCalledOnce();
    expect(m.showWarningMessage.mock.calls[0][0]).toContain('3 images without alt text');
    expect(m.showInformationMessage).not.toHaveBeenCalled();
    expect(m.executeCommand).toHaveBeenCalledExactlyOnceWith('vscode.open', target);
  });

  it.each(['nothing', 'vscode', 'defaultApp'])('still warns when set to %s', async (value) => {
    m.setting = value;
    await openAfterExport(target as never, doc as never, '3 images without alt text');
    expect(m.showWarningMessage).toHaveBeenCalledOnce();
    expect(m.setStatusBarMessage).not.toHaveBeenCalled();
  });

  it('opens a VS Code tab', async () => {
    m.setting = 'vscode';
    await run();
    expect(m.executeCommand).toHaveBeenCalledExactlyOnceWith('vscode.open', target);
    expect(m.openExternal).not.toHaveBeenCalled();
  });

  it('does nothing when told to', async () => {
    m.setting = 'nothing';
    await run();
    expect(m.openExternal).not.toHaveBeenCalled();
    expect(m.executeCommand).not.toHaveBeenCalled();
    expect(m.showInformationMessage).not.toHaveBeenCalled();
  });

  it('asks, and does what the button says', async () => {
    m.setting = 'ask';
    m.showInformationMessage.mockResolvedValueOnce('Open in Default App');
    await run();
    expect(m.showInformationMessage.mock.calls[0][0]).toContain('report.pdf');
    expect(m.openExternal).toHaveBeenCalledExactlyOnceWith(target);

    m.showInformationMessage.mockResolvedValueOnce('Open in VS Code');
    await run();
    expect(m.executeCommand).toHaveBeenLastCalledWith('vscode.open', target);

    m.showInformationMessage.mockResolvedValueOnce('Show in Folder');
    await run();
    expect(m.executeCommand).toHaveBeenLastCalledWith('revealFileInOS', target);
  });

  it('opens nothing when the question is dismissed', async () => {
    m.setting = 'ask';
    await run();
    expect(m.openExternal).not.toHaveBeenCalled();
    expect(m.executeCommand).not.toHaveBeenCalled();
  });

  it.each([
    ['refuses', () => m.openExternal.mockResolvedValue(false)],
    ['throws', () => m.openExternal.mockRejectedValue(new Error('no app'))],
  ])('says so and offers VS Code when the default app %s', async (_name, arrange) => {
    m.setting = 'defaultApp';
    arrange();
    m.showWarningMessage.mockResolvedValueOnce('Open in VS Code');
    await run();
    expect(m.showWarningMessage.mock.calls[0][0]).toContain('report.pdf');
    expect(m.executeCommand).toHaveBeenCalledExactlyOnceWith('vscode.open', target);
  });

  it('reports a file VS Code cannot open', async () => {
    m.setting = 'vscode';
    m.executeCommand.mockRejectedValue(new Error('too large'));
    await run();
    expect(m.showErrorMessage.mock.calls[0][0]).toContain('too large');
  });
});
