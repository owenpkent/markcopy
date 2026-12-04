import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, posix } from 'node:path';
import { renderBlendHtml, THUMB_MEDIA_ID } from './blend';
import {
  ExportCancelled,
  acceptExport,
  deleteExports,
  discardExport,
  exportDir,
  exportGlb,
  exportPathKey,
  findBlender,
  newExportScope,
  prepareExport,
  type PendingExport,
} from './blendExport';
import { FileInfoEditorProvider, REDRAW_SETTINGS } from './fileInfoEditor';
import type { Digest } from './fileInspect';
import type { FileInfoResult } from './fileInfoTask';
import type { OoxmlSession, RenderResult } from './ooxmlEditor';
import { StlEditorProvider, modelSizeProblem } from './stlEditor';

/** Where a window's export scope is kept in its workspace state. */
const EXPORT_SCOPE_KEY = 'markcopy.blend.exportScope';

/** What a Blender lookup came to: a button, a note on installing Blender, or neither. */
type View3dOffer = 'ready' | 'no-blender' | undefined;

/** Every tab of this window that shows a file in a custom editor. */
function customTabs(): Array<{ tab: vscode.Tab; input: vscode.TabInputCustom }> {
  const tabs: Array<{ tab: vscode.Tab; input: vscode.TabInputCustom }> = [];
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (tab.input instanceof vscode.TabInputCustom) {
        tabs.push({ tab, input: tab.input });
      }
    }
  }
  return tabs;
}

/** Every file-scheme URI a tab of this window has open, in any kind of editor. */
function openFileUris(): vscode.Uri[] {
  const uris: Array<vscode.Uri | undefined> = [];
  for (const group of vscode.window.tabGroups.all) {
    for (const { input } of group.tabs) {
      if (
        input instanceof vscode.TabInputCustom ||
        input instanceof vscode.TabInputText ||
        input instanceof vscode.TabInputNotebook
      ) {
        uris.push(input.uri);
      } else if (
        input instanceof vscode.TabInputTextDiff ||
        input instanceof vscode.TabInputNotebookDiff
      ) {
        uris.push(input.original, input.modified);
      }
    }
  }
  return uris.filter((uri): uri is vscode.Uri => uri?.scheme === 'file');
}

/**
 * The command that reclaims the disk space of exported models: deletes every
 * model MarkCopy exported from a Blender file, in every window's scope, after a
 * warning.
 *
 * Nothing deletes an export on its own, so this is the only way they go. A model
 * open in any tab of this window (the 3D preview, a text editor, a diff) is kept,
 * and so is one an export of this window is about to publish. Records and folders
 * stay (see `deleteExports`). A tab in another window that shows one
 * loses its file, which the warning says; View in 3D exports it again.
 */
export async function deleteBlenderExports(
  provider?: Pick<BlendEditorProvider, 'exportingModels' | 'duringCleanup' | 'isCleaning'>,
): Promise<void> {
  const busy = () =>
    void vscode.window.showInformationMessage(
      'MarkCopy is already deleting exported 3D models in this window.',
    );
  if (provider?.isCleaning()) {
    busy();
    return;
  }
  const root = exportDir();
  if (!existsSync(root)) {
    void vscode.window.showInformationMessage('There are no exported 3D models to delete.');
    return;
  }
  const choice = await vscode.window.showWarningMessage(
    'Delete the 3D models MarkCopy exported from Blender files?',
    {
      modal: true,
      detail:
        'A 3D preview tab in another VS Code window that shows one of these models will lose its file. Click View in 3D on the Blender file again to export it afresh. Files you saved beside a model, such as a PNG, are kept.',
    },
    'Delete',
  );
  if (choice !== 'Delete') {
    return;
  }
  const cleanup = () =>
    // Asked for each model, not once: a tab may open, or an export of this
    // window start, while the command runs.
    deleteExports(root, (file) => {
      const key = exportPathKey(file);
      return (
        (provider?.exportingModels() ?? []).some((model) => exportPathKey(model) === key) ||
        openFileUris().some((uri) => exportPathKey(uri.fsPath) === key)
      );
    });
  const outcome = provider ? await provider.duringCleanup(cleanup) : await cleanup();
  if (outcome === undefined) {
    busy();
    return;
  }
  const { deleted, bytes, kept, changed, unrecorded } = outcome;
  const mb = (bytes / (1024 * 1024)).toFixed(1);
  const left =
    (kept > 0
      ? ` ${kept} kept because ${kept === 1 ? 'it is' : 'they are'} open or busy here.`
      : '') +
    (changed > 0
      ? ` ${changed} left alone because ${changed === 1 ? 'it is' : 'they are'} not the file${changed === 1 ? '' : 's'} MarkCopy exported (changed or replaced since).`
      : '') +
    (unrecorded > 0
      ? ` ${unrecorded} left alone because MarkCopy could not record which file${unrecorded === 1 ? '' : 's'} it exported.`
      : '');
  void vscode.window.showInformationMessage(
    deleted === 0 && kept === 0 && changed === 0 && unrecorded === 0
      ? 'There are no exported 3D models to delete.'
      : `Deleted ${deleted} exported 3D model${deleted === 1 ? '' : 's'} (${mb} MB).${left}`,
  );
}

