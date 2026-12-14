import * as vscode from 'vscode';
import { EXPORT_OPEN_AFTER, type ExportOpenAfter } from './messages/settings';
import { revealInOs } from './revealInOs';

// What happens to a PDF, Word or PowerPoint file once an export has written it.
// The URI is always the one the save dialog returned, never anything a webview sent.

const OPEN_DEFAULT = 'Open in Default App';
const OPEN_EDITOR = 'Open in VS Code';
const SHOW_FOLDER = 'Show in Folder';

/** The `markcopy.export.openAfter` value for a document; a hand-edited unknown one is the default. */
export function exportOpenAfter(docUri: vscode.Uri): ExportOpenAfter {
  const value = vscode.workspace
    .getConfiguration('markcopy', docUri)
    .get<string>('export.openAfter', 'ask');
  return EXPORT_OPEN_AFTER.find((known) => known === value) ?? 'ask';
}

/**
 * Report a finished export and open it the way `markcopy.export.openAfter` says.
 *
 * `note` is what the export has to warn about (images without alt text, say). It
 * goes in the question when there is one, so an export never shows two notifications.
 *
 * Callers do not wait for it: a notification can sit unanswered for minutes, and
 * an export that waited would refuse the next one as "already in progress".
 */
export async function openAfterExport(
  target: vscode.Uri,
  docUri: vscode.Uri,
  note = '',
): Promise<void> {
  const after = exportOpenAfter(docUri);
  if (after === 'ask') {
    const buttons = [OPEN_DEFAULT, OPEN_EDITOR, SHOW_FOLDER];
    const choice = note
      ? await vscode.window.showWarningMessage(exportedBut(target, note), ...buttons)
      : await vscode.window.showInformationMessage(
          `MarkCopy: exported ${fileName(target)}.`,
          ...buttons,
        );
    return act(target, choice);
  }
  if (note) {
    void vscode.window.showWarningMessage(exportedBut(target, note));
  } else {
    vscode.window.setStatusBarMessage(`MarkCopy: exported ${fileName(target)}.`, 6000);
  }
  switch (after) {
    case 'nothing':
      return;
    case 'vscode':
      return openInEditor(target);
    case 'defaultApp':
      return openInApp(target);
  }
}

async function act(target: vscode.Uri, choice: string | undefined): Promise<void> {
  if (choice === OPEN_DEFAULT) {
    await openInApp(target);
  } else if (choice === OPEN_EDITOR) {
    await openInEditor(target);
  } else if (choice === SHOW_FOLDER) {
    revealInOs(target);
  }
}

// The file is saved either way, so a failed open says so and offers the other routes.
async function openInApp(target: vscode.Uri): Promise<void> {
  let opened = false;
  try {
    opened = await vscode.env.openExternal(target);
  } catch {
    // Reported below, like a plain refusal.
  }
  if (!opened) {
    await act(
      target,
      await vscode.window.showWarningMessage(
        exportedBut(target, 'could not open it in its default app'),
        OPEN_EDITOR,
        SHOW_FOLDER,
      ),
    );
  }
}

async function openInEditor(target: vscode.Uri): Promise<void> {
  try {
    await vscode.commands.executeCommand('vscode.open', target);
  } catch (err) {
    void vscode.window.showErrorMessage(
      `MarkCopy: exported ${fileName(target)}, but could not open it: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function exportedBut(target: vscode.Uri, note: string): string {
  return `MarkCopy: exported ${fileName(target)}, but ${note}.`;
}

function fileName(uri: vscode.Uri): string {
  return uri.path.substring(uri.path.lastIndexOf('/') + 1);
}
