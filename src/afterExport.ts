import * as vscode from 'vscode';
import { EXPORT_OPEN_AFTER, type ExportOpenAfter } from './messages/settings';
import { revealInOs } from './revealInOs';

// What happens to a PDF, Word or PowerPoint file once an export has written it.
// The URI is always the one the save dialog returned, never anything a webview sent.

const OPEN_DEFAULT: vscode.MessageItem = { title: 'Open in Default App' };
const OPEN_EDITOR: vscode.MessageItem = { title: 'Open in VS Code' };
const SHOW_FOLDER: vscode.MessageItem = { title: 'Show in Folder' };
const CLOSE: vscode.MessageItem = { title: 'Close', isCloseAffordance: true };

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
 * goes in the question when there is one, so an export never reports itself twice.
 *
 * Callers do not wait for it: the question can sit unanswered for minutes, and
 * an export that waited would refuse the next one as "already in progress".
 */
export async function openAfterExport(
  target: vscode.Uri,
  docUri: vscode.Uri,
  note = '',
): Promise<void> {
  const name = target.path.substring(target.path.lastIndexOf('/') + 1);
  const after = exportOpenAfter(docUri);
  try {
    if (after === 'ask') {
      await ask(target, name, note);
      return;
    }
    if (note) {
      void vscode.window.showWarningMessage(`MarkCopy: exported ${name}, but ${note}.`);
    } else {
      vscode.window.setStatusBarMessage(`MarkCopy: exported ${name}.`, 6000);
    }
    if (after === 'vscode') {
      await openInEditor(target);
    } else if (after === 'defaultApp') {
      await vscode.env.openExternal(target);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    void vscode.window.showErrorMessage(
      `MarkCopy: exported ${name}, but could not open it: ${message}`,
    );
  }
}

// A dialog, not a notification: a notification hides itself after about ten
// seconds, which is not long enough for everyone to reach its buttons.
async function ask(target: vscode.Uri, name: string, note: string): Promise<void> {
  const show = note ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
  const choice = await show(
    note ? `Exported ${name}, but ${note}.` : `Exported ${name}.`,
    { modal: true },
    ...choices(),
    CLOSE,
  );
  if (choice === OPEN_DEFAULT) {
    await vscode.env.openExternal(target);
  } else if (choice === OPEN_EDITOR) {
    await openInEditor(target);
  } else if (choice === SHOW_FOLDER) {
    revealInOs(target);
  }
}

// In a remote window the file is on the other machine, where this one's apps and
// file manager cannot reach it. WSL is the exception for the file manager: VS Code
// maps the path to a Windows one.
function choices(): vscode.MessageItem[] {
  switch (vscode.env.remoteName) {
    case undefined:
      return [OPEN_DEFAULT, OPEN_EDITOR, SHOW_FOLDER];
    case 'wsl':
      return [OPEN_EDITOR, SHOW_FOLDER];
    default:
      return [OPEN_EDITOR];
  }
}

async function openInEditor(target: vscode.Uri): Promise<void> {
  await vscode.commands.executeCommand('vscode.open', target);
}
