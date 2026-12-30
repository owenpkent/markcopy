# Contributing

Thanks for helping improve MarkCopy. This guide covers the local setup, the build, debugging, and the release flow.

Repository guidance for coding agents is in [AGENTS.md](../AGENTS.md).

MarkCopy is licensed under [Apache-2.0](../LICENSE). Contributions are licensed under Apache-2.0 by default, subject to its section 5: you can state other terms when you submit, and a separate agreement with the maintainer still applies.

## Prerequisites

- Node.js 22 or newer (matches the version CI builds and tests on, and the floor for the `vsce` and `ovsx` packaging tools).
- VS Code 1.90 or newer (matches `engines.vscode`).

## Setup

```bash
npm ci
```

Use `npm install` when intentionally refreshing the lockfile after changing dependencies.

## Build

```bash
npm run compile     # type-check, then build all bundles
npm run watch       # rebuild the extension host and webviews on change
```

`compile` runs four steps:

1. `check-types` (`tsc --noEmit`) type-checks the whole tree without emitting.
2. `build:ext` (`esbuild.js`) bundles the Node extension to `dist/extension.js` and the file-information worker (`src/fileInfoWorker.ts`) to `dist/fileInfoWorker.js`.
3. `build:web` (`esbuild.web.js`) bundles the webview to `media/webview.js`, plus `media/pdf.js` and `media/pdf.worker.js` for the PDF preview and `media/stl.js` (Three.js bundled in) for the STL preview, `media/video.js` for the video player, `media/gif.js` for the GIF viewer, `media/image.js` for the image viewer, and `media/audio.js` for the audio player.
4. `notices` (`scripts/third-party-notices.js`) writes `THIRD-PARTY-NOTICES.txt` at the repository root: the license and notice files of every package the two builds read a file from, taken from esbuild's metafiles. The file is not committed; it ships in the VSIX. A package with no license text (no license file, a blank one, or only a notice) fails this step until its license text is saved as `scripts/third-party-licenses/<name>.txt`, with a line saying where the text came from.

See [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) for why there are separate bundles.

## Lint and format

```bash
npm run lint          # eslint (flat config, typescript-eslint)
npm run lint:fix      # eslint --fix
npm run format        # prettier --write .
npm run format:check  # prettier --check . (what CI runs)
```

