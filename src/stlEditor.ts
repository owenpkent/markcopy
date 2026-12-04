import * as vscode from 'vscode';
import { openInDefaultApp, revealInOs } from './revealInOs';
import { getNonce } from './previewShell';
import { applyMarkcopySetting } from './settingsScope';
import { exportDir, exportSource, isExportFolder, isIncomingExport } from './blendExport';
import { basename, saveFrame } from './videoEditor';
import { parseStlMessage } from './messages/stl';
import { isStlSetting } from './messages/settings';
import { MAX_STL_BYTES, checkStl } from './webview/stlInfo';
import { isModelFile, rankSiblings } from './stlSiblings';
import {
  MAX_MTL_BYTES,
  MAX_MTL_FILES,
  OBJ_BINARY_MESSAGE,
  gcodeProblem,
  glbHeaderProblem,
  mtlNameProblem,
  objIsBinary,
  objMtlNames,
  stepHeaderProblem,
} from './webview/modelSniff';

// A read-only custom editor that renders STL, 3MF, GLB, STEP, OBJ and plain G-code files
// with Three.js in a webview. Mouse-only orbit/pan/zoom; see media/stl.js (built from
// src/webview/stl.ts). A 3MF is a zip of XML parts, which the webview unpacks
// (src/webview/threeMf.ts), a GLB is read by glb.ts and a STEP file is
// tessellated by an Open CASCADE WebAssembly engine (step.ts), an OBJ is
// counted and read by obj.ts and G-code is drawn as toolpaths (gcode.ts): the host
// only stats each one and checks its first bytes. For an OBJ it also reads the .mtl
// files its `mtllib` lines name, from the OBJ's own folder only (readMaterials).
//
// Its right-click menu carries a handful of copy actions (the current view as a
// PNG, the file name and path, the dimensions and triangle count) plus view
// presets and the theme. It deliberately skips the shared preview shell and
// builds its own HTML, but loads media/preview.css for the menu and toast styles.

// The allow-list lives with the message parsers; re-exported for the callers
// and tests that import it from here, as gifEditor.ts does.
export { isStlSetting };

export class StlEditorProvider implements vscode.CustomReadonlyEditorProvider {
  public static readonly viewType = 'markcopy.stlPreview';

  // The open previews, by the document each shows, and how to have one read its
  // file again.
  private static readonly reloaders = new Map<string, Set<() => void>>();

  /**
   * Have every preview in this window that shows `uri` read it again. True
   * when there was one.
   *
   * For a model that was replaced on disk: View in 3D on a Blender file writes
   * each export over the one before it (src/blendEditor.ts). A model the
   * preview then refuses leaves the one on screen where it is, with the reason
   * in the readout.
   */
  public static reload(uri: vscode.Uri): boolean {
    const reloaders = StlEditorProvider.reloaders.get(uri.toString());
    reloaders?.forEach((reload) => reload());
    return reloaders !== undefined && reloaders.size > 0;
  }