// A read-only custom editor for Blender files (.blend). Without it VS Code
// shows "the file is not displayed because it is binary"; with it the version
// that saved the file, the thumbnail saved in it and what it holds are a page
// of ordinary headings and tables in the shared shell.
//
// How the file is approached (asked for first, read in a worker, never run) is
// FileInfoEditorProvider's, shared with the executable and package previews.
// This class says which reader runs, how its result is drawn, and owns the one
// thing the page can do beyond reading: View in 3D, which has an installed
// Blender export the scene to a temporary GLB and opens it in the 3D preview
// (src/blendExport.ts).
export class BlendEditorProvider extends FileInfoEditorProvider implements vscode.Disposable {
  public static readonly viewType = 'markcopy.blendPreview';
  protected readonly viewType = BlendEditorProvider.viewType;
  protected readonly kind = 'blend';
  protected readonly infoKind = 'blend';
  protected readonly noun = 'Blender file';
  protected readonly promise =
    'Reading it shows the Blender version that saved it, the thumbnail saved in it, and what it contains; nothing in the file is run.';
  // The default app for a .blend is Blender, which opens the file the way Word
  // opens a .docx. The other kinds turn this off because theirs would run them.
  protected override readonly opensInDefaultApp: boolean = true;
  // The Blender setting changes whether the page offers View in 3D.
  protected override readonly redrawSettings = [...REDRAW_SETTINGS, 'markcopy.blend.blenderPath'];

  // What the Blender lookup found for each open page, written before the page is
  // drawn so that `renderInfo`, which is synchronous, can read it.
  private readonly offers = new Map<string, View3dOffer>();
  // Documents with an export under way, and the way to stop it.
  private readonly running = new Map<string, AbortController>();
  // The models those exports will publish, once their paths are known.
  private readonly publishing = new Set<string>();

  // The cleanup of this window that is running, if any (see `duringCleanup`).
  private cleaning: Promise<unknown> | undefined;

  /** Whether the delete command is running in this window. */
  isCleaning(): boolean {
    return this.cleaning !== undefined;
  }

  /**
   * Run `fn`, the deletion of exported models, with no export of this window
   * publishing a model until it is done: `exportAndOpen` waits for it before it
   * puts a model in place, so the cleanup cannot delete one it did not know of.
   * Undefined, without running `fn`, when a cleanup is already running.
   */
  async duringCleanup<T>(fn: () => Promise<T>): Promise<T | undefined> {
    if (this.cleaning !== undefined) {
      return undefined;
    }
    const running = fn();
    this.cleaning = running.catch(() => undefined);
    try {
      return await running;
    } finally {
      this.cleaning = undefined;
    }
  }

  /** The model paths of the exports of this window that are under way. */
  exportingModels(): string[] {
    return [...this.publishing];
  }

  /**
   * The name this window keeps its exports under (see `exportFolderName` in
   * src/blendExport.ts): made once and kept in the workspace state, which a
   * reload gives back and no other window shares.
   */
  private scope(): Promise<string> {
    // Asked for once: two first exports at the same moment must not each make one.
    this.scopeOnce ??= (async () => {
      const kept = this.keptScope();
      if (kept !== undefined) {
        return kept;
      }
      const made = newExportScope();
      await this.context.workspaceState.update(EXPORT_SCOPE_KEY, made);
      return made;
    })();
    return this.scopeOnce;
  }
  /** The scope already kept for this window, if any. Makes none. */
  private keptScope(): string | undefined {
    const kept = this.context.workspaceState.get<unknown>(EXPORT_SCOPE_KEY);
    return typeof kept === 'string' && /^[a-f0-9]{8,64}$/.test(kept) ? kept : undefined;
  }
  private scopeOnce: Promise<string> | undefined;