A separate nightly workflow fuzzes the file parsers, link handling, sanitized Markdown output and the webview message parsers (`npm run fuzz -- <target> [seconds]`; the nightly list is the matrix in `.github/workflows/fuzz.yml`, and the targets are described in [TESTING](../docs/TESTING.md#fuzzing)).

CI runs two jobs on every pull request and every push to `main`: a build job (`lint`, `format:check`, type-check, unit tests, build, package) and an integration-test job (VS Code under xvfb). Run `npm run format` before committing so `format:check` stays green. A separate CodeQL workflow analyses the sources with the `security-extended` suite on main, pull requests and weekly; its findings appear under the repository's Security tab.

Optional local secret scanning (matches folio): `pip install pre-commit && pre-commit install` wires gitleaks and Action SHA-pinning into your git hooks (see `.pre-commit-config.yaml`).

`npm run screenshot` regenerates the README and user guide images into `docs/media/` (the context menu, the rendered Markdown/math/diagram shot, the green terminal palette, the CSV grid in light and dark, the Word preview, Edit mode in light and dark, and the PDF viewer) by rendering the real preview bundles with `media/preview.css` in headless Chrome or Edge (see `scripts/make-screenshot.js`). Because it drives the real bundles, it doubles as a way to eyeball a layout change that unit tests cannot see.

## Tests

### Unit tests (vitest)

```bash
npm test          # vitest run (what CI runs)
npm run test:watch
```

Vitest runs on half the CPU cores (`maxWorkers: '50%'` in `vitest.config.ts`), so a run leaves the desktop responsive; a run on every core has frozen the maintainer's machine. The suite takes a few seconds either way.

Unit tests live in `tests/` and run under vitest + jsdom. They cover the pure, host-independent logic: markdown-it rendering and source-line mapping (`src/render.ts`), CSV/TSV parsing, delimiter sniffing, grid rendering and the field spans that drive cell editing (`src/csv.ts`), the grid's column resizing and cell editing (`src/webview/csvTable.ts`, `src/webview/csvEdit.ts`), clipboard table serialization (`src/webview/table.ts`, RFC 4180), link and email-address detection (`src/webview/links.ts`), the shared context-menu engine (`src/webview/menu.ts`), what the PDF export and rich-text clipboard payload strip from the live preview DOM (`src/webview/main.ts`), HTML-to-Markdown conversion (`src/webview/markdownConvert.ts`), scroll-sync interpolation (`src/webview/scrollSync.ts`), the PDF export's browser discovery, command line, and print stylesheet (`src/pdfExport.ts`), the Word export writer (`src/docxExport.ts`, `src/docx/`), LaTeX engine discovery, the per-engine command line, and compile-log parsing (`src/texCompile.ts`, `src/texInfo.ts`), the video preview's ffmpeg discovery, probing, and transcode command line (`src/videoProxy.ts`), the GIF viewer's header parser and formatters (`src/webview/gifInfo.ts`), and the image viewer's format sniffer, header parser, and copy-text builders (`src/webview/imageInfo.ts`).

Two kinds of logic are deliberately kept in files with no `vscode` import and no DOM dependency, so they can be tested like this: geometry and mapping arithmetic (`scrollSync.ts`), and anything describing a command line or generated document (`pdfExport.ts`). When you find yourself wanting to assert on a string the extension builds, that is the signal to move its construction into such a file.

jsdom has no layout engine, so anything size-dependent is stubbed (see `tests/csvTable.test.ts` for `getBoundingClientRect`). Tests can prove the _mechanism_ that keeps the grid's geometry correct but not the pixels; check those in the Extension Development Host.

### Webview E2E (vitest)

Also run by `npm test`. `tests/e2e/` drives the preview webview the way a reader does, through `tests/webview/harness.ts`: the harness boots the real bundle (`src/webview/main.ts`) in jsdom against the host's own renderers, then a test right-clicks an element, walks the context menu, and reads what landed on the clipboard.

The point is that nothing in it reassembles the bundle's steps. A unit test can prove `tableToMarkdown` is correct while the menu row that calls it has been deleted; an E2E test cannot. Reach for this layer whenever a change is about _wiring_ rather than about a transform, and for a unit test when it is the other way round.

Three things jsdom does not supply are stood in for, and each one is a trap if you forget it exists:

- **The clipboard.** No `execCommand`, no `ClipboardEvent`. The harness stands in for both, so the bundle's own copy handler runs and the flavors it sets are readable as `h.lastClip()`.
- **Layout.** Every box measures zero, which would make scroll sync interpolate everything to line 0 and pass. `h.fakeLayout()` stacks the blocks into a synthetic page with real offsets.
- **The echo window.** The bundle mutes scroll sync for `SYNC_ECHO_MS` after moving the preview itself, then re-decides on a timer. Assert before that timer fires and you read silence as correctness; never wait at all and the deferred message leaks into the next test. `await h.settleSync()` is the fix for both.

Two values the harness copies from the host (the shell HTML from `src/previewShell.ts`, and `SYNC_ECHO_MS`) are pinned against their sources by `tests/e2e/harnessContract.e2e.test.ts`, because a harness that drifts turns every suite built on it green for the wrong reason. If you rename an element in the shell, that test is what tells you.

What stays out of reach here is whatever needs a real browser: canvas (so `Copy as PNG` and the PDF viewer), `innerText` (so the plain-text half of a rich-text copy), and any question about whether a palette is legible rather than merely applied.

### Integration tests (VS Code)

```bash
npm run test:integration   # downloads VS Code and runs the extension inside it
```

Integration tests live in `test-integration/` and run under Mocha inside a real VS Code instance (via `@vscode/test-electron`). They verify activation, command registration, configuration defaults, that the `csv` and `tsv` language ids the extension contributes are actually registered, that the preview panel opens (for both Markdown and CSV), and which editor claims a file: a `.xlsx`, `.xlsm`, `.pptx`, `.pdf`, `.stl`, `.mov`, or `.mp4` has to land in its custom editor rather than in the text editor, and a file that is not really a workbook has to open far enough to say so. That last group is worth having here specifically because it is contributed entirely through `package.json`: a selector that stops matching leaves a workbook opening as binary junk while every test outside VS Code still passes.

CI runs them on every pull request. A local run opens a second VS Code window for a minute or two, so run it on its own, not alongside other tests. On Linux and CI they need a display: `xvfb-run -a npm run test:integration`. The downloaded VS Code and compiled test output go to `.vscode-test/` and `out/` (both gitignored).

### Manual testing

The manual test plan is [docs/TESTING.md](../docs/TESTING.md): checklists for the Markdown preview, the CSV/TSV grid, the spreadsheet preview, the Word and PowerPoint previews, the executable info preview, the package info preview, the Blender file preview, the PDF viewer, the STL viewer, the audio player, the video player, video review, the GIF viewer, the image viewer, the LaTeX preview, and the paste targets outside VS Code. It is the pre-release gate (see [RELEASING.md](../docs/RELEASING.md)). Rows marked ☑ there are covered by one of the automated layers above and want a glance rather than a careful pass; what is left is the part that needs a real browser or a real eye. Its fixtures are `sample.md`, `sample.csv`, `sample.xlsx`, `sample.docx`, `sample.pptx`, `sample.tex`, `sample.stl`, and `sample.mov` (all committed), plus `sample.pdf` from `node scripts/make-sample-pdf.js` (gitignored).

## Debug

1. Run `npm run watch` (or `npm run compile` once).
2. Press **F5** in VS Code. This launches the Extension Development Host with MarkCopy loaded (the `.vscode/launch.json` config runs `npm: compile` first, and opens this repo as the dev host's workspace so the fixtures are to hand).
3. In the new window, open `sample.md` or `sample.csv`; the preview opens beside it automatically, or run **MarkCopy: Open Rich Preview to the Side**. `sample.xlsx`, `sample.docx`, `sample.pptx`, `sample.pdf` (once generated), `sample.stl`, and `sample.mov` open straight into their own custom editors.
4. Right-click around the preview to exercise the copy paths.

Changes to `package.json` contributions (languages, activation events, menus, settings) are only read when the dev host **process** starts, so close the window and press F5 again rather than reloading it.

To debug the webview itself, open **Developer: Open Webview Developer Tools** from the Command Palette in the Extension Development Host.

## Project layout

| Path                                                              | What lives here                                                                                                                                                          |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/extension.ts`                                                | Host: activation, commands, panel lifecycle, scroll sync, PDF export.                                                                                                    |
| `src/render.ts`                                                   | markdown-it setup and source-line mapping.                                                                                                                               |
| `src/pdfExport.ts`                                                | Host: Save as PDF (browser discovery, `--print-to-pdf`, export page, print CSS).                                                                                         |
| `src/webview/main.ts`                                             | Markdown webview: rendering, context-menu entry tree, clipboard, PNG, Mermaid.                                                                                           |
| `src/webview/menu.ts`                                             | Shared context-menu engine (`MenuEntry`, `MenuController`, `createMenu`) used by all seven webviews.                                                                     |
| `src/webview/scrollSync.ts`                                       | Scroll-sync interpolation (pure, unit-tested).                                                                                                                           |
| `src/pdfEditor.ts`                                                | Host: read-only custom editor for `.pdf` files.                                                                                                                          |
| `src/webview/pdf.ts`                                              | PDF webview: pdf.js rendering, page/text copy actions, and its context-menu entry tree.                                                                                  |
| `src/csv.ts`                                                      | Host: CSV/TSV parsing (RFC 4180), delimiter sniffing, grid HTML, and cell edits.                                                                                         |
| `src/webview/csvTable.ts`                                         | CSV grid: drag-to-resize columns.                                                                                                                                        |
| `src/webview/csvEdit.ts`                                          | CSV grid: cell selection, navigation, and inline editing.                                                                                                                |
| `src/webview/table.ts`                                            | CSV/TSV clipboard serialization and the Markdown-table reshaping (pure, unit-tested).                                                                                    |
| `src/previewShell.ts`                                             | Host: the HTML shell served to every webview that hosts the shared preview bundle.                                                                                       |
| `src/xlsxEditor.ts`                                               | Host: read-only custom editor for `.xlsx` / `.xlsm` files.                                                                                                               |
| `src/xlsx/`                                                       | Host: the workbook reader (workbook, styles, sheet, grid HTML). Pure, unit-tested.                                                                                       |
| `src/ooxml/`                                                      | Host: the container code shared by the xlsx, docx, and pptx code (zip, XML, rels, XHTML).                                                                                |
| `src/pptxEditor.ts`                                               | Host: read-only custom editor for `.pptx` / `.pptm` files.                                                                                                               |
| `src/pptx/`                                                       | Host: the deck reader (`read/`) and the Save as PowerPoint writer (`write/`).                                                                                            |
| `src/docxEditor.ts`, `src/docx/read/`                             | Host: read-only custom editor for `.docx` / `.docm` files, and the reader behind it.                                                                                     |
| `src/docxExport.ts`, `src/docx/`                                  | Host: Save as Word, the `.docx` writer.                                                                                                                                  |
| `src/exeEditor.ts`, `src/pe/`                                     | Host: read-only custom editor for `.exe`, `.dll` and related files, and the PE reader behind it.                                                                         |
| `src/packageEditor.ts`, `src/pkg/`                                | Host: read-only custom editor for packages and installers (`.deb`, `.rpm`, `.msi`, `.dmg`, `.pkg`, `.apk`, `.jar`, `.so`, `.dylib` and more), and one reader per format. |
| `src/blendEditor.ts`, `src/blend/`                                | Host: read-only custom editor for Blender `.blend` files, and the reader that walks the file and its struct table.                                                       |
| `src/fileInfoEditor.ts`, `src/fileInfoTask.ts`                    | Host: the scaffold the file-information previews share (confirmation page, then a read), and the task that reads one file.                                               |
| `src/isolate.ts`, `src/fileInfoWorker.ts`                         | Host: starts the worker thread (256 MB heap, 15 seconds) the files are read in, and the worker's entry, built to `dist/fileInfoWorker.js`.                               |
| `src/fileInspect.ts`, `src/binary/`                               | Host: SHA-256 and fetching a remote file, and the page-cached reader, ranged file access, text cleaning and HTML helpers the previews share.                             |
| `src/stlEditor.ts`                                                | Host: read-only custom editor for 3D models and sliced prints (`.stl`, `.3mf`, `.glb`, `.step`, `.obj`, `.gcode` and more).                                              |
| `src/webview/stl.ts`                                              | 3D webview: the Three.js scene, orbit controls, and the toolbar.                                                                                                         |
| `src/webview/stlInfo.ts`                                          | STL sniffing and the pre-allocation guards (pure, unit-tested).                                                                                                          |
| `src/imageEditor.ts`, `src/webview/image.ts`                      | Host and webview: the image viewer, with Back and Next through the folder's images.                                                                                      |
| `src/videoEditor.ts`, `src/webview/video.ts`                      | Host and webview: the video player. `src/videoProxy.ts` converts what the player cannot play, with ffmpeg.                                                               |
| `src/audioEditor.ts`, `src/webview/audio.ts`                      | Host and webview: the audio player.                                                                                                                                      |
| `src/gifEditor.ts`, `src/webview/gif.ts`                          | Host and webview: the GIF viewer.                                                                                                                                        |
| `src/texEditor.ts`, `src/texCompile.ts`                           | Host: the LaTeX preview, which compiles to a PDF and shows it in the PDF webview.                                                                                        |
| `src/imageReview.ts`, `src/review/`, `src/webview/imageReview.ts` | Image Notes, Video Notes, Audio Notes and Markdown comments: the shared `NotesSession`, the `.review.yaml` sidecar reader and writer, and the notes UI.                  |
| `src/webview/markdownConvert.ts`                                  | HTML-to-Markdown via Turndown (pure, unit-tested).                                                                                                                       |
| `tests/`                                                          | Vitest unit tests.                                                                                                                                                       |
| `tests/webview/harness.ts`                                        | Boots the real preview bundle in jsdom; the driver the E2E tests run on.                                                                                                 |
| `tests/webview/pageScripts.ts`                                    | `isolatePageScripts()`, for a test file that imports a page script per test: removes that copy's listeners and runs out its timers when the test ends.                   |
| `tests/e2e/`                                                      | Webview E2E: the menu, the copy flavors, the sheet grid, scroll sync.                                                                                                    |
| `src/messages/`                                                   | Pure parsers for webview-to-host messages and the per-surface allow-lists of writable settings (no `vscode` import).                                                     |
| `fuzz/`                                                           | Jazzer.js fuzz targets, seed corpus, and runner (`npm run fuzz`).                                                                                                        |
| `test-integration/`                                               | VS Code integration tests (Mocha + @vscode/test-electron).                                                                                                               |
| `media/preview.css`                                               | Style profiles (light/dark palette), PDF layout, menu, toast.                                                                                                            |
| `scripts/make-screenshot.js`                                      | Regenerates the README screenshots (`npm run screenshot`).                                                                                                               |
| `scripts/make-sample-pdf.js`                                      | Generates `sample.pdf`, the manual-test fixture (docs/TESTING.md).                                                                                                       |
| `docs/`                                                           | User guide, architecture, testing, releasing and design notes (see docs/README.md).                                                                                      |
| `esbuild.js`, `esbuild.web.js`                                    | The bundlers.                                                                                                                                                            |

## Coding conventions

- TypeScript, strict mode. Keep `tsc --noEmit` green.
- Match the surrounding style: the existing files favor small focused functions and section banners.
- No em dashes in any text or comment; use commas, colons, or parentheses.
- Do not bundle `vscode` (it is external and provided at runtime).
- When adding a copy action, write both `text/html` and `text/plain` where formatting matters, and add a row to [docs/COPY-MATRIX.md](../docs/COPY-MATRIX.md).

## Workflows

New or changed steps in `.github/workflows/` must:

- Pin every action by full 40-character commit SHA, with the version in a trailing comment on the same line (`# v7.0.1`), so Dependabot keeps both current.
- Declare least-privilege `permissions:` (`contents: read` by default; widen per job, not per workflow).
- Download anything only over HTTPS and verify a checksum before using it.
- Never use `pull_request_target`.

## Adding a context-menu action

1. Add a `MenuEntry` (see `src/webview/menu.ts` for the kinds: `item`, `submenu`, `label`, `divider`, `radio`, `checkbox`) in `buildMenu()` in `src/webview/main.ts` (or the equivalent in `src/webview/pdf.ts`, `stl.ts`, `video.ts`, `audio.ts`, `gif.ts` or `image.ts`), gated on the element type you detect with `target.closest(...)`. A new format for an existing element usually just adds another `item` to its `Copy as` submenu rather than a new top-level row.
2. Implement the copy in a helper (`copyText`, `copyRichText`, `copyPng`, or a new one) and call `toast()` on success.
3. Document it in the [Copy Matrix](../docs/COPY-MATRIX.md).

## Releasing

Full steps (publisher setup, both registries, verified-publisher badge) are in [RELEASING.md](../docs/RELEASING.md). In short:

```bash
npm version patch --no-git-tag-version # bump version without tagging
# move the [Unreleased] entries in CHANGELOG.md under the new version
git checkout -b release/x.y.z
git add -A && git commit -m "chore: release x.y.z"
git push -u origin release/x.y.z       # open a PR, merge it once CI is green (main is protected)
git checkout main && git pull --ff-only
git tag -a vx.y.z -m vx.y.z            # tag the merge commit
git push origin vx.y.z                 # starts .github/workflows/release.yml
```

The tag builds and attests one VSIX and attaches it to a GitHub Release. Smoke-test that file, then approve the `release` environment, and the workflow publishes it to both registries. Do not publish a local build by hand: the only manual route is the [token fallback](../docs/RELEASING.md#token-fallback-when-trusted-publishing-is-refused), and it uses the attested file.

Regenerate the icon or screenshots with `npm run icon` / `npm run screenshot` before committing if visuals changed. See [RELEASING.md](../docs/RELEASING.md) for the full two-phase walkthrough.

## Filing issues

Include your VS Code version, OS, a minimal `.md` that reproduces the problem, and which copy action and paste target were involved (for example, "Copy Table, pasting into Outlook").
