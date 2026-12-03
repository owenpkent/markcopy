// The custom editors, in a real VS Code.
//
// A custom editor is contributed entirely through package.json: a viewType, a
// filename selector, and a priority. None of that is reachable from a unit test,
// and getting it wrong fails silently in the worst way. A selector that does not
// match leaves a workbook opening as binary junk in the text editor, which is
// exactly what someone installs this to avoid, and every test outside VS Code
// still passes.
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

const XLSX_VIEW = 'markcopy.xlsxPreview';
const PPTX_VIEW = 'markcopy.pptxPreview';
const DOCX_VIEW = 'markcopy.docxPreview';
const PDF_VIEW = 'markcopy.pdfPreview';
const STL_VIEW = 'markcopy.stlPreview';
const VIDEO_VIEW = 'markcopy.videoPreview';
const GIF_VIEW = 'markcopy.gifPreview';
const IMAGE_VIEW = 'markcopy.imagePreview';
const MARKDOWN_VIEW = 'markcopy.markdownPreview';
const CSV_VIEW = 'markcopy.csvPreview';
const TEX_VIEW = 'markcopy.texPreview';
const EXE_VIEW = 'markcopy.exePreview';
const BLEND_VIEW = 'markcopy.blendPreview';
const PACKAGE_VIEW = 'markcopy.packagePreview';

/**
 * Poll `probe` until it returns something, or give up.
 *
 * `vscode.open` resolves before the tab is necessarily in `tabGroups`. Waiting
 * on the condition rather than on a stopwatch is what keeps a loaded CI runner
 * from failing a test that is only ever about a filename selector.
 */
async function waitFor<T>(probe: () => T | undefined, timeoutMs = 5000): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() >= deadline) {
      return undefined;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** A copy of a repo fixture in a temp dir, so a test never edits the original. */
function fixture(name: string): vscode.Uri {
  // Compiled to out/, so the repo root is one level up.
  const source = path.resolve(__dirname, '..', name);
  const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-')), name);
  fs.copyFileSync(source, target);
  return vscode.Uri.file(target);
}

/** The viewTypes of every custom-editor tab currently open. */
function customTabs(): { viewType: string; uri: string }[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .map((tab) => tab.input)
    .filter((input): input is vscode.TabInputCustom => input instanceof vscode.TabInputCustom)
    .map((input) => ({ viewType: input.viewType, uri: input.uri.toString() }));
}

/** The uris of every plain text-editor tab currently open. */
function textTabs(): string[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .map((tab) => tab.input)
    .filter((input): input is vscode.TabInputText => input instanceof vscode.TabInputText)
    .map((input) => input.uri.toString());
}

type EditorKind = 'text' | 'custom';

function isEditorOn(input: unknown, uri: vscode.Uri, kind: EditorKind): boolean {
  const wanted = kind === 'text' ? vscode.TabInputText : vscode.TabInputCustom;
  return input instanceof wanted && input.uri.toString() === uri.toString();
}

/** The group holding a text or custom editor on `uri`, if one is open. */
function groupOf(uri: vscode.Uri, kind: EditorKind): vscode.TabGroup | undefined {
  return vscode.window.tabGroups.all.find((group) =>
    group.tabs.some((tab) => isEditorOn(tab.input, uri, kind)),
  );
}

/** Every text or custom editor open on `uri`, labelled, for assertion messages. */
function tabsFor(uri: vscode.Uri): string[] {
  return vscode.window.tabGroups.all.flatMap((group) =>
    group.tabs
      .filter((tab) => isEditorOn(tab.input, uri, 'text') || isEditorOn(tab.input, uri, 'custom'))
      .map(
        (tab) =>
          `${isEditorOn(tab.input, uri, 'text') ? 'text' : 'custom'}:${tab.label}@${group.viewColumn}`,
      ),
  );
}

async function closeEverything(): Promise<void> {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
}

/**
 * Run `body` with `markcopy.autoPreview` off, then put the setting back.
 *
 * Auto-preview swaps a Markdown or CSV tab to the preview a moment after it is
 * focused, which would otherwise decide the outcome of tests that are about
 * something else: what the *file association* resolves to, and what the two
 * title-bar buttons do when clicked. Without this those tests pass or fail on
 * whether the assertion beat the swap.
 */
async function withoutAutoPreview(body: () => Promise<void>): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('markcopy');
  await cfg.update('autoPreview', false, vscode.ConfigurationTarget.Global);
  try {
    await body();
  } finally {
    await cfg.update('autoPreview', undefined, vscode.ConfigurationTarget.Global);
  }
}

