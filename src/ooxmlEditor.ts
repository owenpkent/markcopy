import * as vscode from 'vscode';
import { escapeGlobName } from './globEscape';
import { revealInOs, openInDefaultApp } from './revealInOs';
import { posix } from 'node:path';
import { applyMarkcopySetting } from './settingsScope';
import { ALLOW_REMOTE_IMAGES, htmlShell } from './previewShell';
import { exportOpenAfter } from './afterExport';
import { openExternalLink } from './externalLink';
import { classifyLink } from './preview-utils';
import { parseOoxmlMessage, type OoxmlMessage } from './messages/ooxml';
import { type MediaItem } from './ooxml/media';

const { basename } = posix;

/** Hand the finished export page back to the host's PDF pipeline. */
export type ExportPdf = (docUri: vscode.Uri, bodyHtml: string) => void;

/** The same, for the two structure pipelines, which take serialized XML. */
export type ExportXhtml = (docUri: vscode.Uri, bodyXhtml: string) => void;

/**
 * The per-document state and hooks a subclass needs across one panel's
 * lifetime.
 *
 * Created once per resolveCustomEditor call rather than held on the provider
 * instance, because one provider instance serves every workbook or deck a
 * reader has open at once: an instance field for something like xlsx's
 * current sheet index would leak one document's selection into another's the
 * moment two were open side by side.
 */
/** What one read of the file produced: the markup, and the images it references. */
export interface RenderResult {
  html: string;
  media?: MediaItem[];
}

export interface OoxmlSession {
  /** Read the file and produce the markup draw() should show for it. */
  render(): Promise<RenderResult>;
  /**
   * Handle a message this format adds on top of the shared router (xlsx's
   * selectSheet, say). Called only for messages none of the shared cases
   * matched; call `redraw` if the message changes what should be on screen.
   */
  handleMessage?(
    msg: Extract<OoxmlMessage, { type: 'selectSheet' | 'readFile' | 'viewIn3d' }>,
    redraw: () => Promise<void>,
  ): Promise<void> | void;
  /** Called once, when the tab closes. */
  dispose?(): void;
}

/**
 * How long a preview waits after the file changes before reading it again.
 *
 * A file being written fires a change event per write, and reading it between
 * two of them reads half a file. Waiting for the events to stop reads it once,
 * whole. Long enough to outlast a burst, short enough that a save feels
 * immediate.
 */
export const REDRAW_DELAY_MS = 250;

/** Group media items into messages of about `maxBytes` of base64 text each; an oversized item travels alone. */
export function batchMedia(items: MediaItem[], maxBytes = 4 * 1024 * 1024): MediaItem[][] {
  const batches: MediaItem[][] = [];
  let batch: MediaItem[] = [];
  let size = 0;
  for (const item of items) {
    if (batch.length > 0 && size + item.base64.length > maxBytes) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(item);
    size += item.base64.length;
  }
  if (batch.length > 0) {
    batches.push(batch);
  }
  return batches;
}

/**
 * The message an error notice shows.
 *
 * A workbook or deck we cannot read becomes a readable notice in the panel,
 * never a blank one. A format's own error type is written to be shown as its
 * message verbatim; anything else is a bug and gets a generic lead-in so the
 * panel never presents a stack trace as content.
 */
export function describeReadError(err: unknown, isFormatError: (err: unknown) => boolean): string {
  return isFormatError(err) && err instanceof Error
    ? err.message
    : `something went wrong reading it (${err instanceof Error ? err.message : String(err)}).`;
}

// The read-only OOXML custom-editor scaffold that XlsxEditorProvider and
// PptxEditorProvider both build on.
//
// Neither ships a webview bundle of its own: both serve the same htmlShell()
// as the Markdown/CSV preview and drive media/webview.js, with the host
// rendering the file into ordinary markup. That is what buys the context
// menu, every Copy as flavor, the four themes, and all three exports without
// a line of new webview code. src/webview/pdf.ts is a thousand lines largely
// because that reuse was not attempted there.
//
// A workbook or deck is binary, so it never becomes a TextDocument and none
// of the preview's live-update, scroll-sync, or cell-writeback machinery
// applies. That is why this is a custom editor rather than another arm of
// update(), and it is true of every format built on this base, so it lives
// here rather than being repeated in each one.
//
// What is NOT here: anything about what a document looks like once read.
// Each subclass supplies its own render() (and, for a format like xlsx that
// tracks more than "the whole file", its own per-panel state) through
// createSession, its own redrawSettings, its own errorHtml, and any message
// type the shared router does not already know about.
export abstract class OoxmlEditorProvider implements vscode.CustomReadonlyEditorProvider {
  constructor(
    protected readonly context: vscode.ExtensionContext,
    private readonly exportPdf: ExportPdf,
    private readonly exportDocx: ExportXhtml,
    private readonly exportPptx: ExportXhtml,
  ) {}