  constructor(private readonly context: vscode.ExtensionContext) {}

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => undefined };
  }

  async resolveCustomEditor(
    document: vscode.CustomDocument,
    panel: vscode.WebviewPanel,
  ): Promise<void> {
    const webview = panel.webview;
    const mediaRoot = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    webview.options = {
      enableScripts: true,
      localResourceRoots: [mediaRoot],
    };

    const nonce = getNonce();
    // Cache-bust the script so a rebuilt bundle always loads fresh: the webview
    // otherwise caches it by its (unchanged) resource URL.
    const asUri = (file: string) =>
      webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, file)).with({ query: `v=${nonce}` });
    const theme = vscode.workspace
      .getConfiguration('markcopy', document.uri)
      .get<string>('theme', 'auto');
    // preview.css carries the shared context menu and toast styles.
    webview.html = this.html(webview, asUri('stl.js'), asUri('preview.css'), nonce, theme);

    // The models offered under Compare with, by the label the menu shows. The
    // webview asks for one by label and gets it only if it is in this map, so a
    // page cannot name a path of its own for the host to read.
    const siblings = new Map<string, vscode.Uri>();

    // The model is read when the page says it is ready, and again when it is
    // replaced on disk (`reload`). Two reads can be under way at once and
    // finish in either order, and the one that started first may have read the
    // file as it was before. Only the read started last is allowed to say
    // anything to the page; what an earlier one found, a model or an error, is
    // dropped.
    let latest = 0;
    // A comparison read that finishes after a newer load of the model has begun
    // says nothing: that load may have posted an error, which a late `compare`
    // reply would replace with counts for a model that is no longer there.
    const startedAt = (): (() => boolean) => {
      const mine = latest;
      return () => mine === latest;
    };
    const load = (): Promise<void> => {
      const mine = ++latest;
      return this.sendLoad(webview, document.uri, siblings, () => mine === latest);
    };

    webview.onDidReceiveMessage(async (raw) => {
      const msg = parseStlMessage(raw);
      if (!msg) {
        return;
      }
      switch (msg.type) {
        case 'ready':
          await load();
          break;
        case 'compare': {
          const sibling = siblings.get(msg.name);
          if (sibling) {
            await this.sendCompare(webview, sibling, msg.name, startedAt());
          }
          break;
        }
        case 'compareBrowse':
          await this.browseCompare(webview, document.uri, startedAt());
          break;
        case 'revealInOS':
          revealInOs(document.uri);
          break;
        case 'saveFrame': {
          // The dialog opens beside the model, except for a model MarkCopy
          // exported from a Blender file: that one sits in a temporary folder,
          // so the place offered is beside the .blend it came from.
          const source =
            document.uri.scheme === 'file'
              ? await exportSource(document.uri.fsPath, exportDir())
              : undefined;
          await saveFrame(
            source === undefined ? document.uri : vscode.Uri.file(source),
            msg.name,
            msg.data,
            webview,
          );
          break;
        }
        case 'openAsText':
          // Always the host's own document, in the plain text editor.
          await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
          break;
        case 'openExternal':
          // Always the host's own document, never a URI the webview sent.
          await openInDefaultApp(document.uri);
          break;
        case 'updateSetting':
          await applyMarkcopySetting(msg.key, msg.value, document.uri);
          break;
      }
    });

    // Retint the viewport when markcopy.theme changes elsewhere (the Markdown or
    // PDF preview's Theme menu, or settings.json), matching src/pdfEditor.ts.
    const themeListener = vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('markcopy.theme', document.uri)) {
        return;
      }
      const value = vscode.workspace
        .getConfiguration('markcopy', document.uri)
        .get<string>('theme', 'auto');
      void webview.postMessage({ type: 'setTheme', value });
    });
    const key = document.uri.toString();
    const reload = (): void => void load();
    const reloaders = StlEditorProvider.reloaders.get(key) ?? new Set();
    StlEditorProvider.reloaders.set(key, reloaders.add(reload));
    panel.onDidDispose(() => {
      reloaders.delete(reload);
      if (reloaders.size === 0 && StlEditorProvider.reloaders.get(key) === reloaders) {
        StlEditorProvider.reloaders.delete(key);
      }
      themeListener.dispose();
    });
  }

  private async sendLoad(
    webview: vscode.Webview,
    uri: vscode.Uri,
    siblings: Map<string, vscode.Uri>,
    current: () => boolean = () => true,
  ): Promise<void> {
    // The name and full path ride on every reply, errors included, so the menu's
    // Copy as > File Name and Full Path still work for a file that failed to load.
    const name = basename(uri);
    const path = uri.fsPath;
    try {
      const model = await readModel(uri);
      if (!current()) {
        return;
      }
      if ('error' in model) {
        void webview.postMessage({
          type: 'error',
          name,
          path,
          message: model.error,
          ...(model.openAsText ? { openAsText: true } : {}),
        });
        return;
      }
      // The folder listing is a convenience for the Compare with menu; a folder
      // that cannot be listed (a virtual file system, a permission) just means
      // an empty menu with Browse in it.
      const found = await findSiblings(uri).catch(() => []);
      if (!current()) {
        return;
      }
      siblings.clear();
      for (const [label, sibling] of found) {
        siblings.set(label, sibling);
      }
      const cfg = vscode.workspace.getConfiguration('markcopy', uri);
      void webview.postMessage({
        type: 'load',
        format: model.format,
        name,
        path,
        bytes: model.bytes,
        ...model.materials,
        showGrid: cfg.get<boolean>('stl.showGrid', true),
        meshColor: cfg.get<string>('stl.meshColor', '#8ab4f8'),
        upAxis: cfg.get<string>('stl.upAxis', 'z'),
        showBed: cfg.get<boolean>('stl.showBed', false),
        bedSize: cfg.get<string>('stl.bedSize', '256x256x256'),
        siblings: [...siblings.keys()],
      });
    } catch (err) {
      if (!current()) {
        return;
      }
      // Into the viewport as well as the toast: a blank 3D canvas with the
      // explanation in a notification that has already faded is how someone
      // concludes the preview is broken rather than the file.
      void webview.postMessage({
        type: 'error',
        name,
        path,
        message: `Could not read ${name} (${String(err)}).`,
      });
      void vscode.window.showErrorMessage(`MarkCopy: could not read ${name} (${String(err)}).`);
    }
  }

  // The second model of a comparison. It goes through exactly the checks the
  // first one did; a refusal is a toast, since the first model is still on
  // screen and should stay there.
  private async sendCompare(
    webview: vscode.Webview,
    uri: vscode.Uri,
    name: string,
    current: () => boolean = () => true,
  ): Promise<void> {
    if (modelFormat(uri) === 'gcode') {
      // Toolpaths have no model to lay over another; say so without reading it.
      void webview.postMessage({
        type: 'toast',
        message: `${name} is G-code and has no model to compare.`,
      });
      return;
    }
    try {
      const model = await readModel(uri);
      if (!current()) {
        return;
      }
      if ('error' in model) {
        void webview.postMessage({ type: 'toast', message: model.error });
        return;
      }
      void webview.postMessage({
        type: 'compare',
        format: model.format,
        name,
        bytes: model.bytes,
        ...model.materials,
      });
    } catch (err) {
      if (!current()) {
        return;
      }
      void webview.postMessage({
        type: 'toast',
        message: `Could not read ${name} (${String(err)}).`,
      });
    }
  }

  private async browseCompare(
    webview: vscode.Webview,
    uri: vscode.Uri,
    current: () => boolean,
  ): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      defaultUri: vscode.Uri.joinPath(uri, '..'),
      filters: { '3D models': ['stl', '3mf', 'glb', 'step', 'stp', 'gcode', 'gco', 'obj'] },
      openLabel: 'Compare',
      title: `Compare ${basename(uri)} with`,
    });
    // A refresh during the dialog replaced this model: read nothing for it.
    if (!current()) {
      return;
    }
    if (picked?.[0]) {
      // Taken when Browse was asked for: a load that began during the dialog may
      // have posted an error, which this model must not draw over.
      await this.sendCompare(webview, picked[0], basename(picked[0]), current);
    }
  }

  private html(
    webview: vscode.Webview,
    scriptUri: vscode.Uri,
    styleUri: vscode.Uri,
    nonce: string,
    theme: string,
  ): string {
    const csp = [
      `default-src 'none'`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      // The bundle is a single entry point with no code splitting, so a bare
      // nonce is enough here (no 'strict-dynamic', unlike src/previewShell.ts).
      // 'wasm-unsafe-eval' lets the STEP engine (Open CASCADE, WebAssembly)
      // compile; it allows WebAssembly only, not eval() or new Function(). No
      // other webview has it. See .github/SECURITY.md.
      `script-src 'nonce-${nonce}' 'wasm-unsafe-eval'`,
      // The one fetch the viewer makes: the gzipped STEP engine, from media/.
      `connect-src ${webview.cspSource}`,
      `font-src ${webview.cspSource}`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>MarkCopy 3D Preview</title>
<link href="${styleUri}" rel="stylesheet" />
<style>
  /* Viewport background per markcopy.theme; 'auto' follows the VS Code theme.
     The palette matches media/preview.css so a forced theme looks the same
     across the Markdown, PDF, and STL previews. src/webview/stl.ts reads the
     resolved value and hands it to the WebGL renderer as its clear color. */
  body { --mc-stl-bg: var(--vscode-editor-background); --mc-stl-fg: var(--vscode-editor-foreground); }
  body[data-mc-theme='light'] { --mc-stl-bg: #ffffff; --mc-stl-fg: #1f2328; }
  body[data-mc-theme='dark'] { --mc-stl-bg: #0d1117; --mc-stl-fg: #e6edf3; }
  body[data-mc-theme='green'] { --mc-stl-bg: #000000; --mc-stl-fg: #33ff33; }

  html, body { margin: 0; height: 100%; overflow: hidden; background: var(--mc-stl-bg); color: var(--vscode-foreground); font-family: var(--vscode-font-family); }
  #viewport { position: fixed; inset: 0; }
  /* The dock on the right of the window (Section, and Parts, stacked above it) takes
     --mc-dock-w and the 3D view the rest. */
  body { --mc-dock-w: 46%; }
  body.mc-section #viewport { right: var(--mc-dock-w); }
  #viewport canvas { display: block; outline: none; }
  #toolbar { position: fixed; top: 8px; left: 8px; z-index: 10; display: flex; gap: 6px; }
  #toolbar button {
    width: 32px;
    height: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 16px;
    line-height: 1;
    border: 1px solid var(--vscode-contrastBorder, transparent);
    border-radius: 4px;
    background: var(--vscode-button-secondaryBackground, #3a3d41);
    color: var(--vscode-button-secondaryForeground, #ffffff);
    cursor: pointer;
    padding: 0;
  }
  #toolbar button:hover { background: var(--vscode-button-secondaryHoverBackground, #45494e); }
  #toolbar button.active { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  #stats {
    position: fixed;
    bottom: 8px;
    left: 8px;
    z-index: 10;
    font-size: 11px;
    padding: 4px 7px;
    border-radius: 4px;
    color: var(--vscode-editor-foreground);
    background: var(--vscode-editorWidget-background, rgba(0, 0, 0, 0.4));
    border: 1px solid var(--vscode-widget-border, transparent);
    pointer-events: none;
    white-space: pre;
  }
  #stats .swatch, #section-readout .swatch {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 2px;
    margin-right: 5px;
  }
  .mc-stl-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
  }
  .mc-stl-bar button {
    min-width: 28px;
    height: 28px;
    padding: 0 6px;
    font-size: 13px;
    line-height: 1;
    border: 1px solid var(--vscode-contrastBorder, transparent);
    border-radius: 4px;
    background: var(--vscode-button-secondaryBackground, #3a3d41);
    color: var(--vscode-button-secondaryForeground, #ffffff);
    cursor: pointer;
  }
  .mc-stl-bar button:hover { background: var(--vscode-button-secondaryHoverBackground, #45494e); }
  .mc-stl-bar button.active { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .mc-stl-bar input[type='range'] { flex: 1; min-width: 60px; }
  .mc-stl-bar input[type='number'] {
    width: 76px;
    height: 26px;
    box-sizing: border-box;
    color: var(--vscode-input-foreground);
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 3px;
  }
  #section {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    width: var(--mc-dock-w);
    z-index: 5;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    background: var(--mc-stl-bg);
    color: var(--mc-stl-fg);
    border-left: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.4));
  }
  #section[hidden], #layers[hidden], #playback[hidden] { display: none; }
  #section .mc-stl-bar { padding: 8px; flex-wrap: wrap; }
  #section-canvas { flex: 1; min-height: 0; width: 100%; color: var(--mc-stl-fg); cursor: crosshair; }
  #section-readout { padding: 6px 10px 10px; font-size: 12px; min-height: 3.2em; font-variant-numeric: tabular-nums; }
  #section-readout .row { white-space: pre-wrap; }
  #section-readout .hint { opacity: 0.65; margin-top: 2px; }
  /* The playback and layer bars stack in one column, bottom right and clear of
     the readout in the bottom left, so the playback bar sits above the layer bar
     whatever height either has when it wraps in a narrow editor. */
  #bars {
    position: fixed;
    right: 8px;
    bottom: 8px;
    z-index: 10;
    width: min(560px, calc(100vw - 320px));
    min-width: 240px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  #layers, #playback {
    box-sizing: border-box;
    padding: 5px 8px;
    border-radius: 4px;
    color: var(--vscode-editor-foreground);
    background: var(--vscode-editorWidget-background, rgba(0, 0, 0, 0.4));
    border: 1px solid var(--vscode-widget-border, transparent);
  }
  /* The controls wrap; the readout takes a row of its own and is clipped with an
     ellipsis rather than pushed off screen. */
  #playback { flex-wrap: wrap; }
  #play-range { flex: 1 1 80px; min-width: 60px; }
  #play-speed {
    height: 26px;
    color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
    background: var(--vscode-dropdown-background, var(--vscode-input-background));
    border: 1px solid var(--vscode-dropdown-border, var(--vscode-input-border, transparent));
    border-radius: 3px;
  }
  #play-label {
    flex: 1 1 100%;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  #layers label, #playback label { display: flex; align-items: center; gap: 4px; white-space: nowrap; }
  #layer-label { white-space: nowrap; font-variant-numeric: tabular-nums; }
</style>
</head>
<body data-mc-theme="${theme}" data-vscode-context='{"preventDefaultContextMenuItems":true}'>
  <div id="viewport"></div>
  <div id="toolbar">
    <button id="btn-fit" title="Fit view" aria-label="Fit view">&#10530;</button>
    <button id="btn-wireframe" title="Toggle wireframe" aria-label="Toggle wireframe">&#9638;</button>
    <button id="btn-grid" title="Toggle grid" aria-label="Toggle grid">&#8862;</button>
    <button id="btn-section" title="Section: cut the model and measure it" aria-label="Toggle section">&#9707;</button>
    <button id="btn-parts" title="Parts: the model's parts and assemblies" aria-label="Toggle parts" aria-pressed="false" hidden>&#9776;</button>
  </div>
  <div id="stats"></div>
  <div id="bars">
  <div id="playback" class="mc-stl-bar" role="group" aria-label="Nozzle playback" hidden>
    <button id="play-toggle" title="Play (Space)" aria-label="Play">&#9654;</button>
    <input id="play-range" type="range" min="0" max="1" step="1" value="0" aria-label="Playback position" />
    <select id="play-speed" title="Playback speed" aria-label="Playback speed"></select>
    <label><input id="play-travel" type="checkbox" /> Travel moves</label>
    <span id="play-label"></span>
  </div>
  <div id="layers" class="mc-stl-bar" hidden>
    <button id="layer-down" title="Previous layer" aria-label="Previous layer">&#8722;</button>
    <input id="layer-range" type="range" min="1" max="1" step="1" value="1" aria-label="Layer" />
    <button id="layer-up" title="Next layer" aria-label="Next layer">+</button>
    <span id="layer-label"></span>
    <label><input id="layer-only" type="checkbox" /> This layer only</label>
  </div>
  </div>
  <div id="parts" hidden>
    <div class="mc-parts-head">
      <span class="mc-parts-title">Parts</span>
      <span id="parts-count"></span>
      <button id="parts-show-all" title="Show every part" aria-label="Show all parts">Show all</button>
      <button id="parts-close" title="Close the parts panel" aria-label="Close the parts panel">&#10005;</button>
    </div>
    <div id="parts-list" role="tree" aria-label="Parts"></div>
  </div>
  <div id="section" hidden>
    <div class="mc-stl-bar">
      <span>Cut</span>
      <button id="section-x" title="Cut across X" aria-label="Cut across X">X</button>
      <button id="section-y" title="Cut across Y" aria-label="Cut across Y">Y</button>
      <button id="section-z" title="Cut across Z" aria-label="Cut across Z">Z</button>
      <button id="section-down" title="Move the cut down" aria-label="Move the cut down">&#8722;</button>
      <input id="section-range" type="range" min="0" max="1" step="any" value="0" aria-label="Cut position" />
      <button id="section-up" title="Move the cut up" aria-label="Move the cut up">+</button>
      <input id="section-value" type="number" step="0.1" aria-label="Cut position" />
      <button id="section-close" title="Close the section" aria-label="Close the section">&#10005;</button>
    </div>
    <canvas id="section-canvas"></canvas>
    <div id="section-readout"></div>
  </div>
  <div id="mc-menu" class="mc-menu" role="menu" hidden></div>
  <div id="mc-toast" class="mc-toast" hidden></div>
  <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

export type ModelFormat = 'stl' | '3mf' | 'glb' | 'step' | 'gcode' | 'obj';

// An OBJ also carries the .mtl files it names and what to say about those it
// could not use; `openAsText` asks the viewer for its button to the text editor.
type ReadModel =
  | { format: ModelFormat; bytes: string; materials?: Materials }
  | { error: string; openAsText?: boolean };

interface Materials {
  mtl: Array<{ name: string; text: string }>;
  materialNotes: string[];
}

const LABELS: Record<ModelFormat, string> = {
  stl: 'STL',
  '3mf': '3MF',
  glb: 'GLB',
  step: 'STEP',
  gcode: 'G-code',
  obj: 'OBJ',
};

// One model off disk, checked and base64-encoded for the webview, or the reason
// it was refused. Throws only when the file cannot be read at all.
async function readModel(uri: vscode.Uri): Promise<ReadModel> {
  const name = basename(uri);
  const format = modelFormat(uri);
  const label = LABELS[format];
  // Size first, off stat, before a byte is read. Every guard used to live
  // in the webview, which meant a hostile file was read whole, base64'd
  // (1.33x, as a string), serialized through postMessage, and decoded on
  // the other side before anything asked whether it should have been
  // opened. The allocation the guards exist to prevent had already
  // happened five times over by then, in the extension host, where it
  // takes the whole window down rather than one preview.
  const stat = await vscode.workspace.fs.stat(uri);
  const tooBig = modelSizeProblem(name, stat.size, label);
  if (tooBig !== undefined) {
    return { error: tooBig };
  }

  const bytes = await vscode.workspace.fs.readFile(uri);

  // Cheap to run here and it saves base64-encoding a file that is about to
  // be refused. The webview checks again on arrival: this one is about not
  // doing pointless work, that one is the actual guard on the allocation.
  //
  // A 3MF is unpacked in the webview, behind the zip limits in
  // src/ooxml/zip.ts; all that is worth checking here is that it is a zip.
  if (format === '3mf') {
    if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
      return { error: `${name} is not a 3MF package (it is not a zip archive).` };
    }
  } else if (format === 'glb') {
    // The JSON chunk, the compression and the triangle count are read in the
    // webview (src/webview/glb.ts); here only the 12-byte header.
    const problem = glbHeaderProblem(bytes);
    if (problem) {
      return { error: `${name} is not a GLB file: ${problem}` };
    }
  } else if (format === 'gcode') {
    // Text only. The toolpaths, the layers and the bed are read in the webview
    // (src/webview/gcode.ts); here only what keeps a binary file out.
    const problem = gcodeProblem(bytes);
    if (problem) {
      return { error: `${name} cannot be previewed: ${problem}.` };
    }
  } else if (format === 'obj') {
    // A .obj is also what MSVC and other compilers name an object file. Text
    // is counted and read in the webview (src/webview/obj.ts).
    if (objIsBinary(bytes)) {
      return { error: OBJ_BINARY_MESSAGE, openAsText: true };
    }
  } else if (format === 'step') {
    const problem = stepHeaderProblem(bytes);
    if (problem) {
      return { error: `${name} is not a STEP file: ${problem}` };
    }
  } else {
    const check = checkStl(bytes);
    if (!check.ok) {
      return { error: check.reason ?? `Could not load ${name}.` };
    }
  }
  return {
    format,
    ...(format === 'obj' ? { materials: await readMaterials(uri, bytes) } : {}),
    // Base64, not the raw Uint8Array. The webview transport JSON-encodes
    // messages, and JSON turns a typed array into a numeric-keyed object
    // ~13x the size of the file (a 5 MB STL becomes ~67 MB of JSON and
    // several hundred MB of objects). Base64 costs 1.33x and stays a
    // string end to end. toBytes() in src/webview/stlInfo.ts decodes it.
    bytes: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'),
  };
}

/**
 * What the preview says of a model too big for it to read, or undefined for one
 * it will read. `label` is the format's name as the message gives it ("GLB").
 *
 * Exported for the Blender file page, which asks before it puts a new export in
 * the place of the one a tab is showing.
 */
export function modelSizeProblem(name: string, size: number, label: string): string | undefined {
  return size > MAX_STL_BYTES
    ? `${name} is ${mib(size)}, above MarkCopy's ${mib(MAX_STL_BYTES)} limit for ${label} previews.`
    : undefined;
}

// A name safe to put in a message: no controls, no more than 60 characters.
function shown(name: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
  return clean.length > 60 ? `${clean.slice(0, 59)}...` : clean;
}

// The .mtl files an OBJ names, read from the OBJ's own folder and nowhere else:
// a name is a bare file name ending in .mtl (mtlNameProblem refuses a separator,
// a drive, a URI, a leading dot or "..", an absolute path), at most
// MAX_MTL_FILES are read, each a regular file (not a symlink) of at most
// MAX_MTL_BYTES that is text. Whatever is not read is said in a note for the
// viewer's readout; a missing file is not an error, the model is drawn in
// markcopy.stl.meshColor. The webview parses them and ignores every texture.
async function readMaterials(uri: vscode.Uri, bytes: Uint8Array): Promise<Materials> {
  const names = objMtlNames(bytes);
  const folder = vscode.Uri.joinPath(uri, '..');
  const mtl: Materials['mtl'] = [];
  const notes: string[] = [];
  for (const name of names.slice(0, MAX_MTL_FILES)) {
    const problem = mtlNameProblem(name);
    if (problem) {
      notes.push(`Materials file ${shown(name)} not read: ${problem}`);
      continue;
    }
    try {
      const target = vscode.Uri.joinPath(folder, name);
      const stat = await vscode.workspace.fs.stat(target);
      if (
        (stat.type & vscode.FileType.File) === 0 ||
        (stat.type & vscode.FileType.SymbolicLink) !== 0
      ) {
        notes.push(`Materials file ${shown(name)} not read: not a regular file`);
        continue;
      }
      if (stat.size > MAX_MTL_BYTES) {
        notes.push(`Materials file ${shown(name)} not read: over ${mib(MAX_MTL_BYTES)}`);
        continue;
      }
      const data = await vscode.workspace.fs.readFile(target);
      if (data.length > MAX_MTL_BYTES || data.includes(0)) {
        notes.push(`Materials file ${shown(name)} not read: not a text file`);
        continue;
      }
      mtl.push({ name, text: new TextDecoder().decode(data) });
    } catch {
      notes.push(`Materials file not found: ${shown(name)}`);
    }
  }
  if (names.length > MAX_MTL_FILES) {
    notes.push(`Only the first ${MAX_MTL_FILES} materials files are read`);
  }
  return { mtl, materialNotes: notes };
}

// How many entries of one folder are looked at for the Compare with menu. A
// folder of ten thousand scans is not worth listing in full for a twelve-line
// menu.
const MAX_SIBLING_ENTRIES = 2000;

// The other models near `uri`, as [label, uri] pairs in menu order: the same
// folder, its `versions` subfolder, and the parent when the file is itself in a
// `versions` folder. That is the layout a model kept with its history has
// (current file on top, older ones in versions/), from either side.
async function findSiblings(uri: vscode.Uri): Promise<Array<[string, vscode.Uri]>> {
  const dir = vscode.Uri.joinPath(uri, '..');
  const own = basename(uri);
  const found = new Map<string, vscode.Uri>();
  const list = async (folder: vscode.Uri, prefix: string): Promise<void> => {
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(folder);
    } catch {
      return; // No such folder, which is the usual case for versions/.
    }
    // Only in a folder MarkCopy exports into: a reader's own file with such a
    // name, anywhere else, is a model like any other.
    const exporting = folder.scheme === 'file' && isExportFolder(folder.fsPath, exportDir());
    for (const [entry, type] of entries.slice(0, MAX_SIBLING_ENTRIES)) {
      const isFile = (type & vscode.FileType.File) !== 0;
      // Not a file MarkCopy is still exporting to (src/blendExport.ts): it is
      // not a model yet, and its name is gone the moment it is one.
      const staged = exporting && isIncomingExport(entry);
      if (isFile && !staged && isModelFile(entry) && !(prefix === '' && entry === own)) {
        found.set(prefix + entry, vscode.Uri.joinPath(folder, entry));
      }
    }
  };
  await list(dir, '');
  await list(vscode.Uri.joinPath(dir, 'versions'), 'versions/');
  if (basename(dir).toLowerCase() === 'versions') {
    await list(vscode.Uri.joinPath(dir, '..'), '../');
  }
  return rankSiblings(own, [...found.keys()]).map((label) => [
    label,
    found.get(label) as vscode.Uri,
  ]);
}

/** Which model format the document is, by its extension; anything else is STL. */
export function modelFormat(uri: vscode.Uri): ModelFormat {
  const path = uri.path.toLowerCase();
  if (path.endsWith('.3mf')) {
    return '3mf';
  }
  if (path.endsWith('.glb')) {
    return 'glb';
  }
  if (path.endsWith('.gcode') || path.endsWith('.gco')) {
    return 'gcode';
  }
  if (path.endsWith('.obj')) {
    return 'obj';
  }
  return path.endsWith('.step') || path.endsWith('.stp') ? 'step' : 'stl';
}

/** Whether the document is a 3MF package rather than an STL, by its extension. */
export function is3mf(uri: vscode.Uri): boolean {
  return uri.path.toLowerCase().endsWith('.3mf');
}

function mib(bytes: number): string {
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MiB`;
}
