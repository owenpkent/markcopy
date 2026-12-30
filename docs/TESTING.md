# Testing MarkCopy

How MarkCopy gets verified, from the automated suites to the manual checklist that gates a release. The automated layers run for pull requests and pushes to `main` (and can be started manually); the manual checklist below is what "tested" means before publishing (see the [pre-release checklist](RELEASING.md#pre-release-checklist) in RELEASING.md).

## The four layers

| Layer                  | Runs                                                 | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit tests (vitest)    | `npm test`, CI on pull requests and pushes to `main` | Pure logic: markdown-it rendering and source-line mapping, CSV/TSV serialization (RFC 4180), HTML-to-Markdown conversion, preview helpers, scroll-sync interpolation, PDF export command line and print CSS, the Word export's OOXML writer, LaTeX engine discovery and compile-log parsing, the OOXML reader (number formats, date serials, merges, hidden rows, malformed and hostile workbooks), STL sniffing and its pre-allocation guards, the 3MF parser and its refusals (including the zip size-claim guard), the G-code reader for sliced prints, the section maths (plane cuts, line crossings, grid step, print bed parsing and fit), the section panel's pure helpers, the 3D parts tree (each reader's part ranges, name cleaning and the node and depth caps, quantity grouping, the range lookup behind picking, the geometry groups, the Markdown parts list and the multi-solid STL reader) and its panel (cascading checkboxes, isolate, show all, picking, the auto-open rule, the disabled menu entry), the compare sibling ranking, the video preview's duration, size, timecode, frame-filename and media-error formatting, the GIF header parser (frame delays, loop count, truncated and non-GIF input), the image header parser, the sidecar and session logic of Video, Image and Audio Notes and Markdown comments, the audio details and waveform helpers, the PowerPoint reader and writer, the executable, package and Blender file readers, and the spreadsheet preview's contract with the shared webview bundle. |
| Webview E2E (vitest)   | `npm test`, CI on pull requests and pushes to `main` | The preview bundle itself, booted in jsdom and driven through its own context menu: which rows the menu offers, what each copy action puts on the clipboard, the sheet grid and its tab strip, and scroll sync in both directions. See [the webview E2E layer](#the-webview-e2e-layer).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Integration (VS Code)  | `npm run test:integration`, CI                       | Activation, command registration, configuration defaults, the preview panel opening, and which editor opens representative file types, inside a real downloaded VS Code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Manual (this document) | Before every release, by a human                     | What none of the above can see: rendering fidelity, theme legibility, the PDF viewer's canvas, the STL viewer's WebGL output and orbit feel, whether a video actually plays and yields a frame, and how the clipboard flavors actually paste into Word or Gmail.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

The integration command also runs `test-integration/restricted/launch.mjs`, a second run in Restricted Mode. `@vscode/test-electron` always passes `--disable-workspace-trust`, so that script starts VS Code itself without it, in a fresh copy of `test-integration/restricted/fixture/` with a fresh user-data directory (trust enabled, `security.workspace.trust.startupPrompt` set to `never`). Its suites end in `.suite.ts` so the main run does not pick them up. `npm run test:integration:restricted` runs it alone. The LaTeX state is read through `markcopy.tex.status`, a read-only command that is registered but not contributed. Its counterpart is the `trusted-control` run in `.vscode-test.mjs`, which opens `test-integration/trusted/fixture/` in a trusted workspace. Both fixtures set the restricted, workspace-settable `markcopy.tex.rootFile` to the same value: the trusted control checks that it applies, and the Restricted Mode run checks that it is filtered out.

The manual layer is smaller than it was. What keeps a row in it is needing a real browser or a real human eye: canvas rasterisation (PNG copy, the PDF viewer), a real media pipeline (playback and the frame grab, which jsdom cannot reach at all), text-layer selection, whether a palette is legible rather than merely applied, and the paste targets outside VS Code. The automated webview tests run in jsdom, so for every page they cover (the shared preview, PDF, 3D, video, audio, GIF and image) they check behaviour, not pixels or real media.

### Security hardening checks (2026-11-24)

The final local run on Windows with Node 24.22.3 passed 3,590 tests across 158 files, with three platform-dependent skips, using two workers. The skipped cases include creating a file symlink for the sidecar test, which this Windows session did not permit. Lint, type-checking, both bundle builds, and compilation of the integration-test sources passed. The repaired 3MF fuzz target loaded and processed `sample.3mf`; this was a startup check, not a fuzz campaign. A fresh audit of the unchanged dependency lockfile reported zero known vulnerabilities.

Formatting was checked against the 443 supported tracked and new files using the repository's Prettier configuration and ignore rules. The recursive `npm run format:check` could not scan a protected generated path under `.vscode-test/user-data`, so the explicit file list avoided that local cache.

A background Edge 158.0.4370.33 check used temporary profiles and a local connection counter to exercise the actual exported page. Its content rendered and injected scripts, event handlers, and refresh metadata remained inactive. Remote images made zero connections with the default policy and two connection attempts after explicit opt-in. The local endpoint deliberately closed connections without serving an image. These checks cover the PDF export policy and bootstrap. The desktop VS Code integration suite and installed TeX engines were not run locally.

### Fuzzing

Parsers and converters that read data the user did not write are fuzzed with [Jazzer.js](https://github.com/CodeIntelligenceTesting/jazzer.js) (coverage-guided, in process): the zip container (`zip`), workbooks (`xlsx`), decks (`pptx`), Word documents (`docx`), XML (`xml`), CSV (`csv`), Video and Image Notes files (`review`), Markdown (`markdown`), GIF structure (`gif`), image headers (`image`), STL headers (`stl`), 3MF packages (`3mf`), G-code and slice info (`gcode`), GLB models (`glb`), OBJ models and their MTL files and `mtllib` names (`obj`), MarkCopy's handling of the STEP engine's output (`step`), Windows executables (`pe`), Blender files (`blend`), packages and installers (`pkg`, and `pkg-<format>` per format, including 7-Zip, RAR, LUKS, KeePass, age, OpenPGP, PKCS #12 and PEM files), files that are two formats and the second reading of them (`polyglot`), the DER, base64, PEM, armor and age header encodings under the key-file readers (`key-encodings`), the RPM payload walker and its decompressors (`cpio`), DEX headers in an APK (`dex`), Go build information (`go-buildinfo`), the signer and certificate DER walkers (`signer`), Office encryption descriptions (`ooxml-encrypted`), what a PDF declares about its encryption (`pdf-encryption`), the OpenDocument manifest (`odf`) and encrypted disk image headers (`dmg-encryption`), reading those from disk against reading them from memory (`file-source`), ffprobe/ffmpeg output (`video-probe`, `audio-probe`), link handling (`links`), the paste converters (`paste-export`), the Word and PowerPoint export writers (`export-ooxml`), sanitized Markdown output (`markdown-html`) and the webview-to-host message parsers (`messages`). The targets are `fuzz/targets/<name>.fuzz.ts`, seeded from `fuzz/corpus/<name>/`. The nightly [fuzz workflow](../.github/workflows/fuzz.yml) runs each for ten minutes, caches the evolved corpus, and on a crash uploads the input and opens (or comments on) a GitHub issue titled `Fuzz crash: <target>`, with the run link and the end of the fuzzer log. It is not part of `npm test`; before a release, check there is no open `Fuzz crash:` issue (see [RELEASING](RELEASING.md#pre-release-checklist)).

```bash
npm run fuzz -- xlsx 60    # target, then whole seconds (default 60, or set FUZZ_SECONDS); each input may take up to 10 s
npm run fuzz:replay        # every target once over its committed seeds, no mutation (npm test runs this)
npm run fuzz:replay -- pkg # or just the targets named
```

`fuzz/build.js` builds each target and the `src/` files it imports, found from the targets' own imports (an esbuild metafile pass), not from a list: a hand-kept list once left out `src/webview/parts.ts` and the `3mf` target failed to load for three nights. `tests/fuzzTargets.test.ts` runs `fuzz/replay.js`, so a target that cannot load, or a seed that makes one fail, fails `npm test`. The nightly report opens a `Fuzz target broken: <target>` issue when a job fails with no crashing input.

The `image` target also runs once per format (`image-png`, `image-jpeg`, `image-webp`, `image-bmp`, `image-ico`, `image-avif`, `image-svg`): `fuzz/run.js` sets `FUZZ_IMAGE_FORMAT`, and the target prefixes the fuzzer's bytes with that format's magic so every input reaches its header parser instead of failing the sniff in the first bytes. Each is seeded from the files of that format in `fuzz/corpus/image/`, and `fuzz/dict/image.dict` (chunk types, markers, boxes, SVG attributes and units) is passed as a libFuzzer dictionary. A 60 second run on 2026-10-30 (Windows, one core) ended at `cov: 306` for `image` (catch-all), `cov: 65` for `image-png` (the PNG parser is one IHDR read, so it saturates at once) and `cov: 155` for `image-svg`, with no crash.

Three targets check a property rather than only looking for crashes. `links` throws when a href a browser reads as `javascript:`, `data:`, `file:` or any scheme other than `http`, `https` and `mailto` is both followed by the host (`hostFollowsLink`) and classified as an external link (`classifyLink`). `markdown-html` renders the input, runs it through DOMPurify in jsdom with the defaults the webview uses (`DOMPurify.sanitize` in `src/webview/main.ts`), and throws if a `<script>`, an `on*` attribute or a `javascript:` / `vbscript:` URL survives. The URL parser decides what a browser reads as one: `del-in-script-scheme.md`, an input the fuzzer found (#389), has a DEL character inside `javascript:`, which makes it a relative URL. It covers that one sanitize call, not the later KaTeX or Mermaid upgrades, and jsdom is not a browser, so a mutation-XSS difference between the two would not show. `paste-export` is the one async target; `fuzz/run.js` leaves out `--sync` for it. A target whose harness leaks memory can declare `export const SESSION_SECONDS = <n>`; `fuzz/run.js` then spends the time budget in fresh processes of at most that length, which share the evolved corpus (`markdown-html` uses 90 s, because DOMPurify under jsdom keeps every document it parses).

The `3mf` target (`fuzz/targets/3mf.fuzz.ts`) runs `read3mf`, then the section maths on a model or the G-code reader on a sliced file; `gcode` (`fuzz/targets/gcode.fuzz.ts`) runs `parseGcode` and `readSliceInfo` and asserts the output arrays agree with the segment count. Both have dictionaries (`fuzz/dict/3mf.dict`, `fuzz/dict/gcode.dict`) and are in the nightly matrix. The `3mf` target found, within 20 seconds, a 1.2 KB file declaring a 184 MB part that made the zip reader allocate all of it; `src/ooxml/zip.ts` now refuses it. Local runs on 2026-11-20 after the fix: `3mf` 910,848 runs in 46 s and `gcode` 181,617 runs in 21 s, no findings.

The `pe` target (`fuzz/targets/pe.fuzz.ts`) runs `readPe` and then `renderPeHtml`, and treats anything but a `PeError` as a finding. It writes a minimal PE32 header over any input that lacks one, so mutation reaches the directories and tables behind it. Since 2026-11-23 it has the `pkg` target's cost checks and the page checks below, a dictionary (`fuzz/dict/pe.dict`), and seeds.

The `pe`, `pkg`, `blend` and `file-source` seeds are generated, not collected: `node scripts/make-fuzz-seeds.js` builds them from the unit tests' fixture builders (`fuzz/seeds.ts`), so no executable or package of unknown origin is committed and a rerun writes identical bytes. It owns `fuzz/corpus/pe/`, `pkg/`, `blend/`, `file-source/` and the focused targets' directories (`cpio`, `dex`, `go-buildinfo`, `signer`, `ooxml-encrypted`), `polyglot/`, `key-encodings/`, `pdf-encryption/`, `odf/` and `dmg-encryption/` and rewrites them; add a seed there, not by hand. A `pkg` seed is one byte choosing the shape (an index into `SHAPES` in `fuzz/targets/pkg.fuzz.ts`) and then the file, named `<format>-<what>.seed`.

The binary targets share their checks (`fuzz/targets/binaryOracle.ts`). Per input: the documented error or a page; at most 3 s; at most 256 MB of growth in the JavaScript heap and array buffers together (`heapUsed` alone does not count the `Uint8Array`s a reader or decompressor allocates, and was all the `pkg` target measured before); a page of at most 4 MB; only the tags and attributes the renderers write; and no `[native code]`, `[object `, `undefined`, `NaN` or `Infinity` in the page unless the file holds that text. The last check found a file's text reaching `Object.prototype` through lookup tables: an executable requesting `level="constructor"` showed `function Object() { [native code] }`. Tables keyed by file text are now read through `own()` (`src/binary/own.ts`).

`pkg-<format>` (`elf`, `rpm`, `deb`, `msi`, `xar`, `zip`, `alpine`, `macho`, `dmg`, `7z`, `rar`, `luks`, `kdbx`, `age`, `pgp`, `pkcs12`, `pem`) runs the `pkg` target with `FUZZ_PKG_FORMAT` set, the way `image-<format>` works: every input is shaped as that format, and the run is seeded from the `pkg` seeds whose names start with `<format>-`. The catch-all `pkg` stays, because routing between readers is code too.

The `file-source` target (`fuzz/targets/file-source.fuzz.ts`) reads each input four ways and fails when they disagree: `runFileInfoTask` from memory and from the same bytes written to a real file (the path the preview's worker takes, through `fileSource` and the digest), through a `fileSource` whose reads come back in pieces as a network share's may, and from memory a second time. It was checked against a planted bug (a `readRange` that passed a short read through): the target reported it at once.

`glb`, `obj` and `step` share `fuzz/targets/modelOracle.ts`: a model's position, color and normal arrays agree with its triangle count, the count is within the cap, and every part range lies inside the model. `glb` reads its input as JSON text, a NUL and the binary chunk, and writes the GLB header and chunk lengths around them. `obj` reads an OBJ, a NUL and one MTL file, and also checks that every `mtllib` name `mtlNameProblem` allows is a bare `.mtl` file name in the same folder. `step` does not run Open CASCADE: a stand-in engine returns a result `FuzzedDataProvider` builds from the input (indices past the vertices, short normals, face ranges off the end, shared and cyclic nodes), so what is fuzzed is MarkCopy's merge and assembly walk. `audio-probe` checks that `shapeAudioProbe` returns only the known fields, plain-text tags within their cap and finite positive numbers; its seeds are real ffprobe output for six small tagged clips.

The `pkg` target (`fuzz/targets/pkg.fuzz.ts`) runs `readPackage` and then `renderPackageHtml`, and treats anything but a `PackageError` as a finding. Its seeds in `fuzz/corpus/pkg/` are generated, because no real package is checked into the repo. `readPackage` picks a reader from the first bytes of the file, so the first input byte chooses an entry in `SHAPES` (ELF, RPM, Debian, Windows Installer, macOS installer, the zip-based names, an Alpine gzip, a disk image, Mach-O, and the encrypted containers and key files) and the target writes that format's magic over the start of the rest of the input (a disk image's trailer over its end) together with a file name that sends the dispatcher the same way, so mutation reaches the headers and tables behind it. It is in the nightly matrix. It also fails an input that was read without error but cost too much (over 3 s, over 256 MB of heap growth, or a page of over 4 MB), since a reader that allocates a gigabyte and returns a small page throws nothing. Local runs on 2026-11-23: 507,592 runs in 61 s with no findings before those cost checks existed, which is exactly why they were added (see the memory audit under the package preview below); 341,276 runs in 46 s with no findings after the fixes and with the checks on. The measurements after the 2026-11-23 changes are in [FUZZING-STRATEGY](FUZZING-STRATEGY.md#measurements-2026-11-23).

The `messages` target runs every webview message parser (Markdown and CSV, the Office previews, PDF, LaTeX, STL, video, GIF, image and audio) over generated messages and throws when one accepts a type or setting key its surface does not allow, a `navigate` step other than 1 or -1, or a review edit that lost the page's original object; the image and audio surfaces include `navigate`, the review messages and their `*.review` settings (`tests/messagesFuzzTarget.test.ts` is its regression test).

The script transpiles `src/` and the targets to `out/fuzz/` with esbuild, then runs Jazzer.js with only that code instrumented. The Zstandard decoder is part of it, because `fzstd` is vendored as `src/pkg/fzstd.ts`; the other libraries are not. The evolved corpus is kept in `fuzz/.corpus/<name>/` and crashing inputs land in `fuzz/crashes/<name>/` as `crash-<hash>` (both untracked). A target catches only the errors the code raises on purpose (`OpcError`, saxes' positioned XML errors, `EditError`); anything else, a hang or an out-of-memory is a finding. The one third-party exception is `paste-export`, which ignores a `TypeError` whose stack is inside `@mixmark-io/domino` (`isDominoParserBug` in `fuzz/targets/expected.ts`): domino is the DOM turndown uses under Node only, and the shipped webview parses with the browser's `DOMParser`. Its crashing input is kept in `fuzz/corpus/paste-export/` so the fuzzer replays it.

Each target can carry a libFuzzer dictionary, `fuzz/dict/<name>.dict`, which `fuzz/run.js` passes as `-dict=`. A dictionary is a list of tokens (one `name="token"` per line, `\xNN` for binary bytes, `#` for comments) that the mutator splices into inputs: format keywords, magic numbers, element and message names it would otherwise take a long time to find by chance. To add one, read the parser the target calls, list the strings and byte sequences it branches on, and save them under the target's name; a target with no file runs without. Measured on 2026-10-30, one 60 s run per cell on a Windows dev machine from an empty evolved corpus (`cov` is libFuzzer's edge count, `ft` its feature count; one run each, so differences of a few percent are noise):

| Target   | cov without | cov with | ft without | ft with |
| -------- | ----------- | -------- | ---------- | ------- |
| xlsx     | 419         | 419      | 1273       | 1251    |
| markdown | 74          | 74       | 449        | 451     |
| messages | 518         | 518      | 747        | 762     |

The dictionaries did not move coverage in 60 s, which is expected for xlsx (the input is deflated zip data, so tokens rarely land where the XML parser sees them) and for markdown (the seed corpus already reaches most of the parser). The first `messages` run without a dictionary crashed after 15,856 executions (a `Number()` call on a hostile `gridOp` field in `src/messages/markdown.ts`, reported in the pull request); the run in the table is a second one.

To turn a finding into a regression test, fix the bug, then copy the crash file into `tests/fixtures/` and add a Vitest case that feeds it to the same function and asserts it either returns or throws the documented error. When the finding is a hang in synchronous code, run that case in a child process with a timeout, as `tests/pkg/zstdStall.test.ts` does: Vitest's own timeout runs on the thread the hang blocks, so without one a regression hangs `npm test` instead of failing it. Copy a small input into `fuzz/corpus/<name>/` too if it reaches code the seeds do not.

#### Seed corpus

Seeds are small real files, not hand-typed headers: a stub seed gives the fuzzer nothing to mutate, and an oversized one slows every run. The caps are 2 KB for `gif`, 4 KB for `video-probe`, 8 KB for `zip`/`xlsx`/`pptx`/`docx`, and a few KB for text targets. A few older Word and PowerPoint seeds (`docx/pandoc.docx`, `docx/comments.docx`, `docx/equations-lo.docx`, `pptx/sample.pptx`, and their copies in `zip/`) predate the caps and exceed them; shrink them with the merge below when they are next touched. Name a seed by what it contains.

How the added seeds were made (PIL, ffmpeg and LibreOffice 26.2 were available; ImageMagick was not; this is the first batch, and the `image` seeds are the small files of each format in `fuzz/corpus/image/`):

| Target                      | Seed                                                                                                                                | Made with                                                                                                                                                                                                                                                       |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gif`                       | `animated-loop-forever.gif` (3 frames, NETSCAPE 2.0 loop block, 253 B), `still.gif` (91 B)                                          | Pillow: `Image.save(..., save_all=True, loop=0, duration=[100, 100, 200])`, and a plain `save('still.gif')`                                                                                                                                                     |
| `docx`, `zip`               | `heading-table-list-image.docx`                                                                                                     | The repo's own writer: `htmlToDocx` from `src/docxExport.ts` on a heading, table with a colspan, nested list, ordered list and a PNG data URI                                                                                                                   |
| `pptx`, `zip`               | `two-slides-table-image.pptx`                                                                                                       | `htmlToPptx` from `src/pptxExport.ts` on an h1 slide with a list and an h2 slide with a table and an image                                                                                                                                                      |
| `xlsx`, `zip`               | `libreoffice-two-sheets-merged-formula-date.xlsx`                                                                                   | A flat ODS (two sheets, a merged A5:C5, `=SUM(B2:B3)`, ISO dates) converted with `soffice --headless --convert-to xlsx`                                                                                                                                         |
| `xml`                       | worksheet, workbook, slide and document parts                                                                                       | Unzipped from the three files above (`sheet1.xml`, `workbook.xml`, `slide2.xml`, `document.xml`)                                                                                                                                                                |
| `csv`                       | `csv-quoted-embedded-newline-crlf.csv`, `csv-bom-semicolon-crlf.csv`, `libreoffice-semicolon-export.csv`                            | Python `csv.writer` with CRLF (embedded quotes, comma and newline in a field; UTF-8 BOM, `;` delimiter), and `soffice --convert-to csv:"Text - txt - csv (StarCalc)":59,34,76,1`. The first byte is the delimiter selector the target reads                     |
| `stl`                       | `tetrahedron-binary.stl`, `tetrahedron-ascii.stl`                                                                                   | Python `struct` (80-byte header, count, 4 triangles with computed normals) and the same mesh as ASCII                                                                                                                                                           |
| `3mf`                       | `two-cubes-colored-production.3mf` (`sample.3mf`), `sliced-one-plate.gcode.3mf`, `declared-size-lie.3mf`, `compressed-size-lie.3mf` | The sample is the repo's `sample.3mf`; the sliced file is a one-plate `.gcode.3mf`; the last two are inputs the fuzzer found (a part whose header declares far more data than it can hold, and a compressed size beyond the archive), kept so they are replayed |
| `gcode`                     | `bambu-two-layers.gcode`, `prusa-absolute-e.gcode`, `inch-arcs.gcode`, `slice-info.config`                                          | Bambu/Orca and PrusaSlicer markers, absolute extrusion, position resets, unit changes, parenthesis comments, short and long XY arcs, and a slice summary                                                                                                        |
| `video-probe`               | `ffprobe-*.seed` (H.264/AAC mp4, ProRes 4444 mov, VP9 webm)                                                                         | `ffmpeg -f lavfi -i testsrc=size=64x48:rate=10:duration=1 ...` clips, then the exact ffprobe call from `probeArgs` in `src/videoProxy.ts`, a NUL, and `ffmpeg -progress pipe:1` output                                                                          |
| `review`                    | `add-*.review.yaml`                                                                                                                 | Copied from `tests/fixtures/review/edit/*.after.review.yaml` (generated by `tests/fixtures/review/generate.py`)                                                                                                                                                 |
| `markdown`, `markdown-html` | `kitchen-sink.md`, `html-blocks-and-refs.md`, `equations.md`                                                                        | Written as documents exercising tables, math, mermaid, footnotes, task lists, nested lists and HTML blocks; `equations.md` is `tests/fixtures/docx/equations.md`                                                                                                |

Treat any downloaded or generated binary seed as untrusted data: write it into `fuzz/corpus/<name>/` and never run it.

To minimize a corpus, run libFuzzer's merge mode through Jazzer.js:

```bash
npm run fuzz:merge -- xlsx                  # committed seeds + fuzz/.corpus/xlsx -> fuzz/.corpus-min/xlsx
npm run fuzz:merge -- xlsx path/to/corpus   # or merge an unpacked nightly corpus instead
```

It runs `-merge=1`, which keeps only the inputs that add coverage over the others, and writes them to a fresh `fuzz/.corpus-min/<name>/` (untracked, recreated each time). To start from the nightly cache, download the `fuzz-corpus-<name>-*` cache from the Actions page, unpack it, and pass its directory. On Windows with Jazzer.js 4 the merge runs but libFuzzer records no coverage for any input (tested on `gif`: 89 files in, 0 features), so the output is empty and the script exits 3; run the merge on Linux (a container or the CI runner). Then look at what survived: keep inputs under the caps above, copy the small, well-named ones back into `fuzz/corpus/<name>/`, and record in the PR which target was minimized and the file counts before and after. Do not commit a whole evolved corpus.

### The webview E2E layer

`tests/webview/harness.ts` boots the real bundle (`src/webview/main.ts`) in jsdom against the host's own renderers, and hands a test the same surface a reader has: right-click an element, walk the menu, read what landed on the clipboard. Nothing in it reassembles the bundle's steps, so a copy action that stops being wired to its menu row fails there and passes every unit test.

Two things it stands in for are copies of the host's own values, and both are pinned by `tests/e2e/harnessContract.e2e.test.ts` so they cannot drift: the shell HTML from `src/previewShell.ts`, and `SYNC_ECHO_MS` from the bundle.

Its blind spots are jsdom's: no layout (scroll sync runs against a synthetic one), no canvas (the pixels of **Copy as PNG** are untested; `html-to-image` is mocked where a test needs the copy to happen), and no `innerText` (the plain-text half of a rich-text copy is unreadable). Rows below that depend on those stay manual, and are marked.

## Setting up a manual pass

1. Build and launch: `npm run compile`, then **F5** in VS Code (the Extension Development Host). The launch config opens this repo as the dev host's workspace, so the fixtures below are already in its Explorer. For a release candidate, test the packaged artifact instead: `npm run vsix`, then `code --install-extension markcopy-<version>.vsix` in a regular window.

   Changing `package.json` contributions (languages, activation events, menus, settings) only takes effect when the dev host **process** starts. After editing the manifest, close the dev host window and press F5 again; a reload is not always enough.

2. Fixtures:
   - [sample.md](../sample.md) (repo root) exercises the Markdown surface: tables, code, footnotes, Mermaid, math, images.
   - [sample.csv](../sample.csv) (repo root) exercises the CSV grid: quoted commas, escaped quotes, a newline inside a cell, currency/percent/negative numbers, a ragged row, and non-ASCII text.
   - `sample.pdf` (repo root, gitignored): generate it once with `node scripts/make-sample-pdf.js`. Twelve pages, each labeled with its page number, so the page indicator and go-to-page are easy to eyeball.
   - [sample.stl](../sample.stl) (repo root) exercises the STL viewer: a 12-triangle binary unit cube, small enough that a wrong scale, a mis-fitted camera, or a grid drawn in the wrong plane is obvious at a glance.
   - [sample.glb](../sample.glb) and [sample.step](../sample.step) (repo root, excluded from the VSIX) exercise the GLB and STEP sides: a 1884 byte GLB of two colored cubes (a blue 4 x 0.5 x 2.5 base and an orange tower turned 45 degrees about the vertical, through a parent node), and a 5.8 KB AP214 STEP file holding one orange 20 x 10 x 5 mm box. Both are generated, not exported from a CAD tool; the STEP file parses with occt-import-js to 12 triangles.
   - [sample.obj](../sample.obj) and [sample.mtl](../sample.mtl) (repo root, excluded from the VSIX) exercise the OBJ side: a small Y-up house of 18 triangles in two objects, `walls` (quads, two materials, plaster and slab) and `roof` (four triangles and a quad, tiles), with a `vn` on every face vertex. Generated by a script outside the repo.
   - [sample.3mf](../sample.3mf) (repo root, excluded from the VSIX) exercises the 3MF side of the same viewer: two 10 mm cubes side by side (25 x 10 x 10 mm overall), grey with red tops, placed through a component in a separate `3D/Objects/cube.model` part, 24 triangles. It covers the Production extension's `p:path`, per-face colors, units, and the Z-up rotation.
   - [sample-assembly.step](../sample-assembly.step) (repo root, excluded from the VSIX) exercises the parts panel: a 13.9 KB STEP assembly of 36 triangles, `Demo assembly` > `Mounting kit` holding a `Plate` and a `Peg` placed twice. Generated by a script outside the repo and checked by reading it with occt-import-js (`tests/step.test.ts` and the panel cases in `tests/stlWebview.test.ts` do), so it opens as a tree of three parts with the pegs as one `x2` row.
   - [sample.mov](../sample.mov) (repo root) exercises the video player: two seconds of the ffmpeg test pattern with a 440 Hz tone, H.264/AAC in a QuickTime container at 320x240, 15fps. The moving pattern makes a wrong frame grab obvious. VS Code's Chromium has no AAC decoder, so the tone is silent in the original by design; with ffmpeg installed and `markcopy.video.transcode` at `auto`, it becomes audible once the sound copy swaps in, which is what it now tests (and what makes a muted-autoplay regression audible). Regenerate with `ffmpeg -f lavfi -i testsrc=size=320x240:rate=15:duration=2 -f lavfi -i sine=frequency=440:duration=2 -c:v libx264 -pix_fmt yuv420p -profile:v baseline -c:a aac -shortest sample.mov`.
3. To inspect a webview while testing, run **Developer: Open Webview Developer Tools** from the Command Palette.

Work through the checklists below. A **patch** release needs the sections touched by the change plus the smoke rows marked ★. A **minor or major** release needs the full pass.

Rows marked ☑ are covered by an automated layer and are worth a glance rather than a careful pass: a green CI run has already checked them. They stay on the list because an automated layer can only see what it was told to look at, and because a release is the moment to notice the thing nobody wrote a test for.

## Markdown preview

### Rendering

- [ ] ★ Open `sample.md`; its tab shows the rendered preview (`markcopy.autoPreview`), in one editor group, with no split and no text editor left beside it.
- [ ] Headings, lists, task lists, blockquotes, links, and footnotes render GitHub-style.
- [ ] Fenced code blocks are syntax-highlighted.
- [ ] A fenced code block with a 400-character line (and one with a long URL that has no spaces) wraps inside the block with no sideways scrollbar, keeps its indentation on the first line, and the highlighting is intact. Right-click > **Preferences** > **Wrap code lines** unticks, the block scrolls sideways again, and `markcopy.wrapCode` is `false` in settings. **Copy Whole Document** pasted into Word and Gmail looks the same with the setting on and off.
- [ ] Mermaid diagrams render and re-theme when the VS Code theme changes. A flowchart such as `flowchart LR; A[Alpha] -->|Edge| B[Beta]` shows its node text and the edge label, not empty boxes (the SVG passes through DOMPurify, which once stripped them).
- [ ] With `"markcopy.mermaid": { "layout": "elk" }`, a flowchart still renders in the preview with no CSP errors in the webview developer tools (ELK loads as a separate chunk), and its edges are routed as orthogonal elbows rather than dagre's curves.
- [ ] A `mindmap` diagram still renders with its radial layout (branches fanning out from the center), not a left-to-right tree.
- [ ] Inline `$...$` and display `$$...$$` math render with KaTeX; turning `markcopy.math` off shows literal dollar signs again.
- [ ] `[^note]` footnote references and definitions render as a numbered footnotes section, with back-links to the prose; an unreferenced `[^orphan]:` definition stays visible as plain text instead of disappearing, and `^[...]` inline footnote shorthand stays literal. Turning `markcopy.footnotes` off shows literal `[^note]` text again.
- [ ] Relative and absolute local images render, including one whose file name has a space or an accent (`![](<my photo.png>)`, `![](café.png)`) and an absolute Windows path written with backslashes. With `markcopy.allowRemoteImages` at its default, a controlled HTTPS image makes no request and the blocked-image notice opens its user setting. Enable the setting with the preview open and check that it reloads and displays the image. Disable it again and check that the request is blocked. Plain HTTP stays blocked in either mode.
- [ ] A raw HTML `<img src="wide.png" width="1600" height="400">` with a relative path renders, not just its alt text. In a pane narrower than the image it shrinks and keeps its 4:1 shape instead of being squashed.
- [ ] A `$$...$$` equation with 40 terms wraps onto several centred lines after its `+` signs, at display size, with no line's superscripts touching the line below, and no scrollbar. An `E = mc^2 	ag{1}` equation still shows its `(1)` at the right. A single fraction too wide for the pane scrolls inside its own box with nothing clipped top or bottom, and the page itself never gets a sideways scrollbar.
- [ ] In a pane narrower than about 520 px the page's side margins drop from 40 px to 16 px; a CSV or sheet preview keeps its own spacing.

### Edit mode

- [ ] ★ A lock/pencil pill sits in the top-right of a Markdown preview, with the lock active. Hovering each button shows its label. It is absent in a CSV, Excel, or PowerPoint preview.
- [ ] Click the pencil: it turns the button blue, blocks get an outline and a text cursor on hover, and clicking a link does nothing (no navigation, no prompt).
- [ ] Click a paragraph: it becomes a rounded box with the raw Markdown, markers (`**`, `#`, `>`, bullets, link brackets and URL) dimmed, bold text slightly heavier, and no shift between the text you see and the caret. The caret is at the end.
- [ ] Type a change and press Ctrl/Cmd+Enter, then click away: the document in the text editor changes (unsaved), the preview re-renders, and Ctrl+Z in the editor reverts it.
- [ ] Press Escape mid-edit: the block returns unchanged and the document is untouched.
- [ ] Ctrl+Z / Ctrl+Y inside the open box undo and redo typing. Selecting text, double-click word select, and an IME composition (for example Japanese) behave normally and line up with the highlighted text.
- [ ] Edit a multi-line list, a table, a blockquote, and the last line of a file with no trailing newline; also a CRLF file (the line endings stay CRLF).
- [ ] Check the box in a light, a dark, and a high-contrast theme: text, dimmed markers, caret, selection, and the box border are all legible.
- [ ] With a box open, change the file from the text editor: the preview does not replace the box; after you commit or cancel, it updates. Committing a block whose lines changed shows "The document changed; edit not applied."
- [ ] Reload the window: the chosen mode is remembered. Switching back to the lock commits an open box.
- [ ] A fenced code block that is syntax-highlighted is not editable (known limitation).
- [ ] Keyboard only: with the pencil active, Tab reaches each block in turn (a focus ring shows); Enter or F2 opens the focused block, Escape returns focus to it unchanged, and Ctrl/Cmd+Enter commits and leaves focus on the block once the preview re-renders. Switching to the lock removes the tab stops.
- [ ] Edit a block so it gets shorter or longer, then immediately click the next block: its box opens on the right text (never a later block) once the preview updates, and committing it changes the right lines.
- [ ] With the preview open beside a second Markdown file, commit an edit and at once retarget the side preview to the other file: the other file is not modified.

### Where the preview opens

- [ ] ★ In `sample.md`'s editor title bar, the **Show Preview** button (`$(open-preview)`, leftmost) swaps that same tab to the preview, full width, titled `sample.md` (not `Preview sample.md`). No new editor group, and no second tab left open on the file. **Reopen Editor With...** > **MarkCopy Markdown Preview** gets to the same place.
- [ ] The tab's own title bar still has the **Save as PDF** and settings buttons, and right-clicking inside it gives the usual copy menu.
- [ ] With the tab open, edit `sample.md` in a second editor group: the tab re-renders as you type.
- [ ] Clicking a link to another Markdown file from the tab opens that file as a MarkCopy tab, landing at the linked heading.
- [ ] Clicking an `https://` link opens it in the browser once, with no "Do you want Code to open the external website?" prompt after it. A `vscode:extension/<id>` link still opens that extension's page in VS Code.
- [ ] Right-click to open the menu, then left-click a link: the link opens and the menu closes.
- [ ] Same check on [sample.csv](../sample.csv) with **MarkCopy CSV Preview**: the grid opens in the tab, a cell edit writes back, and **Ctrl+Z** in the tab takes it back.
- [ ] Closing a preview tab and reopening `sample.md` shows the preview again: closing the tab closed the file, which is not the same as asking for the text.
- [ ] ★ On the preview tab, that leftmost slot is now a **Show Source** button (`$(go-to-file)`): clicking it swaps back to the text, in the same group and the same tab. Click the two a few times: the tab count never grows and no group is ever added. The side panel does not spring open on the way to the source either.
- [ ] Pin the source tab (right-click the tab -> **Pin**), then click **Show Preview**: the pinned tab stays open and the preview opens beside it in the group. Same with unsaved changes in the source: the dirty tab is not closed. Pin the _preview_ tab and click **Show Source**: it too stays.
- [ ] `sample.csv`'s text editor has the **Show Preview** button too, and it opens the grid in place.
- [ ] ★ After **Show Source**, switch to another file and back: `sample.md` stays in the text editor rather than swapping to the preview again. Running **MarkCopy: Open Rich Preview to the Side** still opens the side panel (the dismissal it records is cleared by an explicit request), and so does **Show Preview**.
- [ ] ★ **MarkCopy: Open Rich Preview to the Side** still gives the two-column layout: source left, preview right, retargeting as you move between Markdown files. That is the only route to it now. While that panel is open, focusing another Markdown file retargets it and leaves that file's text editor alone: the tab swap is what auto-preview does when there is no panel, not instead of the panel.
- [ ] ★ Run **MarkCopy: Open Rich Preview to the Side** from the Command Palette while a MarkCopy preview tab has focus (not a text editor). It opens the panel for that document rather than answering "open a Markdown, CSV, or LaTeX file first".
- [ ] ★ Search for a word in `sample.md` with **Find in Files** and click a result on a line other than the first. You land on that line in the text editor and stay there: the tab does not swap the line out from under you. Same for `Ctrl+P` > `sample.md:12`.
- [ ] ★ Edit and save `sample.md` so git sees a change, then click it in the **Source Control** panel. The diff opens and stays open; no preview covers it or takes the focus.
- [ ] With `sample.md` unsaved (dirty) or its tab pinned, switching away and back leaves the text editor alone. **Show Preview** still swaps it.
- [ ] ★ With the cursor in a text editor and no preview tab focused, running **MarkCopy: Show Source** from the Command Palette says so rather than silently doing nothing and turning auto-preview off for the file.
- [ ] With `markcopy.autoPreview` off, opening `sample.md` leaves it in the text editor and nothing swaps; **Show Preview** still works.
- [ ] Double-clicking `sample.md` in the Explorer still opens the text editor (the entries are `option` priority, not `default`), and the same for `sample.csv`.
- [ ] With `"workbench.editorAssociations": { "*.md": "markcopy.markdownPreview" }` in settings, double-clicking `sample.md` opens the preview instead, and **Show Source** still gets back to the text.

### Copy actions

Spot-check one row per clipboard flavor; the full table is the [Copy Matrix](COPY-MATRIX.md).

- [ ] ★ Right-click a table, **Copy Table** (top-level), paste into Word or Google Docs: a real table arrives, not Markdown source.
- [ ] ☑ Right-click a table -> **Copy as** -> **CSV**, paste into Excel or Google Sheets: real cells.
- [ ] ☑ Right-click a table -> **Copy as** -> **Markdown**: a real Markdown table, with any literal `|` in a cell escaped rather than splitting the row.
- [ ] Right-click a paragraph -> **Copy as** -> **PNG**, paste into a chat or slide: an image arrives.
- [ ] Right-click a Mermaid diagram, **Copy Diagram** (top-level): an image arrives.
- [ ] Select some text, right-click -> **Copy as** -> **Markdown**: the original Markdown source comes back.
- [ ] Select text that holds a literal `<TBD>`, `&copy;` and `~~`, **Copy as** > **Markdown**, and paste into a Markdown file: its preview shows the same characters, not a missing tag, a copyright sign or struck-through text.
- [ ] Right-click a rendered equation -> **Copy as** -> **LaTeX**: the original source comes back.
- [ ] ☑ Right-click an email address in the prose, **Copy Email Address** (top-level): the bare address arrives, with no `mailto:` in front of it.
- [ ] ☑ Right-click a link, **Copy Link** (top-level): the target arrives, not the words that stand in for it. **Copy as** -> **Markdown** gives `[text](target)`.
- [ ] ★ **Copy Whole Document** (top-level menu, or the command palette's **Copy Whole Document as Rich Text**), paste into an email draft: formatting intact.
- [ ] Every successful copy shows a toast.
- [ ] **Open in Default App** (above the Reveal row) opens the `.md` file in the operating system's default app for Markdown. Repeat on a CSV, an Excel sheet, a PowerPoint deck, and a Word document: each opens its own file in its default app. An executable's preview has no such row (see [Executable info preview](#executable-info-preview-exe-dll)). In an untitled Markdown document it shows "This file is not on disk" in the status bar and opens nothing.
- [ ] Right-click something that matches more than one context (for example, select text inside a table): the top level shows **Copy Selection**, and **Copy as** splits into headed sections (`SELECTION`, `TABLE` and, when the clicked cell has text, `CELL`) rather than one flat list.
- [ ] Select `AT&T C++` in the prose, right-click -> **Search Google for "AT&T C++"**: the browser opens a Google search for exactly `AT&T C++`, not for `AT`. Selecting a long passage shows only its first 30 characters in the row, and the search still opens.
- [ ] Select a sentence containing an inline equation, then search it: the query has the equation once, not its hidden MathML twin as well. In a CSV grid, a selection across rows searches the cell text without the row numbers.
- [ ] In an Excel sheet and a PowerPoint deck, **Search Google** opens the browser too. Selecting a slide title that wraps onto a second line with a manual line break searches its words with a space between the lines, not run together.

- [ ] Narrow table: open a Markdown file with a table holding a long URL, inline code with a long path and a cell of ordinary prose, and make the pane about 300 px wide. The table shrinks to the pane with the long tokens broken across lines and no sideways scroll; a 12-column table still scrolls sideways inside its own box rather than clipping. Check light, dark and a high-contrast theme. Right-click the prose cell, choose **Copy Table** (top-level) and paste into a document: the table looks as it did before (no forced breaks). A CSV grid in the same pane keeps its own column sizing. Right-click -> **Copy as** -> **PNG** on the same table: the picture keeps the unwrapped layout it had before, and **Save as PDF** of a 16-column table keeps every column. A PowerPoint table does not start scrolling. Measured only in headless Chrome so far (#296).

### Hidden characters

- [ ] Open a Markdown file whose text contains tag-smuggled ASCII (a run of characters from U+E0020 to U+E007F after a visible word) and zero-width characters. A notice appears above the preview with the run count and character count, a warn tone, and "spells out hidden text" when a run decodes. Legible in light, dark and a high-contrast theme.
- [ ] Open **Show the runs**: each run lists its line and column, its kind and code points, and the decoded text in a monospace block. A payload such as `<img src=x onerror=alert(1)>` shows as literal text. Click a line and column: the source editor's cursor lands there.
- [ ] Click **Copy without hidden characters** and paste into a plain-text target (a new untitled editor, a chat box): the visible text arrives and the hidden characters are gone (paste into an editor with "Render Control Characters" on, or check the length). A toast says "Copied without hidden characters".
- [ ] Ordinary **Copy Whole Document** still carries the hidden characters (it is unchanged).
- [ ] **Dismiss** hides the notice; adding or removing a hidden character brings it back. A file with only emoji, a leading BOM, Persian or Hindi joiners and a heart emoji followed by a right-to-left mark shows no notice.
- [ ] Set `markcopy.hiddenText.warn` to false: no notice. Repeat with a CSV file: the notice appears above the grid and the grid still fills the rest of the window.

Not yet run in a real window (as of 1.9.1, 2026-11-29). Automated coverage differs per item and is stated on each. Nothing below was run in VS Code. Set `markcopy.hiddenText.warn` back to true first (the step above turns the notice off).

- [ ] With a saved file open only as a MarkCopy preview (no source tab), click a run on line 1: the source editor opens with the cursor on the run and stays in front; the tab does not swap back to the preview. No automated test.
- [ ] Tab to a run's line and column link in the preview, then change the file from outside the preview (a split editor click would move focus away, so use an external edit or a revert) so the notice redraws: keyboard focus stays on the same link and it stays in view. Then delete a whole earlier line: focus stays on the same run, now on an earlier line, not on the run that took its old position (runs are matched by their characters, and by order among runs with identical characters). Delete the focused run itself: focus moves to the run list (or its summary while the list is closed). jsdom covers both (#295). Repeat in a pane about 300 px wide where a run's row is taller than the list. jsdom with a mocked layout covers the redraw only.
- [ ] Open file A's notice, open its **Show the runs** list, scroll it and focus a later link. Then switch the panel to file B (which also has runs): B's list starts at the top with nothing focused. To check the queued copy, put a known value on the clipboard first and have A's **Copy without hidden characters** click delivered after the switch: the clipboard still holds the known value. A plain switch with no click in flight leaves the clipboard untouched either way, so it proves nothing about the copy. jsdom covers the list state; the host document check has no real-window run.
- [ ] Clean copy, with one flagged character so the notice and button appear. Make a Markdown file holding the five samples `E = mc²` with U+2062, `2` U+2062 `3` U+2062 `sin` U+2061 `(x)`, a keycap `2️⃣` U+2062 `3`, Korean jamo with fillers, and a Thai word break inside `**bold**`, plus a separate line with a zero-width space (U+200B) between two Latin letters. The five samples alone give zero warnings, so the notice would not show. Open the preview: the notice reports one run. Click **Copy without hidden characters** and paste into a new Markdown file: the U+200B is gone, every operator, filler and break in the five samples is still there, and that file shows no notice. Automated: the scanner unit tests (`tests/hiddenText.test.ts`) check that cleaning keeps the samples and a rescan finds nothing; the jsdom test stops at the webview posting `copyCleanSource`. The host's clipboard output and the paste are manual only.

### Settings, themes, and sync

- [ ] Right-click -> **Preferences** -> **Theme**: Auto, Light, Dark, and Green on black all apply immediately and persist to `markcopy.theme`.
- [ ] Green on black is pure `#00ff00` on black (not a soft mint), and copied/exported output still forces light styling.
- [ ] **Sync scroll**, **Auto-open preview**, **Math**, **Footnotes**, and **Wrap code lines** toggles under **Preferences** write through to settings; **MarkCopy Settings...** (also under **Preferences**) and the gear icon both open the MarkCopy settings page.
- [ ] Every setting under **Preferences** still applies from the menu: **Theme** (all four), **Sync scroll**, **Auto-open preview**, **Math**, **Footnotes**, **Wrap code lines** and **After Export** (all four) each take effect and show in settings. The host accepts only these seven keys from the page (`src/messages/settings.ts`), so a row that silently does nothing means the allow-list and the menu have drifted apart.
- [ ] Right-click to open the menu, then dismiss it each way: click on empty page, press Escape, click into the text editor beside the preview, and switch to another window. Each closes every panel, submenus included. Repeat on a CSV grid, a sheet, a deck and a Word document.
- [ ] Arrow keys navigate the menu: Down/Up move between rows, Right or Enter opens a submenu (**Copy as**, **Preferences**, **Theme**), Left or Escape steps back out, and Enter/Space activates the highlighted row.
- [ ] ☑ With sync scroll on, scrolling the editor scrolls the preview to match, and scrolling the preview scrolls the editor to match.
- [ ] ☑ Neither surface fights the other: drag the preview's scrollbar slowly and it keeps going where you put it instead of jumping back to a block boundary. Same for the editor.
- [ ] ☑ Sync scroll tracks part way through a long block (a big code block or table) rather than snapping between blocks, and reaches the very bottom of the preview when the editor is scrolled to the end.
- [ ] ☑ With **Sync scroll** off, neither direction follows: scrolling the editor leaves the preview alone, and scrolling the preview leaves the editor alone.
- [ ] **MarkCopy: Save as PDF** asks where to save, writes a `.pdf` there, and shows a dialog offering to open it. No browser window and no print dialog appear on the way.
- [ ] ★ **Preferences** > **After Export**: export once with each choice, as PDF, Word and PowerPoint. **Open in Default App** opens the system's app, **Open in VS Code** opens a tab, **Ask Each Time** shows a dialog that stays until answered and whose three buttons each work (**Close** and Escape open nothing), and **Do Nothing** opens nothing. In a Remote-SSH or container window the dialog offers only **Open in VS Code**.
- [ ] In a remote window (SSH, a container or WSL) with **After Export** at **Open in Default App**, export once and write down what happens. This has not been tried: the file is on the other machine, and reading the code suggests that nothing opens and nothing says so.
- [ ] The exported pages carry **no filename header and no URL footer**.
- [ ] Nothing is clipped or shunted onto a page of its own: a code block longer than a page splits across pages, a very long code line wraps instead of being cut off at the right margin, a table taller than a page splits with its header row repeated on each page, and there is no blank page at the end.
- [ ] Code block, table header, and blockquote backgrounds are present in the PDF (not flattened to white), diagrams and equations are intact, and the text is selectable.
- [ ] Setting `markcopy.pdf.pageSize` to `A4` changes the exported page size.
- [ ] Setting `markcopy.pdf.browserPath` to a nonsense path still asks where to save, then fails with a readable error naming that path and offering **Print from Browser**; taking it opens the preview in your browser with the print dialog.
- [ ] Headless export scratch directories are cleaned up after success or failure. Manual print previews use a separate `markcopy-pdf-preview-*` directory under `print-preview` in the extension's global storage that is removed after 15 minutes or swept at the next startup if left to expire. Stray `.html` files left in the global storage folder by an older version are deleted at startup.
- [ ] Export a preview with a local image and a controlled HTTPS image. The local image appears on both print routes. The HTTPS image makes a request only when `markcopy.allowRemoteImages` is enabled. Check both headless export and **Print from Browser**.
- [ ] Exporting over an existing PDF that then fails leaves the old file intact: point `markcopy.pdf.browserPath` at a nonsense path, export onto a PDF you already have, dismiss the error, and confirm the original still opens and is unchanged.
- [ ] Exporting a CSV grid wider than the page fits every column onto the paper rather than cutting off the right-hand ones, including after dragging a column divider to widen it in the preview first.

### Auto-scroll

- [ ] Press the auto-scroll button in the pill (after the lock and pencil), or right-click the page and choose **Start Auto-scroll**: the page glides down, the button stays lit, and a puck with **Play**/**Pause**, **-** and **+** appears in the bottom-right corner. The menu row now reads **Stop Auto-scroll**.
- [ ] Click ordinary text on the page first, so that no button has focus. **+** speeds it up downward; **-** slows it and, past the slowest speed, turns it around to scroll up. **Space** pauses and resumes, **Up** and **Down** and **+** / **-** change the speed (**Left** and **Right** do not), and **Escape** stops it. With focus on the puck's **+** or **-**, **Space** presses that button instead.
- [ ] Let it reach the end of the document: it stops by itself. Scroll by hand while it runs: it carries on from where you left the page.
- [ ] Edit the file while it runs: the preview redraws and the scroll carries on. While it plays, scrolling the source does not move the preview; paused, the source leads again.
- [ ] Right-click the puck: **Small**, **Medium**, **Large** and **Extra large** change its size.
- [ ] In a PDF, right-click a page and choose **Start Auto-scroll**, or press the auto-scroll button on the floating toolbar: the document glides, the puck appears above the toolbar, and the same keys work.

### Save as Word

Most of this is automated in `tests/docxExport.test.ts`, which asserts against the generated OOXML. What it cannot check is whether Word agrees, so open the file and look. A `.docx` that Word refuses is the failure mode to watch for: it presents as a repair prompt or a flat "cannot be opened", never as a partial render.

- [ ] **MarkCopy: Save as Word Document** asks where to save, writes a `.docx`, and shows a dialog offering to open it. Word opens it **without a repair prompt**.
- [ ] ★ Headings appear in Word's **Navigation Pane** (View > Navigation Pane), nested by level, and clicking one jumps to it.
- [ ] ★ **Read Aloud** (Review > Read Aloud) reads the document in order, announces headings, and speaks each image's alt text rather than skipping it.
- [ ] ★ Word's **Accessibility Checker** (Review > Check Accessibility) reports no missing alt text and no missing document title for a document whose images all have alt text.
- [ ] Exporting a document with an image whose alt text is empty finishes, but the dialog shown afterwards says so and gives the count (with **After Export** set to anything but **Ask Each Time**, a notification says it).
- [ ] A table arrives as a real Word table with its header row **bold and shaded**, and selecting the header row shows **Repeat Header Rows** turned on (Layout > Repeat Header Rows).
- [ ] Bulleted and numbered lists are real Word lists (the marker is not selectable as text), nested items are indented a level, and two separate numbered lists both start at 1.
- [ ] A Mermaid diagram and an equation both arrive as images; right-click each and check **View Alt Text** shows the Mermaid source and the LaTeX respectively.
- [ ] Code blocks are monospace and shaded, keep their syntax colors, and keep their indentation.
- [ ] Links are clickable and land on the right target; a link to a heading in the same document jumps to that heading rather than opening a browser.
- [ ] The exported file opens in **Google Docs** and **LibreOffice Writer** too, with headings, tables, lists and images intact.
- [ ] **Save as Word…** from the right-click menu of a CSV grid and of a sheet preview exports the grid as a Word table, with no row-number gutter and no tab strip.

### Save as PowerPoint

The generated file is checked in `tests/`; whether PowerPoint accepts it is not, so open it and look.

- [ ] **MarkCopy: Save as PowerPoint** asks where to save, writes a `.pptx`, and offers to open it. PowerPoint opens it **without a repair prompt**.
- [ ] A `---`, an `#` and a `##` heading each start a new slide, and the heading is that slide's title.
- [ ] Lists are bulleted at their indent level, a table is a real PowerPoint table with its header row marked, and links are clickable.
- [ ] Images show, with their alt text under **View Alt Text**. A Mermaid diagram and an equation arrive as pictures.
- [ ] A slide with more content than fits runs past the bottom edge and is not split, and the message after saving says how many slides likely ran over.
- [ ] With `markcopy.pptx.slideSize` set to `4:3`, a new export has 4:3 slides.

### Markdown comments

Needs a Markdown file with a few paragraphs, a table, a list and a code block, and a second window of the same file. Tried by hand in the Extension Development Host only for **Add Comment**, the highlight and the menu; the rest of this list has not been run in a real window.

- [ ] Select a few words in a paragraph, right-click: **Add Comment** is in the selection group and **Show Comments** (or **Hide Comments** when the panel is open) is in the document group. With nothing selected, or a selection that starts in a paragraph and ends past the document (the notice, the pill), **Add Comment** is absent.
- [ ] **Add Comment** opens the panel with the note field focused and the quote shown; Enter saves, the words turn yellow with a solid underline (other comments yellow with a dotted one, never the blue of a selection), the card appears selected, and `<name>.md.review.yaml` and `<name>.md.review.md` exist beside the file. Escape cancels a draft.
- [ ] A selection across two paragraphs, across a list and in a table cell each save and colour the right text. Selecting inside a block being edited (**edit mode**) offers no **Add Comment**.
- [ ] Click a card: the page scrolls to the text and its colour gets stronger. Click coloured text: its card is selected.
- [ ] Edit the document above a comment (add paragraphs): the comment still colours the same words after the preview redraws. Delete the commented words: the card moves to **Text not found** and keeps its text. Undo: it goes back.
- [ ] Two paragraphs with the same sentence, a comment on the second: after editing the first, the comment is still on the second.
- [ ] Light, Dark and Green on black themes: the coloured text, the active colour, the panel, the cards and the focus ring are all legible. At a narrow pane (under 720 px) the panel is a sheet below the page.
- [ ] Copy a paragraph that holds a comment, and **Copy Whole Document**, **Save as Word** and **Save as PDF**: the output has no panel text and no colour.
- [ ] On the selected card, tick **Done**: the card shows Done and `done: true` is written, nothing else in the file changes. Untick it. Press **Edit**: the field opens focused with the text; Escape leaves the note as it was; change it and press Enter: the card and the file show the new text, with the quote and lines untouched. Edit the `.review.yaml` in another window while editing: the panel keeps what you typed.
- [ ] Delete a card, then **Restore nX** brings it back. Edit the `.review.yaml` in another window: the panel updates. Make it invalid: the panel says Read-only and offers no **Add Comment**.
- [ ] Open the `.review.yaml` with `okstudio_video.review` from the kit (or `python -c` with `Review.load`): it validates, and `export_markdown` gives the same file as `<name>.md.review.md`.
- [ ] An untitled Markdown document has no **Show Comments** row.

## Spreadsheet preview (.xlsx)

Open [sample.xlsx](../sample.xlsx) (repo root). It has three sheets (one hidden), a merged title, dates, currency, a percentage, a formula with a stored result, and a formula without one.

- [ ] ☑ It opens as a grid, not as binary junk or an error, with sheet tabs along the top.
- [ ] ☑ The column headers are letters (A, B, C) and the row numbers are the sheet's own: the sample jumps from row 1 to row 3, and the gutter shows that rather than renumbering.
- [ ] ☑ Dates read as `2023-03-15`, currency as `1,234.50`, and the margin as `15.3%`. None of them appear as raw numbers like `45000` or `0.153`.
- [ ] ☑ The title in row 1 spans three columns (a merged cell).
- [ ] ☑ `SUM` shows its stored result, `11110.75`. `AVERAGE`, which has no stored result, shows a muted marker rather than an empty cell, and hovering it explains why.
- [ ] ☑ The tab strip shows **Summary** and **Notes** but not **Scratch**, which is hidden. Clicking **Notes** switches sheets and the tab strip follows. (Automated as far as the click asking the host to switch; that the host then re-reads the workbook is manual.)
- [ ] ☑ Right-click the grid -> **Copy as** -> **CSV**, paste into a spreadsheet: real cells, **no row-number column and no A/B/C header row**, and the first pasted row is the sheet's own first row.
- [ ] ☑ Right-click -> **Copy as** -> **Markdown**: a real Markdown table (pipes and a `| --- |` separator line), not raw `<table>` HTML. The merged title row is padded to the full width, and there is no A/B/C row and no row-number column.
- [ ] ☑ Cells cannot be edited: clicking one and typing does nothing, and there is no edit caret. (A workbook is read-only in MarkCopy by design.)
- [ ] All four `markcopy.theme` values render the grid and the tab strip legibly, green included.
- [ ] ☑ **Save as PDF** from the right-click menu exports the active sheet, with no tab strip and no row-number gutter on the page. (Automated as far as what the webview hands the host to print; the page itself is manual, because the export drives a real browser through a save dialog.)
- [ ] Editing the workbook in a spreadsheet application and saving re-renders the open preview.
- [ ] ☑ Renaming a `.txt` to `.xlsx` and opening it gives a readable message, not a blank panel.

## Word preview (.docx)

Open [sample.docx](../sample.docx) (repo root), then a real document of your own from Word that has headings, nested lists, tables with merged cells, images, tracked changes, and links.

- [ ] The document opens in the preview, not as binary or in a "cannot open" error. A `.docm` and an uppercase `.DOCX` do too.
- [ ] A `.docx` saved with **Encrypt with Password** shows the password-protected notice with its method, never a password prompt. The same for a `.xlsx` and a `.pptx`.
- [ ] The sample shows a title and headings at distinct sizes, a nested bullet list, a numbered list with a lettered sub-item, and a footnote with a back arrow at the end.
- [ ] Tracked changes read as the final text: in the sample, "is approved" shows and "was drafted" does not. Turn tracking on in a real document, delete and insert some text, and check the same.
- [ ] A table with a vertically merged cell and a spanning cell draws the merge, and the header row is marked. In a real document, a nested table renders inside its cell.
- [ ] The picture has its alt text (hover it, or check **Copy as** > **Markdown**). A pasted-in EMF or WMF shows a labelled placeholder rather than a broken image.
- [ ] A web link and a mail link are clickable and open the browser or mail client. A bookmark link (a table of contents entry, or "numbers" in the sample) scrolls to its target. A `file:` link is plain text.
- [ ] Monospace text (Consolas, Courier New) shows as code, and consecutive code lines form one block.
- [ ] A document with equations (Insert > Equation in Word: a fraction, a root, a sum with limits, a matrix, an aligned equation) draws them as typeset math, display equations on their own line and inline ones in the sentence, legible in light, dark, and green themes. Right-click one: **Copy as** > **LaTeX** puts the LaTeX on the clipboard (paste it into a LaTeX editor or [katex.org](https://katex.org) and it renders the same equation) and **Copy Equation** pastes an image. With `markcopy.math` off, each equation shows its LaTeX as code instead.
- [ ] Select text and right-click: **Copy Selection**, **Copy as** > **Markdown**, and a table's **Copy Table** / CSV work; **Search Google** works on a selection; **Save as PDF** and **Save as Word** export the whole document.
- [ ] Copy the whole document as rich text and paste into Word and Google Docs: headings, lists, tables and the image come across.
- [ ] Light, dark, and green themes are all legible; the image and table borders are visible in each.
- [ ] A header shows once at the top and a footer once at the bottom, muted, with no page number. **Copy Whole Document**: neither is in the paste.
- [ ] Text boxes and shapes with text show as bordered boxes under their paragraph, once each. A document with a comment shows the highlighted range with a small marker and a Comments list at the end (replies nested, resolved labelled); the marker link scrolls to the comment and the arrow goes back. Paste a whole-document copy into Word: the commented words are plain, with no highlight, marker, or comments.
- [ ] A text box that contains a picture shows the picture once, inside the box. Select text across a comment marker and the Comments list, **Copy Selection**, and paste into a plain-text editor: the comment markers and Comments text are absent, paragraphs are on separate lines, and table cells are tab-separated.
- [ ] A document that repeats one large image many times shows every copy. One that repeats a chart many times shows the first copies, then placeholders and a note at the end that some repeated images or charts are not shown.
- [ ] A document or deck well over 25 MB of photographs (a dozen 4000 px camera JPEGs) opens with its text visible before the pictures finish filling in, and every picture shows. Re-save it from Word or PowerPoint while the preview is open: it redraws with every picture, none blank. **Save as PDF**, **Save as Word**, **Save as PowerPoint**, and **Copy Whole Document** pasted into Word each carry the pictures, and the exported file is far smaller than the source (pictures are downscaled to 2048 px on the long side). **Copy as** > **Markdown** on a selection with a picture gives a `data:` image, not a `blob:` URL.
- [ ] A chart shows as a table under a caption with its title and type. Right-click it: **Copy as** > CSV and TSV paste into a spreadsheet with a header row and one column per series.
- [ ] Replace the file on disk (re-save from Word): the preview redraws. Open a text file renamed to `.docx`: the panel says it is not a document rather than failing to open.

## PowerPoint preview (.pptx)

Open [sample.pptx](../sample.pptx) (repo root), then a real deck of your own with pictures, a table, a chart and speaker notes.

- [ ] The whole deck opens as one scrolling column of slides, each laid out as in PowerPoint. A `.pptm` opens too.
- [ ] Speaker notes appear under their slide, and go away with `markcopy.pptx.showNotes` off.
- [ ] A chart, SmartArt, an embedded object or a video shows a labelled placeholder, never a blank.
- [ ] Right-click a slide: **Copy Block**, and **Copy as** > **Markdown** and **PNG**, take that slide. With text selected, **Copy as** > **Markdown** gives only that text. Copy a slide with a large photo as Markdown and at once copy another slide: the paste is the second slide. A table on a slide offers **Copy Table** and its CSV and TSV.
- [ ] Right-click a slide with nothing on it, **Copy as** > **Markdown**: a toast says "Nothing to copy" and the clipboard keeps what it had.
- [ ] Copy as Markdown a slide table, and a Word table, whose cell holds several paragraphs or bullets: the cell stays on one row and the cells after it keep their values.
- [ ] **Copy Whole Document** pasted into Word reads in order: titles as headings, lists as lists, pictures present.
- [ ] **Save as PDF**, **Save as Word** and **Save as PowerPoint** each take the whole deck.
- [ ] With `markcopy.pptx.maxSlides` below the deck's slide count, the preview stops there and says how many slides it hid.
- [ ] Light, dark, and green themes are all legible.

## Executable info preview (.exe, .dll)

Open a few real files from a Windows machine in the Extension Development Host (each opens on a confirmation page; press **Read this file** on each, as the first checklist rows below say): `notepad.exe` from System32, `kernel32.dll` (many exports, an embedded signature), a 32-bit `cmd.exe` from SysWOW64, a .NET Framework assembly such as `System.dll`, a large installer or application executable, and an unsigned `.exe` you built yourself. Never run any of them for this pass: the preview must not.

Measured so far, manually on Windows 11 on 2026-11-22 with a script over the parser (not through the extension host): `notepad.exe`, `kernel32.dll` (1,698 exports, embedded signature), VS Code's `Code.exe` (237 MB; the metadata was read in 9 reads totalling about 555 KB), .NET Framework `System.dll` (IL-only, strong-named), and a 32-bit `cmd.exe`. Icons were extracted by the same script and looked at as PNG files: `hh.exe` (48 px), `winhlp32.exe` and `pifmgr.dll` (32 px), all three bitmap icons decoded with their transparency, and the 256 px PNG icons of `notepad.exe`, `cmd.exe`, `regedit.exe` and `Code.exe` passed through. Export counts were compared with the number of non-zero entries in each export address table, on the three libraries a review found miscounted: `shell32.dll` 843 functions in 2,001 ordinal slots, `comctl32.dll` 181 in 421, `ws2_32.dll` 196 in 500. The same run confirmed that `Code.exe`, whose manifest lists the common controls library before anything else, no longer shows that dependency as its own identity. **None of the rows below has been checked in the editor yet**: opening a file in a dev host, the menu, the themes and the exports are unverified.

- [ ] Opening a file shows only its name, its size and a **Read this file** button, and says it has not been read: no version, hash, signer or table. Nothing else about the file is on the page.
- [ ] Pressing the button (it changes to "Reading..." and cannot be pressed twice) replaces the page with the file's page.
- [ ] Open a second file of the same kind after reading the first: it asks again. The first file's page stays read.
- [ ] On a page waiting for confirmation, run **MarkCopy: Read This File** from the Command Palette, without the mouse: the file is read. The command is greyed out when any other editor is active.
- [ ] Turn `markcopy.fileInfo.confirm` off in Settings: a file opened afterwards is read at once, and a page that was still waiting reads without being reopened. Turn it back on and a newly opened file asks again.
- [ ] After a file has been read, change it on disk: the page redraws without asking again.
- [ ] After the first step, each file reads into the preview, not VS Code's "file is binary" notice. An uppercase `.EXE` and a `.dll` do too.
- [ ] The file's icon is above its name and matches the one Explorer shows, with a transparent background in every theme. `kernel32.dll` shows no icon and no gap. An old program with only small bitmap icons (`hh.exe`, `winhlp32.exe`) shows its icon at natural size, not blurred.
- [ ] The Version table matches Explorer's Properties > Details for the same file: description, product, company, file and product versions, copyright, original file name.
- [ ] The SHA-256 matches `Get-FileHash -Algorithm SHA256 <file>`. A file over 256 MB shows "Not computed" and still opens at once.
- [ ] A signed file shows its signer, organization, issuer and validity dates, public key size and SHA-1 thumbprint matching `Get-AuthenticodeSignature <file>` (`SignerCertificate`), and the page says nothing is verified. A catalog-signed file (many Windows components) shows no embedded signature, which is expected.
- [ ] The File table is plausible: architecture ("Any CPU" for the .NET assembly), PE32 or PE32+, subsystem, build time (or "not recorded" for a reproducible build), minimum Windows version, entry point, appended data on an installer.
- [ ] Permissions and protections shows the manifest's execution level and the loader mitigations (ASLR, DEP, Control Flow Guard with its count of CFG target-table entries) for a modern executable, the stack cookie, EH continuation and CET rows for a 64-bit one, SafeSEH for a 32-bit x86 one, and large address aware for that one. Compare `kernel32.dll` against `python -I -c "import pefile"` (`DIRECTORY_ENTRY_LOAD_CONFIG`) if in doubt.
- [ ] A Visual C++ build (for example `notepad.exe`) shows a Build tools block with its linker and compiler versions and no checksum warning; a MinGW build shows real section names such as `.text` and `.debug_info` instead of `/4`; a program with no linker record shows no Build tools block.
- [ ] Sections, Imports (loaded at start or on first use) and Exports are present; `kernel32.dll` lists its export count and only the first 100 names. `shell32.dll`, whose ordinals have gaps, shows 843 functions and says its ordinals run to 2,001.
- [ ] No row, link or menu item launches the file. Right-click: there is **no Open in Default App**; **Reveal in file manager** works.
- [ ] A text file renamed to `.exe` shows a notice in the panel, not a crash and not a blank page. So does a truncated copy of a real executable and a 16-bit or DOS executable.
- [ ] Select text and right-click: **Copy Selection**, **Copy as** > **Markdown**, a table's **Copy Table** and its CSV and TSV work; **Search Google** works on a selection; **Save as PDF**, **Save as Word** and **Save as PowerPoint** export the whole page.
- [ ] Light, dark, and green themes are all legible, including the tables, notes and the signature caveat.
- [ ] A file on a virtual or remote file system opens if it is under 64 MB, and over that shows a notice.

## Package info preview (.deb, .rpm, .msi, .dmg, .pkg, .apk, .jar, ...)

Open real files in the Extension Development Host, one or two per family below, pressing **Read this file** on each. Never install, run, mount or open any of them outside the preview for this pass: the preview must not either. Get a Debian package from a distribution mirror, not from a build you trust less than the page's claims.

Measured so far, manually on Windows 11 on 2026-11-23 with scripts over the readers (not through the extension host):

- Windows Installer: 7 real `.msi` files from 45 KB to 906 MB compared with Windows Installer's own database API (property count, product name, version, install scope, language and the row counts of eight tables). All matched, and each was read in under 25 ms.
- Debian: a Debian `hello` package (xz control archive) and an Ubuntu one (zstd) compared with an independent extraction of the control file. RPM: a Fedora `hello` package compared with an independent header parse. Alpine: the `musl` package.
- ELF: three real shared libraries (x86-64 and AArch64) and one statically linked Go executable compared with `file` and an independent header reader. No real kernel module or AppImage was checked.
- ELF CET, BTI and PAC rows: six clang and lld shared libraries (x86-64, i386, AArch64) read by script, with the bits as expected. No independent reader (`llvm-readelf` is not installed), no GCC build and no executable was checked.
- macOS installer: two real signed packages (one product archive, one flat component package), file lists and signer names compared with an independent read of the table of contents.
- Disk image: one real image; sector count, partitions, checksum and signature location compared with an independent read of the trailer. No encrypted or multi-segment image was checked.
- Encryption labels: zips made with 7-Zip `-mem=AES128`, `-mem=AES256` and `-mem=ZipCrypto` (and an AES-256 copy named .jar) compared with `7z l -slt`; the labels matched its Method column. A .xlsx and a .docx encrypted with msoffcrypto-tool (Agile, AES-256, SHA512) gave the password-protected notice with that method. Not checked: Standard (2007) or Extensible encryption from a real Office, PKWARE strong encryption, a mixed zip from a real tool, a real `.pptx`, and the notice on screen in the Extension Development Host.
- Zip-based: a real VS Code extension (entry count and totals against Python's `zipfile`), a JRE's `jrt-fs.jar`, the `six` wheel, and one real Android debug build (package, versions, SDK levels, permissions and components against `aapt2`). No real NuGet package was checked.

Memory audit, 2026-11-23: an adversarial pass over the readers, with generated files run one at a time in a separate process under a 4 GB heap limit, found six that aborted the process and several that held it for seconds. The same files were run again after the fixes, each in its own process under a 1 GB limit:

| Input                                                                         | Size   | Before                       | After                          |
| ----------------------------------------------------------------------------- | ------ | ---------------------------- | ------------------------------ |
| Android package, string pool naming one string 100,000 times                  | 642 B  | abort at 4.2 GB after 28 s   | 15 ms, 6 MB heap, a warning    |
| Windows Installer, 65,000 Property rows naming one string                     | 862 KB | abort at 4.2 GB after 11.6 s | 17 ms, 7 MB heap, a warning    |
| Windows Installer, large `_Columns` table                                     | 4 MB   | 9.6 s                        | 13 ms                          |
| RPM, 200 files under one 2 MiB directory name                                 | 2 MB   | abort at 4.2 GB after 28 s   | 14 ms, 7 MB heap               |
| RPM, forty tags over one region of eight million strings                      | 23 MB  | 35 s, 2.5 GB                 | 42 ms, 16 MB heap, a warning   |
| Debian package, Zstandard frame with a 1.9 GiB window behind skippable frames | 250 B  | 1.97 GB buffer, 10.9 s       | 11 ms, a warning               |
| Debian package, 420,000 empty gzip members                                    | 8 MB   | 4.7 s                        | 15 ms, a warning               |
| Debian package, 15 MiB checksum list of short lines                           | 15 KB  | about 150 MB                 | 83 ms, 6 MB heap               |
| Alpine package of tar long-name headers                                       | 3 MB   | 1.9 s, quadratic             | 48 ms                          |
| macOS installer, 1 MiB directory name with 1,000 children                     | 1.3 KB | 1.6 GB heap, a 210 MB page   | 30 ms, 7 MB heap, a 59 KB page |
| macOS installer, 8 MiB directory name with 5,000 children                     | 9 KB   | abort after 16.6 s           | refused in 1 ms                |
| macOS installer, 16 MiB table of contents of empty elements                   | 16 KB  | 1.14 GB heap                 | refused in 1 ms                |
| Disk image, 3 MB property list of empty elements                              | 3 MB   | 230 MB heap                  | 22 ms, 11 MB heap, a warning   |

Peak resident memory after the fixes was between 63 and 132 MB for every row, most of it the Node process itself. The measurements are from one Windows 11 machine, by script, not in the extension host, whose own heap limit was not measured. Each case has a regression test that builds it at a size where the old code would have cost a few hundred megabytes and asserts the heap grows by under 64 MB. Three gaps that first pass left were closed the same day:

- **The executable reader, with generated files.** 29 attack files built with the test fixture and by patching bytes (1,024 libraries aliasing one 20,000-entry thunk region, resource directories that point at themselves, 4,096 entries at every level, manifests of 256 KiB of empty or deeply nested elements, 32 certificates of 64 name fields, a 1 MiB junk certificate blob, 96 overlapping sections, icons whose headers lie), each run in its own process, plus 6,000 mutated images in one. No crash, no runaway and nothing thrown but `PeError`: the worst took 34 ms and 77 MB. It found two gaps short of that, both fixed: a file under 1 MB whose two thousand import descriptors shared one long name made a 3 MB page (the page now draws the first 500 libraries), and a PNG icon, which goes to the webview unchanged, was checked only for its signature and size (it must now open with a whole header chunk, be eight bits a channel and be at most 512 KiB).
- **Redraws when the file changes.** A test with a file watcher that fires on demand showed 300 change events starting 301 simultaneous draws, each of which reads the file and, for these two previews, hashes all of it. `tests/ooxmlRedraw.test.ts` pins the fix in `src/ooxmlEditor.ts`: one draw at a time, a burst during a draw costs exactly one more, events with nothing running are gathered for 250 ms, and nothing draws or posts after the tab closes. This applies to every preview built on that scaffold, the workbook, deck and Word previews included.
- **In the extension host itself.** `test-integration/hostileFiles.test.ts` runs inside the extension host of a real VS Code, in CI only, and measures the host from within. On the GitHub runner on 2026-11-23: the 250-byte Debian package grew the heap by 17 MB, the 642-byte Android package by under 1 MB, and the 1.3 KB macOS installer by 3 MB, with no stall over 18 ms; a 4 MB file rewritten 60 times with its preview open grew it by 1 MB with no stall over 1 ms. The test fails past 256 MB of heap growth, 768 MB of resident growth or a 3 s stall.

Zstandard stalls, 2026-12-06: two damaged blocks that keep `fzstd` 0.1.1 running, the first found by the nightly fuzz run and the second by reading the decoder. Each is one frame, decoded on Windows 11 with Node 24.22.3 by script, not in the extension host, where the worker's 15 second limit ended the read:

| Input                                                             | Size | `fzstd` as published | `src/pkg/fzstd.ts` |
| ----------------------------------------------------------------- | ---- | -------------------- | ------------------ |
| Huffman weights whose table gives one symbol every state          | 21 B | does not return      | refused in 1 ms    |
| 98,047 sequences of 64 KB each, for a block that may hold 128 KiB | 18 B | 67.5 s               | refused in 1 ms    |

The vendored decoder was also compared with Node's own Zstandard on 600 generated files (135 MB in all, six compression levels, some with small windows or checksums), and every one decoded to the same bytes.

Isolation, 2026-11-23: the readers now run in a worker thread (`src/isolate.ts`, a 256 MB heap limit and a 15 second limit) and a file's page is read only on request. Measured on Windows 11 by script in plain Node, not in the extension host:

- Through the real bundled `dist/fileInfoWorker.js`, `notepad.exe` read in 33 ms and a Debian package in 40 ms.
- A worker written to allocate without bound was ended at a 64 MB limit in 98 ms, and the starting process's memory was up 2 MB.
- A worker written to loop forever was ended at its time limit.
- A worker that exits without answering, and a missing worker script, each produce a notice.

What this does not show: that worker threads behave the same inside VS Code's extension host (the integration tests check that, in CI, and had not run for this change when this was written, so it is not claimed to work in the editor); and nothing here bounds memory allocated outside the JavaScript heap (typed arrays, a WebAssembly memory), which the readers' own caps bound. A worker is a thread in the same process, not a sandbox.

Still not measured: the extension host on Windows or macOS (the runner is Linux), and a preview open on a file that is rewritten for minutes rather than seconds.

On 2026-11-23 a Debian package was opened in the Extension Development Host and its page drew, which is the only check made in the editor so far; that pass is what showed the page as a narrow table beside a wide empty panel. The layout that replaced it (two columns of sections, facts tables without a header row, long one and two column grids drawn several to a line, the size and hash second) was then checked by headless Chrome screenshots of the rendered markup with the real `media/preview.css`, not in the editor: a `.deb`, an `.rpm`, an `.msi`, an Android `.apk`, a macOS `.pkg`, `notepad.exe` and `kernel32.dll`, in the dark, light and green themes, at 1500, 1100 and 760 px wide. **The rows below are otherwise unchecked in the editor**: the menu, copy and the exports are unverified, and so is the icon, which the screenshots drew from an inline image where the editor sends it as a separate message.

Every format:

- [ ] Opening a file shows only its name, its size and a **Read this file** button, and says it has not been read: no version, hash, signer or table. Nothing else about the file is on the page.
- [ ] Pressing the button (it changes to "Reading..." and cannot be pressed twice) replaces the page with the file's page.
- [ ] Open a second file of the same kind after reading the first: it asks again. The first file's page stays read.
- [ ] On a page waiting for confirmation, run **MarkCopy: Read This File** from the Command Palette, without the mouse: the file is read. The command is greyed out when any other editor is active.
- [ ] Turn `markcopy.fileInfo.confirm` off in Settings: a file opened afterwards is read at once, and a page that was still waiting reads without being reopened. Turn it back on and a newly opened file asks again.
- [ ] After a file has been read, change it on disk: the page redraws without asking again.
- [ ] After the first step, each file reads into the preview, not VS Code's "file is binary" notice. An uppercase extension does too, and so does `libfoo.so.1`.
- [ ] The page ends with a File section whose format and size are right and whose SHA-256 matches `Get-FileHash -Algorithm SHA256 <file>`. A file over 256 MB shows "Not computed" and still opens at once.
- [ ] No row, link or menu item installs, runs or opens the file. Right-click: there is **no Open in Default App**; **Reveal in file manager** works.
- [ ] A text file renamed to each extension shows a notice in the panel, not a crash and not a blank page. So does a truncated copy of a real package.
- [ ] An encrypted `.7z`, `.rar`, `.kdbx`, `.age`, `.gpg` and `.p12` each show an **Encryption** table that matches how the file was made, and none asks for a password.
- [ ] A `.pem`, `.key` or `.asc` file opens as text; **Reopen Editor With...** > **MarkCopy Key File Info** shows its page. A LUKS image opens with **MarkCopy: Open as Package Info**.
- [ ] Select text and right-click: **Copy Selection**, **Copy as** > **Markdown**, a table's **Copy Table** and its CSV and TSV work; **Search Google** works on a selection; **Save as PDF**, **Save as Word** and **Save as PowerPoint** export the whole page.
- [ ] Light, dark, and green themes are all legible, including the tables and notes.
- [ ] A file on a virtual or remote file system opens if it is under 64 MB, and over that shows a notice.
- [ ] Any signature section names who the file claims signed it and says nothing was verified.

Linux packages (`.deb`, `.rpm`, Alpine `.apk`):

- [ ] The fields match `dpkg-deb --info`, `rpm -qip` or the `.PKGINFO` of the same file: name, version, architecture, maintainer, description, dependencies. A Debian package with an xz control archive and one with zstd both open; one with a bzip2 or lzma control archive shows a warning and still opens.
- [ ] The page says which maintainer scripts or scriptlets exist and shows none of their text.
- [ ] An RPM's file list has sizes, `rpmlib(...)` dependencies are hidden and counted, and a signed one shows the key ID.
- [ ] An Alpine package is recognised as Alpine, not as Android.

Windows Installer (`.msi`):

- [ ] Product name, version, manufacturer, the product, upgrade and package codes, platform and install scope match the file's Properties or Orca. The table counts (files, components, features, registry values, shortcuts, services, custom actions) are plausible.
- [ ] A patch, a transform and a merge module are labelled as such and do not show the product page.
- [ ] A signed installer shows its signer; a large one opens at once.

macOS (`.dmg`, `.pkg`):

- [ ] A disk image shows its size, compression, checksum type and partitions, says whether it is encrypted and signed, and does not show the app's name or version, which it cannot read.
- [ ] A zip made with a password (7-Zip AES-256, and ZipCrypto) shows an **Encryption** row in the File section naming the method and how many entries use it, and never asks for a password.
- [ ] An installer package shows its title, identifiers, versions, install location, components, which components run scripts, the file list and the signing certificate names.

Linux binaries (`.so`, `*.so.*`, `.elf`, `.ko`, `.AppImage`):

- [ ] Type, architecture, SONAME, build ID, interpreter, stripped or not, protections and needed libraries match `readelf` or `file` for the same file.
- [ ] On an x86-64 or AArch64 library, the CET (IBT, SHSTK) or BTI and PAC rows match `readelf -n` (the `x86 feature` or `aarch64 feature` line of the GNU property note); a file with no such note shows No.
- [ ] A kernel module shows its module information; an AppImage shows its payload size and is not run.

Zip-based (`.jar`, `.vsix`, `.whl`, `.nupkg`, `.apk`):

- [ ] A Java archive shows its manifest, Maven coordinates when there are some, the class count and Java version; a signed one shows its signer.
- [ ] A VS Code extension shows its identity, engine, activation events and contribution counts.
- [ ] A wheel shows its metadata, requirements and entry points; a NuGet package its dependencies by framework and whether it carries build or install scripts.
- [ ] An Android package shows its package name, versions, SDK levels, permissions, components and how many are exported, native ABIs and the signing schemes present. One signed with scheme v2 or later shows the signer, key size and thumbprint, which match `apksigner verify --print-certs`. Its label and icon are not shown.
- [ ] A `.zip` renamed to `.jar` with none of these inside shows its contents only.

## Blender file preview (.blend)

Open a few real files in the Extension Development Host, pressing **Read this file** on each: one saved by a recent Blender (the factory scene is enough), one Zstandard-compressed and one uncompressed, one with linked libraries and external images, and a large scene. A file saved by a background (headless) Blender has no thumbnail. Blender itself is only needed to compare the numbers and for **Open in Default App**.

Measured so far, manually on Windows 11 with scripts over the reader and by hand in the preview: files saved by Blender 5.0 and 5.1, Zstandard-compressed and uncompressed, in both the Blender 5 layout and the legacy 64-bit layout (written by 5.1 with its developer option), read correctly: the factory scene's cube reports 8 vertices, 12 edges and 6 faces, and thumbnails display upright. A 152 MB compressed file (373 MB unpacked, 188 meshes, 8,806 blocks) was read in about 2.7 seconds. Files from Blender 2.x to 4.x, gzip files and 32-bit files are covered by synthetic test fixtures only, not by real files.

- [ ] Opening a file shows only its name, its size and a **Read this file** button, and says it has not been read. After the click the page fills in; with `markcopy.fileInfo.confirm` off it reads at once.
- [ ] The head shows the file name, "Blender X.Y file" and the saved thumbnail, upright at its stored size. A file saved by a background Blender shows no thumbnail.
- [ ] The File section's Blender version, file version and subversion, commit hash and commit date match the Blender that saved it; size, compression and block count are present, and the SHA-256 matches `Get-FileHash`.
- [ ] A Zstandard-compressed file and an uncompressed one of the same scene show the same Contents and Meshes; the compressed one shows its unpacked size.
- [ ] Contents lists each type of data-block with a count and names that match Blender's Outliner (Blender File view); more than 200 of a type ends in "and N more". Meshes lists vertices, edges and faces that match the statistics overlay in Blender.
- [ ] Scenes shows each scene's name and frame range.
- [ ] A file with a linked library lists the library's path and how many data-blocks come from it; a file with external images, sounds or fonts lists them under File paths, with the note that the data may also be packed.
- [ ] A copy cut short part way (truncate a copy of a real file) shows what was read with the note "Only part of this file was read: ...", not a blank page.
- [ ] A text file renamed to `.blend` shows a refusal notice in the panel, not a crash and not a blank page.
- [ ] Right-click: **Open in Default App** is present and opens the file in Blender; **Reveal in file manager** works.
- [ ] Select text and right-click: **Copy Selection**, **Copy as** > **Markdown**, a table's **Copy Table** and its CSV and TSV work; **Search Google** works on a selection; **Save as PDF**, **Save as Word** and **Save as PowerPoint** export the whole page.
- [ ] Light, dark, and green themes are all legible, including the tables and notes.

View in 3D (not yet run in a real window or against any Blender but 5.1 by hand: unit tests mock the process and never start Blender; as of this change):

- [ ] With Blender installed and a trusted workspace, a page for a file with objects shows a **View in 3D** button under "Blender X.Y file", styled like **Read this file**. Press it: a notification "Blender is exporting <name> for the 3D view" appears, then the model opens beside the page in the 3D preview with a tab titled `<name>.glb`, showing what the scene shows when opened in Blender (visible objects, modifiers applied). For a file with two scenes, only the one it was saved on appears; for an animated object saved on a later frame, the model shows it where it is on that frame.
- [ ] ★ **Blender not found**: with `markcopy.blend.blenderPath` empty and Blender off `PATH` and not in an install folder (or renamed), the page shows "Install Blender, or set markcopy.blend.blenderPath, and a View in 3D button appears here." in place of the button. Set the setting to a real `blender` and the button appears without reopening the tab.
- [ ] **Cancel** in the notification stops Blender (no `blender` process left in Task Manager), shows no error, and leaves no `.incoming-*.glb` file under `%TEMP%markcopy-blend`.
- [ ] **Failure and Try Again**: point `markcopy.blend.blenderPath` at a program that is not Blender, then at one that exits with an error. The message says what went wrong, naming the setting for a program that cannot start, and **Try Again** runs the export again. A file Blender cannot load (rename a text file to `.blend`, skip the confirmation) shows "Blender could not export this file: File format is not supported in file ...", which is the error Blender logged and not its closing "Blender quit" line.
- [ ] **Wrong path names the setting**: with `markcopy.blend.blenderPath` set to a path that does not exist, the message reads `could not run <path>: it is missing or is not an executable file this user may run [ENOENT]` and ends with the advice to install Blender or set `markcopy.blend.blenderPath`.
- [ ] **Untrusted workspace**: in Restricted Mode the page shows neither the button nor the note, and `markcopy.blend.blenderPath` is shown as restricted in Settings. Trust the workspace and the button appears.
- [ ] A file on a remote or virtual file system, a partial read (a truncated copy) and a scene with no objects (a file holding only a mesh data-block, or an empty scene) show no button. A file whose only objects are linked from a library does show it, and exports. Reload the window with a model tab open: the tab comes back showing the model.
- [ ] **A repeat click reuses the same tab**: after the model has opened, press the button again once the notification is gone. Blender runs again (a new notification), the same 3D tab shows the model again with its view fitted afresh, and no second tab appears. Press it twice quickly while an export runs and Blender starts once.
- [ ] **Reload, then click again**: with a model tab open, reload the window and press the button on the `.blend` again. The model opens in the tab that is already showing it, and there is no second tab for the same `.blend`.
- [ ] **Two windows, two models**: open the same `.blend` in two VS Code windows and press **View in 3D** in each. Each window gets its own 3D tab and its own scope folder under `%TEMP%markcopy-blend`; press it again in one window and the other window's model is unchanged.
- [ ] **Closing the tab leaves the folder**: with the model open, note its folder under `%TEMP%markcopy-blend\<scope>`; close the 3D tab and the folder is still there. Nothing removes it later, not on a reload and not after a day (set the `.markcopy-export.json` file in it to a date a month back, reload the window, and the model, the record and the folder are all still there).
- [ ] **Delete Exported 3D Models from Blender Files**: with models exported in two windows, run the command in one. A modal warns that a 3D preview tab in another window that shows one of these models loses its file; **Cancel** deletes nothing. Run it again and press **Delete**: an information message gives how many models and megabytes were deleted and how many were kept because they are open or busy (and, if any model was left alone, that it is not the file MarkCopy exported or that MarkCopy could not record which file it exported). A model a 3D tab of this window still shows is kept (and counted), the other window's model is deleted (its folder and the small `.markcopy-export.json` record stay), and clicking **View in 3D** there exports it again. Save a file of your own at a deleted model's path, then click **View in 3D**: your file is untouched, the model opens from a `-2` name. With no `markcopy-blend` folder, the command says there is nothing to delete and shows no warning.
- [ ] **Save View as PNG** in that 3D tab: the dialog opens beside the `.blend`, not under `%TEMP%`, also after a window reload. Save a second picture into the model's temp folder on purpose, then run **MarkCopy: Delete Exported 3D Models from Blender Files** (close the 3D tab first so it is not kept): the `.glb` is gone and the picture, the record and the folder are still there. Save your own file as the `.glb` at that path and run the command again: your file is kept. A model open in the built-in text editor or a diff tab of this window is kept too.
- [ ] **An oversized replacement leaves the earlier model**: with a model already open, make the scene big enough to export above 256 MiB and press the button. The preview's size message is shown, the earlier model stays open and on disk as it was, and the notification offers **Try Again**.
- [ ] A scene with a very large mesh count that exceeds the 3D preview's triangle limit (but not its size limit) shows the earlier picture with the reason in the readout, and the file on disk is the new one.
- [ ] The 3D tab's right-click menu is the 3D viewer's own (copy view, dimensions, themes); the button itself puts nothing on the clipboard.
- [ ] With a `.blend` that has a script attached (a driver or a text datablock set to register), View in 3D does not run it (Blender is started with `--disable-autoexec`).

## CSV / TSV grid

Open [sample.csv](../sample.csv).

### Rendering

- [ ] ★ The tab swaps to the grid rather than raw text, in place, with no second editor group.
- [ ] The first row is a header; it stays pinned when you scroll down, and the row-number gutter stays pinned when you scroll right.
- [ ] Rows alternate background color, and hovering a row highlights the whole row including its number.
- [ ] `units`, `revenue`, `margin` are right-aligned; `product` and `notes` are left-aligned.
- [ ] Row 2's `product` is `Gadget, deluxe` in one cell (a quoted comma did not split it).
- [ ] Row 4's `notes` contains `Customer said "finally, one that fits"` with real quotes.
- [ ] Row 5's `notes` holds both of its lines in a single cell, and the row is still one line tall (clipped with an ellipsis).
- [ ] Row 9 is short one field; it is padded with empty cells rather than shifting the columns.
- [ ] Row 10 renders `Café Ünïcode` correctly.
- [ ] Editing the file in the editor updates the grid live.
- [ ] All four themes (Auto, Light, Dark, and Green on black) style the grid, including the stripes and the gutter.
- [ ] Set `markcopy.csv.maxRows` to `3`: only 3 rows render and a note says how many of the total are hidden.
- [ ] Set `markcopy.csv.maxColumns` to `2`: only the first 2 columns render, a note says how many columns are hidden, and editing a cell in column 2 still writes to the second field of the right row.
- [ ] Turn `markcopy.csv.headerRow` off: the first row becomes ordinary data and there is no pinned header.
- [ ] Open a `.tsv` (or set `markcopy.csv.delimiter` explicitly): the delimiter is picked up correctly.
- [ ] Save a `.tsv` whose fields contain commas (e.g. `name,full<TAB>city,town`): it renders as two columns, not three. The file extension wins over what scoring alone would pick.

### Columns

- [ ] ★ Drag a column divider: that column resizes, its neighbors do not, and the cursor stays a resize cursor for the whole drag.
- [ ] Drag a column very narrow: it stops at a usable minimum instead of collapsing.
- [ ] Double-click a divider: the column snaps to fit its widest value.
- [ ] Tab to a divider and use Left/Right (and Shift+Left/Right): the column resizes; Enter auto-fits it.
- [ ] After resizing, right-click the grid: **Reset Column Widths** appears and restores the original layout. It does not appear on a grid you have not resized.
- [ ] Double-click a **header** cell, press **Escape**, then drag that same column's divider: it still resizes. (Ending an edit must not take the divider with it; likewise after committing an unchanged value.)
- [ ] Tab to a divider and press **Enter**: the column auto-fits and no cell editor opens. Left/Right resize without also moving the cell selection.
- [ ] In a CSV with a few hundred rows and many columns, widen a column, scroll well down and to the right, then edit a cell and press **Enter**: the grid stays where it was and the column keeps its width. Type a change in the text editor too: same. Insert a column: the scroll position holds and the widths go back to automatic.
- [ ] ☑ In a CSV with one column, clear a cell and use **Insert** > **Row Below**: the cleared row stays in the grid as an empty row, a new empty row appears, and the file shows `""` on both lines.
- [ ] Right-click a cell and use **Delete** > **Row**, then **Delete** > **Column**: the row, then the column, leaves the grid and the file, and the other cells keep their values. In a grid with one column, **Delete** offers **Row** only. From the row-number gutter, **Insert** and **Delete** offer rows only.

### Editing

Keep the file open in the editor beside the grid so you can watch the text change.

- [ ] ★ Double-click a cell, type a new value, press **Enter**: the grid and the file both update, and focus lands on the cell below.
- [ ] ★ **Ctrl+Z** in the text editor undoes the edit, and the grid follows.
- [ ] Select a cell and just start typing: editing begins with the typed character replacing the old value.
- [ ] **Enter** on a selected cell opens the editor with the existing value intact (F2 too).
- [ ] **Tab** commits and moves right; **Escape** discards; **Delete** clears a cell.
- [ ] **Shift+Enter** inserts a newline inside the cell; committing wraps the value in quotes in the file, and the grid still shows the row one line tall.
- [ ] Edit a header cell: the first line of the file changes.
- [ ] Type a value containing a comma (`Gadget, deluxe`): the file gains quotes around it and the grid still shows one cell.
- [ ] Type a value containing a quote: the file doubles it (`""`) and the grid shows a single quote.
- [ ] Edit row 2 (whose `product` is already quoted) and check the **other** columns in that line are byte-for-byte unchanged: editing must not reformat the rest of the row.
- [ ] Edit a cell on row 9 (the short row) past its last field: the row is padded with delimiters rather than shifting other columns.
- [ ] Edit a cell, then immediately edit the one below: no focus is lost between commits.
- [ ] Edit two cells in quick succession, committing each with Enter: **both** land in the file. (The second must not be dropped for being one document version behind.)
- [ ] Start editing a cell, then click straight onto a different cell: the edit is kept and focus stays on the cell you clicked, rather than snapping back.
- [ ] ☑ Start editing a cell, then click somewhere that is **not** a cell (the padding around the grid, the row-number gutter, the empty space past the last row): the edit is kept, exactly as it is when you click another cell. (This is the class of gesture that fires no `blur` where the engine does not move focus for it.)
- [ ] ☑ Start editing a cell, then switch to another editor tab and come back: the edit was committed on the way out, not lost with the hidden panel.
- [ ] ☑ Start editing a header cell, then drag that column's divider: the editor stays open and the column resizes, so a header can be widened while its own name is being typed.
- [ ] Double-click a cell to start editing, then click inside the value: the caret lands where you clicked and the editor stays open. Drag across part of the value: it selects, and still nothing closes. (Deliberately not ☑: jsdom has neither hit-testing nor drag selection, so the tests can only check that the editor survives a synthetic press. Where the caret actually lands is exactly what nobody can automate here.)
- [ ] ☑ Double-click again inside an open editor: the whole value is selected, so typing replaces it.
- [ ] ☑ Right-click inside an open editor: the edit stays open with its selection visible, and the menu offers **Cut** / **Copy Selection** / **Copy Cell** / **Paste** / **Select All** above the usual document rows, rather than the table's copy rows. Dismiss the menu with **Escape**: the caret is back in the editor, so typing goes into the cell and a second **Escape** discards the edit.
- [ ] Paste what you copied from that menu somewhere: it is the text that was selected. **Ctrl+C**, **Ctrl+X**, **Ctrl+V** and **Ctrl+A** work in the editor too. (Not ☑: the clipboard round-trip and the browser's own editing shortcuts are outside what the harness drives.)
- [ ] Right-click an **empty** cell you are editing: no dead copy rows, and the document rows below are still there and still work.
- [ ] With an open editor, type in the text editor beside the grid so the preview re-renders: the edit is dropped rather than written back over the newer text.
- [ ] Type in the text editor while the grid is open: the grid keeps up, and nothing is corrupted.
- [ ] Arrow keys move the selection; Tab enters the grid once rather than stepping through every cell.

### Copy and export

- [ ] ★ ☑ Right-click the grid -> **Copy as** -> **CSV**, paste into Excel or Google Sheets: real cells, and **no row-number column**.
- [ ] The pasted data round-trips the tricky rows: the quoted comma, the escaped quotes, and the multi-line cell all come back intact.
- [ ] A field with deliberate leading/trailing spaces keeps them through a **Copy as** -> **CSV** round-trip.
- [ ] ☑ Right-click a cell holding an email address or a URL: the menu leads with **Copy Email Address** / **Copy Link**, and copies just that value out of whatever text surrounds it. On an ordinary cell the top row is still **Copy Table**, with the cell's own text under **Copy as** -> **Cell Text**.
- [ ] **Copy Table** (top level) pastes into Word or Google Docs as a formatted table, striping included, readable on white even from the dark theme, and with **no row-number column**.
- [ ] **Copy as** -> **PNG** puts an image of the grid on the clipboard, again with no row-number column.
- [ ] **Save as PDF** exports the grid; every row is there, it flows across pages rather than being clipped to one screen, the header row repeats on each page, wide cells wrap instead of being cut off at the margin, and the resize handles are absent.

## PDF viewer

Open `sample.pdf` (generate it first; see [Setting up](#setting-up-a-manual-pass)).

- [ ] A PDF encrypted with an owner password only (AES-256 and RC4 variants) shows the small encryption note at the bottom left with its label and, if any, the permissions sentence, and never a password prompt from MarkCopy. An unencrypted PDF shows no note.

### Loading and navigation

- [ ] ★ The PDF opens in MarkCopy's viewer with a "Loaded 12 pages" toast, and the toolbar (bottom-right) reads `1 / 12`.
- [ ] Scrolling updates the page indicator; the current page is whichever sits under the vertical middle of the window.
- [ ] ★ Click `1 / 12`, type `7`, press Enter: the view jumps to page 7 and the label reads `7 / 12`.
- [ ] Out-of-range entries clamp: `99` lands on page 12, `0` on page 1.
- [ ] Escape (or clicking elsewhere) closes the go-to-page input without jumping.
- [ ] While the input is open, Escape closes only the input (not the context menu) and typing does not trigger viewer shortcuts.
- [ ] Tab reaches the page and zoom buttons; Enter activates them (both are real buttons).

### Zoom

- [ ] ★ Minus/plus buttons, Ctrl+plus / Ctrl+minus / Ctrl+0, and Ctrl+mouse-wheel all step the zoom (50 to 400 percent); pages re-rasterise crisp, not scaled-blurry.
- [ ] Clicking the percentage resets to 100 percent.
- [ ] ★ Scroll deep into the document, then zoom in and out several steps: the page under the middle of the window stays there, and the page indicator does not drift.
- [ ] After a zoom step, the page indicator settles on whatever page actually sits under the midline.
- [ ] ★ The fit-width button (rightmost, a page with a double-headed arrow) sizes the page to the pane (a percentage between the presets is fine) and stays lit; dragging the pane's edge re-fits it. Its tooltip and screen-reader name both read "Fit page width", and the icon is centred in its button and follows the toolbar's foreground colour in every theme.
- [ ] Any manual zoom (buttons, keys, wheel, or clicking the percentage) unlights the fit-width button and stops the re-fitting.
- [ ] From a fitted percentage, plus/minus step to the neighbouring preset level rather than jumping back to where the zoom was before the fit.

### Tools, selection, and copy

- [ ] Right-click -> **Preferences** toggles between **Hand Tool (Drag to Scroll)** and **Pointer Tool (Select Text)**.
- [ ] Select text with the Pointer tool; right-click, top-level **Copy Selection** pastes the selection.
- [ ] Right-click -> **Copy as** -> **Page N Text** and **Copy as** -> **All Text** paste the expected plain text.
- [ ] ★ Right-click a page, top-level **Copy Page N as PNG** yields a true-color page image even when the viewer shows dark or green pages.
- [ ] Right-click -> **Open in Default App** opens the `.pdf` in the default PDF reader.

### Comments

- [ ] Right-click, **Add Comment Here** drops a pin; the note saves to `<file>.pdf.mccomments.json` next to the PDF.
- [ ] Edit a note, reopen the PDF, and check that the updated note persists.
- [ ] Deleting the last comment removes the sidecar file.
- [ ] ★ With a PDF open part way down a page and zoomed in, export to the same file again: the tab shows the new version at the same place and zoom, with its comments. Repeat with the tab in the background.

### Theming

- [ ] ★ Right-click -> **Preferences** -> **Theme**: Auto, Light, Dark, and Green on black re-tint the pages; Green on black renders green-on-black phosphor in pure `#00ff00`.
- [ ] In Dark and Green on black, a PDF with photographs, a transparent logo, and a rotated picture inverts its text and background while every picture keeps its true colours, with no white box around the logo. A scanned PDF (one full-page image) still inverts as a whole. **Copy Page N as PNG** copies the page in true colours.
- [ ] Right-click -> **Preferences**, the **Dark Pages** / **Light Pages** quick toggle changes the pages for this session only (the saved `markcopy.theme` is untouched).
- [ ] Changing the theme from a Markdown preview (or settings.json) re-tints an already-open PDF.
- [ ] Open the menu and dismiss it by clicking on the page, by Escape, and by clicking into the editor beside it: each closes the menu. After **Theme** is picked, the saved `markcopy.theme` is the one chosen (the PDF viewer may write only that setting).
- [ ] Scrollbars are always visible and styled.

## STL viewer

Open [sample.stl](../sample.stl). It is a unit cube, so every check below has an obviously right answer.

### Loading and framing

- [ ] ★ The file opens in MarkCopy's 3D viewer, not as binary, and the cube is visible and centered without touching anything.
- [ ] ★ The stats overlay (bottom-left) reads `12 triangles` and `1.00 x 1.00 x 1.00`.
- [ ] The cube sits **on** the grid, not through it or floating above it. (The model is rested on the floor plane; a regression here shows as the grid slicing the model in half.)
- [ ] An ASCII STL loads as well as a binary one. Both variants live in the [MeshView repo](https://github.com/owenpkent/meshview/tree/main/samples) if you need one.

### Controls

- [ ] ★ Left-drag orbits, right-drag pans, the scroll wheel zooms. All three work with the mouse alone, no modifier keys.
- [ ] Orbiting has a little inertia and settles rather than stopping dead (damping is on).
- [ ] Zoom in close, then click **Fit view**: the camera returns to framing the whole model.
- [ ] Resizing the panel (drag the editor split) keeps the model undistorted; the aspect ratio follows.

### Toolbar

- [ ] The wireframe button toggles the mesh to edges-only and highlights while active.
- [ ] The grid button hides and shows the grid and highlights while active.
- [ ] Both buttons are reachable by Tab and activate with Enter.

### 3MF

Open [sample.3mf](../sample.3mf). It opens in the same viewer as the STL.

- [ ] ★ The stats overlay reads `24 triangles` and `25.00 × 10.00 × 10.00 mm`, with the unit.
- [ ] ★ The two cubes stand on the grid (not lying on their side), with the red faces on top and grey elsewhere. A 3MF is always Z-up, whatever `markcopy.stl.upAxis` says.
- [ ] Setting `markcopy.stl.meshColor` to `#00ff00` and reopening recolors only uncolored faces: the red tops stay red.
- [ ] Right-click > **Copy as > Dimensions** pastes `25.00 × 10.00 × 10.00 mm`, and **Save View as PNG…** proposes `sample.png`.
- [ ] A real slicer project `.3mf` (Bambu Studio, PrusaSlicer or OrcaSlicer, from Printables or MakerWorld) shows the model upright and in a plausible size, and a large one shows a reading notice while it parses rather than a blank panel.
- [ ] A `.gcode.3mf` draws the print, not a message (see Sliced print below).
- [ ] A text file renamed to `.3mf` is refused with "is not a 3MF package (it is not a zip archive)."

### GLB

Open [sample.glb](../sample.glb). It opens in the same viewer as the STL.

- [ ] ★ The stats overlay reads `24 triangles` and `4.00 × 2.50 × 2.50` (no unit), and the grid spacing has no unit either.
- [ ] ★ A wide blue slab stands on the grid with an orange tower standing on it, turned a little about the vertical (an eighth of a turn). Nothing is lying on its side or upside down, whatever `markcopy.stl.upAxis` says, and **View > Up Axis** is not offered.
- [ ] Colors are the file's blue and orange, not `markcopy.stl.meshColor`.
- [ ] A real Y-up GLB from Sketchfab or a glTF sample (not Draco or meshopt compressed) stands upright, with its colors, and a textured one shows its base color rather than its texture.
- [ ] A Draco or meshopt GLB is refused with a message that says MarkCopy does not decode it, and a text file renamed to `.glb` says it is not a GLB file.

### STEP

Open [sample.step](../sample.step). It opens in the same viewer as the STL.

- [ ] ★ The first STEP file in a window shows `Loading STEP engine…`, then `Reading sample.step…`, then `12 triangles` and `20.00 × 10.00 × 5.00 mm`. Record how long the engine takes from opening to the box appearing (cold, then reopening the file in the same window, which should be near instant): ___ s and ___ s.
- [ ] ★ An orange box stands on the grid, with six flat faces (Z-up, the default). **View > Up Axis** is offered; a Y-up STEP export (SOLIDWORKS default) stands upright with it set to `y`, and lies on its side with `z`.
- [ ] Pick a STEP file under **Compare with**, then another model before the engine has started: the later pick is the one shown, and **Stop Comparing** while a STEP comparison is loading leaves no overlay behind.
- [ ] Offline (disconnect the network, then reopen a window): the STEP file still opens, since the engine is read from the extension's own folder.
- [ ] A real CAD export with curved faces (a fillet, a cylinder) shows smooth shading, and a STEP assembly with colors keeps them.
- [ ] A text file renamed to `.step` is refused with "is not a STEP file", and a file that starts like STEP but is damaged says the engine could not read it.
- [ ] Developer: Toggle Developer Tools shows no CSP violation while a STEP file opens. Open a non-STEP model in a fresh window and confirm `occt-import-js.wasm.gz` is not requested.

The first manual pass, in the Extension Development Host on 2026-11-21, caught what the unit tests had not: the engine failed to start with an `EvalError`, because embind's glue builds bindings with `new Function` and the viewer's CSP has no `'unsafe-eval'`. The glue is now patched when bundled (`scripts/occt-no-eval.js`), and `tests/step.test.ts` runs it in a Node context that refuses code from strings. After the fix, a quick pass opened `sample.glb` and `sample.step` and both looked right; the blocks above were not walked item by item and the load times were not recorded.

### Parts and assemblies

Open [sample-assembly.step](../sample-assembly.step) (a plate and two pegs in a named sub-assembly), then [sample.glb](../sample.glb) and [sample.3mf](../sample.3mf), and a multi-part STL: an ASCII STL with two `solid` blocks, or one saved from a CAD tool that keeps each part's name.

- [ ] ★ A model of two or more parts opens with the Parts panel in the dock on the right and the model, toolbar and overlay to its left, not under the panel. `sample-assembly.step` lists `Demo assembly`, `Mounting kit`, `Plate` and `Peg` `x2` with `3 parts` in the header. A one-part model (`sample.stl`, `sample.step`) shows no panel and no toolbar button, and the right-click menu has no **Parts** entry.
- [ ] ★ Every control has a comfortable target for a pointer: the arrow, the checkbox, **Isolate**, **Show all**, the close button and the toolbar button. Nothing needs a double-click or the keyboard.
- [ ] Unchecking a part hides it and nothing else moves (the grid and the camera stay). Unchecking an assembly hides everything under it, and checking only one child leaves the assembly's box in its mixed state.
- [ ] ★ Click a row: that part is tinted, the others are not. Click it again: the tint goes. Click a part in the 3D view: its row is selected, opened if it was inside a collapsed assembly, and scrolled into view. Orbit by dragging across the model: nothing is selected. Click empty space: the selection clears.
- [ ] ★ Parts and Section together: in a window (split editor) 800 px wide, open a multi-part model, then **View > Section**. Parts sits above Section in one dock about 46% wide, each scrolling on its own, and the 3D view keeps more than half the width (about 430 px, toolbar fully visible, nothing under the dock). Repeat at 1200 px (about 650 px of 3D view). Close Section: Parts takes the full dock height. Close Parts: Section is as it was.
- [ ] Tab to a row's expand or collapse arrow and press Space or Enter: focus stays on that arrow after the tree redraws, so the next Tab moves on from it.
- [ ] With a comparison open, untick the primary under **Compare with** and click where it was: nothing is selected, and a click on empty space clears the selection.
- [ ] Two checks on the copied list: a part named `<M6>` and one named `**Retainer**` paste into a Markdown preview as those exact names; an ASCII STL saved with a byte order mark still lists each solid.
- [ ] A hidden part cannot be clicked in the 3D view, the click goes to the part behind it.
- [ ] ★ **Isolate** shows only that part and brings the camera in on it. **Show all** brings the rest back.
- [ ] Open a section (**View > Section**) with a part hidden: the outline and the flat drawing leave out the hidden part. **Show all** puts it back. The overlay's dimensions and triangle count do not change when a part is hidden.
- [ ] Right-click > **Copy parts list**, then paste into a Markdown editor: the table is `| Part | Assembly | Qty | Triangles |`, the pegs are one row with Qty 2, and Assembly reads `Demo assembly / Mounting kit`.
- [ ] Themes: with `markcopy.theme` set to `auto` (in a light and a dark VS Code theme), `light`, `dark` and `green`, the panel's text, borders, checkboxes, selected row and hover are all legible, and the tint on the selected part is visible against the model.
- [ ] A large assembly (a STEP export with a few thousand parts, or a 3MF plate of a few thousand objects): the panel opens with its top level only, the checkboxes, **Isolate** and **Show all** respond without a pause you would call a hang, and picking in the 3D view takes a moment at most (it is a brute-force raycast, so it is the slow case at millions of triangles). Record the file, its triangle and part counts and how each feels.
- [ ] A part name with `|`, `<b>` or a very long name shows as plain text, cut to 200 characters, and the copied table is still a table.

Measured so far (the unit tests, in jsdom and Node, not a browser): building a 20,000-part tree takes 12 ms and its rows 52 ms, drawing 20,000 parts with 21 of them hidden comes to 42 geometry groups in 1 ms, and a flat list of 5,000 rows takes about 400 ms to put in the page in jsdom (20,000 rows, 1.3 s), which is the figure the manual large-assembly check should compare against in a real window.

### Up axis

The up axis, grid and bed, section, compare and sliced print blocks below cover what no automated test checks: `tests/stlWebview.test.ts` runs the real viewer code with the WebGL renderer replaced and verifies readouts and behaviour, not pixels, so the 3D frame, the section drawing, colors and the layer display are only as checked as the last manual pass. For 1.7.0 that was a quick pass in the Extension Development Host on 2026-11-20 (an STL, the sample 3MF, a section and a comparison, a sliced print), not the blocks below item by item.

- [ ] ★ With the default `markcopy.stl.upAxis` of `z`, a Z-up STL such as a slicer export stands on its base on the grid. The overlay dimensions are the file's own X x Y x Z.
- [ ] Right-click > **View** > **Up Axis** > **Y** turns the model to the old Y-up orientation, the dimensions do not change, and reopening the file keeps Y (the setting persisted). **Z** puts it back.
- [ ] The **Up Axis** entry appears for an STL and not for a 3MF or a sliced print.

### Grid and print bed

- [ ] ★ The overlay says the grid spacing: `Grid 1` for `sample.stl` (an STL has no unit) and `Grid 10 mm` for `sample.3mf`. The model's origin sits on a grid crossing, and every tenth line is heavier.
- [ ] Right-click > **View** > **Print Bed** (or `markcopy.stl.showBed`) shows a 256 mm outline on the floor with a faint box to its height, and the overlay adds `Bed 256 × 256 × 256 mm: fits`.
- [ ] Setting `markcopy.stl.bedSize` smaller than the model (for example `10x10x10` for `sample.3mf`) turns the outline red and the overlay says `does not fit`. `256 x 256`, `256×256×256` and `180,180,180` are all accepted.
- [ ] A `bedSize` that does not parse shows no bed, and toggling Print Bed on from the menu says so in a toast.

### Section (cut and measure)

- [ ] ★ The toolbar's fourth button (Section) and **View** > **Section** open a panel on the right of the window, and the 3D view takes the rest. The cut opens across the up axis at mid height.
- [ ] The **X**, **Y** and **Z** buttons move the cut plane to that axis. The slider, the minus and plus buttons (a round step, landing on its multiples) and the number box (an exact value) all move it.
- [ ] ★ The 3D view clips the model at the plane with the inside drawn, and the cut outline is yellow.
- [ ] The panel draws the cut flat on a grid, to scale, in the other two axes (cutting Z shows X to the right and Y up).
- [ ] Pointing at the panel draws a crosshair with the length of every stretch along both lines, material and gaps. Click pins it and click again releases it. The text under the drawing lists the same numbers.
- [ ] Right-click > **Copy as** > **Section Measurements** pastes the documented text: a header such as `part.stl, Z = 12.00` (with `mm` for a 3MF), then `Y = 0.00: ... (spans ...)`. With nothing pointed at it measures through the middle.
- [ ] **Copy Section as PNG** (top of the menu while the section is open) pastes the flat drawing as an image on the viewport background.
- [ ] Switching `markcopy.theme` through light, dark, green and auto redraws the panel legibly in each.
- [ ] The Section button is disabled for a sliced print.

### Compare

- [ ] ★ A model with a `versions/` folder (or inside one) lists up to 12 other models (`.stl`, `.3mf`, `.glb`, `.step`, `.stp`, `.obj`) in **Compare with**, the likeliest previous version first.
- [ ] Picking one overlays it in orange over the first, and the overlay lists both with a color swatch, triangle count and dimensions. Where both share a surface the first shows.
- [ ] **Show** and **Hide** for each model work from the menu, and **Stop Comparing** removes the second.
- [ ] With the section open, both outlines appear in their colors, and the readout and **Copy as** > **Section Measurements** give a row per model.
- [ ] **Browse…** opens a file picker. A file above 256 MiB or not a model is refused with a toast and the first model stays.
- [ ] A sliced print has no Compare with.

### Sliced print

Open a `.gcode.3mf` from Bambu Studio or OrcaSlicer.

- [ ] ★ The toolpaths are drawn in colors by feature (outer wall, inner wall, infill, support and so on) on the print bed outline at its true position, and the bed is shown without turning it on.
- [ ] The overlay shows `Sliced print`, the time, weight and filament, the layer and move counts, the extents and the grid and bed lines.
- [ ] ★ The layer bar's slider and minus and plus buttons step the layers, the label reads like `Layer 12 / 280 · Z 2.40 mm`, and **This layer only** shows just that layer.
- [ ] Right-click > **Copy as** > **Print Summary** pastes the summary lines with the file name. Wireframe, Section and Compare with do not apply.
- [ ] A multi-plate file shows plate 1 and says `plate 1 of N`.

### Plain G-code

Open [sample.gcode](../sample.gcode) (repo root, excluded from the VSIX; generated, five 0.2 mm layers of a 20 mm square with PrusaSlicer `;TYPE:` comments and a `; bed_shape` of 250 x 210 at the end), then real files from each slicer.

- [ ] Open [inch-arcs.gcode](../fuzz/corpus/gcode/inch-arcs.gcode) in the preview. The first extrusion traces a semicircle 25.4 mm across, the next takes the long way around, and playback finishes with a short travel arc.
- [ ] ★ `sample.gcode` opens in the 3D viewer, not the text editor, with colored walls and infill, a layer bar reading `Layer 5 / 5 · Z 1.00 mm`, a `250 × 210 × 210` bed outline around it that fits, and no Parts button. Record: ___.
- [ ] ★ Right-click > **Open as Text** opens the same file in the text editor, and **Reopen Editor With...** can bring the viewer back.
- [ ] A real PrusaSlicer file: external perimeters orange, perimeters yellow, infill red, solid infill purple, top solid infill red, support green, skirt teal; the bed matches the printer profile. Record the file and anything gray: ___.
- [ ] A real Cura file: `WALL-OUTER` orange, `WALL-INNER` yellow, `FILL` red, `SKIN` red, `SUPPORT` green. Cura writes no bed in its header: with `markcopy.stl.showBed` off, no bed outline appears, and with it on the `bedSize` outline does. Record whether your Cura version wrote any machine settings comment: ___.
- [ ] A real Bambu Studio or OrcaSlicer plain `.gcode` (not `.gcode.3mf`): the bed is the printer's `printable_area`, features are colored, layers step. Record: ___.
- [ ] A `.bgcode` file (or any file starting `GCDE`) renamed `.gcode` says `binary G-code (.bgcode) is not supported`. A binary file renamed `.gcode` mentions a NUL byte. Neither leaves a blank canvas.
- [ ] A large file (about 50 MB) opens with `Reading ...` first and then draws. Record the open-to-drawn time (the unit-test environment measured 37 ms host read and 295 ms parse for 50.1 MB, without transport or drawing): ___ s.
- [ ] A G-code file in a folder of models does not appear under **Compare with**, and picking one with Browse shows a toast.
- [ ] ★ Playback: the bar above the layer bar shows a Play button, a slider, a speed list and **Travel moves**, and a blue cone at the end of the print. Press Play (or Space with the viewer focused): the print is cleared as it restarts and builds up with the cone at the nozzle, the layer bar steps up as new layers begin, and at the end it pauses itself. Space does not toggle while the speed list or a button has focus. Record: ___.
- [ ] Playback: drag the slider and the print follows with no lag; pick a layer on the layer bar and the slider jumps to that layer's end; with **This layer only** on, playing shows just the layer being drawn. With **Travel moves** on, thin dim lines show the current layer's hops up to the nozzle, and nothing from other layers.
- [ ] Playback on a large file (about 50 MB, about 2 million moves): scrubbing and playing at 100k moves/s stay smooth, and the frame rate does not drop as the print builds. Record the frame rate while playing: ___ fps.
- [ ] Playback in a narrow editor: split the editor so the viewer is about 540 px wide and open a large file. The playback bar wraps onto two rows, the readout (such as `Move 1,926,000 / 1,926,000 · External perimeter`) is on its own row and fully visible, **Travel moves** and every control are on screen, and the bar sits above the layer bar without overlapping it. Record: ___.
- [ ] Playback with a keyboard only: Tab reaches Play, the slider, the speed list and **Travel moves** in turn; Play and Pause are announced by a screen reader; with OS reduced motion on, the file still opens paused.

### Theming and settings

- [ ] ★ With `markcopy.theme` on Auto, switching the VS Code color theme between a light and a dark one changes the viewport background to match.
- [ ] Forcing `markcopy.theme` to `light`, `dark`, or `green` tints the viewport to white, `#0d1117`, and black respectively, and changing it from an open Markdown or PDF preview re-tints an already-open STL viewer without reopening it.
- [ ] Setting `markcopy.stl.meshColor` to something obvious (`#ff0000`) and reopening the file recolors the mesh; `markcopy.stl.showGrid: false` opens with the grid already off.

### Bad input

The guards here are what stop a crafted file hanging the window, so these are worth doing by hand at least once per minor release.

- [ ] Truncate a binary STL (copy `sample.stl` and delete the last 200 bytes): the panel shows a "more than the file can hold" message instead of loading or hanging.
- [ ] An 84-byte file of `0xFF` is refused the same way, promptly, with no memory spike. Build one with `node -e "require('fs').writeFileSync('bad.stl', Buffer.alloc(84, 0xff))"`.
- [ ] An empty `.stl` reports that it received no data, rather than blaming the file's format.
- [ ] Right-click the tab -> **Reopen Editor With...** -> a text or hex editor still opens the raw bytes.

### Context menu

- [ ] ★ Right-click (no movement) on the model opens the menu at the pointer. Right-click on empty viewport opens it too.
- [ ] ★ Right-**drag** pans the model and does **not** open a menu on release. A right click that wobbles a pixel or two still opens it. (Check on Windows, where the menu opens on release, and on macOS or Linux, where it opens on press.)
- [ ] With the menu open, a left-press on the model closes it and does not start an orbit.
- [ ] Shift+F10 (or the menu key) with the viewer focused opens the menu.
- [ ] ★ **Copy View as PNG**, then paste into an image editor or chat: the picture is the model at the angle you left it, on the viewport background, not blank or black. Orbit and repeat to confirm it follows the camera.
- [ ] **Save View as PNG…** offers `sample.png` beside the file and the saved image matches.
- [ ] **Copy as** pastes the name, the full path, `1.00 × 1.00 × 1.00` and `12`.
- [ ] The menu's contents match the viewer: **Copy as** has File Name, Full Path, Dimensions, Triangle Count (Print Summary for a sliced print), and Section Measurements while a section is open.
- [ ] **View** > Front, Back, Left, Right, Top, Bottom each look at the cube from that side with the model framed, and Isometric returns to the opening angle. Top and Bottom are not flipped or spinning.
- [ ] ★ **View** > Wireframe and Grid checkboxes toggle the model and grid, and the toolbar buttons light and dim to match; toggling from the toolbar updates the checkmarks the next time the menu opens.
- [ ] **Preferences** > **Theme** changes the viewport background at once and persists (reopen the file). Changing `markcopy.theme` from another preview retints this one.
- [ ] On a file that is refused (for example a truncated binary STL), Copy View, Save View, Dimensions and Triangle Count are greyed, while File Name and Full Path still copy.
- [ ] **Open in Default App** and **Reveal in File Explorer** (Finder on macOS) act on the file.

### OBJ

Open [sample.obj](../sample.obj) (with [sample.mtl](../sample.mtl) beside it). It opens in the same viewer as the STL.

- [ ] ★ The overlay reads `18 triangles` and `5.00 × 5.00 × 5.00` (no unit). A cream house with grey floor and ceiling stands upright on the grid under a red roof, with the Parts panel already open listing `walls` and `roof`. **Walls** is one row although it uses two materials.
- [ ] ★ **View > Up Axis** is offered and shows Y ticked even with `markcopy.stl.upAxis` at `z`. Choosing Z lays the house on its side; choosing Y stands it up again. `markcopy.stl.upAxis` in settings.json does not change.
- [ ] Rename or move `sample.mtl`, reopen: the house is in `markcopy.stl.meshColor` and the overlay ends with `Materials file not found: sample.mtl`.
- [ ] Edit the first line of a copy of the OBJ to `mtllib ../sample.mtl` (and then to `mtllib C:\sample.mtl`, then `mtllib http://example.com/a.mtl`): the colors are not read and the overlay says the file was not read, with no network request in Developer: Toggle Developer Tools.
- [ ] Select the walls row: only the house body (both materials) is highlighted. Click the roof in the 3D view: the roof row is selected.
- [ ] **Compare with** an STL or a 3MF beside it: the OBJ overlays in orange and Stop Comparing removes it.
- [ ] A real Blender export (File > Export > Wavefront, with materials, Y-up default) stands upright, keeps its material colors and each Blender object is a row. A texture-mapped export shows its `Kd` color, not its texture. Repeat with a Maya or 3ds Max export, and with a Z-up export (then switch Up Axis to Z).
- [ ] A file with 5.5 million triangles (e.g. a face-heavy scan) is refused with a message at once, before the panel stalls. Record the time a large OBJ (record its triangle count) takes from opening to drawing.
- [ ] Copy a compiled `.obj` from a C++ build (MSVC `.obj` and a GCC/clang `.o` renamed): the panel says `This .obj is a compiled object file, not a 3D model.` with an **Open as text** button, and the button reopens it in the default editor. A text file renamed to `.obj` with no faces says it has no faces to show.

## Audio player

Automated tests cover the keys, folder stepping, error message, peak and level maths, ffprobe shaping, the details panel, click-to-seek and the meter levels, ballistics and clip latch on jsdom; real playback, real decoding and how the waveform looks need a real VS Code window.

- [ ] Open an `.mp3`, `.wav`, `.ogg`, `.opus` and `.flac` file: each plays, the time, the seek slider and the time left advance, and the info line shows format, size and duration.
- [ ] Open a file from outside the workspace (Downloads, or a drag onto the window): it plays.
- [ ] Space and K play and pause; Left and Right seek 5 s, Shift+Left and Shift+Right 30 s; Home and End jump to the ends. With the slider focused, one arrow press moves exactly 5 s.
- [ ] J and L change the speed through 0.5x to 2x, and the speed button cycles it.
- [ ] Drag the seek slider while playing: it keeps playing, the sound follows, and the time and time left update. Hover it: a pill gives the time under the pointer, and the slider has the video seek bar's look (thin accent line, thumb on hover, no orange ring after a click). A file over one hour reads `h:mm:ss`.
- [ ] In a folder with several audio files, Previous, Next, Page Up and Page Down open the neighbours in Explorer order in the same tab, wrapping at both ends. In a folder with one audio file, the Previous and Next buttons are hidden.
- [ ] Theme: `auto`, `light`, `dark` and `green` each keep the toolbar, both times and the slider legible, and the focus ring is visible on every button.
- [ ] With `markcopy.audio.autoplay` on, a file starts playing on open (or waits for Play if VS Code blocks it); with `markcopy.audio.loop` on, it repeats.
- [ ] Right-click the player: the menu lists Copy, Playback, Audio Notes, View, Preferences, Open in Default App and Reveal. **Show Tags** starts unchecked and the details panel has no Tags section; checking it shows the tags (and Copy details then includes them) and survives reopening the file (`markcopy.audio.showTags`). Loop and Autoplay checkmarks match the settings. Right-click inside the note text field: the native menu appears, not this one.
- [ ] An unplayable `.m4a` (AAC): the preview shows a message naming `.m4a` and saying VS Code cannot decode it, the player controls are disabled, and **Open in default player** opens the file in the OS player.
- [ ] Waveform: a stereo MP3 shows two lanes, a mono WAV one; "Drawing waveform..." appears briefly, then the wave. The played part is accent-coloured and the rest dimmer, in the `light`, `dark` and `green` (terminal) themes, and the playhead and hover time are legible in each.
- [ ] Click the waveform: playback jumps to that point; drag to scrub (the sound follows, also when the pointer leaves the box while held); the hover time matches where it lands. Resize the pane and change `markcopy.theme`: the wave redraws sharply (try a 150% display scale) with the right colours.
- [ ] A long file (an hour or more) shows a wave within a few seconds and the page stays responsive while it draws. A file over 150 MB shows the "Waveform skipped" line and still plays.
- [ ] Channel meters: a stereo file shows L and R bars, a mono file one M bar, a 5.1 WAV six labelled bars. While playing the bars follow the sound and the peak tick holds then falls; on pause they empty. A file with full-scale samples lights the red clip light, which stays until you click the meters or reach the Clear button with Tab and press Enter or Space; a seek past a loud sample does not light it. Check the bars, scale numbers and readouts are legible in `light`, `dark` and `green`, and at a narrow pane width.
- [ ] An `.m4a` (AAC): the waveform area disappears if VS Code cannot decode it, the details panel still lists the codec, bitrate and tags with ffmpeg installed, and no error is shown.
- [ ] With Notes on: set In and Out and the range is shaded on the wave; a saved range note is tinted; each note has a marker at the top, and clicking it selects the note and seeks to it. Arrow keys seek once per press, not twice, with the pointer over the wave.
- [ ] Details: with ffmpeg installed an MP3 with tags lists Format, Codec, Sample rate, Channels, Bitrate, Duration, File size, Peak, RMS, Clipping, then the tags; a tag with `<b>` in it shows as plain text and a long comment wraps. With `markcopy.video.ffmpegPath` pointing nowhere (or ffmpeg removed from PATH) the panel keeps the rows the page knows and shows no error. **Copy details** pastes Markdown.
- [ ] A deliberately clipped WAV reports a nonzero Clipping count and a Peak near 0.0 dBFS; a silent WAV reads "silent" for Peak and RMS.
- [ ] Switching tabs and back does not restart playback.

### Audio notes

Automated tests cover the sidecar bytes, the Markdown, the host session and the jsdom wiring; layout and real playback need a real VS Code window.

- [ ] Press **Notes**: the panel appears beside the page, the toolbar's seek bar and its two times are replaced by the notes timeline (with the time and time left at its ends; dragging it keeps playing), and the toolbar buttons (Back 5 s, Play, Forward 5 s, speed, Previous and Next) still work.
- [ ] Play, pause in the middle of a phrase, type a note and press **Add note**: `song.mp3.review.yaml` and `song.mp3.review.md` appear beside the file, the marker lands under the playhead, and the card shows `HH:MM:SS.mmm`.
- [ ] **In**, move on, **Out**, then **Add note**: the card and marker show a range. **Clear** drops it.
- [ ] Press a marker and a card: the sound jumps there. Two notes close together share one marker that cycles through them.
- [ ] Type a note longer than the field, in Video, Audio and Image Notes: it wraps onto a second line and the field grows, to six lines and then scrolls; the play and Send buttons stay level with the last line (Send and the range keys, where the composer is a single row with no play button: under a video or audio stage in a pane about 500 px wide or more). Paste two lines: they join with a space; **Ctrl+Z** then takes the whole paste back in one step and **Ctrl+Y** puts it back once, with nothing doubled. **Shift+Enter** adds no line. Send: the field shrinks back to one line. Widen and narrow the pane with a long draft: it rewraps.
- [ ] **I**, **O** and **N** set In, set Out and focus the note field; Left, Right, Page Up and Page Down still seek 5 s and change file when the focus is not in the field.
- [ ] **Delete** then **Restore** bring the file back to the same bytes; **Copy as Markdown** puts the text on the clipboard and says "Copied 2 notes, saved song.mp3.review.md".
- [ ] Open the sidecar in okstudio-video-kit (`Review.load` then `validate`, and `export_markdown`): it loads and the Markdown matches the one MarkCopy saved.
- [ ] A note made inside a file longer than an hour reads `01:02:03.500`. In a narrow pane the panel drops below the page, and in `light`, `dark` and `green` themes the panel, markers and the Notes button stay legible.
- [ ] A video review file or an image review file with the audio's name shows the panel read-only with a banner, and an edit is refused.
- [ ] With `markcopy.audio.review` on, a file with no sidecar opens with notes on; closing them with the panel's close button turns the setting off.

## Video player

Open [sample.mov](../sample.mov). It is two seconds of moving test pattern with a tone, so a frozen frame, a silent track, and a wrong grab are all visible or audible at once.

### Loading and playback

- [ ] ★ The file opens in MarkCopy's player, not as binary and not in VS Code's built-in preview, and the first frame is on screen.
- [ ] ★ A `.mp4` copy of the same file also opens in MarkCopy's player, not the built-in one. (Both claim `.mp4`; MarkCopy's `"default"` priority is what wins, and only this check notices if that changes.)
- [ ] The readout under the video gives the file name, `320x240`, `0:02`, and a size in KB.
- [ ] ★ The video has MarkCopy's own control bar and no browser controls: play, speaker with a volume slider, the time (`0:00`), a seek slider that fills the rest of the width, the time left (`-0:02`), and a full screen button, in that order, in every theme (Auto, Light, Dark, Green), legible and not clipped. The bar is absent until the first frame is ready and while an error message is shown.
- [ ] ★ With `markcopy.theme` on **Auto** and VS Code on **Light Modern** (and again on a light high-contrast theme), the surround stays dark and the play, speaker and full screen icons, the time, and the status line are light grey and easy to read, not dark grey on black. Forced MarkCopy **Light** still shows dark controls on its light surround.
- [ ] ★ Narrow panes, with a clip over an hour long (so the time left starts at `-1:02:05`): split the editor and drag the video pane to about 550, 350, 300 and 250 px. Below about 560 px the seek slider and its two times move to their own row above the buttons and the picture shrinks to make room; below about 360 px the volume slider goes. The time and the time left stay at the two ends of the slider at every width, and play, the speaker, full screen and a usable seek track stay fully inside the pane, with nothing overlapping. With Video Notes open, the timecode and the time left sit at the scrubber's ends and the note markers still line up with their frames.
- [ ] Play, pause, seek (drag the slider, and click along it), and volume all work from the control bar, and the tone is audible. The time and slider keep up during playback and do not fight a drag.
- [ ] ★ Seek bar, in every theme: the played part is filled in the accent colour, ending at the thumb's centre at 0, the middle and the end. There is no thumb and no focus ring until the pointer is over it (or it has keyboard focus); under the pointer the track thickens, a round thumb shows, and the stretch from the playhead to the pointer is lightly shaded; a tip above the bar gives the frame and the time under the pointer, stays inside the pane at both ends (also once the frame widens it), and follows the thumb while dragging; a fast sweep across a long clip keeps up without the playing picture stuttering, and a portrait clip gives a narrow frame. On a proxied `.mov` the frames come from the proxy. Press or drag the slider while playing: the video pauses at once and is still paused after you let go, also when you let go outside the bar (the tip then goes). Repeat on the Video Notes scrubber: same pause, the tip shows a timecode, and the fill stops at the playhead line.
- [ ] Clicking the picture itself toggles play/pause; clicking the control bar does not do it twice.
- [ ] Channel meters (needs ffmpeg): a moment after the video opens, a strip with one bar per audio channel appears above the control bar, and the picture shrinks to make room rather than being covered. The bars follow the tone while playing and empty on pause, and the picture plays as smoothly as with `markcopy.video.meters` off. Right-click > **Channel Meters** hides the strip at once and gives its room back to the picture; choosing it again brings the strip back. In a split pane about 240 px tall the strip is hidden and the picture keeps its height; a taller one shows the strip, scrolling if it does not fit. A 3.1 or quad file's lanes are named for its speakers, and a file whose audio starts late shows silence until its audio begins. A clip with no audio track, or `markcopy.video.meters` off, shows no strip. In Restricted Mode the strip reads "Channel meters need a trusted workspace."; trusting the folder replaces it with the bars (or removes the note, for a silent file) without reopening the tab. Review mode hides it; closing review mode brings it back. A file that gets a sound copy keeps its meters after the swap. Legible in `light`, `dark` and `green`. Closing the tab during the pass of a long file leaves no ffmpeg process running.
- [ ] The video is letterboxed and fully visible at any pane width, and never pushes the controls off-screen. Try a very narrow split and a very short one.
- [ ] Switching to another tab and back keeps the playback position instead of restarting.

### Keyboard

- [ ] **Space** plays and pauses without first clicking a control.
- [ ] ★ **Space** toggles exactly once right after clicking the picture, the play button, the speaker, the full screen button, and after dragging the seek slider. Two handlers firing here would cancel each other out and look like a dead key. With the focus put on a button by **Tab**, space presses that button instead.
- [ ] **`,`** and **`.`** step backward and forward by about a frame while paused.
- [ ] **m** mutes and unmutes; **f** enters fullscreen and **Esc** leaves it. In fullscreen the control bar is still there (click play and the slider), the status line is hidden, and the full screen button shows the exit icon; **f** and the button both leave it.
- [ ] With the seek slider focused, **Left** and **Right** move the position and **Up** and **Down** do not change the volume; with the volume slider focused, the arrows change the level.

### Frame grabs

- [ ] ★ Right-click -> **Copy Frame as PNG**, then paste into Paint or a document: you get the frame that was on screen, at 320x240, not a black rectangle and not the on-screen size.
- [ ] ★ Right-click -> **Save Frame as PNG…** offers a name like `sample-01.234s.png` in the video's own folder, and the saved file matches the frame.
- [ ] Grab two frames a step apart: the suggested names differ, so neither overwrites the other.
- [ ] **Copy as** -> **File Name** and **Full Path** put the expected text on the clipboard.
- [ ] On a host that does not serve webview resources with `Access-Control-Allow-Origin` (the retry path in `src/webview/video.ts`), the video still plays and both frame rows are greyed out under a **Frames unavailable for this file** heading, rather than failing into a toast on every attempt. Hard to stage deliberately: check it by flipping `frameCopyBlocked` to `true` in a dev build.

### Playback menu and settings

- [ ] Right-click -> **Playback** -> **Loop** starts looping, shows a checkmark next time the menu opens, and persists to `markcopy.video.loop` in settings.
- [ ] **Playback** -> a speed other than Normal changes the rate and shows the radio mark on reopening the menu.
- [ ] ★ The speaker button sits right after the play button in the control bar, and in review mode right after the review transport's play button (and is back in the control bar when review closes), in every theme, legible and not clipped. Clicking it mutes (the icon shows a cross, the slider drops to 0) and clicking again restores the level; the icon shows one wave below 50% and two from 50% up. Dragging the slider changes the loudness and unmutes. After a click on the speaker, **space** still plays and pauses. A long file name ellipsizes in the status line under the bar.
- [ ] Right-click -> **Volume**: the heading shows the current level, **Mute** toggles with a checkmark, and each level changes the loudness at once, unmutes, and shows a radio mark on reopening. The same works in review mode, whose speaker is in the notes transport.
- [ ] The mouse wheel over the picture lowers (scroll down) and raises (scroll up) the volume with a **Volume N%** toast, and the wheel over the notes panel still scrolls the panel. **Up** and **Down** step 10% and the volume slider follows. Typing in a note does not change the volume.
- [ ] After changing the volume by any control (menu, wheel, keys, volume slider), `markcopy.video.volume` holds the new percentage within a second, and the next video opens at that level. Muting is not saved.
- [ ] Setting `markcopy.video.autoplay` to `true` and reopening starts playback immediately.
- [ ] If autoplay started muted, a **Playing muted · click anywhere for sound** toast appears, and the first click or key press anywhere in the preview turns the sound on.
- [ ] With autoplay starting muted, clicking the player's own mute button does not get overridden: the sound stays as the button left it.
- [ ] Right-click -> **Playback** -> **Autoplay** toggles with a checkmark, shows an **Autoplay on** / **Autoplay off** toast, persists to `markcopy.video.autoplay`, and affects the next opened video without starting or stopping the current one.
- [ ] ★ Right-click -> **Preferences** -> **Theme** re-tints the surround, and changing the theme from a Markdown or PDF preview re-tints an already-open video without reopening it.
- [ ] Every video setting still applies from the menu: **Loop**, **Autoplay**, **Volume**, **Channel Meters**, **Open Video Notes** (the `markcopy.video.review` setting) and **Theme** each take effect and persist, and none is refused.
- [ ] While the video plays, right-click to open the menu, then click on the picture to dismiss it: the menu closes and playback is **not** paused. Do the same while paused: it does not start. Escape and clicking into the editor close the menu too. A plain click on the picture with no menu open still toggles playback.

### Bad input and codecs

Make the fixtures once, with ffmpeg on `PATH`:

```
ffmpeg -f lavfi -i testsrc=size=320x240:rate=15:duration=2 -c:v prores_ks prores.mov
ffmpeg -f lavfi -i "color=c=red@0.5:s=320x240:d=2,format=rgba" -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le alpha.mov
ffmpeg -f lavfi -i "color=c=red@0.25:s=64x64:r=5:d=1,format=yuva420p" -c:v libvpx-vp9 -pix_fmt yuva420p -auto-alt-ref 0 alpha.webm
```

- [ ] ★ **With ffmpeg installed**, opening `prores.mov` shows "Building a playable copy… n%" with a progress bar, then plays. The status line ends with `ffmpeg preview copy`.
- [ ] `alpha.mov` plays over a grey **transparency checkerboard**, not flat black, and the status line says `alpha on checkerboard`. **Copy Frame as PNG** from it: the board is in the pasted image (it is baked into the proxy, which is what the status line is warning you about).
- [ ] `alpha.webm` (transparent VP9) gets the same checkerboard re-encode, not a `repackaged as MP4` copy: the status line says `alpha on checkerboard` and the red is tinted by the grey squares rather than flat.
- [ ] Press **Cancel** during a long file's encode: it stops, and the offer to build one comes back rather than an error.
- [ ] Press **Cancel**, then **Build Playable Copy** again as soon as the offer returns: the second build runs to the end and plays, and keeps playing (every build of a panel writes the same proxy path, so the cancelled attempt's cleanup has to finish first; a copy that vanishes after the retry means it did not).
- [ ] Close the tab after a proxy has played, then check `%TEMP%\markcopy-video` (`/tmp/markcopy-video`): the copy is gone. Nothing accumulates across a session of opening clips.
- [ ] The original file's timestamp and size are unchanged after all of the above.
- [ ] With `markcopy.video.transcode` set to `ask`, the same file offers a **Build Playable Copy** button naming the codec ("clip.mov is ProRes 4444, which VS Code cannot play") instead of starting on its own. Pressing it encodes and plays.
- [ ] With it set to `off`, the message names `markcopy.video.transcode` and does **not** suggest installing ffmpeg.
- [ ] With `markcopy.video.ffmpegPath` pointed at a file that is not ffmpeg, the failure names what went wrong rather than hanging or silently falling back.
- [ ] With `markcopy.video.ffmpegPath` pointed at a path that does not exist, the message reads `could not run <path>: it is missing or is not an executable file this user may run [ENOENT]` and names the setting, with **Try Again** beside **Open in Default App**. Correct the setting with the preview still open and press **Try Again**: the copy builds and plays without reopening the tab. Unit tests cover the message text and the lookup; not yet run in a real window (as of 1.9.1).
- [ ] ★ **Without ffmpeg**: take it off `PATH` for the session and reload the window, leaving `markcopy.video.ffmpegPath` empty so the detection really runs and finds nothing. A ProRes or HEVC `.mov` shows the "cannot play" message naming ProRes and the default player, plus the note about installing ffmpeg. Not a black rectangle, and not an empty tab.
- [ ] **Open in Default App**, on every one of those messages and in the right-click menu, opens the file in the OS player.
- [ ] ★ An H.264/AAC file ([sample.mov](../sample.mov)) with ffmpeg installed and `markcopy.video.transcode` at `auto`: it starts playing silently, a slim "Adding sound… n%" notice appears above the status line without hiding the video, and the tone becomes audible at the same position and keeps playing (a paused video stays paused). The status line ends with `ffmpeg copy · sound re-encoded to MP3`.
- [ ] With `markcopy.video.transcode` at `ask`, the same file shows a notice ("has AAC audio, which VS Code cannot play, so it is silent here") with **Build Copy with Sound**, **Open in Default App**, and **Dismiss**, and the video stays visible and playing. **Dismiss** hides it and it does not come back until the tab is reopened. **Build Copy with Sound** shows progress, **Cancel** returns to the offer, and a finished build swaps in with sound.
- [ ] With `off`, or with ffmpeg off `PATH`, an AAC file plays as before with no notice at all.
- [ ] A ProRes or HEVC `.mov` with audio, played through the picture proxy, now has **sound** (the proxy audio is MP3, not AAC). A 5.1 source works too.
- [ ] ★ **Containers**: generate an H.264 `.mkv` and a VP8 `.webm` (`ffmpeg -f lavfi -i testsrc=size=320x240:rate=15:duration=2 -f lavfi -i sine=frequency=440:duration=2 -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest sample.mkv`, and the same with `-c:v libvpx -c:a libvorbis` and `sample.webm`; `-c:v wmv2 sample.wmv` and `-c:v mpeg2video sample.mpg` for the others). Both open in the MarkCopy player, not as binary.
- [ ] The H.264 `.mkv` with ffmpeg installed and `markcopy.video.transcode` at `ask` says "VS Code's player cannot open .mkv files. MarkCopy can repackage sample.mkv as MP4 with ffmpeg in a few seconds, without re-encoding the picture or touching the original."; pressing **Build Playable Copy** finishes in seconds, plays with sound, and the status line ends with `ffmpeg copy · repackaged as MP4`.
- [ ] The VP8 `.webm`, the `.wmv`, and the `.mpg` get the full re-encode ("Building a playable copy… n%", status `ffmpeg preview copy`), not a repackage.
- [ ] ★ Without ffmpeg, the `.mkv` and `.webm` say "VS Code's player opens only MP4 and QuickTime files, so sample.mkv needs your default player" plus the install-ffmpeg sentence, and **Open in Default App** works.
- [ ] An `.mp4` VS Code _can_ play, with MP3 or no audio, opens instantly with no encode and no `ffmpeg` text in the status line.
- [ ] After the swap to a copy with sound, the tone is audible and the speaker button mutes and unmutes it. (MarkCopy's speaker never greys out, so silence with the volume up means the element has no decodable audio.)
- [ ] A truncated or garbage `.mov` (`node -e "require('fs').writeFileSync('bad.mov', Buffer.alloc(2048, 0xff))"`) reports that it cannot be played rather than hanging or showing nothing.
- [ ] A video opened from outside the workspace (drag one in from Downloads) plays. This is the `localResourceRoots` case: inside the workspace it would work either way.
- [ ] Right-click the tab -> **Reopen Editor With...** still reaches VS Code's own preview (for `.mp4`) and a text or hex editor.

## Video review

Review mode. Make a clip whose frames are numbered so a step that lands on the wrong frame is visible: `ffmpeg -f lavfi -i "testsrc=size=320x240:rate=25:duration=10" -vf "drawtext=text='%{frame_num}':fontsize=64:fontcolor=white:x=10:y=10" -c:v libx264 -pix_fmt yuv420p frames.mp4` (needs an ffmpeg built with a font). Then write `frames.review.yaml` beside it, or copy the pair in `tests/fixtures/review/` and rename them to match the clip; include a few done and pending notes, a range note, and two notes 0.1 s apart. Automated tests cover the parsing, timecode, layout, Markdown, the edit validators and byte-identical edits against the kit's own output; none of the rest. Work on a copy of the pair, since these checks edit the notes file. The list runs top to bottom in one session: the steps from **Point note** onward change the notes file, and the last few delete it and start again.

- [ ] ★ Opening `frames.mp4` with the sidecar beside it shows the transport, a scrubber with markers, and the notes panel beside the video. Opening a video with no sidecar looks exactly as it did before.
- [ ] Right-click -> **Open Video Notes** on a plain video turns review mode on and shows an empty panel, and the item then reads **Close Video Notes**, which turns it off. `markcopy.video.review` follows, and with it `true` a video without a sidecar opens in review mode.
- [ ] ★ **Frame stepping**: the readout says `25 fps` (from the sidecar if it has one, otherwise from ffprobe), **Left** and **Right** move exactly one burned-in number, and `,` and `.` do the same. The timecode frame field changes by one per step and wraps at 25.
- [ ] Pressing a card, and pressing its marker, seeks to the note and shows the note's own frame number, not a neighbour. Both select the card.
- [ ] **J** slows, **K** pauses, **L** speeds up, **space**, **m** and **f** still play, mute and go fullscreen. Typing in any text field (the Quick Open box, say) triggers none of them. The speed button cycles 0.5x, 1x, 2x and the playing video follows it.
- [ ] ★ **Markers and bands**: the close pair draw as one marker with a count, the far note as its own, and a range note draws a translucent full-height band with bracket end caps, brighter when its card is selected. Pressing the cluster seeks to one of its notes, and each further press goes to the next one.
- [ ] Narrow the editor below 720 px: the panel moves below the video and nothing overflows horizontally. Controls and cards stay at least 44 px high.
- [ ] ★ **Tall pane**: with a landscape video in an editor about 800 px wide, drag the bottom panel down until the editor is about 1000 px high (or use a tall window): the panel moves below the video, which now spans the width. Make the editor short again and it returns beside the video. A vertical video stays beside the panel through the same change.
- [ ] ★ **Short pane**: at about 570 px wide, raise the bottom panel until the editor is about 400 px high, with three notes. The scrubber and its markers are fully visible under the transport (the panel does not cover them), a scrollbar appears on the review, and scrolling shows a note card and the composer. Repeat with Audio Notes. Then widen to about 1000 px and shorten to under 300 px: the video column scrolls and nothing runs under the status line. At about 770 px wide and 300 px high, add the first note and select it: its tick on the scrubber sits under the playhead, as it does in a tall pane (the scrollbar that appears with the marker row must not shift the markers).
- [ ] ★ **Narrow layout, room for the picture**: at about 570 px wide with no notes, the scrubber sits right under the play buttons (no empty marker row), the timecode is beside the buttons with the length and frame rate on a second line under it, the panel is one row of count, Sort, Copy as Markdown and Close over the empty line and a one-row composer (In, Out, Pin, the note field, Send, and no play button), and the video takes the rest. Press **In**, move on and press **Out**: the range appears on a line over the composer row with **Clear** beside Pin, and both go again on Clear. Type a note of three lines: the field grows upward and the buttons stay level with its last line. With three notes and In set, paste a draft long enough for six lines: at least one card is still visible in the list, the panel is taller than before, and if the review now scrolls, the rest is reachable by scrolling it. Send a note with a pin: the marker row opens, the panel grows by the card (to 40% of the pane at most, then the list scrolls), and the pin stays on its spot in the smaller picture. Narrow to about 400 px: the three times move to a row under the buttons, and the panel head and the composer go back to two rows each, with the play button back beside the field. Widen past about 700 px of transport: the times are on one line and the volume slider is back to full width. Repeat the first two steps with Audio Notes.
- [ ] ★ **Sort**: the sort control switches Time and Newest, and Newest puts the latest `created` first. The scrubber still shows every note. Close the tab and reopen the video: the sort comes back. There is no filter control and no Done / Not done button on a card.
- [ ] A note with `done: true` (as Marker writes it) shows as done and read-only. Adding and deleting other notes leaves its lines in `frames.review.yaml` unchanged.
- [ ] **Frame rate source**: a sidecar with no usable `fps` on a clip with ffmpeg available reads the rate from the probe; with ffmpeg off `PATH` the readout says `30 fps (assumed)`. With `markcopy.video.transcode` at `off` and ffmpeg installed the rate still comes from the probe.
- [ ] ★ **Copy as Markdown** (the panel button; the right-click menu has no copy item): a toast says "Copied n notes, saved frames.review.md", the file appears beside the video, and its text matches the clipboard. Pasting into a chat or issue gives plain Markdown with `## n1  00:00:01:00  note` headings and no stray quote marks or markup.
- [ ] A second copy replaces the `.review.md` without leaving a `.tmp` file behind. A read-only folder shows an error toast and no half file.
- [ ] ★ **Point note**: pause on a frame, type text in the **Note text** field and press **Enter**. A card appears and is selected, a marker appears on the scrubber, the panel shows the right timecode, and `frames.review.yaml` gains a note with `at` equal to that time and no `out`. `frames.review.md` has the new heading.
- [ ] ★ **Range note**: press **[ In**, move on, press **Out ]**. A chip shows the range and a band shows on the scrubber (**[ In** alone shows only the In bracket). **Send** adds a note with `at` and `out`, and the chip and band clear. **Clear** drops a pending range without adding a note. Setting a later In at or past the Out drops the Out.
- [ ] ★ **Right-click in a text field**: in the **Note text** field the menu is **Cut**, **Copy**, **Paste** and **Select All**; **Paste** puts the clipboard in at the caret, several lines as one, and **Ctrl+Z** takes it out again. Check **Paste** in a new PDF comment (the empty pin must not vanish), the Markdown block editor (the editor must stay open), a Markdown comment, an Image Notes and an Audio Notes field, and an open CSV cell.
- [ ] **Refusals**: **Send** with an empty field toasts "Write the note first"; **Out ]** before any In toasts "Set In first"; Out at or before In toasts "Out must be after In". Nothing is written for any of them.
- [ ] ★ **Keys**: with focus off the field, **I** and **O** set In and Out; typed into the field they type the letters. **Enter** sends and **Escape** leaves the field.
- [ ] ★ **Resume after a note**: play the video, click the field (it pauses), type, press **Enter**. Playback resumes and **space** pauses it, which proves focus left the field. Started paused, it stays paused.
- [ ] ★ **Delete and restore**: select a card, press **Delete**. The note leaves the panel, the file and the markdown, and **Restore nN** appears at the top. Pressing it brings the note back in its old position under its old id, and `next_note_id` in the file is unchanged by the round trip. A second delete replaces the restore target (one level).
- [ ] ★ **Pin mode**: with **Pin** off (default) a press on the picture plays and pauses. Turn **Pin** on (chip or **P**, ignored while typing): the cursor is a crosshair and a press places a pin. Turning it off drops the pending pin; **Clear** and a sent note turn it off, a failed send restores it. The **×** at the panel's top right closes review mode like **Close Video Notes**.
- [ ] ★ **Place and move a pin**: with **Pin** on, press the picture. A ring with a plus appears, the video pauses, the field has focus and the chip reads "Pin" (or "00:00:01:00 + Pin" with an In set). Press elsewhere: the ring moves. **Clear** drops range and pin. **Send** adds the note, and `frames.review.yaml` has `point: [x, y]` with values 0 to 1 and at most 4 decimals; the markdown has "Pin: x% from left, y% from top".
- [ ] **Letterbox presses**: open a portrait clip and an ultrawide clip in a wide editor. A press in the black bars places no pin and neither plays nor pauses; a press on the picture's edge pixel places one at 0 or 1. Resize the editor and the ring stays on the same spot of the picture.
- [ ] **Resume with a pin**: play, press the picture (it pauses), type, press **Enter**. Playback resumes. Started paused, it stays paused.
- [ ] ★ **Pins show on their frame or range**: a point note with a pin shows a numbered stud on its frame only; a range note's stud shows across the range. Pins on keep and reject notes show too. Pressing a stud selects its note and scrolls to the card, which says "Pin". The stud is at least 44 px.
- [ ] ★ **Malformed sidecar**: break the YAML, then set `version: 2`, then add an unknown field (restoring the file between each). Each time the panel shows its notes (where they parse) under a "Read-only: ..." banner naming the reason, the file on disk is unchanged byte for byte, the composer and card actions are disabled, and a press on the picture plays and pauses as before. **Copy as Markdown** shows an error and writes no `.review.md`.
- [ ] **Bad input never reaches the file**: a note time past the clip's end is refused, and no `.tmp` file is left behind in the folder.
- [ ] ★ **Editing while Marker has the same video open**: add a note in MarkCopy while Marker is open on the video. Then change something in Marker and let it save. Reload shows "Notes were replaced by another program" in MarkCopy if the note was lost. This is Marker's whole-file save (owenpkent/Marker#14), not a MarkCopy fault; record what you saw. Do not expect both to agree afterwards.
- [ ] ★ **Re-open in Marker**: close the video in MarkCopy and open the same video in Marker after adding, deleting and pinning notes in MarkCopy. Marker lists exactly those notes with the right times and pins in the same place, and loads without an error; saving from Marker changes nothing else in the file.
- [ ] ★ **External edit**: reopen the video in MarkCopy and leave it open, then add a note to the sidecar in Marker (or a text editor, then save). The panel and markers update without reopening the tab. Delete the sidecar: the notes clear and **Copy as Markdown** greys out.
- [ ] ★ **First note, no notes file**: with the sidecar deleted, add a note. The file is created beside the video with `version: 1`, a 12-character `id`, the video's name as `source`, `next_note_id: 2` and the note. With ffmpeg available and a 25 fps clip it says `fps: 25.0`; without ffmpeg a line above the composer reads "Frame rate unknown: notes will be saved at 30 fps" and the file says `fps: 30.0`. **Send** is not accepted until a rate is known.
- [ ] **Scrubber alignment**: with review mode on, the grey scrubber bar spans only the playhead's travel, so no bar shows before the playhead at 0:00 or after it at the end. Seek to the start and to the end: the end of the blue fill, and the dot under the pointer, sit on the bar's end each time, and a marker at 0:00 sits on the bar, not outside it.
- [ ] ★ **Narrow timeline**: with Video Notes on a video and Audio Notes on a two-minute audio file, narrow the pane to about 400, 300 and 220 px. Below about 420 px of timeline the timecode and time left move to a row under the scrubber, under the bar's two ends, and the scrubber keeps the full width: clicks at the left, middle and right land near 0, the middle and the end. Wider than that, they sit at the scrubber's ends.
- [ ] ★ **Themes**: in Auto (both a light and a dark VS Code theme), Light, Dark and Green, the panel, cards, selected card, markers, range bands and caps, pin studs, banner and transport are all legible, including the focus ring on a button.

## GIF viewer

There is no committed GIF fixture. Use any animated GIF with at least a dozen frames and visibly uneven delays (a screen-recording GIF is ideal), plus a one-frame GIF and a copy of the animated one renamed `.GIF`. If ffmpeg is installed, it makes a counter whose frame number is drawn on each frame, a play-once copy, and a still:

```sh
ffmpeg -f lavfi -i testsrc=duration=3:size=320x240:rate=10 -loop 0 counter-loops.gif
ffmpeg -f lavfi -i testsrc=duration=3:size=320x240:rate=10 -loop -1 counter-plays-once.gif
ffmpeg -f lavfi -i testsrc=size=320x240:rate=10 -frames:v 1 -loop 0 still.gif
```

### Loading and playback

- [ ] ★ The animated GIF opens in MarkCopy's viewer, not in VS Code's built-in image preview, and it starts playing. The `.GIF` copy does the same.
- [ ] ★ Playback timing matches the file: compare against the same GIF in a browser tab side by side, and the two stay in step over a few loops. A GIF with 0 ms delays plays at a sane speed (100 ms per frame), not as a blur.
- [ ] A GIF with no loop block plays once and stops on its last frame; one that loops forever keeps going. Right-click -> **Playback** -> **Loop** on the first makes it repeat and shows a checkmark next time the menu opens.
- [ ] The status line gives the file name, size, dimensions, `frame i / n` advancing as it plays, the length of one pass, and the loop description.
- [ ] A very large pixel size and a very narrow split: the picture is scaled to fit and never pushes the status line off-screen.
- [ ] ★ The control bar sits between the picture and the status line: a play button, the time, a slider and the time left (`-0:02.3`). The button flips between Play and Pause with the animation, and the slider moves with it. Drag the slider: the frame follows, playback pauses on press and stays paused after release. Hover shows a time tip. Click the button or slider, then press Space: it toggles once. Check in Auto (light and dark VS Code themes), Light, Dark and Green on black, and in a pane narrower than 560 px (the slider takes its own row).
- [ ] The control bar is absent for a one-frame GIF and for a text file renamed `.gif`.
- [ ] ★ Click the GIF slider, then press **Right** and **Left** (and **Up**, **Down**) several times: each press pauses and moves exactly one frame, also on a GIF whose frames last longer than 1% of its length; **Home** and **End** jump to the first and last frame.
- [ ] A one-frame GIF shows `frame 1 / 1` and the stepping keys do nothing harmful. Left open, it uses no CPU in Task Manager: a still is drawn once, not redrawn on a timer.
- [ ] ★ Right-click opens the menu as a popup at the pointer, styled like the video player's, not as a plain list at the top of the page.

### Frame controls

- [ ] ★ **Space** and a click on the picture each pause and resume exactly once (not twice), including right after clicking the picture.
- [ ] `,` and `.` pause and step one frame back and forward; Home and End jump to the first and last frame. The `frame i / n` readout follows.
- [ ] Right-click -> **Playback** -> each speed (0.25x to 2x) changes the pace at once, including while sitting on a long-delay frame.

### Copy and save

- [ ] ★ Step to a frame, right-click -> **Copy Frame as PNG**, and paste into Word and Paint: it is the frame that was on screen, at the GIF's native size, with any transparency intact.
- [ ] ★ **Save Frame as PNG…** offers a name like `anim-frame-012.png` in the GIF's own folder, and the saved file matches the frame.
- [ ] **Copy as** -> **File Name** and **Full Path** paste the right text.

### Theme, fallback and errors

- [ ] While a GIF plays, right-click to open the menu, then click on the picture to dismiss it: the menu closes and playback is **not** toggled. Escape and clicking into the editor close the menu as well; a plain click with no menu open still toggles playback.
- [ ] ★ Right-click -> **Preferences** -> **Theme** re-tints the surround and the status line stays legible in Light, Dark, Green on black, and a high-contrast VS Code theme. Changing the theme from a Markdown or PDF preview re-tints an open GIF viewer.
- [ ] The GIF viewer's **Theme** is the only setting its menu writes; each of the four values applies and persists.
- [ ] A text file renamed `.gif` shows "is not a GIF MarkCopy can read" rather than a blank pane.
- [ ] Automation cannot exercise `ImageDecoder` playback (jsdom has none); the fallback is covered by `tests/gifWebview.test.ts`. To see it for real, check the viewer in a VS Code build whose Chromium lacks WebCodecs image decoding, if one is available: the GIF still plays, and the frame rows are greyed under "Frames unavailable in this viewer".

## Image viewer

There is no committed image fixture. Use a PNG with transparency (a screenshot of a window with rounded corners will do), a photo saved as `.jpg`, a `.webp`, and an SVG with a `viewBox` and no width (an icon, for example). Make two extra files: a copy of the JPEG renamed `.png`, and a text file renamed `.png`. Keep the SVG in a workspace folder whose path contains a space (`my icons/logo.svg`) for the Markdown check. For the later checks also make: an SVG that contains a `<foreignObject>`, an SVG saved as UTF-16 (for example from PowerShell with `Out-File -Encoding unicode`), a JPEG with an EXIF orientation of 6 or 8 (a phone photo taken sideways), and a PNG truncated to its first few hundred bytes.

### Opening and status line

- [ ] ★ Each of `.png`, `.jpg`, `.webp`, `.bmp`, `.ico`, `.avif`, and `.svg` opens in MarkCopy's viewer, not VS Code's built-in image preview, and an upper-case extension (`PHOTO.PNG`) does the same. **Reopen Editor With...** reaches the built-in preview, and for the SVG it also offers the text editor.
- [ ] The status line reads like `photo.webp · 1.2 MB · 1920 x 1080 · WebP`. The SVG with no width shows `viewBox 0 0 24 24` in place of pixels and `SVG` as its format.
- [ ] ★ The JPEG renamed `.png` still displays, and the status line says JPEG, not PNG.
- [ ] The text file renamed `.png` shows "Not a recognised image" rather than a blank pane.
- [ ] A file above 64 MiB (pad one with `fsutil file createnew big.png 70000000` on Windows) shows a message naming its size and the 64 MiB limit instead of loading, and VS Code stays responsive.
- [ ] An SVG that contains a `<script>` element or an `onload` attribute shows its drawing and runs nothing.
- [ ] The UTF-16 SVG opens as a drawing, not an error, and **Copy SVG Source** pastes readable text (not NUL-separated characters).
- [ ] The EXIF-rotated JPEG shows upright and portrait, and the status line reports the portrait dimensions.
- [ ] The truncated PNG shows "Could not decode <name>"; right-click shows **Copy Image as PNG** and **Save as PNG…** greyed out, **HTML Image** pastes with no `width` or `height`, and the file's other copy rows still work.
- [ ] Edit the open picture on disk (save it from an image editor, or overwrite it with another file of the same name): the viewer reloads it within a moment. Delete the file: the pane says "<name> was deleted.", the status line is empty, and right-click offers only **File Name**, **Full Path**, **Open in Default App**, and **Reveal** (no stale picture or copy rows). Restore it: the picture comes back. Do the same with a file whose name contains brackets or an asterisk (`logo[1].png`, `a*b.svg`): it still reloads on change.

### View

- [ ] Ctrl+wheel, Ctrl+plus, and Ctrl+minus zoom in steps between 10% and 800%; Ctrl+0 and **F** fit the picture to the pane, and **1** shows it at 100%. Right-click -> **View** does the same.
- [ ] ★ In a folder with several images (say photo1.png, photo2.jpg, photo10.png, and a notes.md), open photo1.png: the toolbar starts with **Back**, a counter reading `1 / 3`, and **Next**. **Next** opens photo2.jpg, then photo10.png, then wraps to photo1.png, each replacing the last in the same tab (no extra tabs left behind, pinned or preview). **Back** goes the other way. The **Right** and **Left** arrows and **Page Down** and **Page Up** do the same while the picture fits; zoomed wider than the pane, the arrows scroll instead. A double click steps once. In a folder holding one image, Back, Next and the counter are hidden.
- [ ] ★ The floating toolbar sits at the bottom right above the status line. It has eight controls: **Back**, **Next** (with the counter between them, shown only when the folder has other images), zoom out (title "Zoom out (Ctrl -)"), percentage label (title "Zoom level (click to type)"), zoom in ("Zoom in (Ctrl +)"), **Fit to window**, **Hand Tool**, and **Transparency grid**. The percentage tracks the zoom, and **Fit to window** is lit while fit is on and goes to 100% when clicked while lit.
- [ ] ★ Click the percentage label: it becomes a text box with the number selected. Type 150 or 150% and press Enter, and the picture zooms to 150%; type 5000 and it clamps to 800, type 1 and it clamps to 10; Escape cancels and leaves the zoom alone; text that is not a number changes nothing. The shortcuts (`1`, `F`) do not fire while you type.
- [ ] ★ Fit after zoom: zoom to 400% so the pane scrolls, then click **Fit to window** (and again after pressing **F**, and after resizing the window while fit is on). The whole picture is visible with its 12 px margin, with no scrollbar and no picture a scrollbar's width too large.
- [ ] ★ With the picture zoomed larger than the pane, the **Hand Tool** ("Hand Tool (Drag to Pan)") is on by default, the cursor is a grab hand, and dragging pans the picture. Turn it off from the toolbar and from right-click -> **View** -> **Hand Tool** in turn: the checkbox and the toolbar button agree, and dragging no longer pans. It is on again after reopening the file.
- [ ] ★ Right-click -> **View** -> **Transparency Grid** unticks the grid on alpha.png, the toolbar button goes unlit, and the choice survives opening another PNG (it is the saved `markcopy.image.background`). Tick it again and it returns. On gradient.jpg the row is absent.
- [ ] Zoomed past 200%, a small icon shows hard square pixels rather than a blur.
- [ ] ★ Right-click -> **Preferences** -> **Background** -> **Checkerboard**, **Light**, **Dark**, and **Theme** each repaint the backdrop (Checkerboard and Theme share the theme backdrop; only Checkerboard puts mid grey squares under the picture itself, the same on every theme, and both a black and a white transparent logo stay visible on it, never covering the pane around it), and the status line stays legible against each in the Light, Dark, Green on black, and a high-contrast VS Code theme. **Theme** follows the MarkCopy theme: set **Preferences** -> **Theme** to one that differs from VS Code's (Light in a dark VS Code, say) and the backdrop matches MarkCopy's theme, not the editor. The choice persists after closing and reopening the file, and it matches `markcopy.image.background` in Settings.
- [ ] The checkerboard sits only under the picture and follows it through zoom, fit, and a window resize. A `.jpg` never shows one, whatever the Background setting, and the toolbar's **Transparency grid** button (the last of the eight) is disabled with the tooltip "No transparency in a JPEG". On a transparent PNG the button toggles the squares, its tooltip flips between "Transparency grid (click to hide)" and "(click to show)", and it stays in step with the Background radios and the setting.
- [ ] **Preferences** -> **Theme** re-tints the surround in the four themes.

### Copy and save

- [ ] ★ Right-click -> **Copy Image as PNG** on the transparent PNG and paste into Word and Slack: the picture arrives at its own size with the transparency intact, not at the zoom it was viewed at. Do the same for the JPEG and the WebP.
- [ ] ★ On the SVG, set **Copy as** -> **SVG Scale** to 1x, 2x, and 4x in turn, copying and pasting into Paint each time: the pasted bitmap is the SVG's size times the scale, and the default is 2x. The scale resets when the file is reopened.
- [ ] ★ The `<foreignObject>` SVG exports: **Copy Image as PNG** pastes a bitmap rather than failing with "Could not read the image".
- [ ] **Save as PNG…** offers `<name>.png` in the picture's own folder, and the saved file matches what was copied. On the SVG it honours the scale.
- [ ] ★ **Copy as** -> **Markdown Image**, pasted into a Markdown file in the same workspace, gives `![logo](my%20icons/logo.svg)` (the path relative to the workspace folder, spaces encoded), and the MarkCopy preview of that file shows the picture. The same copy from a file opened outside any workspace gives just `![name](name.ext)`.
- [ ] **Copy as** -> **HTML Image** pastes `<img src="..." alt="..." width="..." height="...">` with the same path and the picture's pixel size.
- [ ] **Copy as** -> **Data URI** pastes a `data:image/...;base64,` string that opens the picture when put in a browser's address bar. On a picture above 4 MiB the row is greyed out and reads "Too large for a data URI".
- [ ] **Copy as** -> **File Name** and **Full Path** paste the right text. **Copy SVG Source** (SVG only; it is absent for a raster file) pastes the file's XML.
- [ ] **Open in Default App** and **Reveal** act on the file.
- [ ] Automation cannot exercise the PNG copy (jsdom decodes no images, so `tests/imageWebview.test.ts` stops at the menu and the text copies); the checks above are the only coverage of the pixels.

### Image Notes

Notes on a picture. Use a copy of a photo (a 1600 x 900 PNG with a plain light area, a dark area and a transparent corner works well), a folder holding three or four images with different names, and a notes file for one of them. Write it by hand, or copy `tests/fixtures/review/image/full.png.review.yaml` beside `full.png` (the whole file name first, then `.review.yaml`). Automated tests cover the validators, the sidecar bytes against the kit's own output, the session against a faked file system and the panel in jsdom; none of the pointer, layout or colour checks below. Work on copies, since these checks edit the notes file. Steps from **Add an area** onward change it.

- [ ] ★ Open `photo.png` with `photo.png.review.yaml` beside it: the notes panel appears beside the picture with a card per note and shapes drawn over the picture. Open an image with no notes file: it looks exactly as it did before, with no panel.
- [ ] Right-click -> **Open Image Notes** on a plain image turns notes on and shows an empty panel reading "No notes yet. This image has no notes file."; the item then reads **Close Image Notes**, which turns it off, as does the **×** at the top right of the panel. `markcopy.image.review` follows, and with it `true` an image without a notes file opens with notes on.
- [ ] ★ **Modes off by default**: with notes on and neither **Area** nor **Pin** lit, dragging a zoomed picture pans it with the hand tool as before, and the cursor is the hand. Turn **Area** on (button or **A**): the cursor over the picture is a crosshair and a drag draws instead of panning. **Pin** (button or **P**) is the same with a press. Turning one on turns the other off.
- [ ] ★ **Add an area**: with **Area** on, drag a rectangle. An outline follows the pointer, then stays as the pending area, the chip reads like "Area 10%, 21%, 30% x 40%" and the note field has focus. Type text and press **Enter**: a card appears and is selected, its shape is drawn on the picture, and `photo.png.review.yaml` gains a note with `region: [x, y, w, h]` (four numbers between 0 and 1, `x + w` and `y + h` at most 1) and no `point`. `photo.png.review.md` has the new heading (`## n1  area ...`). Area mode is off again.
- [ ] ★ **Tiny drags and drags that leave the window**: a drag of under 4 screen pixels in either direction adds no pending area. A drag that starts on the picture and ends outside the picture, and another that ends outside the VS Code window, both finish where the pointer was released, with the area clamped to the picture, and the page does not stay stuck in drawing mode (the next move without a button down draws nothing).
- [ ] ★ **Add a pin**: with **Pin** on, press the picture. A ring with a plus appears and the chip reads "Pin 42%, 30%". Press elsewhere: it moves. **Send** adds the note, and the file has `point: [x, y]` and no `region`. A pin note and an area note both stay visible and numbered on the picture after reload.
- [ ] ★ **Margin presses**: zoom out so the picture sits in a margin, turn **Pin** on, and press the margin around the picture. No pin appears and nothing else happens (the picture does not pan). Press on the picture's edge pixel: a pin lands at 0 or 1.
- [ ] **Whole image and anchor-only notes**: with no area and no pin, text sends a note reading "Whole image" with neither field in the file. An area with no text also sends. **Clear** drops the pending anchor and leaves the mode off.
- [ ] ★ **Shortcuts do not fire while typing**: with focus in the **Note text** field, type `a`, `p`, `f`, `1`, a space and the arrow keys. They type or move the cursor, light no mode and do not zoom, fit or step Back or Next. **Escape** in the field leaves it, after which **A**, **P** and the viewer's keys work again. **Escape** with Area or Pin on and focus off the field turns the mode off and drops a pending anchor.
- [ ] ★ **Zoomed pan and selection scrolling**: zoom to 400% so the picture is larger than the pane, then press a card whose shape is off screen: the pane scrolls so the shape is visible. Draw an area while zoomed: the area lands where the pointer was on the picture, not offset by the scroll. Shapes stay glued to the same spot of the picture through zoom, fit and a window resize.
- [ ] ★ **Narrow layout**: narrow the editor below 720 px. The panel moves below the picture, the floating toolbar and the status line both stay visible and clear of it, and nothing overflows horizontally. Widen it again and the panel returns to the side. Controls and cards stay at least 44 px high.
- [ ] ★ **Delete and restore**: select a card, press **Delete**. The note leaves the panel, the file and the Markdown, and **Restore nN** appears at the top. Pressing it brings the note back under its old id. A second delete replaces the restore.
- [ ] ★ **Copy as Markdown** (the panel button; it is disabled with the tooltip "No notes file for this image yet" until a note exists): the button flashes "Copied", a toast says "Copied n notes, saved photo.png.review.md", the file appears beside the image, and its text matches the clipboard. Pasting into a chat, an issue and a Markdown file gives plain text with a `# Review notes: photo.png` heading and `## n1  area 10%, 21%, 30% x 40%  note` style headings, and no stray quote marks. A second copy replaces the file without leaving a `.tmp` behind.
- [ ] ★ **Back and Next with notes**: in a folder with `a.png` (with a notes file), `b.png` (none) and `c.png` (a different notes file), press **Next** twice and **Back** back. Each image opens with its own notes and shapes, `b.png` with no panel content from `a.png`, and a note added on `b.png` creates `b.png.review.yaml` and not `a.png.review.yaml`.
- [ ] ★ **External edit**: with `photo.png` open, edit `photo.png.review.yaml` in a text editor (change a note's text, add a note, save). The panel and shapes update without reopening the tab. Delete the file: the notes clear and **Copy as Markdown** greys out.
- [ ] ★ **A video sidecar is read-only**: copy a video's notes file (for example `tests/fixtures/review/full.review.yaml`) to `photo.png.review.yaml` beside the image. The panel opens with a "Read-only: Not an image review (this file is for a video)" banner, the composer and card actions are disabled, **Area** and **Pin** do nothing, and the file on disk is unchanged byte for byte. In the other direction, open an image's notes file renamed to `clip.review.yaml` beside a video: the video panel is read-only the same way.
- [ ] **Malformed notes file**: break the YAML, then set `version: 2`, then add an unknown field (restoring the file between each). Each time the panel shows its notes where they parse under a "Read-only: ..." banner, and the file is never written.
- [ ] **Re-open in the kit**: after adding an area, a pin and a whole-image note in MarkCopy, load the file with the okstudio-video-kit's `Review.load` and `validate` (or open it in a tool that reads `media: image`): it reads all three without an error.
- [ ] ★ **Legibility of areas**: on a light picture, a dark picture and a checkerboard background (the transparent corner, with **Background** at Checkerboard), an area's outline and fill, the selected area, the pending area while dragging, a pin stud (at least 44 px, numbered) and the pending pin ring can all be seen and told apart, including a shape sitting across a light and a dark part of the picture at once.
- [ ] ★ **Themes**: in Auto (both a light and a dark VS Code theme), Light, Dark and Green, the panel, cards, selected card, banner, composer, chips, areas, pins, the crosshair mode's lit **Area** and **Pin** buttons and the focus ring on a button are all legible.

## LaTeX preview

Open [sample.tex](../sample.tex) (repo root). It cross-references a labelled equation, which resolves only on a second compile pass, so it is a reasonable stand-in for a real document. This section needs a real LaTeX engine installed; **Tectonic** is the cheapest way to get one, a single binary that fetches packages as the document needs them, against a multi-gigabyte TeX Live, MacTeX, or MiKTeX install.

### Opening and first compile

- [ ] ★ In a trusted workspace with the default `ask` setting, double-click `sample.tex`. The preview opens beside the text editor without stealing focus. Saving before the first compile leaves it waiting for consent. Select **Compile** and confirm that rendered PDF pages appear.
- [ ] Close the preview tab, then click back into `sample.tex`'s editor (or switch away to another file and back): the preview stays closed rather than reopening on its own. Running **MarkCopy: Open Rich Preview to the Side** (or **Reopen Editor With...** > **MarkCopy LaTeX Preview**) reopens it, and it resumes auto-opening on focus after that.
- [ ] With `markcopy.autoPreview` set to `false`, opening or focusing `sample.tex` leaves only the text editor open; the preview still opens via **Reopen Editor With...** or **MarkCopy: Open Rich Preview to the Side**.
- [ ] `sample.tex` also opens this way via **MarkCopy: Open Rich Preview to the Side** (Command Palette, or right-click in the editor or Explorer), beside the source rather than replacing it.
- [ ] While the first compile runs, the panel shows a spinner and "Compiling sample.tex…" rather than a blank viewer.
- [ ] Once it finishes, the cross-reference in Section 2 resolves to a real section and equation number rather than "??", which is only true once the engine has run a second pass.

### Recompiling

- [ ] ★ Edit and save `sample.tex` (change the title, say): the preview recompiles and the new text appears.
- [ ] Scroll partway down the PDF, then save the source again: after the recompile, the view holds its scroll position rather than snapping back to page 1.
- [ ] The floating toolbar's **Recompile** button, the editor title bar's refresh icon, and **MarkCopy: Recompile LaTeX** from the Command Palette all recompile without needing a save first.
- [ ] Right-click the PDF: **Recompile LaTeX** does the same, and appears only on a LaTeX preview, never on a plain `.pdf`'s right-click menu.
- [ ] Running **MarkCopy: Recompile LaTeX** with no LaTeX preview focused shows a message asking you to focus one, rather than doing nothing silently.
- [ ] Set `markcopy.tex.recompileOnSave` to `false` and save `sample.tex`: the previous PDF stays on screen, and the Recompile button and menu entry still work.

### Errors

- [ ] Break `sample.tex` on purpose (delete a closing brace, or add an undefined command like `\notarealcommand{x}`) and save: the preview shows a short, specific message (the offending file and line, and the error text) rather than a dump of the engine's raw log.
- [ ] With more than one error in the document, the message says how many more there are past the first.
- [ ] The **Recompile** action is offered on a failed compile; fixing the source and using it (or saving again) clears the error and shows the PDF.

### Root-file resolution

- [ ] Create a second file next to `sample.tex`, starting with `% !TEX root = sample.tex`. Open its LaTeX preview and select **Compile**. The preview displays `sample.tex`'s PDF.
- [ ] Set `markcopy.tex.rootFile` to a specific file and confirm it wins over a `% !TEX root` comment in the open document.
- [ ] In `ask` mode, change to a new root after compiling once. A save waits for consent to compile the new root.
- [ ] With neither the setting nor the comment present, the document being edited is what compiles, which is what `sample.tex` exercises on its own.
- [ ] Saving the chapter file recompiles a preview open on it, so `markcopy.tex.recompileOnSave` is watching the chapter, not only the root.

### Settings

- [ ] Close and reopen a preview with `markcopy.tex.compile` set to `ask`. The new preview waits for a deliberate compile again. Set `auto` in user settings and check that a new trusted preview compiles on open.
- [ ] While a compile runs, switch `markcopy.tex.compile` to `off`. Check that the active run stops and that saves, the toolbar, and the Command Palette leave compilation disabled.
- [ ] Open a disposable workspace in Restricted Mode. CI covers part of this: `test-integration/restricted/` runs a real VS Code in Restricted Mode and checks that the workspace is untrusted, the extension activates, a Markdown file previews, a workspace value for `markcopy.tex.rootFile` is filtered out (while the trusted control run shows the same value applying in a trusted workspace), and the LaTeX preview refuses to compile, both on open and freshly after a manual Compile. Still manual: check that video and audio do not start ffmpeg, that PDF export offers the browser print page instead of a headless render, and that trusting the workspace enables both.
- [ ] `markcopy.tex.engine` set to a specific engine (`pdflatex`, `xelatex`, `lualatex`, `tectonic`, or `latexmk`) is used instead of the auto-detected one; picking one your machine does not have shows the missing-engine message.
- [ ] `markcopy.tex.enginePath` pointed at a real engine's executable is used even when it is not on PATH; pointed at something that is not a LaTeX engine, the compile fails naming that path rather than silently trying another engine.
- [ ] `markcopy.tex.rootFile` and `markcopy.tex.recompileOnSave` are covered above.

### No engine installed

- [ ] With no LaTeX engine reachable and `markcopy.tex.enginePath` empty, open `sample.tex` and select **Compile**. Check that the preview lists engine installation options.

### Copy actions and theming

- [ ] ☑ The right-click menu offers exactly what the PDF viewer's does (Copy Selection, Copy Page N as PNG, **Copy as** Page/All Text, Add Comment Here, the **Theme** submenu), plus the LaTeX-only **Recompile LaTeX** entry, since it is the same viewer; see the [Copy Matrix](COPY-MATRIX.md#a-page-in-the-latex-preview).
- [ ] **Preferences** -> **Theme** applies all four values on a LaTeX preview, and the menu dismisses on a click outside, Escape and a click into the source editor, as on a PDF.
- [ ] ★ Right-click -> **Open PDF in Default App** opens the compiled PDF (the temporary build output, not the `.tex` source) in the default PDF reader. While the first compile is still running, or after it failed with no earlier result, the row is greyed out.
- [ ] Comments added on the compiled PDF persist to `<filename>.tex.mccomments.json` beside the source and survive a recompile.

## Paste-target pass

For a minor or major release, take the ★ copy rows above to the real targets at least once: Word (or Outlook), Gmail or another web email, Google Docs, and Excel or Google Sheets. The [Copy Matrix](COPY-MATRIX.md) says what should paste well where; anything that pastes as raw Markdown, loses table structure, or arrives blank is a release blocker.

## When a check fails

A regression in shipped behavior blocks the release: fix it (or revert the offending change) and restart the checklist section it belongs to. For a pre-existing issue that a release does not make worse, file it and move on. Either way, capture what broke and where it was pasted (the [issue guidance](../.github/CONTRIBUTING.md#filing-issues) asks for the copy action and paste target).