  /** The viewType this editor is registered under, and what htmlShell keys its bundle on. */
  protected abstract readonly viewType: string;

  /** The `kind` the render message carries; preview.css and main.ts key the layout off it. */
  protected abstract readonly kind: string;

  /**
   * Settings that can change what this format draws. Anything outside this
   * list cannot change the output, so it must not cost a re-read and a
   * re-parse; see each subclass's own list for why its particular keys are
   * on it.
   */
  protected abstract readonly redrawSettings: readonly string[];

  /**
   * Whether "Open in Default App" may hand this file to the OS.
   *
   * True for a document, whose default app is a viewer. A format whose default
   * app is the file itself (an executable) turns it off: the webview hides the
   * row for that kind, and this is the host-side half of the same rule, so a
   * message the row would have sent is refused whatever the webview does.
   */
  protected readonly opensInDefaultApp: boolean = true;

  /**
   * Build the per-panel render/message state for a newly opened document.
   * `redraw` draws the page again, for a session that changes what it shows
   * for a reason of its own rather than in answer to a message.
   */
  protected abstract createSession(
    document: vscode.CustomDocument,
    redraw: () => Promise<void>,
  ): OoxmlSession;

  /** Turn a render failure into the notice the panel shows instead of it. */
  protected abstract errorHtml(err: unknown): string;

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => undefined };
  }

  async resolveCustomEditor(
    document: vscode.CustomDocument,
    panel: vscode.WebviewPanel,
  ): Promise<void> {
    const webview = panel.webview;
    webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
    };

    const disposables: vscode.Disposable[] = [];
    // Set when the tab closes. A draw may be reading the file at that moment,
    // and a timer may be waiting to start one: neither may touch the webview
    // afterwards, and nothing new may start.
    let disposed = false;
    let redrawTimer: ReturnType<typeof setTimeout> | undefined;
    panel.onDidDispose(() => {
      disposed = true;
      clearTimeout(redrawTimer);
      session.dispose?.();
      disposables.forEach((d) => d.dispose());
    });

    // `draw` is defined further down; the session only calls this later.
    const session = this.createSession(document, () => draw());

    // Each draw gets its own media set id, so the webview can tell the images
    // for this render from those of one it has already replaced.
    let mediaSets = 0;
    const drawOnce = async (): Promise<void> => {
      let result: RenderResult;
      try {
        result = await session.render();
      } catch (err) {
        result = { html: this.errorHtml(err) };
      }
      if (disposed) {
        return;
      }
      const mediaSet = `${document.uri.toString()}#${++mediaSets}`;
      const cfg = vscode.workspace.getConfiguration('markcopy', document.uri);
      void webview.postMessage({
        type: 'render',
        kind: this.kind,
        html: result.html,
        mediaSet,
        // No source text and no document version: there is no TextDocument
        // behind this format, so nothing addresses it by line.
        source: '',
        docKey: document.uri.toString(),
        docVersion: -1,
        // The user's own setting values. These drive the Preferences submenu,
        // which reads them as what the user has chosen and writes the opposite
        // back when clicked. Describing this surface here instead reported Sync
        // scroll, Auto-open preview and Math as off no matter what the user had
        // set, and every click on one wrote a value they had not asked for.
        syncScroll: cfg.get<boolean>('syncScroll', true),
        autoPreview: cfg.get<boolean>('autoPreview', true),
        math: cfg.get<boolean>('math', true),
        footnotes: cfg.get<boolean>('footnotes', true),
        wrapCode: cfg.get<boolean>('wrapCode', true),
        exportOpenAfter: exportOpenAfter(document.uri),
        // What this surface does, which is a different question from what the
        // user has enabled: this format has no TextDocument to reveal into,
        // so scroll sync never applies regardless of the setting above.
        supportsSync: false,
        theme: cfg.get<string>('theme', 'auto'),
        styleProfile: cfg.get<string>('styleProfile', 'github'),
        mermaidConfig: {},
      });
      // The images follow the markup in their own messages, a few MB each, so
      // the text is on screen before the first picture has crossed and no one
      // message carries a whole photo album. The webview matches them to the
      // render by mediaSet and drops any that arrive for a render it has
      // already replaced.
      for (const items of batchMedia(result.media ?? [])) {
        void webview.postMessage({
          type: 'media',
          docKey: document.uri.toString(),
          mediaSet,
          items,
        });
      }
    };

    // One draw at a time, and at most one waiting.
    //
    // Every change event used to start a draw of its own. A draw reads the
    // file, and for the file-information previews hashes all of it, so a file
    // rewritten in a loop (an executable being rebuilt with its info page
    // open, a package still downloading) stacked up as many simultaneous reads
    // as there were events: three hundred events were three hundred and one
    // reads in flight, each with its own buffers. Asking for a draw while one
    // is running now only notes that another is wanted. When the running one
    // ends, one more starts, and it reads the file as it is then, so the page
    // still ends on the newest state however many requests were folded in.
    let running: Promise<void> | undefined;
    let again = false;
    const draw = (): Promise<void> => {
      if (running) {
        again = true;
        return running;
      }
      running = (async () => {
        try {
          do {
            again = false;
            try {
              await drawOnce();
            } catch {
              // drawOnce turns a failed read into a notice itself. Whatever
              // else goes wrong (a webview disposed mid-post) must not leave
              // `running` set, or the preview would never draw again.
            }
          } while (again && !disposed);
        } finally {
          running = undefined;
        }
      })();
      return running;
    };

    // For changes on disk: wait for the events to stop, then draw once.
    const drawSoon = (): void => {
      if (disposed) {
        return;
      }
      clearTimeout(redrawTimer);
      redrawTimer = setTimeout(() => void draw(), REDRAW_DELAY_MS);
    };

    // Registered before the HTML is assigned, so the webview's `ready` cannot
    // arrive before there is something listening for it.
    disposables.push(
      webview.onDidReceiveMessage(async (raw) => {
        const msg = parseOoxmlMessage(raw);
        if (!msg) {
          return;
        }
        switch (msg.type) {
          case 'ready':
            await draw();
            break;
          case 'openExternal':
            if (this.opensInDefaultApp) {
              await openInDefaultApp(document.uri);
            }
            break;
          case 'revealInOS':
            revealInOs(document.uri);
            break;
          case 'pdfHtml':
            this.exportPdf(document.uri, msg.body);
            break;
          case 'docxXhtml':
            this.exportDocx(document.uri, msg.body);
            break;
          case 'pptxXhtml':
            this.exportPptx(document.uri, msg.body);
            break;
          case 'updateSetting':
            await applyMarkcopySetting(msg.key, msg.value, document.uri);
            break;
          case 'openSettings':
            void vscode.commands.executeCommand('markcopy.openSettings');
            break;
          case 'toast':
            vscode.window.setStatusBarMessage(`MarkCopy: ${msg.text}`, 2500);
            break;
          case 'openLink': {
            // The menu's Search Google row, which the shared webview offers on every
            // surface. Only web and mail links are followed here: nothing in a sheet
            // or deck renders as a local link for the host to resolve.
            const target = classifyLink(msg.href);
            if (target?.kind === 'external') {
              openExternalLink(target.href);
            }
            break;
          }
          case 'selectSheet':
          case 'readFile':
          case 'viewIn3d':
            await session.handleMessage?.(msg, draw);
            break;
        }
      }),
    );

    webview.html = htmlShell(this.context, webview, this.viewType);

    // Re-read the file when it changes on disk. The PDF viewer has no
    // equivalent and shows a stale document forever.
    //
    // createFileSystemWatcher takes a GlobPattern, not a path. Handing it an
    // fsPath produced a watcher that matched nothing, so this never fired: on
    // Windows the separators read as glob escapes, and an absolute path is not a
    // pattern anywhere. A RelativePattern rooted at the containing folder is the
    // documented way to watch one file.
    //
    // onDidCreate matters as much as onDidChange here, because both a
    // spreadsheet application and PowerPoint save by writing a temporary file
    // and renaming it over the original, which arrives as a delete followed by
    // a create.
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(
        vscode.Uri.joinPath(document.uri, '..'),
        escapeGlobName(basename(document.uri.path)),
      ),
    );
    disposables.push(watcher, watcher.onDidChange(drawSoon), watcher.onDidCreate(drawSoon));

    // Follow markcopy.* changes the way the Markdown preview does, so settings
    // like the theme take effect without reopening the file.
    //
    // Narrowed to the settings this format actually renders from. `markcopy` as
    // a whole includes the Markdown-only keys, and every one of them would
    // re-read the file from disk and re-parse it to redraw something that
    // could not have changed.
    disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration(ALLOW_REMOTE_IMAGES)) {
          webview.html = htmlShell(this.context, webview, this.viewType);
        } else if (this.redrawSettings.some((key) => e.affectsConfiguration(key, document.uri))) {
          void draw();
        } else if (e.affectsConfiguration('markcopy.export.openAfter', document.uri)) {
          // Only the Preferences menu shows it, so it does not cost a re-read of the file.
          void webview.postMessage({
            type: 'exportOpenAfter',
            value: exportOpenAfter(document.uri),
          });
        }
      }),
    );
  }
}