suite('MarkCopy custom editors', () => {
  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension('OwenPKent.markcopy');
    assert.ok(ext, 'extension not found');
    await ext.activate();
  });

  teardown(closeEverything);

  test('a workbook opens in the sheet preview, not in the text editor', async () => {
    const uri = fixture('sample.xlsx');
    // No viewType given: this is the association a double-click in the Explorer
    // follows, which is what the manifest's `"priority": "default"` buys.
    await vscode.commands.executeCommand('vscode.open', uri);

    const open = customTabs();
    assert.ok(
      open.some((tab) => tab.viewType === XLSX_VIEW && tab.uri === uri.toString()),
      `expected a ${XLSX_VIEW} tab, saw: ${JSON.stringify(open)}`,
    );
  });

  test('a PDF opens in the PDF viewer', async () => {
    // sample.pdf is generated rather than committed (docs/TESTING.md:24), so an
    // empty stand-in stands in: what is under test is the filename selector, and
    // a viewer that fails to parse still owns the tab.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const uri = vscode.Uri.file(path.join(dir, 'blank.pdf'));
    fs.writeFileSync(uri.fsPath, '%PDF-1.4\n');

    await vscode.commands.executeCommand('vscode.open', uri);

    const open = customTabs();
    assert.ok(
      open.some((tab) => tab.viewType === PDF_VIEW && tab.uri === uri.toString()),
      `expected a ${PDF_VIEW} tab, saw: ${JSON.stringify(open)}`,
    );
  });

  test('.xlsm opens in the sheet preview too', async () => {
    // A macro-enabled workbook is the same OOXML package. It is a second entry
    // in the manifest's selector list, and a selector list is easy to shorten by
    // accident.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const uri = vscode.Uri.file(path.join(dir, 'macros.xlsm'));
    fs.copyFileSync(path.resolve(__dirname, '..', 'sample.xlsx'), uri.fsPath);

    await vscode.commands.executeCommand('vscode.open', uri);

    assert.ok(
      customTabs().some((tab) => tab.viewType === XLSX_VIEW),
      `expected a ${XLSX_VIEW} tab for .xlsm, saw: ${JSON.stringify(customTabs())}`,
    );
  });

  test('an uppercase extension still opens in the sheet preview', async () => {
    // package.json's selector matching is the same globbing as
    // files.associations, which does not fold case: on a case-sensitive
    // filesystem (Linux, notably) *.xlsx alone would leave a workbook saved
    // as Book1.XLSX opening as binary junk. Pinned here rather than trusted
    // to stay wired up, the same way .xlsm is above.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const uri = vscode.Uri.file(path.join(dir, 'Book1.XLSX'));
    fs.copyFileSync(path.resolve(__dirname, '..', 'sample.xlsx'), uri.fsPath);

    await vscode.commands.executeCommand('vscode.open', uri);

    assert.ok(
      customTabs().some((tab) => tab.viewType === XLSX_VIEW && tab.uri === uri.toString()),
      `expected a ${XLSX_VIEW} tab for Book1.XLSX, saw: ${JSON.stringify(customTabs())}`,
    );
  });

  test('.pptm and its uppercase form both open in the slide preview', async () => {
    // Mirrors the .xlsx/.XLSX case above for the pptx selector's second
    // extension, which package.json previously left with no uppercase entry
    // at all: a Deck.PPTM would have opened as binary junk on a
    // case-sensitive filesystem while Deck.PPTX quietly worked.
    //
    // The two files need different names, not just different case: on a
    // case-insensitive filesystem (Windows, macOS by default) deck.pptm and
    // Deck.PPTM are one file, so the second open only focused the first tab.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const lower = vscode.Uri.file(path.join(dir, 'deck.pptm'));
    const upper = vscode.Uri.file(path.join(dir, 'Slides.PPTM'));
    fs.copyFileSync(path.resolve(__dirname, '..', 'sample.pptx'), lower.fsPath);
    fs.copyFileSync(path.resolve(__dirname, '..', 'sample.pptx'), upper.fsPath);

    await vscode.commands.executeCommand('vscode.open', lower);
    assert.ok(
      customTabs().some((tab) => tab.viewType === PPTX_VIEW && tab.uri === lower.toString()),
      `expected a ${PPTX_VIEW} tab for deck.pptm, saw: ${JSON.stringify(customTabs())}`,
    );

    await vscode.commands.executeCommand('vscode.open', upper);
    assert.ok(
      customTabs().some((tab) => tab.viewType === PPTX_VIEW && tab.uri === upper.toString()),
      `expected a ${PPTX_VIEW} tab for Slides.PPTM, saw: ${JSON.stringify(customTabs())}`,
    );
  });

  test('a Word document opens in the document preview, not in the text editor', async () => {
    const uri = fixture('sample.docx');
    // No viewType given: the association a double-click in the Explorer follows,
    // which is what the manifest's `"priority": "default"` buys.
    await vscode.commands.executeCommand('vscode.open', uri);

    const tab = await waitFor(() =>
      customTabs().find((candidate) => candidate.uri === uri.toString()),
    );
    assert.ok(
      tab,
      `expected a custom-editor tab for sample.docx, saw: ${JSON.stringify(customTabs())}`,
    );
    assert.strictEqual(tab.viewType, DOCX_VIEW, 'sample.docx opened in some other custom editor');
  });

  test('.docm and the uppercase forms both open in the document preview', async () => {
    // The same package under a second extension, and the case-sensitive
    // filesystem case package.json's selector list has to spell out. The two
    // files need different names: on a case-insensitive filesystem report.docm
    // and Report.DOCM are one file.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const lower = vscode.Uri.file(path.join(dir, 'macros.docm'));
    const upper = vscode.Uri.file(path.join(dir, 'Report.DOCX'));
    fs.copyFileSync(path.resolve(__dirname, '..', 'sample.docx'), lower.fsPath);
    fs.copyFileSync(path.resolve(__dirname, '..', 'sample.docx'), upper.fsPath);

    await vscode.commands.executeCommand('vscode.open', lower);
    assert.ok(
      customTabs().some((tab) => tab.viewType === DOCX_VIEW && tab.uri === lower.toString()),
      `expected a ${DOCX_VIEW} tab for macros.docm, saw: ${JSON.stringify(customTabs())}`,
    );

    await vscode.commands.executeCommand('vscode.open', upper);
    assert.ok(
      customTabs().some((tab) => tab.viewType === DOCX_VIEW && tab.uri === upper.toString()),
      `expected a ${DOCX_VIEW} tab for Report.DOCX, saw: ${JSON.stringify(customTabs())}`,
    );
  });

  test('.exe and .DLL files open in the executable preview, not as binary', async () => {
    // Two files with different base names, for the reason the .docm test gives.
    // "MZ" plus padding is enough: the editor claims the tab on the filename and
    // reports a file it cannot read as a notice in the panel. Nothing here is a
    // real program, and nothing is checked into the repo.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const lower = vscode.Uri.file(path.join(dir, 'tool.exe'));
    const upper = vscode.Uri.file(path.join(dir, 'Library.DLL'));
    fs.writeFileSync(lower.fsPath, Buffer.concat([Buffer.from('MZ'), Buffer.alloc(126)]));
    fs.writeFileSync(upper.fsPath, Buffer.concat([Buffer.from('MZ'), Buffer.alloc(126)]));

    await vscode.commands.executeCommand('vscode.open', lower);
    const first = await waitFor(() => customTabs().find((tab) => tab.uri === lower.toString()));
    assert.ok(
      first,
      `expected a custom-editor tab for tool.exe, saw: ${JSON.stringify(customTabs())}`,
    );
    assert.strictEqual(first.viewType, EXE_VIEW, 'tool.exe opened in some other editor');

    await vscode.commands.executeCommand('vscode.open', upper);
    const second = await waitFor(() => customTabs().find((tab) => tab.uri === upper.toString()));
    assert.ok(
      second,
      `expected a custom-editor tab for Library.DLL, saw: ${JSON.stringify(customTabs())}`,
    );
    assert.strictEqual(second.viewType, EXE_VIEW, 'Library.DLL opened in some other editor');
  });

  test('.blend and .BLEND files open in the Blender file preview, not as binary', async () => {
    // Two files with different base names, for the reason the .docm test gives.
    // The magic and padding is enough: the editor claims the tab on the filename
    // and reports a file it cannot read as a notice in the panel.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const lower = vscode.Uri.file(path.join(dir, 'scene.blend'));
    const upper = vscode.Uri.file(path.join(dir, 'Model.BLEND'));
    const bytes = Buffer.concat([Buffer.from('BLENDER-v405'), Buffer.alloc(116)]);
    fs.writeFileSync(lower.fsPath, bytes);
    fs.writeFileSync(upper.fsPath, bytes);

    await vscode.commands.executeCommand('vscode.open', lower);
    const first = await waitFor(() => customTabs().find((tab) => tab.uri === lower.toString()));
    assert.ok(
      first,
      `expected a custom-editor tab for scene.blend, saw: ${JSON.stringify(customTabs())}`,
    );
    assert.strictEqual(first.viewType, BLEND_VIEW, 'scene.blend opened in some other editor');

    await vscode.commands.executeCommand('vscode.open', upper);
    const second = await waitFor(() => customTabs().find((tab) => tab.uri === upper.toString()));
    assert.ok(
      second,
      `expected a custom-editor tab for Model.BLEND, saw: ${JSON.stringify(customTabs())}`,
    );
    assert.strictEqual(second.viewType, BLEND_VIEW, 'Model.BLEND opened in some other editor');
  });

  test('.deb, .MSI and .so.1 files open in the package preview, not as binary', async () => {
    // A few arbitrary bytes each: the editor claims the tab on the filename and
    // reports a file it cannot read as a notice in the panel, as the executable
    // test above relies on. Nothing here is a real package, and nothing is
    // checked into the repo. `libdemo.so.1` is the versioned shared-object name
    // that only the `*.so.*` pattern matches.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    for (const name of ['tool.deb', 'Setup.MSI', 'libdemo.so.1']) {
      const uri = vscode.Uri.file(path.join(dir, name));
      fs.writeFileSync(uri.fsPath, Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]));

      await vscode.commands.executeCommand('vscode.open', uri);
      const tab = await waitFor(() => customTabs().find((t) => t.uri === uri.toString()));
      assert.ok(
        tab,
        `expected a custom-editor tab for ${name}, saw: ${JSON.stringify(customTabs())}`,
      );
      assert.strictEqual(tab.viewType, PACKAGE_VIEW, `${name} opened in some other editor`);
    }
  });

  test('a file that is not a document still opens rather than failing to load', async () => {
    // The reader reports a broken file as a notice in the panel. Throwing while
    // resolving would leave VS Code's own "cannot open" error in its place.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const uri = vscode.Uri.file(path.join(dir, 'notreally.docx'));
    fs.writeFileSync(uri.fsPath, 'this is plain text\n');

    await vscode.commands.executeCommand('vscode.open', uri);

    assert.ok(
      customTabs().some((tab) => tab.viewType === DOCX_VIEW && tab.uri === uri.toString()),
      'expected the document preview to claim the tab and report the problem itself',
    );
  });

  test('a file that is not a workbook still opens rather than failing to load', async () => {
    // docs/TESTING.md:90. The editor has to claim the tab and say what went
    // wrong; throwing during resolve leaves VS Code showing its own "cannot open"
    // error instead, and the reader never learns the file is not really a .xlsx.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const uri = vscode.Uri.file(path.join(dir, 'notreally.xlsx'));
    fs.writeFileSync(uri.fsPath, 'this is plain text\n');

    await vscode.commands.executeCommand('vscode.open', uri);

    assert.ok(
      customTabs().some((tab) => tab.viewType === XLSX_VIEW && tab.uri === uri.toString()),
      'expected the sheet preview to claim the tab and report the problem itself',
    );
  });

  test('a .stl file opens in the STL preview rather than as binary', async () => {
    // A one-triangle binary STL: 80-byte header, uint32 LE count, then 50 bytes
    // per triangle. Zeroed floats make a degenerate triangle, which is fine here
    // (the assertion is about which editor claimed the file, not the geometry).
    const stl = Buffer.alloc(84 + 50);
    stl.writeUInt32LE(1, 80);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const uri = vscode.Uri.file(path.join(dir, 'cube.stl'));
    fs.writeFileSync(uri.fsPath, stl);

    await vscode.commands.executeCommand('vscode.open', uri);

    const tab = await waitFor(() =>
      customTabs().find((candidate) => candidate.uri === uri.toString()),
    );
    assert.ok(
      tab,
      `expected a custom-editor tab for cube.stl, saw: ${JSON.stringify(customTabs())}`,
    );
    assert.strictEqual(tab.viewType, STL_VIEW, 'cube.stl opened in some other custom editor');
  });

  test('a .3mf file opens in the same 3D preview as STL', async () => {
    // Only the claim is under test, so the bytes need not be a real package:
    // the viewer reports an unreadable one in its own panel.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const uri = vscode.Uri.file(path.join(dir, 'part.3mf'));
    fs.writeFileSync(uri.fsPath, Buffer.from('PK\u0003\u0004'));

    await vscode.commands.executeCommand('vscode.open', uri);

    const tab = await waitFor(() =>
      customTabs().find((candidate) => candidate.uri === uri.toString()),
    );
    assert.ok(
      tab,
      `expected a custom-editor tab for part.3mf, saw: ${JSON.stringify(customTabs())}`,
    );
    assert.strictEqual(tab.viewType, STL_VIEW, 'part.3mf opened in some other custom editor');
  });

  test('.glb, .step, .stp, .gcode, .gco and .obj files open in the same 3D preview as STL', async () => {
    // Only the claim is under test, so the bytes need not be a real model: the
    // viewer reports an unreadable one in its own panel.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    for (const name of [
      'part.glb',
      'part.step',
      'PART.STP',
      'part.gcode',
      'PART.GCO',
      'part.obj',
      'PART.OBJ',
    ]) {
      const uri = vscode.Uri.file(path.join(dir, name));
      fs.writeFileSync(uri.fsPath, Buffer.from('ISO-10303-21;'));

      await vscode.commands.executeCommand('vscode.open', uri);

      const tab = await waitFor(() =>
        customTabs().find((candidate) => candidate.uri === uri.toString()),
      );
      assert.ok(
        tab,
        `expected a custom-editor tab for ${name}, saw: ${JSON.stringify(customTabs())}`,
      );
      assert.strictEqual(tab.viewType, STL_VIEW, `${name} opened in some other custom editor`);
    }
  });

  test('a .mov file opens in the video preview rather than as binary', async () => {
    // sample.mov is a real two-second H.264 clip, so this also proves the file
    // survives the round trip through a resource root outside the workspace.
    const uri = fixture('sample.mov');

    await vscode.commands.executeCommand('vscode.open', uri);

    const tab = await waitFor(() =>
      customTabs().find((candidate) => candidate.uri === uri.toString()),
    );
    assert.ok(
      tab,
      `expected a custom-editor tab for sample.mov, saw: ${JSON.stringify(customTabs())}`,
    );
    assert.strictEqual(tab.viewType, VIDEO_VIEW, 'sample.mov opened in some other custom editor');
  });

  test('.mp4 opens in the video preview, ahead of the built-in one', async () => {
    // VS Code ships its own video preview for *.{mp4,webm} at priority
    // "builtin", which "default" outranks. If MarkCopy's entry were ever
    // downgraded, this file would silently open in the built-in player instead
    // and every other test here would still pass.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const uri = vscode.Uri.file(path.join(dir, 'clip.mp4'));
    fs.copyFileSync(path.resolve(__dirname, '..', 'sample.mov'), uri.fsPath);

    await vscode.commands.executeCommand('vscode.open', uri);

    const tab = await waitFor(() =>
      customTabs().find((candidate) => candidate.uri === uri.toString()),
    );
    assert.strictEqual(tab?.viewType, VIDEO_VIEW, 'clip.mp4 did not open in the MarkCopy player');
  });

  test('.gif and .GIF open in the GIF preview, ahead of the built-in one', async () => {
    // VS Code's built-in image preview claims *.gif at priority "builtin", which
    // MarkCopy's "default" outranks. Distinct base names, since a case-insensitive file system would make anim.gif and ANIM.GIF one file. The fixture is the smallest valid GIF: one
    // 1x1 frame, so this proves the registration (both cases), not the viewer.
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    for (const name of ['anim.gif', 'LOUD.GIF']) {
      const uri = vscode.Uri.file(path.join(dir, name));
      fs.writeFileSync(uri.fsPath, gif);

      await vscode.commands.executeCommand('vscode.open', uri);

      const tab = await waitFor(() =>
        customTabs().find((candidate) => candidate.uri === uri.toString()),
      );
      assert.strictEqual(
        tab?.viewType,
        GIF_VIEW,
        `${name} did not open in the MarkCopy GIF preview`,
      );
    }
  });

  test('.png, .PNG, .svg and .SVG open in the image preview, ahead of the built-in one', async () => {
    // The built-in image preview claims *.png at "builtin" and an SVG opens in the
    // text editor, so "default" outranks both. Distinct base names, for the same
    // case-insensitive file system reason as the GIF test. A 1x1 PNG and a tiny
    // SVG: this proves the registration, not the viewer.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>',
    );
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const files: Array<[string, Buffer]> = [
      ['pixel.png', png],
      ['LOUD.PNG', png],
      ['icon.svg', svg],
      ['LOGO.SVG', svg],
    ];
    for (const [name, bytes] of files) {
      const uri = vscode.Uri.file(path.join(dir, name));
      fs.writeFileSync(uri.fsPath, bytes);

      await vscode.commands.executeCommand('vscode.open', uri);

      const tab = await waitFor(() =>
        customTabs().find((candidate) => candidate.uri === uri.toString()),
      );
      assert.strictEqual(
        tab?.viewType,
        IMAGE_VIEW,
        `${name} did not open in the MarkCopy image preview`,
      );
    }
  });

  test('Back or Next onto an image open in another group leaves that group alone', async () => {
    // The image viewer's Back and Next open the neighbour with vscode.openWith in
    // the panel's own column. With one editor per document, VS Code would move an
    // existing tab on that file out of the other group, breaking a side-by-side
    // layout; the image provider allows several, so it opens a second one.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    const a = vscode.Uri.file(path.join(dir, 'a.png'));
    const b = vscode.Uri.file(path.join(dir, 'b.png'));
    fs.writeFileSync(a.fsPath, png);
    fs.writeFileSync(b.fsPath, png);

    await vscode.commands.executeCommand('vscode.openWith', b, IMAGE_VIEW, {
      viewColumn: vscode.ViewColumn.Two,
    });
    await vscode.commands.executeCommand('vscode.openWith', a, IMAGE_VIEW, {
      viewColumn: vscode.ViewColumn.One,
    });
    await vscode.commands.executeCommand('vscode.openWith', b, IMAGE_VIEW, {
      viewColumn: vscode.ViewColumn.One,
    });

    const columnsOfB = () =>
      vscode.window.tabGroups.all
        .filter((group) => group.tabs.some((tab) => isEditorOn(tab.input, b, 'custom')))
        .map((group) => group.viewColumn)
        .sort();
    const both = await waitFor(() => (columnsOfB().length === 2 ? columnsOfB() : undefined));
    assert.deepStrictEqual(
      both,
      [vscode.ViewColumn.One, vscode.ViewColumn.Two],
      `b.png should be open in both groups, got ${tabsFor(b).join(', ')}`,
    );
  });

  test('containers VS Code cannot open (.mkv, .webm, .AVI) open in the video preview', async () => {
    // Measured: VS Code's own player refuses everything outside the MP4 family,
    // WebM included. The bytes are an MP4 renamed, which is enough here: this
    // proves the registration, not the player.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markcopy-'));
    for (const name of ['clip.mkv', 'clip.webm', 'CLIP.AVI']) {
      const uri = vscode.Uri.file(path.join(dir, name));
      fs.copyFileSync(path.resolve(__dirname, '..', 'sample.mov'), uri.fsPath);

      await vscode.commands.executeCommand('vscode.open', uri);

      const tab = await waitFor(() =>
        customTabs().find((candidate) => candidate.uri === uri.toString()),
      );
      assert.strictEqual(tab?.viewType, VIDEO_VIEW, `${name} did not open in the MarkCopy player`);
    }
  });

  test('a Markdown file opens as a MarkCopy tab when asked, and only when asked', async () => {
    const uri = fixture('sample.md');

    // "priority": "option" is the whole point of this pair: the editor picker
    // offers MarkCopy, and until someone picks it (or sets it as the default for
    // *.md), the association a plain open resolves to is still the text editor.
    // This was briefly `default`, and the reason it went back is worth pinning: a
    // .md is a file people edit all day, and taking over every one of them on an
    // extension update is not a thing to do quietly. Auto-preview is off here
    // because it swaps the tab afterwards by an entirely different route, and
    // with it on this test would be racing that swap rather than reading the
    // manifest.
    await withoutAutoPreview(async () => {
      await vscode.commands.executeCommand('vscode.open', uri);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.ok(
        !customTabs().some((tab) => tab.uri === uri.toString()),
        `a plain open of sample.md should stay in the text editor, saw: ${JSON.stringify(customTabs())}`,
      );

      await closeEverything();
      await vscode.commands.executeCommand('vscode.openWith', uri, MARKDOWN_VIEW);

      const tab = await waitFor(() =>
        customTabs().find((candidate) => candidate.uri === uri.toString()),
      );
      assert.strictEqual(tab?.viewType, MARKDOWN_VIEW, 'sample.md did not open in the preview');
    });
  });

  test('Show Source swaps the preview for the text, in the same tab', async () => {
    const uri = fixture('sample.md');
    await vscode.commands.executeCommand('vscode.openWith', uri, MARKDOWN_VIEW);
    await waitFor(() => customTabs().find((candidate) => candidate.uri === uri.toString()));

    // Counted before and after rather than asserted as 1, so a stray group left
    // over from an earlier test fails this for the right reason or not at all.
    const groups = vscode.window.tabGroups.all.length;
    await vscode.commands.executeCommand('markcopy.openSource', uri);

    assert.ok(
      await waitFor(() => (textTabs().includes(uri.toString()) ? true : undefined)),
      'markcopy.openSource did not open the source',
    );
    assert.strictEqual(
      vscode.window.tabGroups.all.length,
      groups,
      'markcopy.openSource opened a new group instead of the one the preview was in',
    );
    // VS Code keeps one editor per resource per group, so the text takes the
    // preview's tab rather than landing beside it. That is the behaviour the
    // button is documented on, so it is pinned here: two tabs for one file would
    // be a different feature and a worse one.
    assert.ok(
      !customTabs().some((candidate) => candidate.uri === uri.toString()),
      `the source should take over the preview's tab, saw: ${JSON.stringify(customTabs())}`,
    );
  });

  test('Show Source and Show Preview toggle one tab, not two', async () => {
    const uri = fixture('sample.md');
    // The round trip the two buttons are for, driven by hand with auto-preview
    // out of the way: text, preview, source, preview. Each step has to land in
    // the tab the last one was in, or the pair is not a toggle, just two ways to
    // litter a group with editors on the same file.
    await withoutAutoPreview(async () => {
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc);
      const opened = await waitFor(() => groupOf(uri, 'text'));
      assert.ok(opened, 'sample.md did not open in the text editor');
      const column = opened.viewColumn;

      await vscode.commands.executeCommand('markcopy.openRendered', uri);
      assert.ok(
        await waitFor(() => groupOf(uri, 'custom')),
        'markcopy.openRendered did not open the preview',
      );

      await vscode.commands.executeCommand('markcopy.openSource', uri);
      assert.ok(
        await waitFor(() => groupOf(uri, 'text')),
        'markcopy.openSource did not open the source',
      );

      await vscode.commands.executeCommand('markcopy.openRendered', uri);
      const back = await waitFor(() => groupOf(uri, 'custom'));
      assert.ok(back, 'markcopy.openRendered did not reopen the preview');
      assert.strictEqual(
        back.viewColumn,
        column,
        'the preview came back in a different group from the source it replaced',
      );
      assert.strictEqual(
        tabsFor(uri).length,
        1,
        `one editor for the file, not a pile of them, saw: ${JSON.stringify(tabsFor(uri))}`,
      );
    });
  });

  test('a CSV file opens as a MarkCopy tab when asked', async () => {
    const uri = fixture('sample.csv');

    await vscode.commands.executeCommand('vscode.openWith', uri, CSV_VIEW);

    const tab = await waitFor(() =>
      customTabs().find((candidate) => candidate.uri === uri.toString()),
    );
    assert.strictEqual(tab?.viewType, CSV_VIEW, 'sample.csv did not open in the preview');
  });

  test('opening a .tex leaves the source in the text editor and previews beside it', async () => {
    const uri = fixture('sample.tex');

    // Two things at once, and they pull in opposite directions. "option"
    // priority means the file itself must still land in the text editor, since a
    // .tex is a file people spend all day editing and stealing that would be
    // worse than having no preview at all. Auto-preview then opens the preview
    // as a SECOND tab beside it, the same bargain Markdown and CSV get. Being
    // the one MarkCopy format that opened to nothing is what made this look
    // broken in the first place, so it is worth pinning here rather than
    // trusting it to stay wired up.
    await vscode.commands.executeCommand('vscode.open', uri);

    const textTab = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .find(
        (tab) =>
          tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString(),
      );
    assert.ok(textTab, 'sample.tex should still open in a plain text editor');

    const preview = await waitFor(() =>
      customTabs().find((candidate) => candidate.uri === uri.toString()),
    );
    assert.strictEqual(preview?.viewType, TEX_VIEW, 'no LaTeX preview opened beside the source');
  });

  test('a burst of preview requests still opens exactly one panel', async () => {
    // The shape that actually broke: opening a folder restores its editors and
    // churns the active editor several times in a row, with no await between
    // passes. `vscode.openWith` is asynchronous, so every pass in that burst saw
    // "no panel yet" and started another open, and the window ended up carrying
    // a stack of pdf.js webviews for one document. Firing without awaiting is
    // the whole point of this test; awaiting between calls hides the bug.
    const uri = fixture('sample.tex');
    await vscode.workspace.openTextDocument(uri);

    for (let i = 0; i < 8; i++) {
      void vscode.commands.executeCommand('markcopy.openPreview', uri);
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));

    const previews = customTabs().filter(
      (tab) => tab.uri === uri.toString() && tab.viewType === TEX_VIEW,
    );
    assert.strictEqual(
      previews.length,
      1,
      `a burst should collapse to one preview, saw ${previews.length}`,
    );
  });

  test('focusing a .tex over and over does not pile up preview panels', async () => {
    // The regression this exists for: auto-preview runs on every active-editor
    // change, and vscode.openWith targets ViewColumn.Beside, which is relative
    // to whatever is focused. Once focus is inside the preview's own group,
    // Beside means a new group, so each pass built ANOTHER panel. Every one of
    // them is a pdf.js webview with its own compile session, and they piled up
    // until the extension host fell over.
    const uri = fixture('sample.tex');
    const doc = await vscode.workspace.openTextDocument(uri);

    for (let pass = 0; pass < 5; pass++) {
      // Bounce focus between the source and the preview's group, which is the
      // shape that used to multiply panels.
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
      await waitFor(() => customTabs().find((c) => c.uri === uri.toString()));
      await vscode.commands.executeCommand('workbench.action.focusNextGroup');
    }
    await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
    await new Promise((resolve) => setTimeout(resolve, 300));

    const previews = customTabs().filter(
      (tab) => tab.uri === uri.toString() && tab.viewType === TEX_VIEW,
    );
    assert.strictEqual(
      previews.length,
      1,
      `expected exactly one LaTeX preview, saw ${previews.length}: ${JSON.stringify(customTabs())}`,
    );
  });

  test('a LaTeX file opens as a MarkCopy tab when asked for directly', async () => {
    const uri = fixture('sample.tex');

    await vscode.commands.executeCommand('vscode.openWith', uri, TEX_VIEW);

    const tab = await waitFor(() =>
      customTabs().find((candidate) => candidate.uri === uri.toString()),
    );
    assert.strictEqual(tab?.viewType, TEX_VIEW, 'sample.tex did not open in the preview');
  });

  test('the LaTeX preview has its own compile settings', () => {
    // As with the sheet limits below: read through the real configuration, since
    // a contributed key that does not match the key the code reads keeps
    // returning the hardcoded default and the setting silently does nothing.
    const cfg = vscode.workspace.getConfiguration('markcopy');
    assert.strictEqual(cfg.get('tex.compile'), 'ask');
    assert.strictEqual(cfg.get('allowRemoteImages'), false);
    assert.strictEqual(cfg.get('tex.engine'), 'auto');
    assert.strictEqual(cfg.get('tex.recompileOnSave'), true);
    assert.strictEqual(cfg.get('tex.rootFile'), '');
  });

  test('the video preview has its own playback settings', () => {
    const cfg = vscode.workspace.getConfiguration('markcopy');
    assert.strictEqual(cfg.get('video.autoplay'), false);
    assert.strictEqual(cfg.get('video.loop'), false);
  });

  test('the sheet preview has its own row and column limits', () => {
    // Read through the real configuration rather than the source: a contributed
    // key that does not match the key the code reads keeps returning the
    // hardcoded default, and the setting silently does nothing.
    const cfg = vscode.workspace.getConfiguration('markcopy');
    assert.strictEqual(cfg.get('xlsx.maxRows'), 5000);
    assert.strictEqual(cfg.get('xlsx.maxColumns'), 200);
  });
});