  /**
   * Stop the exports that are running. Called when the extension is deactivated.
   *
   * No model is deleted here, or when a tab closes: exports are never deleted
   * automatically (see `deleteBlenderExports`).
   */
  dispose(): void {
    for (const controller of this.running.values()) {
      controller.abort();
    }
  }

  protected override createSession(
    document: vscode.CustomDocument,
    redraw: () => Promise<void>,
  ): OoxmlSession {
    const session = super.createSession(document, redraw);
    const key = document.uri.toString();
    // Found once per value of the setting. Only a success sticks: "no Blender" is
    // the answer most likely to stop being true while the page is open.
    let found: { configured: string; blender: string } | undefined;
    const locate = async (): Promise<string | undefined> => {
      const configured = vscode.workspace
        .getConfiguration('markcopy', document.uri)
        .get<string>('blend.blenderPath', '');
      if (found && found.configured === configured) {
        return found.blender;
      }
      const blender = await findBlender(configured);
      found = blender === undefined ? undefined : { configured, blender };
      return blender;
    };
    return {
      ...session,
      render: async () => {
        // Looked up before the read, so the synchronous `renderInfo` can use it.
        this.offers.set(
          key,
          !this.canExport(document.uri) ? undefined : (await locate()) ? 'ready' : 'no-blender',
        );
        return session.render();
      },
      handleMessage: async (msg, redrawPage) => {
        if (msg.type === 'viewIn3d') {
          await this.viewIn3d(document, locate);
        } else {
          await session.handleMessage?.(msg, redrawPage);
        }
      },
      dispose: () => {
        session.dispose?.();
        this.offers.delete(key);
        // The model of an export that finished stays: its tab may still be open.
        this.running.get(key)?.abort();
      },
    };
  }

  /** Exporting runs a program, so only a file on this machine in a trusted workspace may. */
  private canExport(uri: vscode.Uri): boolean {
    return uri.scheme === 'file' && vscode.workspace.isTrusted;
  }

  private async viewIn3d(
    document: vscode.CustomDocument,
    locate: () => Promise<string | undefined>,
  ): Promise<void> {
    const key = document.uri.toString();
    // One export per document: a second click while one runs is ignored.
    if (!this.canExport(document.uri) || this.running.has(key)) {
      return;
    }
    const controller = new AbortController();
    this.running.set(key, controller);
    let failure: string | undefined;
    try {
      failure = await this.exportAndOpen(document, locate, controller);
    } finally {
      this.running.delete(key);
    }
    // Not awaited, and after the lock is released: the notice stays up until it
    // is answered, and Try Again starts a new export.
    if (failure !== undefined) {
      void vscode.window.showErrorMessage(failure, 'Try Again').then((choice) => {
        if (choice === 'Try Again') {
          void this.viewIn3d(document, locate);
        }
      });
    }
  }

