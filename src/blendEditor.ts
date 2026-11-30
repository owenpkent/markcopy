import * as vscode from 'vscode';
import { stat } from 'node:fs/promises';
import { posix } from 'node:path';
import { renderBlendHtml, THUMB_MEDIA_ID } from './blend';
import {
  ExportCancelled,
  exportGlb,
  findBlender,
  noteExportSource,
  prepareExport,
  removeExport,
} from './blendExport';
import { FileInfoEditorProvider, REDRAW_SETTINGS } from './fileInfoEditor';
import type { Digest } from './fileInspect';
import type { FileInfoResult } from './fileInfoTask';
import type { OoxmlSession, RenderResult } from './ooxmlEditor';
import { StlEditorProvider } from './stlEditor';

/** What a Blender lookup came to: a button, a note on installing Blender, or neither. */
type View3dOffer = 'ready' | 'no-blender' | undefined;

/** The URIs every tab in every group of this window shows in a custom editor. */
function shownTabUris(): Set<string> {
  const shown = new Set<string>();
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (tab.input instanceof vscode.TabInputCustom) {
        shown.add(tab.input.uri.toString());
      }
    }
  }
  return shown;
}

/** A GLB this provider exported and has not yet deleted. */
interface ExportedModel {
  /** The .blend it came from, as a URI string. */
  source: string;
  glb: vscode.Uri;
  /** Set once the 3D preview has been asked to open it; before that no tab can show it. */
  opened: boolean;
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
  // Exports not yet deleted, by the GLB's path.
  private readonly models = new Map<string, ExportedModel>();
  // Documents with an export under way, and the way to stop it.
  private readonly running = new Map<string, AbortController>();
  private tabListener: vscode.Disposable | undefined;

  /**
   * Stop what is running and delete the exports no tab shows. Called when the
   * extension is deactivated.
   *
   * A model a tab still shows is kept. Deactivating is also what a window
   * reload does, and the reloaded window restores that tab; its 3D preview
   * then renews the export's lease (see `renewExport`), and the next host
   * deletes it when the tab closes. One whose window has really gone is left
   * to the startup sweep, once its lease has run out.
   */
  dispose(): void {
    this.tabListener?.dispose();
    this.tabListener = undefined;
    for (const controller of this.running.values()) {
      controller.abort();
    }
    const shown = shownTabUris();
    for (const [path, model] of this.models) {
      if (!shown.has(model.glb.toString())) {
        void removeExport(path);
      }
    }
    this.models.clear();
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
        this.running.get(key)?.abort();
        // An export whose tab is still open stays until that tab closes.
        void this.collect(key);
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

  /** Export (or reuse an export) and open it; the failure to show, if there is one. */
  private async exportAndOpen(
    document: vscode.CustomDocument,
    locate: () => Promise<string | undefined>,
    controller: AbortController,
  ): Promise<string | undefined> {
    const key = document.uri.toString();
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
        let output: string | undefined;
        try {
          output = await prepareExport(name);
          // So a picture saved from the 3D view is offered a place beside this
          // file and not beside the temporary model. `removeExport` forgets it.
          noteExportSource(output, sourcePath);
          await exportGlb({ blender, input: sourcePath, output, signal: controller.signal });
          const model: ExportedModel = { source: key, glb: vscode.Uri.file(output), opened: false };
          const earlier = [...this.models.values()].filter((one) => one.source === key);
          this.track(model);
          await this.open(model.glb);
          model.opened = true;
          await this.closeTabsOf(earlier);
          return undefined;
        } catch (err) {
          if (output !== undefined) {
            this.models.delete(output);
            await removeExport(output);
          }
          if (err instanceof ExportCancelled) {
            return undefined;
          }
          return err instanceof Error ? err.message : String(err);
        }
      },
    );
  }

  private open(glb: vscode.Uri): Thenable<unknown> {
    return vscode.commands.executeCommand('vscode.openWith', glb, StlEditorProvider.viewType, {
      viewColumn: vscode.ViewColumn.Beside,
      preview: false,
    });
  }

  /**
   * Close the tabs that show earlier exports of a file, once a newer one is open.
   *
   * A second click is a request for the scene as it is now, and the model it
   * replaces is out of date by definition. Leaving it open beside the new one
   * would put two tabs of the same name side by side, one of them stale. Then
   * the earlier models are deleted, those of them only that no tab shows any
   * more (a tab that would not close keeps its model). Only these: the new
   * model is left to the tab listener like any other.
   */
  private async closeTabsOf(models: ExportedModel[]): Promise<void> {
    const stale = new Set(models.map((model) => model.glb.toString()));
    const tabs = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter(
        (tab) => tab.input instanceof vscode.TabInputCustom && stale.has(tab.input.uri.toString()),
      );
    if (tabs.length > 0) {
      await vscode.window.tabGroups.close(tabs);
    }
    const shown = shownTabUris();
    for (const model of models) {
      const path = model.glb.fsPath;
      if (this.models.get(path) === model && !shown.has(model.glb.toString())) {
        this.models.delete(path);
        await removeExport(path);
      }
    }
  }

  private track(model: ExportedModel): void {
    this.models.set(model.glb.fsPath, model);
    // Listening starts with the first export and ends with the provider, so a
    // page that is never exported from costs nothing.
    this.tabListener ??= vscode.window.tabGroups.onDidChangeTabs(() => void this.collect());
  }

  /**
   * Delete the exports no tab shows any more: all of them, or those of one document.
   *
   * An export is not judged before it has been asked to open, because until
   * then there is no tab that could be showing it.
   */
  private async collect(source?: string): Promise<void> {
    if (this.models.size === 0) {
      return;
    }
    const shown = shownTabUris();
    for (const [path, model] of [...this.models]) {
      const mine = source === undefined || model.source === source;
      if (model.opened && mine && !shown.has(model.glb.toString())) {
        this.models.delete(path);
        await removeExport(path);
      }
    }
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