  /** Export and show the model; the failure to show, if there is one. */
  private async exportAndOpen(
    document: vscode.CustomDocument,
    locate: () => Promise<string | undefined>,
    controller: AbortController,
  ): Promise<string | undefined> {
    const name = posix.basename(document.uri.path);
    const sourcePath = document.uri.fsPath;
    try {
      await stat(sourcePath);
    } catch (err) {
      return `Could not read ${name}: ${err instanceof Error ? err.message : String(err)}`;
    }

    // Every click exports afresh. An earlier export of an unchanged file used
    // to be shown again instead, and each round of review found another way
    // for "unchanged" to be wrong: a library edited, an Alembic cache
    // replaced, an OBJ read by a Geometry Nodes import, none of which moves
    // this file's size or date and only some of which the file's bytes name.
    // Whether a model is still current cannot be told from here, and the cost
    // of not guessing is a second or two of Blender per click.
    const blender = await locate();
    if (blender === undefined) {
      void vscode.window
        .showWarningMessage(
          'MarkCopy could not find Blender. Install Blender, or set markcopy.blend.blenderPath to the full path of blender.',
          'Open Settings',
        )
        .then((choice) => {
          if (choice === 'Open Settings') {
            void vscode.commands.executeCommand(
              'workbench.action.openSettings',
              'markcopy.blend.blenderPath',
            );
          }
        });
      return undefined;
    }

    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Blender is exporting ${name} for the 3D view`,
        cancellable: true,
      },
      async (_progress, token) => {
        token.onCancellationRequested(() => controller.abort());
        let pending: PendingExport | undefined;
        const published = new Set<string>();
        try {
          pending = await prepareExport(sourcePath, await this.scope(), exportDir());
          published.add(pending.model);
          this.publishing.add(pending.model);
          await exportGlb({
            blender,
            input: sourcePath,
            output: pending.incoming,
            signal: controller.signal,
          });
          // Asked before the earlier model is replaced, not after: a model the
          // 3D preview is going to refuse must not take the place of one it is
          // showing.
          const { size } = await stat(pending.incoming);
          const problem = modelSizeProblem(basename(pending.model), size, 'GLB');
          if (problem !== undefined) {
            await discardExport(pending, exportDir());
            return problem;
          }
          // Not while the delete command runs: it could not know of this model.
          await this.cleaning;
          const model = await acceptExport(pending, exportDir(), controller.signal);
          pending = undefined;
          // It may be a different name, when a file of the reader's was in the way.
          if (!published.has(model)) {
            published.add(model);
            this.publishing.add(model);
          }
          await this.show(model);
          return undefined;
        } catch (err) {
          if (pending !== undefined) {
            await discardExport(pending, exportDir());
          }
          if (err instanceof ExportCancelled) {
            return undefined;
          }
          return err instanceof Error ? err.message : String(err);
        } finally {
          for (const path of published) {
            this.publishing.delete(path);
          }
        }
      },
    );
  }

  /**
   * Show the model at `path`: in the tab that already shows it, where it is,
   * or else in a new one beside the page.
   *
   * The model of a .blend is always at the same path, so a second export is the
   * same document to VS Code and never a second tab, in this window or in one
   * that has been reloaded since the first. The tab is found by its path and
   * then addressed by its own URI: the same file can reach here spelled two
   * ways (see `samePath`), and a second spelling must not become a second tab.
   */
  private async show(path: string): Promise<void> {
    const key = exportPathKey(path);
    const existing = customTabs().find(
      ({ input }) =>
        input.viewType === StlEditorProvider.viewType &&
        input.uri.scheme === 'file' &&
        exportPathKey(input.uri.fsPath) === key,
    );
    const glb = existing?.input.uri ?? vscode.Uri.file(path);
    // A preview already showing this model reads it again. A tab VS Code has
    // not drawn yet reads it when it is drawn, and a new one when it opens.
    StlEditorProvider.reload(glb);
    await vscode.commands.executeCommand('vscode.openWith', glb, StlEditorProvider.viewType, {
      viewColumn: existing?.tab.group.viewColumn ?? vscode.ViewColumn.Beside,
      preview: false,
    });
  }

  protected renderInfo(
    result: Extract<FileInfoResult, { ok: true }>,
    fileName: string,
    digest: Digest,
    uri: vscode.Uri,
  ): RenderResult {
    if (result.kind !== 'blend') {
      throw new Error('the reader answered for a different kind of file.');
    }
    const { info } = result;
    // Offered only for a read that reached the end of the file and found objects:
    // a page that shows a partial list may be of a file Blender cannot export either.
    //
    // Objects linked from a library count. A scene can be made of nothing else,
    // and such a file holds no object of its own, only a placeholder naming
    // each one in the library; what kind of thing a placeholder stands for is
    // not read here, so any linked data lets the file through to Blender, which
    // is the one that knows.
    const linked = info.libraries.some((library) => library.linked > 0);
    const hasObjects = linked || info.kinds.some((kind) => kind.code === 'OB' && kind.count > 0);
    return {
      html: renderBlendHtml(info, {
        fileName,
        fileSize: digest.size,
        sha256: digest.sha256,
        hashNote: digest.hashNote,
        view3d: info.complete && hasObjects ? this.offers.get(uri.toString()) : undefined,
      }),
      // The thumbnail rides the same channel a Word document's pictures do.
      media: info.thumbnail
        ? [
            {
              id: THUMB_MEDIA_ID,
              mime: 'image/png',
              base64: Buffer.from(info.thumbnail.png).toString('base64'),
            },
          ]
        : undefined,
    };
  }
}
